import {
  ProtocolDetectionModeSchema,
  type ModelDiscoveryResult,
  type ProviderDiagnosticResult,
} from '@apitester/shared';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  detectProtocol,
  discoverModels,
  getAdapterForProtocol,
  isDeadModelError,
  runModelTest,
} from '../adapters/index.js';
import { buildLatestTestIndex } from '../services/health-status.js';
import { resolveAdapterProvider } from './adapter-helpers.js';
import { parseWithZod } from './helpers.js';

const DetectProviderBodySchema = z
  .object({
    detectionMode: ProtocolDetectionModeSchema.optional().default('auto'),
    probeCapabilities: z.boolean().optional().default(true),
    probeAllEndpoints: z.boolean().optional().default(false),
    probeModelKey: z.string().trim().min(1).optional(),
  })
  .optional()
  .default({});

const TestProviderBodySchema = z
  .object({
    testPrompt: z.string().trim().min(1).max(2000).optional(),
    modelKey: z.string().trim().min(1).optional(),
  })
  .optional()
  .default({});

export async function runProviderModelDiscovery(
  fastify: FastifyInstance,
  providerId: string,
  reply: Parameters<typeof resolveAdapterProvider>[2],
): Promise<ModelDiscoveryResult | null> {
  const resolved = resolveAdapterProvider(fastify, providerId, reply);
  if (!resolved) return null;

  const discovery = await discoverModels({
    provider: resolved.adapterProvider,
    requestLogs: fastify.repos.requestLogs,
    timeoutMs: resolved.provider.timeoutMs,
  });

  if (!discovery.error && discovery.models.length > 0) {
    // Skip models already known to be dead for this provider so discovery
    // never re-introduces inaccessible models into the inventory.
    const recentTests = fastify.repos.modelTests.listRecent(2000);
    const latestIndex = buildLatestTestIndex(recentTests);
    const candidates = discovery.models.filter((m) => {
      const latest = latestIndex.byProviderAndKey.get(`${resolved.provider.id}:${m.modelKey}`);
      if (latest && !latest.success && isDeadModelError(latest.error)) return false;
      return true;
    });

    if (candidates.length === 0) {
      return { ...discovery, models: [] };
    }

    const persisted = fastify.repos.models.upsertDiscovered(
      resolved.provider.id,
      candidates.map((m) => ({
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
    );
    return {
      ...discovery,
      models: persisted,
    };
  }

  return discovery;
}

export const providerActionsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post<{ Params: { id: string } }>('/api/providers/:id/detect', async (request, reply) => {
    const resolved = resolveAdapterProvider(fastify, request.params.id, reply);
    if (!resolved) return;

    const parsed = parseWithZod(DetectProviderBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    const { provider, apiKey } = resolved;
    const detection = await detectProtocol({
      baseUrl: provider.baseUrl,
      apiKey: apiKey ?? undefined,
      authScheme: provider.authScheme,
      authHeaderName: provider.authHeaderName,
      detectionMode: parsed.data.detectionMode,
      allowPrivateNetwork: provider.allowPrivateNetwork,
      tlsVerify: provider.tlsVerify,
      apiVersion: provider.apiVersion,
      organizationId: provider.organizationId,
      timeoutMs: provider.timeoutMs,
      customHeaders: provider.customHeaders,
      probeCapabilities: parsed.data.probeCapabilities,
      probeAllEndpoints: parsed.data.probeAllEndpoints,
      probeModelKey: parsed.data.probeModelKey,
      requestLogs: fastify.repos.requestLogs,
    });

    const anyChatSupported =
      detection.endpoints.chatCompletions === 'supported' ||
      detection.endpoints.responses === 'supported' ||
      detection.endpoints.anthropicMessages === 'supported';

    fastify.repos.providers.upsertCapabilities(provider.id, {
      ...(detection.endpoints.models !== 'unknown'
        ? { supportsModelsEndpoint: detection.endpoints.models === 'supported' }
        : {}),
      ...(anyChatSupported ? { supportsChat: true } : {}),
    });

    return detection;
  });

  fastify.post<{ Params: { id: string } }>('/api/providers/:id/test', async (request, reply) => {
    const resolved = resolveAdapterProvider(fastify, request.params.id, reply);
    if (!resolved) return;

    const parsed = parseWithZod(TestProviderBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    const { provider, adapterProvider } = resolved;
    const ctx = {
      provider: adapterProvider,
      requestLogs: fastify.repos.requestLogs,
      timeoutMs: provider.timeoutMs,
    };

    if (parsed.data.modelKey) {
      const settings = fastify.repos.appSettings.get();
      const model = fastify.repos.models.findByProviderAndKey(provider.id, parsed.data.modelKey);
      const testResult = await runModelTest(
        {
          providerId: provider.id,
          modelId: model?.id,
          modelKey: parsed.data.modelKey,
          testKind: 'chat_completion',
          prompt: parsed.data.testPrompt ?? settings.defaultTestPrompt,
          timeoutMs: provider.timeoutMs,
        },
        { ...ctx, modelId: model?.id ?? null },
      );

      const diagnostic: ProviderDiagnosticResult = {
        providerId: provider.id,
        status: !testResult.success
          ? 'error'
          : (testResult.totalLatencyMs ?? 0) > settings.slowThresholdMs
            ? 'degraded'
            : 'ok',
        reachable:
          testResult.error?.category !== 'network' &&
          testResult.error?.category !== 'timeout' &&
          testResult.error?.category !== 'ssrf_blocked',
        authValid: testResult.success ? true : testResult.error?.category === 'auth' ? false : null,
        latencyMs: testResult.totalLatencyMs ?? 0,
        httpStatus: testResult.statusCode ?? null,
        endpointTested: adapterProvider.baseUrl,
        error: testResult.error ?? null,
        checkedAt: testResult.createdAt,
      };
      return diagnostic;
    }

    const adapter = getAdapterForProtocol(provider.protocol);
    return adapter.healthCheck(ctx);
  });

  fastify.post<{ Params: { id: string } }>(
    '/api/providers/:id/models/discover',
    async (request, reply) => {
      const discovery = await runProviderModelDiscovery(fastify, request.params.id, reply);
      if (!discovery) return;
      return discovery;
    },
  );
};
