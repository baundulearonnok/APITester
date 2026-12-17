import crypto from 'node:crypto';
import type {
  ModelDiscoveryResult,
  ModelTestResult,
  NormalizedChatRequest,
  NormalizedChatResponse,
  NormalizedStreamEvent,
  ProtocolFamily,
  RunModelTestInput,
} from '@apitester/shared';
import { AnthropicMessagesAdapter } from './anthropic-messages.js';
import { ProviderAdapterError, classifyError, scrubSecrets } from './error-classifier.js';
import { OpenAiChatAdapter } from './openai-chat.js';
import { OpenAiResponsesAdapter } from './openai-responses.js';
import type { AdapterExecutionContext, ProviderAdapter } from './types.js';

const openAiChatAdapter = new OpenAiChatAdapter();
const openAiResponsesAdapter = new OpenAiResponsesAdapter();
const anthropicMessagesAdapter = new AnthropicMessagesAdapter();

const ADAPTER_REGISTRY: Partial<Record<ProtocolFamily, ProviderAdapter>> = {
  openai_compatible: openAiChatAdapter,
  openai_responses: openAiResponsesAdapter,
  anthropic_messages: anthropicMessagesAdapter,
};

export function getAdapterForProtocol(protocol: ProtocolFamily): ProviderAdapter {
  const adapter = ADAPTER_REGISTRY[protocol];
  if (!adapter) {
    throw new ProviderAdapterError({
      code: 'UNSUPPORTED_PROTOCOL',
      category: 'unsupported',
      message: `Protocol "${protocol}" does not have a registered adapter`,
      retryable: false,
      remediationHint:
        'Use one of the supported protocols: openai_compatible, openai_responses, or anthropic_messages.',
    });
  }
  return adapter;
}

export async function discoverModels(ctx: AdapterExecutionContext): Promise<ModelDiscoveryResult> {
  const adapter = getAdapterForProtocol(ctx.provider.protocol);
  return adapter.discoverModels(ctx);
}

export async function executeChat(
  request: NormalizedChatRequest,
  ctx: AdapterExecutionContext,
): Promise<NormalizedChatResponse> {
  const adapter = getAdapterForProtocol(ctx.provider.protocol);
  return adapter.chat(request, ctx);
}

export function streamChat(
  request: NormalizedChatRequest,
  ctx: AdapterExecutionContext,
): AsyncIterable<NormalizedStreamEvent> {
  const adapter = getAdapterForProtocol(ctx.provider.protocol);
  return adapter.streamChat(request, ctx);
}

