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

function mapOpenAiFinishReason(raw: unknown): FinishReason {
  switch (raw) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'unknown';
  }
}

function extractOpenAiUsage(raw: unknown): UsageMetrics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const inputTokens = typeof u['prompt_tokens'] === 'number' ? u['prompt_tokens'] : null;
  const outputTokens = typeof u['completion_tokens'] === 'number' ? u['completion_tokens'] : null;
  const totalTokens =
    typeof u['total_tokens'] === 'number'
      ? u['total_tokens']
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;

  const completionDetails =
    u['completion_tokens_details'] && typeof u['completion_tokens_details'] === 'object'
      ? (u['completion_tokens_details'] as Record<string, unknown>)
      : undefined;
  const promptDetails =
    u['prompt_tokens_details'] && typeof u['prompt_tokens_details'] === 'object'
      ? (u['prompt_tokens_details'] as Record<string, unknown>)
      : undefined;

  const reasoningTokens =
    typeof completionDetails?.['reasoning_tokens'] === 'number'
      ? completionDetails['reasoning_tokens']
      : typeof u['reasoning_tokens'] === 'number'
        ? u['reasoning_tokens']
        : null;

  const cachedInputTokens =
    typeof promptDetails?.['cached_tokens'] === 'number' ? promptDetails['cached_tokens'] : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    reasoningTokens,
    cachedInputTokens,
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>)['text'] === 'string') {
          return (part as Record<string, unknown>)['text'] as string;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function mapOpenAiMessages(request: NormalizedChatRequest): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];

  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    out.push({
      role: 'system',
      content: request.systemPrompt,
    });
  }

  for (const msg of request.messages) {
    if (typeof msg.content === 'string') {
      if (msg.role === 'tool') {
        out.push({
          role: 'tool',
          tool_call_id: msg.toolCallId ?? '',
          content: msg.content,
        });
        continue;
      }

      const item: Record<string, unknown> = {
        role: msg.role,
        content: msg.role === 'assistant' && msg.toolCalls?.length && !msg.content ? null : msg.content,
      };
      if (msg.name) item['name'] = msg.name;
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        item['tool_calls'] = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.argumentsJson,
          },
        }));
      }
      out.push(item);
      continue;
    }

    // ContentPart[] handling
    const contentParts: Array<Record<string, unknown>> = [];
    const toolUses: Array<Record<string, unknown>> = [];
    const toolResults: Array<Record<string, unknown>> = [];

    for (const part of msg.content) {
      if (part.type === 'text') {
        contentParts.push({ type: 'text', text: part.text });
      } else if (part.type === 'image_url') {
        contentParts.push({ type: 'image_url', image_url: { url: part.url } });
      } else if (part.type === 'tool_use') {
        toolUses.push({
          id: part.id,
          type: 'function',
          function: {
            name: part.name,
            arguments: JSON.stringify(part.input),
          },
        });
      } else if (part.type === 'tool_result') {
        toolResults.push({
          role: 'tool',
          tool_call_id: part.toolCallId,
          content: part.content,
        });
      }
    }

    if (toolResults.length > 0 && contentParts.length === 0 && toolUses.length === 0) {
      out.push(...toolResults);
      continue;
    }

    const item: Record<string, unknown> = {
      role: msg.role,
      content: contentParts.length > 0 ? contentParts : null,
    };
    if (msg.name) item['name'] = msg.name;
    if (toolUses.length > 0 || msg.toolCalls?.length) {
      item['tool_calls'] = [
        ...toolUses,
        ...(msg.toolCalls ?? []).map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.argumentsJson },
        })),
      ];
    }
    out.push(item);
    if (toolResults.length > 0) {
      out.push(...toolResults);
    }
  }

  return out;
}

