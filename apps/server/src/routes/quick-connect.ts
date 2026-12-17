import {
  AuthSchemeSchema,
  HeaderMapSchema,
  ProtocolDetectionModeSchema,
  QuickConnectRequestSchema,
  type ModelRecord,
  type ModelTestResult,
  type ModelWithHealth,
  type NormalizedError,
  type Provider,
  type QuickConnectSseEvent,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  classifyError,
  detectProtocol,
  discoverModels,
  normalizeProviderBaseUrl,
  runModelTest,
  validateTargetUrl,
  type AdapterProviderConfig,
} from '../adapters/index.js';
import { maskSecret } from '../security/index.js';
import { runWithConcurrency } from '../services/concurrency.js';
import { enrichModelsWithHealth } from '../services/health-status.js';
import { beginSseStream } from './adapter-helpers.js';
import { parseWithZod } from './helpers.js';

const QuickConnectStreamBodySchema = QuickConnectRequestSchema.extend({
  maxModelsToTest: z.number().int().min(1).max(100).optional().default(100),
  testAllModels: z.boolean().optional().default(false),
});

const QuickConnectDetectBodySchema = z.object({
  baseUrl: z.string().trim().url(),
  apiKey: z.string().trim().min(1).optional(),
  authScheme: AuthSchemeSchema.optional(),
  authHeaderName: z.string().trim().min(1).max(120).nullable().optional(),
  detectionMode: ProtocolDetectionModeSchema.optional().default('auto'),
  allowPrivateNetwork: z.boolean().optional().default(false),
  tlsVerify: z.boolean().optional().default(true),
  apiVersion: z.string().trim().min(1).max(80).nullable().optional(),
  organizationId: z.string().trim().min(1).max(160).nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional().default(15_000),
  customHeaders: HeaderMapSchema.optional().default({}),
  probeCapabilities: z.boolean().optional(),
  probeAllEndpoints: z.boolean().optional(),
  probeModelKey: z.string().trim().min(1).optional(),
});

function inferDefaultName(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname || 'Custom Provider';
  } catch {
    return 'Custom Provider';
  }
}

