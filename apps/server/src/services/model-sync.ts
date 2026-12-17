import type {
  CreateModelInput,
  ModelRecord,
  ModelTestResult,
  ModelWithHealth,
  Provider,
} from '@apitester/shared';
import {
  classifyError,
  discoverModels,
  runModelTest,
  type AdapterProviderConfig,
} from '../adapters/index.js';
import type { RepositoriesBundle } from '../db/index.js';
import type { LocalKeyVault } from '../security/index.js';
import { runWithConcurrencySettled } from './concurrency.js';
import { buildLatestTestIndex, enrichModelsWithHealth } from './health-status.js';

export interface PruneUnavailableOptions {
  providerId?: string;
  includeUntested?: boolean;
}

export interface PruneUnavailableResult {
  prunedCount: number;
  remainingCount: number;
  prunedIds: string[];
}

export interface SyncProviderFunctionalOptions {
  testAll?: boolean;
  pruneDead?: boolean;
  prompt?: string;
  maxTokens?: number;
  timeoutMs?: number;
  maxModelsToTest?: number;
  signal?: AbortSignal;
}

export interface SyncProviderFunctionalResult {
  functionalModels: ModelWithHealth[];
  testedCount: number;
  removedCount: number;
}

export interface SyncAllFunctionalOptions {
  pruneDead?: boolean;
  prompt?: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SyncAllFunctionalResult {
  providersSynced: number;
  testedCount: number;
  functionalCount: number;
  removedCount: number;
}

function toAdapterProviderConfig(
  provider: Provider,
  repos: RepositoriesBundle,
  vault: LocalKeyVault,
): AdapterProviderConfig {
  const cred = repos.credentials.findDefaultForProvider(provider.id);
  const apiKey = cred ? vault.decrypt(cred.encryptedSecret, provider.id) : null;
  return {
    id: provider.id,
    name: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    authScheme: provider.authScheme,
    authHeaderName: provider.authHeaderName,
    apiKey,
    customHeaders: provider.customHeaders,
    allowPrivateNetwork: provider.allowPrivateNetwork,
    tlsVerify: provider.tlsVerify,
    apiVersion: provider.apiVersion,
    organizationId: provider.organizationId,
    timeoutMs: provider.timeoutMs,
  };
}

/**
 * Deletes saved models whose latest test result failed (`!latestTest.success`),
 * and optionally untested models when `includeUntested` is true.
 */
export function pruneUnavailableModels(
  repos: RepositoriesBundle,
  options: PruneUnavailableOptions = {},
): PruneUnavailableResult {
  const models = repos.models.list({ providerId: options.providerId });
  const recentTests = repos.modelTests.listRecent(5000);
  const index = buildLatestTestIndex(recentTests);
  const includeUntested = Boolean(options.includeUntested);

  const prunedIds: string[] = [];
  for (const model of models) {
    const latest =
      index.byModelId.get(model.id) ??
      index.byProviderAndKey.get(`${model.providerId}:${model.modelKey}`) ??
      null;

    const shouldPrune = latest ? !latest.success : includeUntested;
    if (shouldPrune && repos.models.delete(model.id)) {
      prunedIds.push(model.id);
    }
  }

  return {
    prunedCount: prunedIds.length,
    remainingCount: Math.max(0, models.length - prunedIds.length),
    prunedIds,
  };
}

/**
 * Upserts only the supplied functional/manual models for a provider without
 * saving untested or failing discovered models.
 */
export function saveFunctionalModelsForProvider(
  repos: RepositoriesBundle,
  providerId: string,
  models: Array<Omit<CreateModelInput, 'providerId'>>,
): ModelRecord[] {
  if (models.length === 0) {
    return [];
  }
  const allForProvider = repos.models.upsertDiscovered(providerId, models);
  const savedKeys = new Set(models.map((m) => m.modelKey));
  return allForProvider.filter((m) => savedKeys.has(m.modelKey));
}

/**
 * Discovers models for a provider, tests them with bounded concurrency, saves
 * only functional (`success === true`) models, and prunes failing saved models
 * when `pruneDead !== false`.
 */
export async function syncProviderFunctionalModels(
  deps: { repos: RepositoriesBundle; vault: LocalKeyVault },
  provider: Provider,
  options: SyncProviderFunctionalOptions = {},
): Promise<SyncProviderFunctionalResult> {
  const { repos, vault } = deps;
  const settings = repos.appSettings.get();
  const adapterProvider = toAdapterProviderConfig(provider, repos, vault);
  const effectiveTimeout = options.timeoutMs ?? provider.timeoutMs ?? settings.defaultTimeoutMs;
  const effectivePrompt = options.prompt ?? settings.defaultTestPrompt;
  const effectiveMaxTokens = options.maxTokens ?? settings.defaultTestMaxTokens;
  const pruneDead = options.pruneDead !== false;

  const discovery = await discoverModels({
    provider: adapterProvider,
    requestLogs: repos.requestLogs,
    signal: options.signal,
    timeoutMs: effectiveTimeout,
  });

  const existingModels = repos.models.list({ providerId: provider.id });
  const existingByKey = new Map(existingModels.map((m) => [m.modelKey, m]));

  type CandidateModel = Omit<CreateModelInput, 'providerId'> & { existingId?: string };
  let candidates: CandidateModel[] = [];

  if (!discovery.error && discovery.models.length > 0) {
    candidates = discovery.models.map((m) => ({
      modelKey: m.modelKey,
      displayName: m.displayName,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      capabilities: m.capabilities,
      pricingInputPer1M: m.pricingInputPer1M,
      pricingOutputPer1M: m.pricingOutputPer1M,
      tags: m.tags,
      enabled: m.enabled,
      existingId: existingByKey.get(m.modelKey)?.id,
    }));
  } else {
    candidates = existingModels.map((m) => ({
      modelKey: m.modelKey,
      displayName: m.displayName,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      capabilities: m.capabilities,
      pricingInputPer1M: m.pricingInputPer1M,
      pricingOutputPer1M: m.pricingOutputPer1M,
      tags: m.tags,
      enabled: m.enabled,
      existingId: m.id,
    }));
  }

  if (options.testAll === false && options.maxModelsToTest) {
    candidates = candidates.slice(0, options.maxModelsToTest);
  } else if (options.maxModelsToTest && candidates.length > options.maxModelsToTest) {
    candidates = candidates.slice(0, options.maxModelsToTest);
  }

  if (candidates.length === 0) {
    return {
      functionalModels: [],
      testedCount: 0,
      removedCount: 0,
    };
  }

  const testKind = effectiveMaxTokens <= 16 ? 'ping' : 'chat_completion';
  const settled = await runWithConcurrencySettled(
    candidates,
    async (candidate, _idx, signal) =>
      runModelTest(
        {
          providerId: provider.id,
          modelId: candidate.existingId,
          modelKey: candidate.modelKey,
          testKind,
          prompt: effectivePrompt,
          timeoutMs: effectiveTimeout,
        },
        {
          provider: adapterProvider,
          requestLogs: repos.requestLogs,
          modelId: candidate.existingId ?? null,
          signal,
          timeoutMs: effectiveTimeout,
        },
      ),
    {
      limit: settings.concurrentTestLimit,
      signal: options.signal,
    },
  );

  const functionalInputs: Array<Omit<CreateModelInput, 'providerId'>> = [];
  const rawResults: Array<{ candidate: CandidateModel; result: ModelTestResult }> = [];
  const failedKeys = new Set<string>();

  settled.forEach((outcome, idx) => {
    const candidate = candidates[idx]!;
    const result: ModelTestResult =
      outcome.status === 'fulfilled'
        ? outcome.value
        : {
            id: '',
            modelId: candidate.existingId ?? null,
            providerId: provider.id,
            modelKey: candidate.modelKey,
            testKind,
            success: false,
            statusCode: null,
            ttftMs: null,
            totalLatencyMs: 0,
            tokensPerSec: null,
            inputTokens: null,
            outputTokens: null,
            outputPreview: null,
            error: classifyError(outcome.reason),
            createdAt: new Date().toISOString(),
          };

    rawResults.push({ candidate, result });
    if (result.success) {
      const { existingId: _ignored, ...createInput } = candidate;
      functionalInputs.push(createInput);
    } else {
      failedKeys.add(candidate.modelKey);
    }
  });

  const savedFunctional =
    functionalInputs.length > 0
      ? saveFunctionalModelsForProvider(repos, provider.id, functionalInputs)
      : [];
  const savedByKey = new Map(savedFunctional.map((m) => [m.modelKey, m]));

  const storedTests: ModelTestResult[] = [];
  for (const { candidate, result } of rawResults) {
    const persistedModel = savedByKey.get(candidate.modelKey) ?? existingByKey.get(candidate.modelKey);
    const stored = repos.modelTests.create({
      modelId: persistedModel?.id ?? null,
      providerId: provider.id,
      modelKey: candidate.modelKey,
      testKind: result.testKind,
      success: result.success,
      statusCode: result.statusCode ?? null,
      ttftMs: result.ttftMs ?? null,
      totalLatencyMs: result.totalLatencyMs ?? null,
      tokensPerSec: result.tokensPerSec ?? null,
      inputTokens: result.inputTokens ?? null,
      outputTokens: result.outputTokens ?? null,
      outputPreview: result.outputPreview ?? null,
      error: result.error ?? null,
    });
    storedTests.push(stored);
    if (stored.success && persistedModel) {
      repos.models.touchLastUsed(persistedModel.id);
    }
  }

  let removedCount = 0;
  if (pruneDead && failedKeys.size > 0) {
    for (const model of existingModels) {
      if (failedKeys.has(model.modelKey) && repos.models.delete(model.id)) {
        removedCount += 1;
      }
    }
  }

  const enrichedFunctional = enrichModelsWithHealth(
    savedFunctional,
    storedTests,
    settings.slowThresholdMs,
  );

  return {
    functionalModels: enrichedFunctional,
    testedCount: candidates.length,
    removedCount,
  };
}

/**
 * Runs functional health checks across all enabled providers' saved models using
 * `runWithConcurrencySettled` and `AppSettings`, pruning dead models when enabled.
 */
export async function syncAllProvidersFunctionalModels(
  deps: { repos: RepositoriesBundle; vault: LocalKeyVault },
  options: SyncAllFunctionalOptions = {},
): Promise<SyncAllFunctionalResult> {
  const { repos, vault } = deps;
  const settings = repos.appSettings.get();
  const providers = repos.providers.list().filter((p) => p.enabled);
  const pruneDead = options.pruneDead ?? settings.pruneDeadModelsOnTest;
  const effectivePrompt = options.prompt ?? settings.defaultTestPrompt;
  const effectiveMaxTokens = options.maxTokens ?? settings.defaultTestMaxTokens;
  const testKind = effectiveMaxTokens <= 16 ? 'ping' : 'chat_completion';

  const tasks: Array<{ provider: Provider; adapterProvider: AdapterProviderConfig; model: ModelRecord }> =
    [];
  const syncedProviderIds = new Set<string>();

  for (const provider of providers) {
    const models = repos.models.list({ providerId: provider.id, enabledOnly: true });
    if (models.length === 0) continue;

    let adapterProvider: AdapterProviderConfig;
    try {
      adapterProvider = toAdapterProviderConfig(provider, repos, vault);
    } catch {
      continue;
    }

    syncedProviderIds.add(provider.id);
    for (const model of models) {
      tasks.push({ provider, adapterProvider, model });
    }
  }

  if (tasks.length === 0) {
    return {
      providersSynced: 0,
      testedCount: 0,
      functionalCount: 0,
      removedCount: 0,
    };
  }

  const settled = await runWithConcurrencySettled(
    tasks,
    async (task, _idx, signal) =>
      runModelTest(
        {
          providerId: task.provider.id,
          modelId: task.model.id,
          modelKey: task.model.modelKey,
          testKind,
          prompt: effectivePrompt,
          timeoutMs: options.timeoutMs ?? task.provider.timeoutMs,
        },
        {
          provider: task.adapterProvider,
          requestLogs: repos.requestLogs,
          modelId: task.model.id,
          signal,
          timeoutMs: options.timeoutMs ?? task.provider.timeoutMs,
        },
      ),
    {
      limit: settings.concurrentTestLimit,
      signal: options.signal,
    },
  );

  let functionalCount = 0;
  let removedCount = 0;

  settled.forEach((outcome, idx) => {
    const task = tasks[idx]!;
    const result: ModelTestResult =
      outcome.status === 'fulfilled'
        ? outcome.value
        : {
            id: '',
            modelId: task.model.id,
            providerId: task.provider.id,
            modelKey: task.model.modelKey,
            testKind,
            success: false,
            statusCode: null,
            ttftMs: null,
            totalLatencyMs: 0,
            tokensPerSec: null,
            inputTokens: null,
            outputTokens: null,
            outputPreview: null,
            error: classifyError(outcome.reason),
            createdAt: new Date().toISOString(),
          };

    const stored = repos.modelTests.create({
      modelId: task.model.id,
      providerId: task.provider.id,
      modelKey: task.model.modelKey,
      testKind: result.testKind,
      success: result.success,
      statusCode: result.statusCode ?? null,
      ttftMs: result.ttftMs ?? null,
      totalLatencyMs: result.totalLatencyMs ?? null,
      tokensPerSec: result.tokensPerSec ?? null,
      inputTokens: result.inputTokens ?? null,
      outputTokens: result.outputTokens ?? null,
      outputPreview: result.outputPreview ?? null,
      error: result.error ?? null,
    });

    if (stored.success) {
      functionalCount += 1;
      repos.models.touchLastUsed(task.model.id);
    } else if (pruneDead && repos.models.delete(task.model.id)) {
      removedCount += 1;
    }
  });

  return {
    providersSynced: syncedProviderIds.size,
    testedCount: tasks.length,
    functionalCount,
    removedCount,
  };
}
