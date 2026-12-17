import { UpdateAppSettingsInputSchema } from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { parseWithZod } from './helpers.js';

export const settingsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/settings', async () => {
    return fastify.repos.appSettings.get();
  });

  fastify.patch('/api/settings', async (request, reply) => {
    const parsed = parseWithZod(UpdateAppSettingsInputSchema, request.body, reply);
    if (!parsed.ok) return;

    return fastify.repos.appSettings.update(parsed.data);
  });
};