export function buildOpenAiChatPayload(
  request: NormalizedChatRequest,
  stream: boolean,
): Record<string, unknown> {
  const params = request.parameters ?? { stream };
  const payload: Record<string, unknown> = {
    model: request.modelKey,
    messages: mapOpenAiMessages(request),
  };

  if (request.tools && request.tools.length > 0) {
    payload['tools'] = request.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        parameters: tool.parameters,
      },
    }));
  }

  if (params.temperature !== undefined) payload['temperature'] = params.temperature;
  if (params.topP !== undefined) payload['top_p'] = params.topP;
  if (params.maxTokens !== undefined) payload['max_tokens'] = params.maxTokens;
  if (params.stopSequences !== undefined && params.stopSequences.length > 0) {
    payload['stop'] = params.stopSequences;
  }
  if (params.presencePenalty !== undefined) payload['presence_penalty'] = params.presencePenalty;
  if (params.frequencyPenalty !== undefined) payload['frequency_penalty'] = params.frequencyPenalty;
  if (params.seed !== undefined) payload['seed'] = params.seed;
  if (params.reasoningEffort !== undefined) payload['reasoning_effort'] = params.reasoningEffort;
  if (params.jsonMode) payload['response_format'] = { type: 'json_object' };

  if (params.extraParams) {
    Object.assign(payload, params.extraParams);
  }

  payload['stream'] = stream;
  if (stream && payload['stream_options'] === undefined) {
    payload['stream_options'] = { include_usage: true };
  }

  return payload;
}

function getOpenAiProtocolDefaults(provider: AdapterProviderConfig): HeaderMap {
  const defaults: HeaderMap = {};
  if (provider.organizationId) {
    defaults['OpenAI-Organization'] = provider.organizationId;
  }
  return defaults;
}

export class OpenAiChatAdapter implements ProviderAdapter {
  readonly protocol = 'openai_compatible' as const;

  normalizeBaseUrl(baseUrl: string): string {
    return normalizeProviderBaseUrl(baseUrl);
  }

  buildAuthHeaders(provider: AdapterProviderConfig): HeaderMap {
    return buildAuthHeaders(provider);
  }

  buildHeaders(provider: AdapterProviderConfig, extraHeaders?: HeaderMap): HeaderMap {
    return buildAdapterHeaders(provider, {
      protocolDefaults: getOpenAiProtocolDefaults(provider),
      extraHeaders,
      includeContentType: true,
    });
  }

