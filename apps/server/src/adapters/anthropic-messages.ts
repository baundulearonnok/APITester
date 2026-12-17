import crypto from 'node:crypto';
import type {
  FinishReason,
  HeaderMap,
  ModelDiscoveryResult,
  NormalizedChatRequest,
  NormalizedChatResponse,
  NormalizedStreamEvent,
  ProviderDiagnosticResult,
  ToolCall,
  UsageMetrics,
} from '@apitester/shared';
import {
  buildAdapterHeaders,
  buildAuthHeaders,
  buildLogContext,
  computeSafeTiming,
  joinEndpointUrl,
  normalizeProviderBaseUrl,
  runStandardHealthCheck,
  runStandardModelsDiscovery,
} from './adapter-utils.js';
import {
  ProviderAdapterError,
  classifyError,
  classifyHttpResponseError,
} from './error-classifier.js';
import { openSseStream, requestJson } from './http-client.js';
import type { AdapterExecutionContext, AdapterProviderConfig, ProviderAdapter } from './types.js';

export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

function getAnthropicProtocolDefaults(provider: AdapterProviderConfig): HeaderMap {
  return {
    'anthropic-version': provider.apiVersion?.trim() || DEFAULT_ANTHROPIC_VERSION,
  };
}

function mapAnthropicStopReason(raw: unknown): FinishReason {
  switch (raw) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    default:
      return 'unknown';
  }
}

function extractAnthropicUsage(
  raw: unknown,
  existing?: UsageMetrics,
): UsageMetrics | undefined {
  if (!raw || typeof raw !== 'object') return existing;
  const u = raw as Record<string, unknown>;

  const inputTokens =
    typeof u['input_tokens'] === 'number'
      ? u['input_tokens']
      : (existing?.inputTokens ?? null);
  const outputTokens =
    typeof u['output_tokens'] === 'number'
      ? u['output_tokens']
      : (existing?.outputTokens ?? null);
  const cachedInputTokens =
    typeof u['cache_read_input_tokens'] === 'number'
      ? u['cache_read_input_tokens']
      : (existing?.cachedInputTokens ?? null);

  const totalTokens =
    inputTokens !== null || outputTokens !== null
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
  };
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return {};
  }
}

function parseDataUrlImage(url: string, fallbackMime?: string): Record<string, unknown> {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(url);
  if (match && match[1] && match[2]) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: match[1],
        data: match[2],
      },
    };
  }
  if (fallbackMime && !url.startsWith('http://') && !url.startsWith('https://')) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: fallbackMime,
        data: url,
      },
    };
  }
  return {
    type: 'image',
    source: {
      type: 'url',
      url,
    },
  };
}

export function buildAnthropicMessagesPayload(
  request: NormalizedChatRequest,
  stream: boolean,
): Record<string, unknown> {
  const params = request.parameters ?? { stream };
  const systemParts: string[] = [];
  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    systemParts.push(request.systemPrompt.trim());
  }

  const messages: Array<Record<string, unknown>> = [];

  for (const msg of request.messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string') {
        if (msg.content.trim()) systemParts.push(msg.content.trim());
      } else {
        const text = msg.content
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('\n');
        if (text.trim()) systemParts.push(text.trim());
      }
      continue;
    }

    if (msg.role === 'tool') {
      const contentStr =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .map((p) => (p.type === 'text' ? p.text : p.type === 'tool_result' ? p.content : ''))
              .join('\n');
      messages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId ?? '',
            content: contentStr,
          },
        ],
      });
      continue;
    }

    if (typeof msg.content === 'string') {
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.content.length > 0) {
          blocks.push({ type: 'text', text: msg.content });
        }
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: safeJsonParseObject(tc.argumentsJson),
          });
        }
        messages.push({ role: 'assistant', content: blocks });
      } else {
        messages.push({ role: msg.role, content: msg.content });
      }
      continue;
    }

    // ContentPart[]
    const blocks: Array<Record<string, unknown>> = [];
    for (const part of msg.content) {
      if (part.type === 'text') {
        blocks.push({ type: 'text', text: part.text });
      } else if (part.type === 'image_url') {
        blocks.push(parseDataUrlImage(part.url, part.mimeType));
      } else if (part.type === 'tool_use') {
        blocks.push({
          type: 'tool_use',
          id: part.id,
          name: part.name,
          input: part.input,
        });
      } else if (part.type === 'tool_result') {
        blocks.push({
          type: 'tool_result',
          tool_use_id: part.toolCallId,
          content: part.content,
          ...(part.isError !== undefined ? { is_error: part.isError } : {}),
        });
      }
    }

    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      for (const tc of msg.toolCalls) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: safeJsonParseObject(tc.argumentsJson),
        });
      }
    }

    messages.push({
      role: msg.role,
      content: blocks,
    });
  }

  const payload: Record<string, unknown> = {
    model: request.modelKey,
    messages,
    max_tokens: params.maxTokens ?? 4096,
  };

  if (systemParts.length > 0) {
    payload['system'] = systemParts.join('\n\n');
  }

  if (request.tools && request.tools.length > 0) {
    payload['tools'] = request.tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      input_schema: tool.parameters,
    }));
  }

  if (params.temperature !== undefined) payload['temperature'] = params.temperature;
  if (params.topP !== undefined) payload['top_p'] = params.topP;
  if (params.stopSequences !== undefined && params.stopSequences.length > 0) {
    payload['stop_sequences'] = params.stopSequences;
  }

  if (params.extraParams) {
    Object.assign(payload, params.extraParams);
  }

  payload['stream'] = stream;
  return payload;
}

