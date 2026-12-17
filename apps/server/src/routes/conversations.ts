import {
  CreateConversationInputSchema,
  ProtocolFamilySchema,
  type Conversation,
  type MessageRecord,
  type ProviderCapabilities,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { previewContextAdaptation } from '../services/context-adapter.js';
import { buildError, parseWithZod, sendApiError, sendNotFound } from './helpers.js';

const ListConversationsQuerySchema = z.object({
  search: z.string().optional(),
  includeArchived: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const UpdateConversationBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  providerId: z.string().min(1).nullable().optional(),
  modelKey: z.string().trim().min(1).nullable().optional(),
  configurationId: z.string().min(1).nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});

const ExportQuerySchema = z.object({
  format: z.enum(['json', 'markdown']).optional().default('json'),
});

const AdaptPreviewBodySchema = z
  .object({
    sourceProtocol: ProtocolFamilySchema.optional(),
    targetProtocol: ProtocolFamilySchema.optional(),
    protocol: ProtocolFamilySchema.optional(),
    targetProviderId: z.string().min(1).optional(),
    providerId: z.string().min(1).optional(),
    targetModelKey: z.string().trim().min(1).optional(),
    modelKey: z.string().trim().min(1).optional(),
    systemPrompt: z.string().nullable().optional(),
  })
  .refine(
    (data) =>
      Boolean(
        data.targetProtocol ??
          data.protocol ??
          data.targetProviderId ??
          data.providerId,
      ),
    {
      message: 'Either targetProtocol/protocol or targetProviderId/providerId is required',
    },
  );

function sanitizeFilename(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'conversation';
}

function formatConversationMarkdown(
  conversation: Conversation,
  messages: readonly MessageRecord[],
): string {
  const lines: string[] = [
    `# ${conversation.title}`,
    '',
    `- **ID:** ${conversation.id}`,
    `- **Model:** ${conversation.modelKey ?? 'Unspecified'}`,
    `- **Created:** ${conversation.createdAt}`,
    `- **Updated:** ${conversation.updatedAt}`,
  ];

  if (conversation.systemPrompt) {
    lines.push('', '## System Prompt', '', conversation.systemPrompt);
  }

  lines.push('', '## Messages', '');

  for (const msg of messages) {
    const roleTitle = msg.role.charAt(0).toUpperCase() + msg.role.slice(1);
    const metaParts: string[] = [msg.createdAt];
    if (msg.modelKey) metaParts.push(msg.modelKey);
    if (msg.timing?.totalLatencyMs != null) {
      metaParts.push(`${Math.round(msg.timing.totalLatencyMs)}ms`);
    }
    if (msg.usage?.outputTokens != null) {
      metaParts.push(`${msg.usage.outputTokens} out tokens`);
    }

    lines.push(`### ${roleTitle}`, `*${metaParts.join(' · ')}*`, '');

    if (msg.reasoningContent) {
      lines.push('<details>', '<summary>Reasoning</summary>', '', msg.reasoningContent, '', '</details>', '');
    }

    if (msg.content) {
      lines.push(msg.content, '');
    }

    if (msg.toolCalls.length > 0) {
      lines.push('**Tool Calls:**', '');
      for (const tc of msg.toolCalls) {
        lines.push(`- \`${tc.name}\` (${tc.id}): \`${tc.argumentsJson}\``);
      }
      lines.push('');
    }

    if (msg.error) {
      lines.push(`> **Error (${msg.error.category}):** ${msg.error.message}`, '');
    }
  }

  return lines.join('\n');
}

export const conversationsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/conversations', async (request, reply) => {
    const parsed = parseWithZod(ListConversationsQuerySchema, request.query, reply);
    if (!parsed.ok) return;

    const { search, includeArchived, limit } = parsed.data;
    let conversations = fastify.repos.conversations.list({
      includeArchived,
      limit: limit ?? 200,
    });

    if (search && search.trim()) {
      const needle = search.trim().toLowerCase();
      conversations = conversations.filter((conv) => {
        if (
          conv.title.toLowerCase().includes(needle) ||
          (conv.modelKey?.toLowerCase().includes(needle) ?? false) ||
          (conv.systemPrompt?.toLowerCase().includes(needle) ?? false)
        ) {
          return true;
        }
        const messages = fastify.repos.messages.listByConversation(conv.id);
        return messages.some((m) => m.content.toLowerCase().includes(needle));
      });
    }

    return { conversations };
  });

  fastify.post('/api/conversations', async (request, reply) => {
    const parsed = parseWithZod(CreateConversationInputSchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId && !fastify.repos.providers.findById(parsed.data.providerId)) {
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

    if (
      parsed.data.configurationId &&
      !fastify.repos.configurations.findById(parsed.data.configurationId)
    ) {
      return sendApiError(
        reply,
        400,
        buildError(
          'INVALID_CONFIGURATION_REFERENCE',
          'validation_error',
          `Configuration "${parsed.data.configurationId}" does not exist`,
          { statusCode: 400 },
        ),
      );
    }

    const conversation = fastify.repos.conversations.create(parsed.data);
    return reply.code(201).send({ conversation });
  });

  fastify.get<{ Params: { id: string } }>('/api/conversations/:id', async (request, reply) => {
    const conversation = fastify.repos.conversations.findById(request.params.id);
    if (!conversation) {
      return sendNotFound(reply, 'Conversation', request.params.id);
    }
    const messages = fastify.repos.messages.listByConversation(conversation.id);
    return { conversation, messages };
  });

  fastify.patch<{ Params: { id: string } }>('/api/conversations/:id', async (request, reply) => {
    const parsed = parseWithZod(UpdateConversationBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const conversation = fastify.repos.conversations.update(request.params.id, parsed.data);
    if (!conversation) {
      return sendNotFound(reply, 'Conversation', request.params.id);
    }
    return { conversation };
  });

  fastify.delete<{ Params: { id: string } }>('/api/conversations/:id', async (request, reply) => {
    const deleted = fastify.repos.conversations.delete(request.params.id);
    if (!deleted) {
      return sendNotFound(reply, 'Conversation', request.params.id);
    }
    return { deleted: true, id: request.params.id };
  });

  fastify.get<{ Params: { id: string } }>(
    '/api/conversations/:id/export',
    async (request, reply) => {
      const parsed = parseWithZod(ExportQuerySchema, request.query, reply);
      if (!parsed.ok) return;

      const conversation = fastify.repos.conversations.findById(request.params.id);
      if (!conversation) {
        return sendNotFound(reply, 'Conversation', request.params.id);
      }

      const messages = fastify.repos.messages.listByConversation(conversation.id);
      const baseFilename = sanitizeFilename(conversation.title);

      if (parsed.data.format === 'markdown') {
        const markdown = formatConversationMarkdown(conversation, messages);
        return reply
          .header('Content-Type', 'text/markdown; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${baseFilename}.md"`)
          .send(markdown);
      }

      return reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${baseFilename}.json"`)
        .send({
          exportedAt: new Date().toISOString(),
          conversation,
          messages,
        });
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/api/conversations/:id/adapt-preview',
    async (request, reply) => {
      const conversation = fastify.repos.conversations.findById(request.params.id);
      if (!conversation) {
        return sendNotFound(reply, 'Conversation', request.params.id);
      }

      const parsed = parseWithZod(AdaptPreviewBodySchema, request.body, reply);
      if (!parsed.ok) return;

      const targetProviderId = parsed.data.targetProviderId ?? parsed.data.providerId;
      const targetModelKey = parsed.data.targetModelKey ?? parsed.data.modelKey;

      const sourceProvider = conversation.providerId
        ? fastify.repos.providers.findById(conversation.providerId)
        : null;
      const sourceProtocol =
        parsed.data.sourceProtocol ?? sourceProvider?.protocol ?? 'openai_compatible';

      const targetProvider = targetProviderId
        ? fastify.repos.providers.findById(targetProviderId)
        : null;
      if (targetProviderId && !targetProvider) {
        return sendNotFound(reply, 'Provider', targetProviderId);
      }

      const targetProtocol =
        parsed.data.targetProtocol ??
        parsed.data.protocol ??
        targetProvider?.protocol ??
        'openai_compatible';

      let targetCapabilities: Partial<
        Pick<ProviderCapabilities, 'supportsTools' | 'supportsVision' | 'supportsSystemPrompt'>
      > = {};

      if (targetProvider?.capabilities) {
        targetCapabilities = {
          supportsTools: targetProvider.capabilities.supportsTools,
          supportsVision: targetProvider.capabilities.supportsVision,
          supportsSystemPrompt: targetProvider.capabilities.supportsSystemPrompt,
        };
      }

      if (targetProvider && targetModelKey) {
        const model = fastify.repos.models.findByProviderAndKey(targetProvider.id, targetModelKey);
        if (model?.capabilities) {
          if (model.capabilities.tools !== undefined) {
            targetCapabilities.supportsTools = model.capabilities.tools;
          }
          if (model.capabilities.vision !== undefined) {
            targetCapabilities.supportsVision = model.capabilities.vision;
          }
        }
      }

      const messages = fastify.repos.messages.listByConversation(conversation.id);
      const preview = previewContextAdaptation({
        messages,
        sourceProtocol,
        targetProtocol,
        systemPrompt:
          parsed.data.systemPrompt !== undefined
            ? parsed.data.systemPrompt
            : conversation.systemPrompt,
        targetCapabilities,
      });

      return preview;
    },
  );

  fastify.post<{ Params: { id: string; msgId: string } }>(
    '/api/conversations/:id/messages/:msgId/truncate',
    async (request, reply) => {
      const conversation = fastify.repos.conversations.findById(request.params.id);
      if (!conversation) {
        return sendNotFound(reply, 'Conversation', request.params.id);
      }

      const messages = fastify.repos.messages.listByConversation(conversation.id);
      const targetIndex = messages.findIndex((m) => m.id === request.params.msgId);
      if (targetIndex === -1) {
        return sendNotFound(reply, 'Message', request.params.msgId);
      }

      const toDelete = messages.slice(targetIndex);
      const deletedIds: string[] = [];
      for (const msg of toDelete) {
        if (fastify.repos.messages.delete(msg.id)) {
          deletedIds.push(msg.id);
        }
      }

      const updatedConversation = fastify.repos.conversations.findById(conversation.id)!;
      const remainingMessages = fastify.repos.messages.listByConversation(conversation.id);

      return {
        deletedIds,
        deletedCount: deletedIds.length,
        remainingCount: remainingMessages.length,
        conversation: updatedConversation,
        messages: remainingMessages,
      };
    },
  );

  fastify.delete<{ Params: { id: string; msgId: string } }>(
    '/api/conversations/:id/messages/:msgId',
    async (request, reply) => {
      const conversation = fastify.repos.conversations.findById(request.params.id);
      if (!conversation) {
        return sendNotFound(reply, 'Conversation', request.params.id);
      }

      const message = fastify.repos.messages.findById(request.params.msgId);
      if (!message || message.conversationId !== conversation.id) {
        return sendNotFound(reply, 'Message', request.params.msgId);
      }

      fastify.repos.messages.delete(message.id);
      return {
        deleted: true,
        id: message.id,
        conversationId: conversation.id,
      };
    },
  );
};