export const quickConnectRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/api/quick-connect/detect', async (request, reply) => {
    const parsed = parseWithZod(QuickConnectDetectBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const result = await detectProtocol({
      ...parsed.data,
      requestLogs: fastify.repos.requestLogs,
    });
    return result;
  });

  fastify.post('/api/quick-connect/stream', async (request, reply) => {
    const parsed = parseWithZod(QuickConnectStreamBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const req = parsed.data;
    const secretsToRedact = req.apiKey ? [req.apiKey] : [];
    const { writer, abortController } = beginSseStream(reply);
    const emit = (event: QuickConnectSseEvent): void => {
      writer.send(event);
    };
    const emitStep = (
      step: QuickConnectSseEvent & { type: 'step' } extends infer E
        ? E extends { step: infer S }
          ? S
          : never
        : never,
      status: 'started' | 'completed' | 'skipped' | 'failed',
      message: string,
    ): void => {
      emit({
        type: 'step',
        step,
        status,
        message,
        timestamp: new Date().toISOString(),
      });
    };

    const warnings: NormalizedError[] = [];

    try {
      // 1. Validating
      emitStep('validating', 'started', 'Validating endpoint URL and network policy...');
      try {
        await validateTargetUrl(req.baseUrl, {
          allowPrivateNetwork: req.allowPrivateNetwork,
        });
      } catch (err) {
        const normalized = classifyError(err, {
          endpoint: req.baseUrl,
          secretsToRedact,
        });
        emitStep('validating', 'failed', normalized.message);
        emit({ type: 'error', step: 'validating', error: normalized });
        writer.close();
        return;
      }
      emitStep('validating', 'completed', 'URL and SSRF policy validated.');
      if (abortController.signal.aborted) return;

      // 2. Detecting protocol
      emitStep('detecting_protocol', 'started', 'Detecting protocol and supported endpoints...');
      const detection = await detectProtocol({
        baseUrl: req.baseUrl,
        apiKey: req.apiKey,
        authScheme: req.authScheme,
        authHeaderName: req.authHeaderName,
        detectionMode: req.detectionMode,
        allowPrivateNetwork: req.allowPrivateNetwork,
        tlsVerify: req.tlsVerify,
        apiVersion: req.apiVersion,
        organizationId: req.organizationId,
        timeoutMs: req.timeoutMs,
        customHeaders: req.customHeaders,
        probeCapabilities: true,
        requestLogs: fastify.repos.requestLogs,
      });
      emit({ type: 'detection', result: detection });

      if (detection.error && detection.confidence === 'none') {
        emitStep('detecting_protocol', 'failed', detection.error.message);
        emit({ type: 'error', step: 'detecting_protocol', error: detection.error });
        writer.close();
        return;
      }
      emitStep(
        'detecting_protocol',
        'completed',
        `Detected ${detection.detectedProtocol} (${detection.confidence} confidence).`,
      );
      if (abortController.signal.aborted) return;

      // 3. Authenticating
      emitStep('authenticating', 'started', 'Verifying authentication status...');
      if (detection.authValid === false) {
        const authErr =
          detection.error ??
          classifyError(new Error('Authentication failed'), {
            statusCode: detection.httpStatus ?? 401,
            endpoint: detection.normalizedBaseUrl,
            protocol: detection.detectedProtocol,
            secretsToRedact,
          });
        emitStep('authenticating', 'failed', authErr.message);
        emit({ type: 'error', step: 'authenticating', error: authErr });
        writer.close();
        return;
      }
      emitStep(
        'authenticating',
        detection.authValid === true ? 'completed' : 'skipped',
        detection.authValid === true
          ? `Authenticated via ${detection.detectedAuthScheme}.`
          : 'Authentication could not be verified from /models; continuing.',
      );
      if (abortController.signal.aborted) return;

      // 4. Fetching models
      const normalizedBaseUrl =
        detection.normalizedBaseUrl || normalizeProviderBaseUrl(req.baseUrl);
      const transientProvider: AdapterProviderConfig = {
        id: 'quick-connect-transient',
        name: req.name ?? inferDefaultName(req.baseUrl),
        protocol: detection.detectedProtocol,
        baseUrl: normalizedBaseUrl,
        authScheme: detection.detectedAuthScheme,
        authHeaderName: req.authHeaderName ?? null,
        apiKey: req.apiKey ?? null,
        customHeaders: req.customHeaders,
        allowPrivateNetwork: req.allowPrivateNetwork,
        tlsVerify: req.tlsVerify,
        apiVersion: req.apiVersion ?? null,
        organizationId: req.organizationId ?? null,
        timeoutMs: req.timeoutMs,
      };

      emitStep('fetching_models', 'started', 'Discovering available models...');
      const discovery = await discoverModels({
        provider: transientProvider,
        requestLogs: fastify.repos.requestLogs,
        signal: abortController.signal,
        timeoutMs: req.timeoutMs,
      });

      let discoveredModels: ModelRecord[] = discovery.models;
      if (discovery.error) {
        warnings.push(discovery.error);
        emit({ type: 'partial_error', step: 'fetching_models', error: discovery.error });
        emitStep('fetching_models', 'failed', discovery.error.message);
      } else {
        emit({
          type: 'models_discovered',
          models: discoveredModels,
          totalCount: discoveredModels.length,
        });
        emitStep(
          'fetching_models',
          'completed',
          `Discovered ${discoveredModels.length} model(s).`,
        );
      }
      if (abortController.signal.aborted) return;

      // 5. Testing models
      const settings = fastify.repos.appSettings.get();
      const testResults: ModelTestResult[] = [];

      if (req.testModels && discoveredModels.length > 0) {
        const testLimit = req.testAllModels
          ? discoveredModels.length
          : req.maxModelsToTest;
        const modelsToTest = discoveredModels.slice(0, testLimit);
        emitStep(
          'testing_models',
          'started',
          `Testing ${modelsToTest.length} model(s) (concurrency ${settings.concurrentTestLimit})...`,
        );

        const batchResults = await runWithConcurrency(
          modelsToTest,
          async (model, index, signal) => {
            emit({
              type: 'model_test_progress',
              modelKey: model.modelKey,
              index,
              total: modelsToTest.length,
              status: 'running',
            });

            const testRes = await runModelTest(
              {
                providerId: transientProvider.id,
                modelId: model.id,
                modelKey: model.modelKey,
                testKind: 'chat_completion',
                prompt: req.testPrompt ?? settings.defaultTestPrompt,
                timeoutMs: req.timeoutMs,
              },
              {
                provider: transientProvider,
                requestLogs: fastify.repos.requestLogs,
                signal,
                timeoutMs: req.timeoutMs,
              },
            );

            emit({
              type: 'model_test_progress',
              modelKey: model.modelKey,
              index,
              total: modelsToTest.length,
              status: 'completed',
              result: testRes,
            });
            return testRes;
          },
          {
            limit: settings.concurrentTestLimit,
            signal: abortController.signal,
          },
        );

        testResults.push(...batchResults);
        emitStep('testing_models', 'completed', `Tested ${batchResults.length} model(s).`);
      } else {
        emitStep(
          'testing_models',
          'skipped',
          discoveredModels.length === 0
            ? 'Skipped model testing because no models were discovered.'
            : 'Model testing disabled by request.',
        );
      }
      if (abortController.signal.aborted) return;

      // 6. Finalizing
      emitStep('finalizing', 'started', 'Finalizing Quick Connect results...');
      let savedProvider: Provider | null = null;
      let modelsWithHealth: ModelWithHealth[];

      // Saving again for a base URL that already exists would create a second
      // provider with a duplicate key. Block it before any row is written.
      if (req.saveProvider && req.apiKey) {
        const fingerprint = fastify.vault.fingerprintSecret(req.apiKey);
        const sameEndpoint = fastify.repos.providers
          .list()
          .find((p) => p.baseUrl === normalizedBaseUrl && p.enabled);
        const conflict = sameEndpoint
          ? fastify.repos.credentials.findByFingerprint(fingerprint, 'provider', sameEndpoint.id)
          : null;
        if (conflict) {
          emit({
            type: 'error',
            error: {
              code: 'DUPLICATE_CREDENTIAL',
              category: 'validation_error',
              message: `This API key is already stored on "${conflict.providerName}" as "${conflict.credentialLabel}".`,
              statusCode: 409,
              retryable: false,
              remediationHint:
                'Open the existing connection instead of creating a second one, or use a different key.',
            },
          });
          writer.close();
          return;
        }
      }

      if (req.saveProvider) {
        savedProvider = fastify.repos.providers.create({
          name: req.name ?? inferDefaultName(req.baseUrl),
          presetId: req.presetId ?? null,
          protocol: detection.detectedProtocol,
          baseUrl: normalizedBaseUrl,
          authScheme: detection.detectedAuthScheme,
          authHeaderName: req.authHeaderName ?? null,
          customHeaders: req.customHeaders,
          allowPrivateNetwork: req.allowPrivateNetwork,
          tlsVerify: req.tlsVerify,
          apiVersion: req.apiVersion ?? null,
          organizationId: req.organizationId ?? null,
          timeoutMs: req.timeoutMs,
          enabled: true,
          capabilities: {
            supportsModelsEndpoint: detection.endpoints.models === 'supported',
            supportsChat:
              detection.endpoints.chatCompletions === 'supported' ||
              detection.endpoints.responses === 'supported' ||
              detection.endpoints.anthropicMessages === 'supported' ||
              true,
          },
        });

        if (req.apiKey) {
          const encryptedSecret = fastify.vault.encrypt(req.apiKey, savedProvider.id);
          fastify.repos.credentials.create({
            providerId: savedProvider.id,
            label: 'Default',
            encryptedSecret,
            maskedValue: maskSecret(req.apiKey),
            isDefault: true,
            secretFingerprint: fastify.vault.fingerprintSecret(req.apiKey),
          });
        }

        // Only persist models that proved functional when testing ran. Dead or
        // inaccessible discovered models must never enter the saved inventory.
        const passedKeys = new Set(
          testResults.filter((tr) => tr.success).map((tr) => tr.modelKey),
        );
        const modelsToPersist =
          req.testModels && testResults.length > 0
            ? discoveredModels.filter((m) => passedKeys.has(m.modelKey))
            : discoveredModels;

        const persistedModels =
          modelsToPersist.length > 0
            ? fastify.repos.models.upsertDiscovered(
                savedProvider.id,
                modelsToPersist.map((m) => ({
                  modelKey: m.modelKey,
                  displayName: m.displayName,
                  contextWindow: m.contextWindow,
                  maxOutputTokens: m.maxOutputTokens,
                  capabilities: m.capabilities,
                  pricingInputPer1M: m.pricingInputPer1M,
                  pricingOutputPer1M: m.pricingOutputPer1M,
                  tags: m.tags,
                  enabled: m.enabled,
                })),
              )
            : [];

        const modelMap = new Map(persistedModels.map((m) => [m.modelKey, m]));
        const persistedTests: ModelTestResult[] = [];
        for (const tr of testResults) {
          const persistedModel = modelMap.get(tr.modelKey);
          const stored = fastify.repos.modelTests.create({
            modelId: persistedModel?.id ?? null,
            providerId: savedProvider.id,
            modelKey: tr.modelKey,
            testKind: tr.testKind,
            success: tr.success,
            statusCode: tr.statusCode ?? null,
            ttftMs: tr.ttftMs ?? null,
            totalLatencyMs: tr.totalLatencyMs ?? null,
            tokensPerSec: tr.tokensPerSec ?? null,
            inputTokens: tr.inputTokens ?? null,
            outputTokens: tr.outputTokens ?? null,
            outputPreview: tr.outputPreview ?? null,
            error: tr.error ?? null,
          });
          persistedTests.push(stored);
        }

        modelsWithHealth = enrichModelsWithHealth(
          persistedModels,
          persistedTests,
          settings.slowThresholdMs,
        );
        testResults.splice(0, testResults.length, ...persistedTests);
      } else {
        modelsWithHealth = enrichModelsWithHealth(
          discoveredModels,
          testResults,
          settings.slowThresholdMs,
        );
      }

      emitStep('finalizing', 'completed', 'Quick Connect completed.');
      emit({
        type: 'complete',
        provider: savedProvider,
        detection,
        models: modelsWithHealth,
        testResults,
        warnings,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const normalized = classifyError(err, {
          endpoint: req.baseUrl,
          secretsToRedact,
        });
        emit({ type: 'error', error: normalized });
      }
    } finally {
      writer.close();
    }
  });
};