  async discoverModels(ctx: AdapterExecutionContext): Promise<ModelDiscoveryResult> {
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getOpenAiProtocolDefaults(ctx.provider),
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
      protocolDefaults: getOpenAiProtocolDefaults(ctx.provider),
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
    const endpoint = joinEndpointUrl(normalizedBase, '/chat/completions', ctx.provider);
    const headers = this.buildHeaders(ctx.provider, request.customHeaders);
    const payload = buildOpenAiChatPayload(request, false);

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
        const u = data ? extractOpenAiUsage(data['usage']) : undefined;
        return u ? { inputTokens: u.inputTokens ?? null, outputTokens: u.outputTokens ?? null } : undefined;
      },
    });

    const data = response.data;
    if (!data || typeof data !== 'object' || !Array.isArray(data['choices']) || data['choices'].length === 0) {
      throw new ProviderAdapterError({
        code: 'INVALID_CHAT_RESPONSE',
        category: 'parse_error',
        message: 'OpenAI Chat Completions response is missing choices',
        statusCode: response.status,
        retryable: false,
      });
    }

    const firstChoice = data['choices'][0] as Record<string, unknown>;
    const message = (firstChoice['message'] ?? {}) as Record<string, unknown>;
    const content = extractMessageText(message['content']);
    const reasoningRaw = message['reasoning_content'] ?? message['reasoning'];
    const reasoningContent = typeof reasoningRaw === 'string' && reasoningRaw.length > 0 ? reasoningRaw : null;

    const toolCalls: ToolCall[] = [];
    if (Array.isArray(message['tool_calls'])) {
      for (const tc of message['tool_calls']) {
        if (!tc || typeof tc !== 'object') continue;
        const tcRec = tc as Record<string, unknown>;
        const fn = (tcRec['function'] ?? {}) as Record<string, unknown>;
        if (typeof fn['name'] === 'string') {
          toolCalls.push({
            id: typeof tcRec['id'] === 'string' ? tcRec['id'] : crypto.randomUUID(),
            name: fn['name'],
            argumentsJson: typeof fn['arguments'] === 'string' ? fn['arguments'] : '{}',
          });
        }
      }
    }

    const usage = extractOpenAiUsage(data['usage']) ?? {};
    const finishReason = mapOpenAiFinishReason(firstChoice['finish_reason']);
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
      reasoningContent,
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
    const endpoint = joinEndpointUrl(normalizedBase, '/chat/completions', ctx.provider);
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getOpenAiProtocolDefaults(ctx.provider),
      extraHeaders: request.customHeaders,
      includeContentType: true,
      accept: 'text/event-stream',
    });
    const payload = buildOpenAiChatPayload(request, true);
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
    const toolCallsByIndex = new Map<number, { id: string; name: string; argumentsJson: string }>();

    try {
      for await (const { frame, receivedAtMs } of stream.frames) {
        const rawData = frame.data.trim();
        if (!rawData) continue;
        if (rawData === '[DONE]') {
          break;
        }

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

        if (parsed['error']) {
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

        if (typeof parsed['id'] === 'string') {
          responseId = parsed['id'];
        }

        if (parsed['usage']) {
          const parsedUsage = extractOpenAiUsage(parsed['usage']);
          if (parsedUsage) {
            usage = parsedUsage;
            stream.metrics.inputTokens = parsedUsage.inputTokens ?? null;
            stream.metrics.outputTokens = parsedUsage.outputTokens ?? null;
            yield { type: 'usage', usage: parsedUsage };
          }
        }

        const choices = Array.isArray(parsed['choices']) ? parsed['choices'] : [];
        const firstChoice = choices[0] as Record<string, unknown> | undefined;
        if (!firstChoice) continue;

        if (firstChoice['finish_reason'] !== undefined && firstChoice['finish_reason'] !== null) {
          finishReason = mapOpenAiFinishReason(firstChoice['finish_reason']);
        }

        const delta = (firstChoice['delta'] ?? {}) as Record<string, unknown>;
        const choiceIndex = typeof firstChoice['index'] === 'number' ? firstChoice['index'] : 0;

        const reasoningPiece = delta['reasoning_content'] ?? delta['reasoning'];
        if (typeof reasoningPiece === 'string' && reasoningPiece.length > 0) {
          if (ttftMs === null) {
            ttftMs = receivedAtMs;
            stream.metrics.ttftMs = ttftMs;
          }
          reasoningAcc += reasoningPiece;
          yield { type: 'reasoning_delta', text: reasoningPiece, index: choiceIndex };
        }

        if (typeof delta['content'] === 'string' && delta['content'].length > 0) {
          if (ttftMs === null) {
            ttftMs = receivedAtMs;
            stream.metrics.ttftMs = ttftMs;
          }
          contentAcc += delta['content'];
          yield { type: 'delta', text: delta['content'], index: choiceIndex };
        }

        if (Array.isArray(delta['tool_calls'])) {
          for (const tcRaw of delta['tool_calls']) {
            if (!tcRaw || typeof tcRaw !== 'object') continue;
            const tc = tcRaw as Record<string, unknown>;
            const idx = typeof tc['index'] === 'number' ? tc['index'] : 0;
            const fn = (tc['function'] ?? {}) as Record<string, unknown>;
            const existing = toolCallsByIndex.get(idx) ?? {
              id: typeof tc['id'] === 'string' ? tc['id'] : `call_${idx}`,
              name: '',
              argumentsJson: '',
            };
            if (typeof tc['id'] === 'string') existing.id = tc['id'];
            if (typeof fn['name'] === 'string') existing.name += fn['name'];
            const argsDelta = typeof fn['arguments'] === 'string' ? fn['arguments'] : '';
            if (argsDelta) existing.argumentsJson += argsDelta;
            toolCallsByIndex.set(idx, existing);

            if (ttftMs === null) {
              ttftMs = receivedAtMs;
              stream.metrics.ttftMs = ttftMs;
            }
            yield {
              type: 'tool_call_delta',
              index: idx,
              id: typeof tc['id'] === 'string' ? tc['id'] : undefined,
              name: typeof fn['name'] === 'string' ? fn['name'] : undefined,
              argumentsDelta: argsDelta,
            };
          }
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
      const toolCalls: ToolCall[] = Array.from(toolCallsByIndex.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v);

      if (finishReason === 'unknown' && toolCalls.length > 0) {
        finishReason = 'tool_calls';
      } else if (finishReason === 'unknown' && contentAcc.length > 0) {
        finishReason = 'stop';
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