export class AnthropicMessagesAdapter implements ProviderAdapter {
  readonly protocol = 'anthropic_messages' as const;

  normalizeBaseUrl(baseUrl: string): string {
    return normalizeProviderBaseUrl(baseUrl);
  }

  buildAuthHeaders(provider: AdapterProviderConfig): HeaderMap {
    return buildAuthHeaders(provider);
  }

  buildHeaders(provider: AdapterProviderConfig, extraHeaders?: HeaderMap): HeaderMap {
    return buildAdapterHeaders(provider, {
      protocolDefaults: getAnthropicProtocolDefaults(provider),
      extraHeaders,
      includeContentType: true,
    });
  }

  async discoverModels(ctx: AdapterExecutionContext): Promise<ModelDiscoveryResult> {
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getAnthropicProtocolDefaults(ctx.provider),
      accept: 'application/json',
    });
    return runStandardModelsDiscovery({
      protocol: this.protocol,
      ctx,
      headers,
    });
  }

  async healthCheck(ctx: AdapterExecutionContext): Promise<ProviderDiagnosticResult> {
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getAnthropicProtocolDefaults(ctx.provider),
      accept: 'application/json',
    });
    return runStandardHealthCheck({
      protocol: this.protocol,
      ctx,
      headers,
    });
  }

  async chat(
    request: NormalizedChatRequest,
    ctx: AdapterExecutionContext,
  ): Promise<NormalizedChatResponse> {
    const normalizedBase = this.normalizeBaseUrl(ctx.provider.baseUrl);
    const endpoint = joinEndpointUrl(normalizedBase, '/messages', ctx.provider);
    const headers = this.buildHeaders(ctx.provider, request.customHeaders);
    const payload = buildAnthropicMessagesPayload(request, false);

    const response = await requestJson<Record<string, unknown>>({
      method: 'POST',
      url: endpoint,
      headers,
      body: payload,
      allowPrivateNetwork: ctx.provider.allowPrivateNetwork ?? false,
      tlsVerify: ctx.provider.tlsVerify ?? true,
      timeoutMs: ctx.timeoutMs ?? ctx.provider.timeoutMs,
      signal: ctx.signal,
      protocol: this.protocol,
      idempotentRetry: false,
      logContext: buildLogContext(ctx, 'chat', request.modelKey),
      extractLogUsage: (data) => {
        const u = data ? extractAnthropicUsage(data['usage']) : undefined;
        return u ? { inputTokens: u.inputTokens ?? null, outputTokens: u.outputTokens ?? null } : undefined;
      },
    });

    const data = response.data;
    if (!data || typeof data !== 'object' || !Array.isArray(data['content'])) {
      throw new ProviderAdapterError({
        code: 'INVALID_ANTHROPIC_RESPONSE',
        category: 'parse_error',
        message: 'Anthropic Messages response is missing content blocks',
        statusCode: response.status,
        retryable: false,
      });
    }

    let content = '';
    let reasoning = '';
    const toolCalls: ToolCall[] = [];

    for (const blockRaw of data['content']) {
      if (!blockRaw || typeof blockRaw !== 'object') continue;
      const block = blockRaw as Record<string, unknown>;
      if (block['type'] === 'text' && typeof block['text'] === 'string') {
        content += block['text'];
      } else if (block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
        reasoning += block['thinking'];
      } else if (block['type'] === 'tool_use' && typeof block['name'] === 'string') {
        toolCalls.push({
          id: typeof block['id'] === 'string' ? block['id'] : crypto.randomUUID(),
          name: block['name'],
          argumentsJson: JSON.stringify(block['input'] ?? {}),
        });
      }
    }

    const usage = extractAnthropicUsage(data['usage']) ?? {};
    const finishReason = mapAnthropicStopReason(data['stop_reason']);
    const timing = computeSafeTiming(
      response.timing.startedAt,
      response.timing.totalLatencyMs,
      response.timing.firstByteMs ?? response.timing.totalLatencyMs,
      usage.outputTokens,
    );

    return {
      id: typeof data['id'] === 'string' ? data['id'] : crypto.randomUUID(),
      providerId: ctx.provider.id,
      modelKey: request.modelKey,
      conversationId: request.conversationId ?? ctx.conversationId ?? null,
      content,
      reasoningContent: reasoning.length > 0 ? reasoning : null,
      toolCalls,
      finishReason,
      usage,
      timing,
      rawStatus: response.status,
      rawResponseHeaders: response.headers,
    };
  }

  async *streamChat(
    request: NormalizedChatRequest,
    ctx: AdapterExecutionContext,
  ): AsyncIterable<NormalizedStreamEvent> {
    const requestId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const startPerf = performance.now();
    const normalizedBase = this.normalizeBaseUrl(ctx.provider.baseUrl);
    const endpoint = joinEndpointUrl(normalizedBase, '/messages', ctx.provider);
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getAnthropicProtocolDefaults(ctx.provider),
      extraHeaders: request.customHeaders,
      includeContentType: true,
      accept: 'text/event-stream',
    });
    const payload = buildAnthropicMessagesPayload(request, true);
    const secretsToRedact = ctx.provider.apiKey ? [ctx.provider.apiKey] : [];

    let stream;
    try {
      stream = await openSseStream({
        method: 'POST',
        url: endpoint,
        headers,
        body: payload,
        allowPrivateNetwork: ctx.provider.allowPrivateNetwork ?? false,
        tlsVerify: ctx.provider.tlsVerify ?? true,
        timeoutMs: ctx.timeoutMs ?? ctx.provider.timeoutMs,
        signal: ctx.signal,
        protocol: this.protocol,
        logContext: buildLogContext(ctx, 'stream', request.modelKey),
      });
    } catch (err) {
      const normalized = classifyError(err, {
        endpoint,
        protocol: this.protocol,
        secretsToRedact,
      });
      yield {
        type: 'error',
        error: normalized,
        timing: computeSafeTiming(startedAt, Math.round((performance.now() - startPerf) * 100) / 100, null),
      };
      return;
    }

    yield {
      type: 'start',
      requestId,
      providerId: ctx.provider.id,
      modelKey: request.modelKey,
      conversationId: request.conversationId ?? ctx.conversationId ?? null,
      startedAt: stream.timing.startedAt,
    };

    let responseId: string = requestId;
    let contentAcc = '';
    let reasoningAcc = '';
    let finishReason: FinishReason = 'unknown';
    let usage: UsageMetrics | undefined;
    let ttftMs: number | null = null;
    const toolCallsByBlockIndex = new Map<
      number,
      { id: string; name: string; argumentsJson: string; toolIndex: number }
    >();
    let nextToolIndex = 0;

    try {
      for await (const { frame, receivedAtMs } of stream.frames) {
        const rawData = frame.data.trim();
        if (!rawData) continue;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(rawData) as Record<string, unknown>;
        } catch (parseErr) {
          const normalized = classifyError(parseErr, {
            isParseError: true,
            endpoint,
            protocol: this.protocol,
            secretsToRedact,
          });
          stream.metrics.success = false;
          stream.metrics.errorCategory = normalized.category;
          stream.metrics.errorMessage = normalized.message;
          yield {
            type: 'error',
            error: normalized,
            timing: computeSafeTiming(stream.timing.startedAt, receivedAtMs, ttftMs),
          };
          return;
        }

        const eventType =
          (typeof parsed['type'] === 'string' && parsed['type']) || frame.event || '';

        if (eventType === 'ping') {
          continue;
        }

        if (eventType === 'message_start') {
          const msg = parsed['message'] as Record<string, unknown> | undefined;
          if (msg) {
            if (typeof msg['id'] === 'string') responseId = msg['id'];
            if (msg['usage']) {
              usage = extractAnthropicUsage(msg['usage'], usage);
              if (usage) {
                stream.metrics.inputTokens = usage.inputTokens ?? null;
                stream.metrics.outputTokens = usage.outputTokens ?? null;
                yield { type: 'usage', usage };
              }
            }
          }
          continue;
        }

        if (eventType === 'content_block_start') {
          const blockIdx = typeof parsed['index'] === 'number' ? parsed['index'] : 0;
          const block = parsed['content_block'] as Record<string, unknown> | undefined;
          if (block && block['type'] === 'tool_use') {
            const toolIdx = nextToolIndex++;
            const id = typeof block['id'] === 'string' ? block['id'] : `toolu_${toolIdx}`;
            const name = typeof block['name'] === 'string' ? block['name'] : '';
            toolCallsByBlockIndex.set(blockIdx, {
              id,
              name,
              argumentsJson: '',
              toolIndex: toolIdx,
            });
            if (ttftMs === null) {
              ttftMs = receivedAtMs;
              stream.metrics.ttftMs = ttftMs;
            }
            yield {
              type: 'tool_call_delta',
              index: toolIdx,
              id,
              name,
              argumentsDelta: '',
            };
          }
          continue;
        }

        if (eventType === 'content_block_delta') {
          const blockIdx = typeof parsed['index'] === 'number' ? parsed['index'] : 0;
          const delta = parsed['delta'] as Record<string, unknown> | undefined;
          if (!delta) continue;

          if (delta['type'] === 'text_delta' && typeof delta['text'] === 'string') {
            if (delta['text'].length > 0) {
              if (ttftMs === null) {
                ttftMs = receivedAtMs;
                stream.metrics.ttftMs = ttftMs;
              }
              contentAcc += delta['text'];
              yield { type: 'delta', text: delta['text'], index: blockIdx };
            }
          } else if (delta['type'] === 'thinking_delta' && typeof delta['thinking'] === 'string') {
            if (delta['thinking'].length > 0) {
              if (ttftMs === null) {
                ttftMs = receivedAtMs;
                stream.metrics.ttftMs = ttftMs;
              }
              reasoningAcc += delta['thinking'];
              yield { type: 'reasoning_delta', text: delta['thinking'], index: blockIdx };
            }
          } else if (
            delta['type'] === 'input_json_delta' &&
            typeof delta['partial_json'] === 'string'
          ) {
            const entry = toolCallsByBlockIndex.get(blockIdx);
            if (entry) {
              entry.argumentsJson += delta['partial_json'];
              if (ttftMs === null) {
                ttftMs = receivedAtMs;
                stream.metrics.ttftMs = ttftMs;
              }
              yield {
                type: 'tool_call_delta',
                index: entry.toolIndex,
                argumentsDelta: delta['partial_json'],
              };
            }
          }
          continue;
        }

        if (eventType === 'message_delta') {
          const delta = parsed['delta'] as Record<string, unknown> | undefined;
          if (delta && delta['stop_reason'] !== undefined && delta['stop_reason'] !== null) {
            finishReason = mapAnthropicStopReason(delta['stop_reason']);
          }
          if (parsed['usage']) {
            usage = extractAnthropicUsage(parsed['usage'], usage);
            if (usage) {
              stream.metrics.inputTokens = usage.inputTokens ?? null;
              stream.metrics.outputTokens = usage.outputTokens ?? null;
              yield { type: 'usage', usage };
            }
          }
          continue;
        }

        if (eventType === 'message_stop') {
          break;
        }

        if (eventType === 'error') {
          const normalized = classifyHttpResponseError({
            status: stream.status >= 400 ? stream.status : 500,
            parsedBody: parsed,
            headers: stream.headers,
            endpoint,
            protocol: this.protocol,
            secretsToRedact,
          });
          stream.metrics.success = false;
          stream.metrics.errorCategory = normalized.category;
          stream.metrics.errorMessage = normalized.message;
          yield {
            type: 'error',
            error: normalized,
            timing: computeSafeTiming(stream.timing.startedAt, receivedAtMs, ttftMs),
          };
          return;
        }
      }

      const totalLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
      stream.metrics.responsePreview = contentAcc.slice(0, 2000);
      const timing = computeSafeTiming(
        stream.timing.startedAt,
        totalLatencyMs,
        ttftMs,
        usage?.outputTokens,
      );
      const toolCalls: ToolCall[] = Array.from(toolCallsByBlockIndex.values())
        .sort((a, b) => a.toolIndex - b.toolIndex)
        .map(({ id, name, argumentsJson }) => ({
          id,
          name,
          argumentsJson: argumentsJson || '{}',
        }));

      if (finishReason === 'unknown') {
        finishReason = toolCalls.length > 0 ? 'tool_calls' : contentAcc.length > 0 ? 'stop' : 'unknown';
      }

      const finalResponse: NormalizedChatResponse = {
        id: responseId,
        providerId: ctx.provider.id,
        modelKey: request.modelKey,
        conversationId: request.conversationId ?? ctx.conversationId ?? null,
        content: contentAcc,
        reasoningContent: reasoningAcc.length > 0 ? reasoningAcc : null,
        toolCalls,
        finishReason,
        usage: usage ?? {},
        timing,
        rawStatus: stream.status,
        rawResponseHeaders: stream.headers,
      };

      yield {
        type: 'done',
        finishReason,
        usage,
        timing,
        response: finalResponse,
      };
    } catch (err) {
      const totalLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
      const normalized = classifyError(err, {
        endpoint,
        protocol: this.protocol,
        secretsToRedact,
      });
      yield {
        type: 'error',
        error: normalized,
        timing: computeSafeTiming(stream.timing.startedAt, totalLatencyMs, ttftMs),
      };
    }
  }
}
