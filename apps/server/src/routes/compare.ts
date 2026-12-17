import crypto from 'node:crypto';
import {
  CompareRequestSchema,
  type CompareSseEvent,
  type CompareTarget,
  type NormalizedChatRequest,
  type NormalizedError,
  type TimingMetrics,
  type UsageMetrics,
} from '@apitester/shared';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { classifyError, isDeadModelError, streamChat } from '../adapters/index.js';
import { CryptoVaultError } from '../security/index.js';
import { beginSseStream } from './adapter-helpers.js';
import { buildError, parseWithZod } from './helpers.js';

interface ActiveCompareRun {
  byIndex: Map<number, AbortController>;
  byTargetId: Map<string, AbortController>;
}

const activeCompareRuns = new Map<string, ActiveCompareRun>();

/**
 * When a compare target fails because the model itself is dead/inaccessible
 * (quota, model_not_found, unsupported, 403), record the failed test and drop
 * the model from the saved inventory.
 */
function pruneDeadCompareModel(
  fastify: FastifyInstance,
  providerId: string,
  modelKey: string,
  error: NormalizedError,
  timing: TimingMetrics | undefined,
): void {
  if (!isDeadModelError(error)) return;
  const model = fastify.repos.models.findByProviderAndKey(providerId, modelKey);
  fastify.repos.modelTests.create({
    modelId: model?.id ?? null,
    providerId,
    modelKey,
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
  if (model) fastify.repos.models.delete(model.id);
}

const CancelCompareBodySchema = z
  .object({
    runId: z.string().min(1).optional(),
    compareId: z.string().min(1).optional(),
    targetIndex: z.number().int().nonnegative().optional(),
    targetId: z.string().min(1).optional(),
  })
  .refine(
    (data) => data.targetIndex !== undefined || data.targetId !== undefined,
    { message: 'Either targetIndex or targetId is required' },
  );

export const compareRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/api/compare/stream', async (request, reply) => {
    const parsed = parseWithZod(CompareRequestSchema, request.body, reply);
    if (!parsed.ok) return;

    const req = parsed.data;
    const runId = crypto.randomUUID();
    const { writer, abortController } = beginSseStream(reply, {
      'X-Compare-Run-Id': runId,
    });

    const runState: ActiveCompareRun = {
      byIndex: new Map(),
      byTargetId: new Map(),
    };
    activeCompareRuns.set(runId, runState);

    const onStreamAbort = (): void => {
      for (const ctrl of runState.byIndex.values()) {
        if (!ctrl.signal.aborted) {
          ctrl.abort(abortController.signal.reason ?? new Error('Compare stream aborted'));
        }
      }
    };
    abortController.signal.addEventListener('abort', onStreamAbort, { once: true });

    const emit = (event: CompareSseEvent): void => {
      writer.send(event);
    };

    const runTarget = async (target: CompareTarget, targetIndex: number): Promise<void> => {
      const targetId = target.targetId ?? `target-${targetIndex}`;
      const targetController = new AbortController();
      runState.byIndex.set(targetIndex, targetController);
      runState.byTargetId.set(targetId, targetController);

      const startedAt = new Date().toISOString();
      const startPerf = performance.now();

      emit({
        type: 'target_start',
        targetIndex,
        targetId,
        providerId: target.providerId,
        modelKey: target.modelKey,
        startedAt,
      });

      const provider = fastify.repos.providers.findById(target.providerId);
      if (!provider) {
        emit({
          type: 'target_error',
          targetIndex,
          targetId,
          error: buildError(
            'NOT_FOUND',
            'invalid_request',
            `Provider "${target.providerId}" was not found`,
            { statusCode: 404 },
          ),
          timing: {
            startedAt,
            ttftMs: null,
            totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
          },
        });
        return;
      }

      const cred = target.credentialId
        ? fastify.repos.credentials.findById(target.credentialId)
        : fastify.repos.credentials.findDefaultForProvider(provider.id);

      if (target.credentialId && (!cred || cred.providerId !== provider.id)) {
        emit({
          type: 'target_error',
          targetIndex,
          targetId,
          error: buildError(
            'NOT_FOUND',
            'invalid_request',
            `Credential "${target.credentialId}" was not found for provider`,
            { statusCode: 404 },
          ),
          timing: {
            startedAt,
            ttftMs: null,
            totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
          },
        });
        return;
      }

      let apiKey: string | null = null;
      if (cred) {
        try {
          apiKey = fastify.vault.decrypt(cred.encryptedSecret, provider.id);
        } catch (err) {
          const msg =
            err instanceof CryptoVaultError ? err.message : 'Failed to decrypt provider credential';
          emit({
            type: 'target_error',
            targetIndex,
            targetId,
            error: buildError('DECRYPT_FAILED', 'encryption_error', msg, { statusCode: 500 }),
          });
          return;
        }
      }

      const effectiveProtocol = target.protocol ?? provider.protocol;
      const mergedParameters = {
        ...req.parameters,
        ...(target.parameters ?? {}),
        stream: true,
      };

      const chatRequest: NormalizedChatRequest = {
        providerId: provider.id,
        credentialId: target.credentialId,
        modelKey: target.modelKey,
        messages: [{ role: 'user', content: req.prompt }],
        systemPrompt: req.systemPrompt,
        parameters: mergedParameters,
        saveToHistory: false,
      };

      const modelRecord = fastify.repos.models.findByProviderAndKey(provider.id, target.modelKey);
      if (modelRecord) {
        fastify.repos.models.touchLastUsed(modelRecord.id);
      }

      let content = '';
      let reasoningContent = '';
      let lastUsage: UsageMetrics | undefined;
      let lastTiming: TimingMetrics | undefined;
      let emittedTerminal = false;

      try {
        for await (const event of streamChat(chatRequest, {
          provider: {
            id: provider.id,
            name: provider.name,
            protocol: effectiveProtocol,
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
          signal: targetController.signal,
          timeoutMs: provider.timeoutMs,
          modelId: modelRecord?.id ?? null,
        })) {
          if (targetController.signal.aborted && !emittedTerminal) {
            emittedTerminal = true;
            emit({
              type: 'target_aborted',
              targetIndex,
              targetId,
              reason:
                targetController.signal.reason instanceof Error
                  ? targetController.signal.reason.message
                  : 'Cancelled',
              timing: lastTiming ?? {
                startedAt,
                ttftMs: null,
                totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
              },
            });
            return;
          }

          if (event.type === 'delta') {
            content += event.text;
            emit({
              type: 'target_delta',
              targetIndex,
              targetId,
              text: event.text,
            });
          } else if (event.type === 'reasoning_delta') {
            reasoningContent += event.text;
            emit({
              type: 'target_reasoning_delta',
              targetIndex,
              targetId,
              text: event.text,
            });
          } else if (event.type === 'usage') {
            lastUsage = event.usage;
            emit({
              type: 'target_usage',
              targetIndex,
              targetId,
              usage: event.usage,
            });
          } else if (event.type === 'done') {
            lastTiming = event.timing;
            if (event.usage) lastUsage = event.usage;
            emittedTerminal = true;
            emit({
              type: 'target_done',
              targetIndex,
              targetId,
              finishReason: event.finishReason,
              usage: lastUsage,
              timing: event.timing,
              content: event.response?.content ?? content,
              reasoningContent:
                event.response?.reasoningContent ?? (reasoningContent || null),
            });
          } else if (event.type === 'error') {
            lastTiming = event.timing;
            emittedTerminal = true;
            if (targetController.signal.aborted || event.error.category === 'aborted') {
              emit({
                type: 'target_aborted',
                targetIndex,
                targetId,
                reason: event.error.message,
                timing: event.timing,
              });
            } else {
              pruneDeadCompareModel(fastify, provider.id, target.modelKey, event.error, event.timing);
              emit({
                type: 'target_error',
                targetIndex,
                targetId,
                error: event.error,
                timing: event.timing,
              });
            }
          }
        }

        if (!emittedTerminal) {
          if (targetController.signal.aborted) {
            emit({
              type: 'target_aborted',
              targetIndex,
              targetId,
              reason: 'Cancelled',
              timing: {
                startedAt,
                ttftMs: null,
                totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
              },
            });
          } else {
            emit({
              type: 'target_done',
              targetIndex,
              targetId,
              finishReason: 'stop',
              usage: lastUsage,
              timing: lastTiming ?? {
                startedAt,
                ttftMs: null,
                totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
              },
              content,
              reasoningContent: reasoningContent || null,
            });
          }
        }
      } catch (err) {
        if (!emittedTerminal) {
          const totalLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
          if (targetController.signal.aborted) {
            emit({
              type: 'target_aborted',
              targetIndex,
              targetId,
              reason:
                targetController.signal.reason instanceof Error
                  ? targetController.signal.reason.message
                  : 'Cancelled',
              timing: { startedAt, ttftMs: null, totalLatencyMs },
            });
          } else {
            const normalized = classifyError(err, {
              protocol: effectiveProtocol,
              secretsToRedact: apiKey ? [apiKey] : [],
            });
            pruneDeadCompareModel(fastify, provider.id, target.modelKey, normalized, {
              startedAt,
              ttftMs: null,
              totalLatencyMs,
            });
            emit({
              type: 'target_error',
              targetIndex,
              targetId,
              error: normalized,
              timing: { startedAt, ttftMs: null, totalLatencyMs },
            });
          }
        }
      }
    };

    try {
      await Promise.allSettled(req.targets.map((target, index) => runTarget(target, index)));
      if (!writer.isClosed()) {
        emit({
          type: 'compare_done',
          completedAt: new Date().toISOString(),
        });
      }
    } finally {
      abortController.signal.removeEventListener('abort', onStreamAbort);
      activeCompareRuns.delete(runId);
      writer.close();
    }
  });

  fastify.post('/api/compare/cancel', async (request, reply) => {
    const parsed = parseWithZod(CancelCompareBodySchema, request.body, reply);
    if (!parsed.ok) return;

    const { runId, compareId, targetIndex, targetId } = parsed.data;
    const resolvedRunId = runId ?? compareId;

    const tryAbortFromRun = (run: ActiveCompareRun): boolean => {
      const ctrl =
        (targetId ? run.byTargetId.get(targetId) : undefined) ??
        (targetIndex !== undefined ? run.byIndex.get(targetIndex) : undefined);
      if (!ctrl) return false;
      if (!ctrl.signal.aborted) {
        ctrl.abort(new Error('Cancelled by user'));
      }
      return true;
    };

    let cancelled = false;
    let matchedRunId: string | null = resolvedRunId ?? null;

    if (resolvedRunId) {
      const run = activeCompareRuns.get(resolvedRunId);
      if (run) {
        cancelled = tryAbortFromRun(run);
      }
    } else {
      for (const [id, run] of activeCompareRuns.entries()) {
        if (tryAbortFromRun(run)) {
          cancelled = true;
          matchedRunId = id;
          break;
        }
      }
    }

    return {
      cancelled,
      runId: matchedRunId,
      targetId: targetId ?? null,
      targetIndex: targetIndex ?? null,
    };
  });
};