export async function runModelTest(
  input: RunModelTestInput,
  ctx: AdapterExecutionContext,
): Promise<ModelTestResult> {
  const startPerf = performance.now();
  const createdAt = new Date().toISOString();
  const testKind = input.testKind ?? 'chat_completion';
  const effectiveCtx: AdapterExecutionContext = {
    ...ctx,
    modelId: input.modelId ?? ctx.modelId ?? null,
    timeoutMs: input.timeoutMs ?? ctx.timeoutMs,
  };
  const secretsToRedact = ctx.provider.apiKey ? [ctx.provider.apiKey] : [];

  const defaultPrompt =
    testKind === 'tool_call'
      ? 'Call the echo_ping tool with value "ok".'
      : testKind === 'json_mode'
        ? 'Return a JSON object {"ok":true}.'
        : 'Reply with OK.';

  const useStream = testKind === 'streaming' || Boolean(input.stream);
  const request: NormalizedChatRequest = {
    providerId: ctx.provider.id,
    modelKey: input.modelKey,
    messages: [{ role: 'user', content: input.prompt ?? defaultPrompt }],
    tools:
      testKind === 'tool_call'
        ? [
            {
              name: 'echo_ping',
              description: 'Echo back a test value.',
              parameters: {
                type: 'object',
                properties: {
                  value: { type: 'string' },
                },
                required: ['value'],
              },
            },
          ]
        : undefined,
    parameters: {
      maxTokens: testKind === 'ping' ? 16 : 64,
      temperature: 0,
      jsonMode: testKind === 'json_mode' ? true : undefined,
      stream: useStream,
    },
    saveToHistory: false,
  };

  try {
    if (useStream) {
      let finalResponse: NormalizedChatResponse | undefined;
      let streamedText = '';
      let streamError: ModelTestResult['error'] = null;
      let lastUsage = undefined as NormalizedChatResponse['usage'] | undefined;
      let lastTiming = undefined as NormalizedChatResponse['timing'] | undefined;

      for await (const event of streamChat(request, effectiveCtx)) {
        if (event.type === 'delta') {
          streamedText += event.text;
        } else if (event.type === 'usage') {
          lastUsage = event.usage;
        } else if (event.type === 'done') {
          finalResponse = event.response;
          lastTiming = event.timing;
          if (event.usage) lastUsage = event.usage;
        } else if (event.type === 'error') {
          streamError = event.error;
          lastTiming = event.timing;
        }
      }

      if (streamError) {
        return {
          id: crypto.randomUUID(),
          modelId: effectiveCtx.modelId ?? null,
          providerId: ctx.provider.id,
          modelKey: input.modelKey,
          testKind,
          success: false,
          statusCode: streamError.statusCode ?? null,
          ttftMs: lastTiming?.ttftMs ?? null,
          totalLatencyMs:
            lastTiming?.totalLatencyMs ?? Math.round((performance.now() - startPerf) * 100) / 100,
          tokensPerSec: null,
          inputTokens: lastUsage?.inputTokens ?? null,
          outputTokens: lastUsage?.outputTokens ?? null,
          outputPreview: streamedText ? scrubSecrets(streamedText, secretsToRedact).slice(0, 500) : null,
          error: streamError,
          createdAt,
        };
      }

      const rawOutput =
        finalResponse?.content ||
        streamedText ||
        (finalResponse?.toolCalls.length
          ? `[tool_call:${finalResponse.toolCalls.map((tc) => tc.name).join(',')}]`
          : '');
      const timing = finalResponse?.timing ?? lastTiming;
      const usage = finalResponse?.usage ?? lastUsage;

      return {
        id: crypto.randomUUID(),
        modelId: effectiveCtx.modelId ?? null,
        providerId: ctx.provider.id,
        modelKey: input.modelKey,
        testKind,
        success: true,
        statusCode: finalResponse?.rawStatus ?? 200,
        ttftMs: timing?.ttftMs ?? null,
        totalLatencyMs:
          timing?.totalLatencyMs ?? Math.round((performance.now() - startPerf) * 100) / 100,
        tokensPerSec: timing?.tokensPerSec ?? null,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        outputPreview: rawOutput ? scrubSecrets(rawOutput, secretsToRedact).slice(0, 500) : null,
        error: null,
        createdAt,
      };
    }

    const response = await executeChat(request, effectiveCtx);
    const rawOutput =
      response.content ||
      (response.toolCalls.length
        ? `[tool_call:${response.toolCalls.map((tc) => tc.name).join(',')}]`
        : '');

    return {
      id: crypto.randomUUID(),
      modelId: effectiveCtx.modelId ?? null,
      providerId: ctx.provider.id,
      modelKey: input.modelKey,
      testKind,
      success: true,
      statusCode: response.rawStatus ?? 200,
      ttftMs: response.timing.ttftMs ?? response.timing.totalLatencyMs,
      totalLatencyMs: response.timing.totalLatencyMs,
      tokensPerSec: response.timing.tokensPerSec ?? null,
      inputTokens: response.usage.inputTokens ?? null,
      outputTokens: response.usage.outputTokens ?? null,
      outputPreview: rawOutput ? scrubSecrets(rawOutput, secretsToRedact).slice(0, 500) : null,
      error: null,
      createdAt,
    };
  } catch (err) {
    const normalized = classifyError(err, {
      protocol: ctx.provider.protocol,
      secretsToRedact,
    });
    return {
      id: crypto.randomUUID(),
      modelId: effectiveCtx.modelId ?? null,
      providerId: ctx.provider.id,
      modelKey: input.modelKey,
      testKind,
      success: false,
      statusCode: normalized.statusCode ?? null,
      ttftMs: null,
      totalLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
      tokensPerSec: null,
      inputTokens: null,
      outputTokens: null,
      outputPreview: null,
      error: normalized,
      createdAt,
    };
  }
}
