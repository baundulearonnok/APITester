import {
  CreateModelInputSchema,
  ModelHealthStatusSchema,
  ProtocolFamilySchema,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { computeModelSummary, enrichModelsWithHealth } from '../services/health-status.js';
import {
  pruneUnavailableModels,
  saveFunctionalModelsForProvider,
} from '../services/model-sync.js';
import { buildError, parseWithZod, sendApiError, sendNotFound } from './helpers.js';

const ListModelsQuerySchema = z.object({
  providerId: z.string().min(1).optional(),
  protocol: ProtocolFamilySchema.optional(),
  status: ModelHealthStatusSchema.optional(),
  search: z.string().optional(),
  favoritesOnly: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
});

const ToggleFavoriteBodySchema = z
  .object({
    isFavorite: z.boolean().optional(),
  })
  .optional();

const ListModelTestsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

const PruneUnavailableBodySchema = z
  .object({
    providerId: z.string().min(1).optional(),
    includeUntested: z.boolean().optional().default(false),
  })
  .optional()
  .default({});

const SaveFunctionalModelsBodySchema = z.object({
  models: z.array(CreateModelInputSchema.omit({ providerId: true })),
});

export const modelsCrudRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/models', async (request, reply) => {
    const parsed = parseWithZod(ListModelsQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const { providerId, protocol, status, search, favoritesOnly } = parsed.data;
    const settings = fastify.repos.appSettings.get();
    const providers = fastify.repos.providers.list();
    const providerMap = new Map(providers.map((p) => [p.id, p]));

    let models = fastify.repos.models.list({
      providerId,
      favoritesOnly: favoritesOnly || undefined,
    });

    if (protocol) {
      models = models.filter((m) => providerMap.get(m.providerId)?.protocol === protocol);
    }

    if (search && search.trim()) {
      const needle = search.trim().toLowerCase();
      models = models.filter(
        (m) =>
          m.modelKey.toLowerCase().includes(needle) ||
          m.displayName.toLowerCase().includes(needle) ||
          m.tags.some((t) => t.toLowerCase().includes(needle)),
      );
    }

    const recentTests = fastify.repos.modelTests.listRecent(1000);
    let enriched = enrichModelsWithHealth(models, recentTests, settings.slowThresholdMs);

    if (status) {
      enriched = enriched.filter((m) => m.healthStatus === status);
    }

    const summary = computeModelSummary(enriched);
    return {
      models: enriched,
      summary,
    };
  });

  fastify.post('/api/models', async (request, reply) => {
    const parsed = parseWithZod(CreateModelInputSchema, request.body, reply);
    if (!parsed.ok) return;

    const provider = fastify.repos.providers.findById(parsed.data.providerId);
    if (!provider) {
      return sendApiError(
        reply,
        400,
        buildError(
          'INVALID_PROVIDER_REFERENCE',
          'validation_error',
          `Provider "${parsed.data.providerId}" does not exist`,
          { statusCode: 400 },
        ),
      );
    }

    const existing = fastify.repos.models.findByProviderAndKey(
      parsed.data.providerId,
      parsed.data.modelKey,
    );
    if (existing) {
      return sendApiError(
        reply,
        409,
        buildError(
          'DUPLICATE_MODEL',
          'validation_error',
          `Model "${parsed.data.modelKey}" already exists for provider "${provider.name}"`,
          { statusCode: 409 },
        ),
      );
    }

    const model = fastify.repos.models.createManual(parsed.data);
    return reply.code(201).send({ model });
  });

  fastify.patch<{ Params: { id: string } }>(
    '/api/models/:id/favorite',
    async (request, reply) => {
      const existing = fastify.repos.models.findById(request.params.id);
      if (!existing) {
        return sendNotFound(reply, 'Model', request.params.id);
      }

      const parsed = parseWithZod(ToggleFavoriteBodySchema, request.body, reply);
      if (!parsed.ok) return;

      const nextFavorite =
        parsed.data?.isFavorite !== undefined
          ? parsed.data.isFavorite
          : !existing.isFavorite;

      const model = fastify.repos.models.setFavorite(existing.id, nextFavorite);
      if (!model) {
        return sendNotFound(reply, 'Model', request.params.id);
      }
      return { model };
    },
  );

  fastify.delete<{ Params: { id: string } }>('/api/models/:id', async (request, reply) => {
    const deleted = fastify.repos.models.delete(request.params.id);
    if (!deleted) {
      return sendNotFound(reply, 'Model', request.params.id);
    }
    return { deleted: true, id: request.params.id };
  });

  fastify.get<{ Params: { id: string } }>(
    '/api/models/:id/tests',
    async (request, reply) => {
      const model = fastify.repos.models.findById(request.params.id);
      if (!model) {
        return sendNotFound(reply, 'Model', request.params.id);
      }

      const parsed = parseWithZod(ListModelTestsQuerySchema, request.query, reply);
      if (!parsed.ok) return;

      const tests = fastify.repos.modelTests.listByModel(model.id, parsed.data.limit);
      return { tests };
    },
  );

  fastify.post('/api/models/prune-unavailable', async (request, reply) => {
    const parsed = parseWithZod(PruneUnavailableBodySchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId && !fastify.repos.providers.findById(parsed.data.providerId)) {
      return sendNotFound(reply, 'Provider', parsed.data.providerId);
    }

    const result = pruneUnavailableModels(fastify.repos, parsed.data);
    return {
      prunedCount: result.prunedCount,
      remainingCount: result.remainingCount,
    };
  });

  fastify.post<{ Params: { id: string } }>(
    '/api/providers/:id/models/save-functional',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const parsed = parseWithZod(SaveFunctionalModelsBodySchema, request.body, reply);
      if (!parsed.ok) return;

      const models = saveFunctionalModelsForProvider(
        fastify.repos,
        provider.id,
        parsed.data.models,
      );
      return { models };
    },
  );
};
