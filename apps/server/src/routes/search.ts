import type { GlobalSearchResponse } from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseWithZod } from './helpers.js';

const SearchQuerySchema = z.object({
  q: z.string().optional().default(''),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const searchRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/search', async (request, reply) => {
    const parsed = parseWithZod(SearchQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const rawQuery = parsed.data.q.trim();
    const limit = parsed.data.limit;
    if (!rawQuery) {
      const empty: GlobalSearchResponse = {
        query: '',
        models: [],
        providers: [],
        conversations: [],
        prompts: [],
        configurations: [],
      };
      return empty;
    }

    const needle = rawQuery.toLowerCase();

    const models = fastify.repos.models
      .list()
      .filter(
        (m) =>
          m.modelKey.toLowerCase().includes(needle) ||
          m.displayName.toLowerCase().includes(needle) ||
          m.tags.some((t) => t.toLowerCase().includes(needle)),
      )
      .slice(0, limit);

    const providers = fastify.repos.providers
      .list()
      .filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.slug.toLowerCase().includes(needle) ||
          p.baseUrl.toLowerCase().includes(needle) ||
          p.protocol.toLowerCase().includes(needle),
      )
      .slice(0, limit);

    const conversations = fastify.repos.conversations
      .list({ includeArchived: true, limit: 200 })
      .filter(
        (c) =>
          c.title.toLowerCase().includes(needle) ||
          (c.modelKey?.toLowerCase().includes(needle) ?? false) ||
          (c.systemPrompt?.toLowerCase().includes(needle) ?? false),
      )
      .slice(0, limit);

    const prompts = fastify.repos.promptLibrary
      .list()
      .filter(
        (pt) =>
          pt.title.toLowerCase().includes(needle) ||
          pt.category.toLowerCase().includes(needle) ||
          (pt.description?.toLowerCase().includes(needle) ?? false) ||
          pt.userPrompt.toLowerCase().includes(needle) ||
          pt.tags.some((t) => t.toLowerCase().includes(needle)),
      )
      .slice(0, limit);

    const configurations = fastify.repos.configurations
      .list()
      .filter(
        (cfg) =>
          cfg.name.toLowerCase().includes(needle) ||
          (cfg.description?.toLowerCase().includes(needle) ?? false) ||
          (cfg.modelKey?.toLowerCase().includes(needle) ?? false) ||
          (cfg.systemPrompt?.toLowerCase().includes(needle) ?? false),
      )
      .slice(0, limit);

    const result: GlobalSearchResponse = {
      query: rawQuery,
      models,
      providers,
      conversations,
      prompts,
      configurations,
    };

    return result;
  });
};
