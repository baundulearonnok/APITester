import {
  NormalizedChatRequestSchema,
  type ChatMessageInput,
  type MessageRecord,
  type NormalizedChatResponse,
  type NormalizedError,
  type NormalizedStreamEvent,
  type Provider,
  type TimingMetrics,
  type ToolCall,
  type UsageMetrics,
} from '@apitester/shared';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  classifyError,
  isDeadModelError,
  streamChat,
  type AdapterProviderConfig,
} from '../adapters/index.js';
import { adaptMessagesForProtocol } from '../services/context-adapter.js';
import { enrichModelsWithHealth } from '../services/health-status.js';
import {
  beginSseStream,
  buildAdapterProviderConfig,
  resolveAdapterProvider,
} from './adapter-helpers.js';
import { parseWithZod, sendNotFound } from './helpers.js';

/** Maximum number of alternate models to try automatically after a dead model. */
const MAX_FALLBACK_ATTEMPTS = 6;

interface StreamTarget {
  provider: Provider;
  adapterProvider: AdapterProviderConfig;
  apiKey: string | null;
  modelKey: string;
}

function messageInputToPlainText(msg: ChatMessageInput): string {
  if (typeof msg.content === 'string') {
    return msg.content;
  }
  return msg.content
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'tool_result') return part.content;
      if (part.type === 'image_url') return `[Image: ${part.url}]`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function deriveConversationTitle(messages: readonly ChatMessageInput[]): string {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return 'New Session';
  const text = messageInputToPlainText(firstUser).trim().replace(/\s+/g, ' ');
  if (!text) return 'New Session';
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * Builds an ordered list of working alternate models to try when the selected
 * model turns out to be dead/inaccessible. Only models with no failed latest
 * test are considered, preferring available models, then the same provider,
 * favorites, and recently used ones.
 */
function buildFallbackTargets(fastify: FastifyInstance, initial: StreamTarget): StreamTarget[] {
  const settings = fastify.repos.appSettings.get();
  const providers = fastify.repos.providers.list().filter((p) => p.enabled);
  const providerMap = new Map(providers.map((p) => [p.id, p]));

  const enabledModels = fastify.repos.models
    .list({ enabledOnly: true })
    .filter((m) => providerMap.has(m.providerId));
  if (enabledModels.length === 0) return [];

  const recentTests = fastify.repos.modelTests.listRecent(2000);
  const enriched = enrichModelsWithHealth(enabledModels, recentTests, settings.slowThresholdMs);

  const candidates = enriched.filter((m) => {
    if (m.providerId === initial.provider.id && m.modelKey === initial.modelKey) return false;
    if (m.latestTest && !m.latestTest.success) return false;
    return (
      m.healthStatus === 'available' ||
      m.healthStatus === 'slow' ||
      m.healthStatus === 'unknown'
    );
  });

  const healthRank = (status: string): number =>
    status === 'available' ? 0 : status === 'slow' ? 1 : 2;

  candidates.sort((a, b) => {
    const byHealth = healthRank(a.healthStatus) - healthRank(b.healthStatus);
    if (byHealth !== 0) return byHealth;
    const sameA = a.providerId === initial.provider.id ? 0 : 1;
    const sameB = b.providerId === initial.provider.id ? 0 : 1;
    if (sameA !== sameB) return sameA - sameB;
    if (Boolean(a.isFavorite) !== Boolean(b.isFavorite)) return a.isFavorite ? -1 : 1;
    return (b.lastUsedAt ?? b.updatedAt).localeCompare(a.lastUsedAt ?? a.updatedAt);
  });

  const targets: StreamTarget[] = [];
  for (const model of candidates) {
    if (targets.length >= MAX_FALLBACK_ATTEMPTS) break;
    const provider = providerMap.get(model.providerId);
    if (!provider) continue;
    const cred = fastify.repos.credentials.findDefaultForProvider(provider.id);
    let apiKey: string | null = null;
    if (cred) {
      try {
        apiKey = fastify.vault.decrypt(cred.encryptedSecret, provider.id);
      } catch {
        continue;
      }
    }
    targets.push({
      provider,
      adapterProvider: buildAdapterProviderConfig(provider, apiKey),
      apiKey,
      modelKey: model.modelKey,
    });
  }
  return targets;
}

/**
 * Records a failed test result for a dead model and removes it from the saved
 * inventory so it no longer appears in the workspace.
 */
function recordDeadModelFailure(
  fastify: FastifyInstance,
  target: StreamTarget,
  error: NormalizedError,
  timing: TimingMetrics | undefined,
): { pruned: boolean } {
  if (!isDeadModelError(error)) return { pruned: false };

  const modelRecord = fastify.repos.models.findByProviderAndKey(
    target.provider.id,
    target.modelKey,
  );

  fastify.repos.modelTests.create({
    modelId: modelRecord?.id ?? null,
    providerId: target.provider.id,
    modelKey: target.modelKey,
    testKind: 'chat_completion',
    success: false,
    statusCode: error.statusCode ?? null,
    ttftMs: timing?.ttftMs ?? null,
    totalLatencyMs: timing?.totalLatencyMs ?? 0,
    tokensPerSec: timing?.tokensPerSec ?? null,
    inputTokens: null,
    outputTokens: null,
    outputPreview: null,
    error,
  });

  const pruned = modelRecord ? fastify.repos.models.delete(modelRecord.id) : false;
  return { pruned };
}

export const chatRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/api/chat/stream', async (request, reply) => {
    const parsed = parseWithZod(NormalizedChatRequestSchema, request.body, reply);
    if (!parsed.ok) return;

    const req = parsed.data;
    const resolved = resolveAdapterProvider(fastify, req.providerId, reply, {
      credentialId: req.credentialId,
    });
    if (!resolved) return;

    const { provider, adapterProvider, apiKey } = resolved;
    const initialTarget: StreamTarget = {
      provider,
      adapterProvider,
      apiKey,
      modelKey: req.modelKey,
    };
    const targets: StreamTarget[] = [initialTarget, ...buildFallbackTargets(fastify, initialTarget)];

    let conversationId: string | null = req.conversationId ?? null;
    let existingConv = conversationId
      ? fastify.repos.conversations.findById(conversationId)
      : null;

    if (conversationId && !existingConv) {
      return sendNotFound(reply, 'Conversation', conversationId);
    }

    const saveToHistory = req.saveToHistory !== false;
    let assistantMessage: MessageRecord | null = null;

    if (saveToHistory) {
      if (!existingConv) {
        existingConv = fastify.repos.conversations.create({
          title: deriveConversationTitle(req.messages),
          providerId: provider.id,
          modelKey: req.modelKey,
          configurationId: req.configurationId ?? null,
          systemPrompt: req.systemPrompt ?? null,
        });
        conversationId = existingConv.id;
      } else {
        fastify.repos.conversations.update(existingConv.id, {
          providerId: provider.id,
          modelKey: req.modelKey,
          ...(req.systemPrompt !== undefined ? { systemPrompt: req.systemPrompt } : {}),
        });
      }

      const existingMessages = fastify.repos.messages.listByConversation(existingConv.id);
      if (existingMessages.length === 0) {
        for (const msg of req.messages) {
          if (msg.role === 'system') continue;
          fastify.repos.messages.append({
            conversationId: existingConv.id,
            role: msg.role,
            content: messageInputToPlainText(msg),
            toolCalls: msg.toolCalls,
            providerId: msg.role === 'assistant' ? provider.id : null,
            modelKey: msg.role === 'assistant' ? req.modelKey : null,
            status: 'completed',
          });
        }
      } else {
        const lastIncoming = req.messages[req.messages.length - 1];
        const lastPersisted = existingMessages[existingMessages.length - 1];
        if (lastIncoming && lastIncoming.role === 'user') {
          const incomingText = messageInputToPlainText(lastIncoming);
          const alreadyPersisted =
            lastPersisted?.role === 'user' && lastPersisted.content === incomingText;
          if (!alreadyPersisted) {
            fastify.repos.messages.append({
              conversationId: existingConv.id,
              role: 'user',
              content: incomingText,
              status: 'completed',
            });
          }
        }
      }

      assistantMessage = fastify.repos.messages.append({
        conversationId: existingConv.id,
        role: 'assistant',
        content: '',
        providerId: provider.id,
        modelKey: req.modelKey,
        status: 'streaming',
      });
    }

    const previousProvider =
      existingConv?.providerId && existingConv.providerId !== provider.id
        ? fastify.repos.providers.findById(existingConv.providerId)
        : null;
    const sourceProtocol = previousProvider?.protocol ?? provider.protocol;

    const { writer, abortController } = beginSseStream(reply);

    let finalProviderId = provider.id;
    let finalModelKey = req.modelKey;
    let finalTiming: TimingMetrics | undefined;

    try {
      for (let attemptIndex = 0; attemptIndex < targets.length; attemptIndex++) {
        const target = targets[attemptIndex]!;
        if (abortController.signal.aborted) break;

        const targetModelRecord = fastify.repos.models.findByProviderAndKey(
          target.provider.id,
          target.modelKey,
        );
        const secretsToRedact = target.apiKey ? [target.apiKey] : [];

        const adapted = adaptMessagesForProtocol({
          messages: req.messages,
          sourceProtocol,
          targetProtocol: target.provider.protocol,
          systemPrompt: req.systemPrompt ?? existingConv?.systemPrompt ?? null,
          targetCapabilities: target.provider.capabilities
            ? {
                supportsTools: target.provider.capabilities.supportsTools,
                supportsVision: target.provider.capabilities.supportsVision,
                supportsSystemPrompt: target.provider.capabilities.supportsSystemPrompt,
              }
            : undefined,
        });

        const adaptedRequest = {
          ...req,
          providerId: target.provider.id,
          modelKey: target.modelKey,
          conversationId: conversationId ?? undefined,
          messages: adapted.messages.length > 0 ? adapted.messages : req.messages,
          systemPrompt: adapted.systemPrompt ?? undefined,
        };

        let attemptContent = '';
        let attemptReasoning = '';
        const attemptToolCalls = new Map<number, ToolCall>();
        let attemptUsage: UsageMetrics | undefined;
        let attemptTiming: TimingMetrics | undefined;
        let attemptResponse: NormalizedChatResponse | undefined;
        let attemptError: NormalizedError | undefined;
        let emittedOutput = false;

        try {
          for await (const event of streamChat(adaptedRequest, {
            provider: target.adapterProvider,
            requestLogs: fastify.repos.requestLogs,
            signal: abortController.signal,
            timeoutMs: target.provider.timeoutMs,
            conversationId,
            modelId: targetModelRecord?.id ?? null,
          })) {
            if (event.type === 'start') {
              const enrichedStart: NormalizedStreamEvent = {
                ...event,
                conversationId,
                messageId: assistantMessage?.id ?? null,
              };
              writer.send(enrichedStart);
              continue;
            }

            if (event.type === 'delta') {
              attemptContent += event.text;
              emittedOutput = true;
            } else if (event.type === 'reasoning_delta') {
              attemptReasoning += event.text;
              emittedOutput = true;
            } else if (event.type === 'tool_call_delta') {
              emittedOutput = true;
              const existing = attemptToolCalls.get(event.index) ?? {
                id: event.id ?? `call_${event.index}`,
                name: event.name ?? '',
                argumentsJson: '',
              };
              if (event.id) existing.id = event.id;
              if (event.name) existing.name = event.name;
              existing.argumentsJson += event.argumentsDelta;
              attemptToolCalls.set(event.index, existing);
            } else if (event.type === 'usage') {
              attemptUsage = event.usage;
            } else if (event.type === 'done') {
              attemptTiming = event.timing;
              if (event.usage) attemptUsage = event.usage;
              attemptResponse = event.response;
              const enrichedDone: NormalizedStreamEvent = {
                ...event,
                response: event.response
                  ? {
                      ...event.response,
                      conversationId,
                      messageId: assistantMessage?.id ?? null,
                    }
                  : undefined,
              };
              writer.send(enrichedDone);
              continue;
            } else if (event.type === 'error') {
              attemptError = event.error;
              attemptTiming = event.timing;
              continue;
            }

            writer.send(event);
          }
        } catch (err) {
          attemptError = classifyError(err, {
            protocol: target.provider.protocol,
            aborted: abortController.signal.aborted,
            secretsToRedact,
          });
        }

        // Client cancelled mid-request: persist partial output and stop.
        if (abortController.signal.aborted) {
          finalProviderId = target.provider.id;
          finalModelKey = target.modelKey;
          finalTiming = attemptTiming;
          if (assistantMessage) {
            fastify.repos.messages.update(assistantMessage.id, {
              content: attemptResponse?.content ?? attemptContent,
              reasoningContent:
                attemptResponse?.reasoningContent ?? (attemptReasoning || null),
              toolCalls:
                attemptResponse?.toolCalls && attemptResponse.toolCalls.length > 0
                  ? attemptResponse.toolCalls
                  : Array.from(attemptToolCalls.values()),
              status: 'aborted',
              usage: attemptUsage ?? null,
              timing: attemptTiming ?? null,
              providerId: target.provider.id,
              modelKey: target.modelKey,
            });
          }
          break;
        }

        // Success: persist the assistant turn and attribute it to the model
        // that actually answered (which may be a fallback target).
        if (!attemptError) {
          finalProviderId = target.provider.id;
          finalModelKey = target.modelKey;
          finalTiming = attemptTiming;
          if (targetModelRecord) {
            fastify.repos.models.touchLastUsed(targetModelRecord.id);
          }
          if (assistantMessage) {
            fastify.repos.messages.update(assistantMessage.id, {
              content: attemptResponse?.content ?? attemptContent,
              reasoningContent:
                attemptResponse?.reasoningContent ?? (attemptReasoning || null),
              toolCalls:
                attemptResponse?.toolCalls && attemptResponse.toolCalls.length > 0
                  ? attemptResponse.toolCalls
                  : Array.from(attemptToolCalls.values()),
              status: 'completed',
              usage: attemptResponse?.usage ?? attemptUsage ?? null,
              timing: attemptResponse?.timing ?? attemptTiming ?? null,
              providerId: target.provider.id,
              modelKey: target.modelKey,
            });
          }
          break;
        }

        // Failure: record/prune dead models, then silently move on to the next
        // working model when no output has been streamed yet.
        const err = attemptError;
        const { pruned } = recordDeadModelFailure(fastify, target, err, attemptTiming);
        const dead = isDeadModelError(err);
        const hasOutput =
          emittedOutput ||
          attemptContent.length > 0 ||
          attemptReasoning.length > 0 ||
          attemptToolCalls.size > 0;
        const nextTarget = targets[attemptIndex + 1];

        if (dead && !hasOutput && nextTarget) {
          writer.send({
            type: 'fallback',
            fromProviderId: target.provider.id,
            fromModelKey: target.modelKey,
            toProviderId: nextTarget.provider.id,
            toModelKey: nextTarget.modelKey,
            reason: err,
            attempt: attemptIndex + 1,
            pruned,
          });
          continue;
        }

        finalProviderId = target.provider.id;
        finalModelKey = target.modelKey;
        finalTiming = attemptTiming;
        if (assistantMessage) {
          fastify.repos.messages.update(assistantMessage.id, {
            content: attemptContent,
            reasoningContent: attemptReasoning || null,
            toolCalls: Array.from(attemptToolCalls.values()),
            status: 'error',
            usage: attemptUsage ?? null,
            timing: attemptTiming ?? null,
            error: err,
            providerId: target.provider.id,
            modelKey: target.modelKey,
          });
        }
        if (!writer.isClosed()) {
          writer.send({
            type: 'error',
            error: err,
            timing: attemptTiming,
          });
        }
        break;
      }

      if (
        saveToHistory &&
        conversationId &&
        existingConv &&
        (finalProviderId !== provider.id || finalModelKey !== req.modelKey)
      ) {
        fastify.repos.conversations.update(conversationId, {
          providerId: finalProviderId,
          modelKey: finalModelKey,
        });
      }
    } catch (err) {
      const normalized = classifyError(err, {
        protocol: provider.protocol,
        aborted: abortController.signal.aborted,
        secretsToRedact: apiKey ? [apiKey] : [],
      });

      if (assistantMessage) {
        fastify.repos.messages.update(assistantMessage.id, {
          content: '',
          status: abortController.signal.aborted ? 'aborted' : 'error',
          timing: finalTiming ?? null,
          error: normalized,
        });
      }

      if (!writer.isClosed()) {
        writer.send({
          type: 'error',
          error: normalized,
          timing: finalTiming,
        });
      }
    } finally {
      writer.close();
    }
  });
};
