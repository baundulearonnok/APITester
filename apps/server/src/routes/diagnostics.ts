import { RequestTypeSchema } from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { computeDiagnosticsSummary } from '../services/diagnostics.js';
import { parseWithZod, sendNotFound } from './helpers.js';

const DiagnosticsSummaryQuerySchema = z.object({
  providerId: z.string().min(1).optional(),
  seriesLimit: z.coerce.number().int().min(1).max(500).optional(),
});

const DiagnosticsLogsQuerySchema = z.object({
  providerId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  requestType: RequestTypeSchema.optional(),
  success: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

const DeleteDiagnosticsLogsQuerySchema = z.object({
  olderThan: z.string().optional(),
  before: z.string().optional(),
});

export const diagnosticsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/diagnostics/summary', async (request, reply) => {
    const parsed = parseWithZod(DiagnosticsSummaryQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    return computeDiagnosticsSummary(
      {
        requestLogs: fastify.repos.requestLogs,
        providers: fastify.repos.providers,
        appSettings: fastify.repos.appSettings,
      },
      parsed.data,
    );
  });

  fastify.get('/api/diagnostics/logs', async (request, reply) => {
    const parsed = parseWithZod(DiagnosticsLogsQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const logs = fastify.repos.requestLogs.list(parsed.data);
    return {
      logs,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    };
  });

  fastify.get<{ Params: { id: string } }>(
    '/api/diagnostics/logs/:id',
    async (request, reply) => {
      const log = fastify.repos.requestLogs.findById(request.params.id);
      if (!log) {
        return sendNotFound(reply, 'Request log', request.params.id);
      }
      return { log };
    },
  );

  fastify.delete('/api/diagnostics/logs', async (request, reply) => {
    const parsed = parseWithZod(DeleteDiagnosticsLogsQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const cutoff = parsed.data.olderThan ?? parsed.data.before ?? '9999-12-31T23:59:59.999Z';
    const deletedCount = fastify.repos.requestLogs.clearOlderThan(cutoff);
    return { deletedCount };
  });
};
