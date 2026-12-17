import {
  CreatePromptTemplateInputSchema,
  UpdatePromptTemplateInputSchema,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseWithZod, sendNotFound } from './helpers.js';

const ListPromptsQuerySchema = z.object({
  category: z.string().trim().min(1).optional(),
  favoritesOnly: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  search: z.string().optional(),
});

export const promptsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/prompts', async (request, reply) => {
    const parsed = parseWithZod(ListPromptsQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const { category, favoritesOnly, search } = parsed.data;
    let prompts = fastify.repos.promptLibrary.list({
      category,
      favoritesOnly,
    });

    if (search && search.trim()) {
      const needle = search.trim().toLowerCase();
      prompts = prompts.filter(
        (prompt) =>
          prompt.title.toLowerCase().includes(needle) ||
          prompt.category.toLowerCase().includes(needle) ||
          (prompt.description?.toLowerCase().includes(needle) ?? false) ||
          prompt.userPrompt.toLowerCase().includes(needle) ||
          (prompt.systemPrompt?.toLowerCase().includes(needle) ?? false) ||
          prompt.tags.some((t) => t.toLowerCase().includes(needle)),
      );
    }

    return { prompts };
  });

  fastify.post('/api/prompts', async (request, reply) => {
    const parsed = parseWithZod(CreatePromptTemplateInputSchema, request.body, reply);
    if (!parsed.ok) return;

    const prompt = fastify.repos.promptLibrary.create(parsed.data);
    return reply.code(201).send({ prompt });
  });

  fastify.patch<{ Params: { id: string } }>('/api/prompts/:id', async (request, reply) => {
    const parsed = parseWithZod(UpdatePromptTemplateInputSchema, request.body, reply);
    if (!parsed.ok) return;

    const prompt = fastify.repos.promptLibrary.update(request.params.id, parsed.data);
    if (!prompt) {
      return sendNotFound(reply, 'Prompt template', request.params.id);
    }
    return { prompt };
  });

  fastify.delete<{ Params: { id: string } }>('/api/prompts/:id', async (request, reply) => {
    const deleted = fastify.repos.promptLibrary.delete(request.params.id);
    if (!deleted) {
      return sendNotFound(reply, 'Prompt template', request.params.id);
    }
    return { deleted: true, id: request.params.id };
  });
};
