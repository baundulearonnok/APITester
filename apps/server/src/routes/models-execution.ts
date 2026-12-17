import {
  ModelTestKindSchema,
  RunModelTestInputSchema,
  type ModelRecord,
  type ModelTestResult,
  type ModelWithHealth,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { classifyError, runModelTest } from '../adapters/index.js';
import { runWithConcurrencySettled } from '../services/concurrency.js';
import { enrichModelsWithHealth } from '../services/health-status.js';
import {
  syncAllProvidersFunctionalModels,
  syncProviderFunctionalModels,
} from '../services/model-sync.js';
import { beginSseStream, resolveAdapterProvider } from './adapter-helpers.js';
import { buildError, parseWithZod, sendApiError, sendNotFound } from './helpers.js';
import { runProviderModelDiscovery } from './provider-actions.js';

const DiscoverModelsBodySchema = z.object({
  providerId: z.string().min(1),
});

const RunSingleModelTestBodySchema = RunModelTestInputSchema.extend({
  repetitions: z.number().int().min(1).max(10).optional().default(1),
});

const RunBatchModelTestBodySchema = z.object({
  providerId: z.string().min(1).optional(),
  modelIds: z.array(z.string().min(1)).optional(),
  items: z.array(RunModelTestInputSchema).optional(),
  testKind: ModelTestKindSchema.optional().default('chat_completion'),
  prompt: z.string().trim().min(1).max(2000).optional(),
  stream: z.boolean().optional(),
  concurrency: z.number().int().min(1).max(16).optional(),
});

const SyncProviderFunctionalBodySchema = z
  .object({
    testAll: z.boolean().optional().default(true),
    pruneDead: z.boolean().optional().default(true),
    prompt: z.string().trim().min(1).max(2000).optional(),
    maxTokens: z.number().int().min(1).max(8192).optional(),
    timeoutMs: z.number().int().min(1000).max(300_000).optional(),
  })
  .optional()
  .default({});

const SyncAllFunctionalBodySchema = z
  .object({
    pruneDead: z.boolean().optional(),
    prompt: z.string().trim().min(1).max(2000).optional(),
    maxTokens: z.number().int().min(1).max(8192).optional(),
    timeoutMs: z.number().int().min(1000).max(300_000).optional(),
  })
  .optional()
  .default({});

interface BatchTestTask {
  providerId: string;
  modelId?: string;
  modelKey: string;
  testKind: z.output<typeof ModelTestKindSchema>;
  prompt?: string;
  stream?: boolean;
  timeoutMs?: number;
}

export const modelsExecutionRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/api/models/discover', async (request, reply) => {
    const parsed = parseWithZod(DiscoverModelsBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const discovery = await runProviderModelDiscovery(fastify, parsed.data.providerId, reply);
    if (!discovery) return;
    return discovery;
  });

  fastify.post('/api/models/test', async (request, reply) => {
    const parsed = parseWithZod(RunSingleModelTestBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const input = parsed.data;
    const resolved = resolveAdapterProvider(fastify, input.providerId, reply);
    if (!resolved) return;

    const model =
      (input.modelId ? fastify.repos.models.findById(input.modelId) : null) ??
      fastify.repos.models.findByProviderAndKey(resolved.provider.id, input.modelKey);

    const settings = fastify.repos.appSettings.get();
    const repetitions = input.repetitions ?? 1;
    const results: ModelTestResult[] = [];

    for (let i = 0; i < repetitions; i += 1) {
      const testRes = await runModelTest(
        {
          providerId: resolved.provider.id,
          modelId: model?.id,
          modelKey: input.modelKey,
          testKind: input.testKind,
          prompt: input.prompt ?? settings.defaultTestPrompt,
          stream: input.stream,
          timeoutMs: input.timeoutMs ?? resolved.provider.timeoutMs,
        },
        {
          provider: resolved.adapterProvider,
          requestLogs: fastify.repos.requestLogs,
          modelId: model?.id ?? null,
          timeoutMs: input.timeoutMs ?? resolved.provider.timeoutMs,
        },
      );

      const stored = fastify.repos.modelTests.create({
        modelId: model?.id ?? null,
        providerId: resolved.provider.id,
        modelKey: input.modelKey,
        testKind: testRes.testKind,
        success: testRes.success,
        statusCode: testRes.statusCode ?? null,
        ttftMs: testRes.ttftMs ?? null,
        totalLatencyMs: testRes.totalLatencyMs ?? null,
        tokensPerSec: testRes.tokensPerSec ?? null,
        inputTokens: testRes.inputTokens ?? null,
        outputTokens: testRes.outputTokens ?? null,
        outputPreview: testRes.outputPreview ?? null,
        error: testRes.error ?? null,
      });
      results.push(stored);
    }

    const latestResult = results[results.length - 1]!;
    let enrichedModel: ModelWithHealth | null = null;
    if (model) {
      if (latestResult.success) {
        fastify.repos.models.touchLastUsed(model.id);
      }
      const updatedModel = fastify.repos.models.findById(model.id) ?? model;
      enrichedModel =
        enrichModelsWithHealth([updatedModel], [latestResult], settings.slowThresholdMs)[0] ??
        null;
    }

    return {
      result: latestResult,
      results,
      model: enrichedModel,
    };
  });

  const resolveBatchTasks = (
    body: z.output<typeof RunBatchModelTestBodySchema>,
  ): BatchTestTask[] => {
    const tasks: BatchTestTask[] = [];
    if (body.items && body.items.length > 0) {
      for (const item of body.items) {
        tasks.push({
          providerId: item.providerId,
          modelId: item.modelId,
          modelKey: item.modelKey,
          testKind: item.testKind ?? body.testKind,
          prompt: item.prompt ?? body.prompt,
          stream: item.stream ?? body.stream,
          timeoutMs: item.timeoutMs,
        });
      }
      return tasks;
    }

    let models: ModelRecord[] = [];
    if (body.modelIds && body.modelIds.length > 0) {
      for (const id of body.modelIds) {
        const m = fastify.repos.models.findById(id);
        if (m) models.push(m);
      }
    } else if (body.providerId) {
      models = fastify.repos.models.list({ providerId: body.providerId, enabledOnly: true });
    } else {
      models = fastify.repos.models.list({ enabledOnly: true });
    }

    for (const m of models) {
      tasks.push({
        providerId: m.providerId,
        modelId: m.id,
        modelKey: m.modelKey,
        testKind: body.testKind,
        prompt: body.prompt,
        stream: body.stream,
      });
    }
    return tasks;
  };

  const executeBatchTask = async (
    task: BatchTestTask,
    signal?: AbortSignal,
  ): Promise<ModelTestResult> => {
    const provider = fastify.repos.providers.findById(task.providerId);
    if (!provider) {
      return fastify.repos.modelTests.create({
        modelId: task.modelId ?? null,
        providerId: task.providerId,
        modelKey: task.modelKey,
        testKind: task.testKind,
        success: false,
        statusCode: 404,
        ttftMs: null,
        totalLatencyMs: 0,
        tokensPerSec: null,
        inputTokens: null,
        outputTokens: null,
        outputPreview: null,
        error: buildError('NOT_FOUND', 'invalid_request', `Provider "${task.providerId}" not found`, {
          statusCode: 404,
        }),
      });
    }

    const cred = fastify.repos.credentials.findDefaultForProvider(provider.id);
    let apiKey: string | null = null;
    if (cred) {
      apiKey = fastify.vault.decrypt(cred.encryptedSecret, provider.id);
    }

    const settings = fastify.repos.appSettings.get();
    const model =
      (task.modelId ? fastify.repos.models.findById(task.modelId) : null) ??
      fastify.repos.models.findByProviderAndKey(provider.id, task.modelKey);

    const result = await runModelTest(
      {
        providerId: provider.id,
        modelId: model?.id,
        modelKey: task.modelKey,
        testKind: task.testKind,
        prompt: task.prompt ?? settings.defaultTestPrompt,
        stream: task.stream,
        timeoutMs: task.timeoutMs ?? provider.timeoutMs,
      },
      {
        provider: {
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
        },
        requestLogs: fastify.repos.requestLogs,
        modelId: model?.id ?? null,
        signal,
        timeoutMs: task.timeoutMs ?? provider.timeoutMs,
      },
    );

    const stored = fastify.repos.modelTests.create({
      modelId: model?.id ?? null,
      providerId: provider.id,
      modelKey: task.modelKey,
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

    if (stored.success && model) {
      fastify.repos.models.touchLastUsed(model.id);
    }

    return stored;
  };

  fastify.post('/api/models/test-batch', async (request, reply) => {
    const parsed = parseWithZod(RunBatchModelTestBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId && !fastify.repos.providers.findById(parsed.data.providerId)) {
      return sendNotFound(reply, 'Provider', parsed.data.providerId);
    }

    const tasks = resolveBatchTasks(parsed.data);
    if (tasks.length === 0) {
      return { results: [], total: 0, succeeded: 0, failed: 0 };
    }

    const settings = fastify.repos.appSettings.get();
    const limit = parsed.data.concurrency ?? settings.concurrentTestLimit;

    const settled = await runWithConcurrencySettled(
      tasks,
      async (task, _idx, signal) => executeBatchTask(task, signal),
      { limit },
    );

    const results: ModelTestResult[] = settled.map((item, idx) => {
      if (item.status === 'fulfilled') {
        return item.value;
      }
      const task = tasks[idx]!;
      return fastify.repos.modelTests.create({
        modelId: task.modelId ?? null,
        providerId: task.providerId,
        modelKey: task.modelKey,
        testKind: task.testKind,
        success: false,
        statusCode: null,
        ttftMs: null,
        totalLatencyMs: 0,
        tokensPerSec: null,
        inputTokens: null,
        outputTokens: null,
        outputPreview: null,
        error: classifyError(item.reason),
      });
    });

    const succeeded = results.filter((r) => r.success).length;
    return {
      results,
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
    };
  });

  fastify.post('/api/models/test-batch/stream', async (request, reply) => {
    const parsed = parseWithZod(RunBatchModelTestBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId && !fastify.repos.providers.findById(parsed.data.providerId)) {
      return sendApiError(
        reply,
        404,
        buildError('NOT_FOUND', 'invalid_request', `Provider "${parsed.data.providerId}" not found`, {
          statusCode: 404,
        }),
      );
    }

    const tasks = resolveBatchTasks(parsed.data);
    const settings = fastify.repos.appSettings.get();
    const limit = parsed.data.concurrency ?? settings.concurrentTestLimit;
    const { writer, abortController } = beginSseStream(reply);

    try {
      writer.send({ type: 'start', total: tasks.length, concurrency: limit });

      const results = new Array<ModelTestResult>(tasks.length);
      await runWithConcurrencySettled(
        tasks,
        async (task, index, signal) => {
          writer.send({
            type: 'progress',
            index,
            total: tasks.length,
            modelKey: task.modelKey,
            status: 'running',
          });
          const res = await executeBatchTask(task, signal);
          results[index] = res;
          writer.send({
            type: 'progress',
            index,
            total: tasks.length,
            modelKey: task.modelKey,
            status: 'completed',
            result: res,
          });
          return res;
        },
        { limit, signal: abortController.signal },
      );

      const compact = results.filter(Boolean);
      const succeeded = compact.filter((r) => r.success).length;
      writer.send({
        type: 'complete',
        results: compact,
        total: compact.length,
        succeeded,
        failed: compact.length - succeeded,
      });
    } catch (err) {
      if (!abortController.signal.aborted) {
        writer.send({ type: 'error', error: classifyError(err) });
      }
    } finally {
      writer.close();
    }
  });

  fastify.post<{ Params: { id: string } }>(
    '/api/providers/:id/models/sync-functional',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const parsed = parseWithZod(SyncProviderFunctionalBodySchema, request.body ?? {}, reply);
      if (!parsed.ok) return;

      return syncProviderFunctionalModels(
        { repos: fastify.repos, vault: fastify.vault },
        provider,
        parsed.data,
      );
    },
  );

  fastify.post('/api/models/sync-functional', async (request, reply) => {
    const parsed = parseWithZod(SyncAllFunctionalBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    return syncAllProvidersFunctionalModels(
      { repos: fastify.repos, vault: fastify.vault },
      parsed.data,
    );
  });
};
