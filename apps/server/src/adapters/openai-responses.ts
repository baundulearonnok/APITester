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

function extractResponsesUsage(raw: unknown): UsageMetrics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const inputTokens = typeof u['input_tokens'] === 'number' ? u['input_tokens'] : null;
  const outputTokens = typeof u['output_tokens'] === 'number' ? u['output_tokens'] : null;
  const totalTokens =
    typeof u['total_tokens'] === 'number'
      ? u['total_tokens']
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;

  const outputDetails =
    u['output_tokens_details'] && typeof u['output_tokens_details'] === 'object'
      ? (u['output_tokens_details'] as Record<string, unknown>)
      : undefined;
  const inputDetails =
    u['input_tokens_details'] && typeof u['input_tokens_details'] === 'object'
      ? (u['input_tokens_details'] as Record<string, unknown>)
      : undefined;

  const reasoningTokens =
    typeof outputDetails?.['reasoning_tokens'] === 'number'
      ? outputDetails['reasoning_tokens']
      : null;
  const cachedInputTokens =
    typeof inputDetails?.['cached_tokens'] === 'number' ? inputDetails['cached_tokens'] : null;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    reasoningTokens,
    cachedInputTokens,
  };
}

function mapResponsesFinishReason(
  status: unknown,
  incompleteDetails: unknown,
  hasToolCalls: boolean,
): FinishReason {
  if (hasToolCalls) return 'tool_calls';
  if (status === 'completed') return 'stop';
  if (status === 'failed') return 'error';
  if (status === 'incomplete') {
    if (incompleteDetails && typeof incompleteDetails === 'object') {
      const reason = (incompleteDetails as Record<string, unknown>)['reason'];
      if (reason === 'max_output_tokens') return 'length';
      if (reason === 'content_filter') return 'content_filter';
    }
    return 'length';
  }
  return 'unknown';
}

function mapResponsesInput(request: NormalizedChatRequest): Array<Record<string, unknown>> {
  const inputItems: Array<Record<string, unknown>> = [];

  for (const msg of request.messages) {
    if (typeof msg.content === 'string') {
      if (msg.role === 'tool') {
        inputItems.push({
          type: 'function_call_output',
          call_id: msg.toolCallId ?? '',
          output: msg.content,
        });
        continue;
      }

      if (msg.content.length > 0 || !msg.toolCalls?.length) {
        inputItems.push({
          role: msg.role,
          content: msg.content,
        });
      }

      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        for (const tc of msg.toolCalls) {
          inputItems.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.name,
            arguments: tc.argumentsJson,
          });
        }
      }
      continue;
    }

    const parts: Array<Record<string, unknown>> = [];
    const extraItems: Array<Record<string, unknown>> = [];

    for (const part of msg.content) {
      if (part.type === 'text') {
        parts.push({
          type: msg.role === 'assistant' ? 'output_text' : 'input_text',
          text: part.text,
        });
      } else if (part.type === 'image_url') {
        parts.push({
          type: 'input_image',
          image_url: part.url,
        });
      } else if (part.type === 'tool_use') {
        extraItems.push({
          type: 'function_call',
          call_id: part.id,
          name: part.name,
          arguments: JSON.stringify(part.input),
        });
      } else if (part.type === 'tool_result') {
        extraItems.push({
          type: 'function_call_output',
          call_id: part.toolCallId,
          output: part.content,
        });
      }
    }

    if (parts.length > 0) {
      inputItems.push({
        role: msg.role,
        content: parts,
      });
    }
    inputItems.push(...extraItems);
  }

  return inputItems;
}

export function buildOpenAiResponsesPayload(
  request: NormalizedChatRequest,
  stream: boolean,
): Record<string, unknown> {
  const params = request.parameters ?? { stream };
  const payload: Record<string, unknown> = {
    model: request.modelKey,
    input: mapResponsesInput(request),
  };

  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    payload['instructions'] = request.systemPrompt;
  }

  if (request.tools && request.tools.length > 0) {
    payload['tools'] = request.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.parameters,
    }));
  }

  if (params.temperature !== undefined) payload['temperature'] = params.temperature;
  if (params.topP !== undefined) payload['top_p'] = params.topP;
  if (params.maxTokens !== undefined) payload['max_output_tokens'] = params.maxTokens;
  if (params.reasoningEffort !== undefined) {
    payload['reasoning'] = { effort: params.reasoningEffort };
  }
  if (params.jsonMode) {
    payload['text'] = { format: { type: 'json_object' } };
  }

  if (params.extraParams) {
    Object.assign(payload, params.extraParams);
  }

  payload['stream'] = stream;
  return payload;
}

function extractResponseOutput(data: Record<string, unknown>): {
  content: string;
  reasoningContent: string | null;
  toolCalls: ToolCall[];
} {
  let content = '';
  let reasoning = '';
  const toolCalls: ToolCall[] = [];

  if (Array.isArray(data['output'])) {
    for (const itemRaw of data['output']) {
      if (!itemRaw || typeof itemRaw !== 'object') continue;
      const item = itemRaw as Record<string, unknown>;
      const itemType = item['type'];

      if (itemType === 'message' && Array.isArray(item['content'])) {
        for (const partRaw of item['content']) {
          if (!partRaw || typeof partRaw !== 'object') continue;
          const part = partRaw as Record<string, unknown>;
          if (part['type'] === 'output_text' || part['type'] === 'text') {
            if (typeof part['text'] === 'string') {
              content += part['text'];
            } else if (
              part['text'] &&
              typeof part['text'] === 'object' &&
              typeof (part['text'] as Record<string, unknown>)['value'] === 'string'
            ) {
              content += (part['text'] as Record<string, unknown>)['value'] as string;
            }
          }
        }
      } else if (itemType === 'reasoning') {
        const summaryList = Array.isArray(item['summary']) ? item['summary'] : [];
        for (const sRaw of summaryList) {
          if (sRaw && typeof sRaw === 'object' && typeof (sRaw as Record<string, unknown>)['text'] === 'string') {
            reasoning += (sRaw as Record<string, unknown>)['text'] as string;
          }
        }
      } else if (itemType === 'function_call') {
        if (typeof item['name'] === 'string') {
          toolCalls.push({
            id:
              (typeof item['call_id'] === 'string' && item['call_id']) ||
              (typeof item['id'] === 'string' && item['id']) ||
              crypto.randomUUID(),
            name: item['name'],
            argumentsJson: typeof item['arguments'] === 'string' ? item['arguments'] : '{}',
          });
        }
      }
    }
  }

  if (!content && typeof data['output_text'] === 'string') {
    content = data['output_text'];
  }

  return {
    content,
    reasoningContent: reasoning.length > 0 ? reasoning : null,
    toolCalls,
  };
}

function getOpenAiProtocolDefaults(provider: AdapterProviderConfig): HeaderMap {
  const defaults: HeaderMap = {};
  if (provider.organizationId) {
    defaults['OpenAI-Organization'] = provider.organizationId;
  }
  return defaults;
}

export class OpenAiResponsesAdapter implements ProviderAdapter {
  readonly protocol = 'openai_responses' as const;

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
    const endpoint = joinEndpointUrl(normalizedBase, '/responses', ctx.provider);
    const headers = this.buildHeaders(ctx.provider, request.customHeaders);
    const payload = buildOpenAiResponsesPayload(request, false);
    const secretsToRedact = ctx.provider.apiKey ? [ctx.provider.apiKey] : [];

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
        const u = data ? extractResponsesUsage(data['usage']) : undefined;
        return u ? { inputTokens: u.inputTokens ?? null, outputTokens: u.outputTokens ?? null } : undefined;
      },
    });

    const data = response.data;
    if (!data || typeof data !== 'object') {
      throw new ProviderAdapterError({
        code: 'INVALID_RESPONSES_PAYLOAD',
        category: 'parse_error',
        message: 'OpenAI Responses API returned empty or invalid payload',
        statusCode: response.status,
        retryable: false,
      });
    }

    if (data['status'] === 'failed' || (data['error'] && data['error'] !== null)) {
      throw new ProviderAdapterError(
        classifyHttpResponseError({
          status: response.status >= 400 ? response.status : 500,
          parsedBody: data,
          headers: response.headers,
          endpoint,
          protocol: this.protocol,
          secretsToRedact,
        }),
      );
    }

    if (!Array.isArray(data['output']) && typeof data['output_text'] !== 'string') {
      throw new ProviderAdapterError({
        code: 'INVALID_RESPONSES_PAYLOAD',
        category: 'parse_error',
        message: 'OpenAI Responses API payload is missing output or output_text',
        statusCode: response.status,
        retryable: false,
      });
    }

    const { content, reasoningContent, toolCalls } = extractResponseOutput(data);
    const usage = extractResponsesUsage(data['usage']) ?? {};
    const finishReason = mapResponsesFinishReason(
      data['status'],
      data['incomplete_details'],
      toolCalls.length > 0,
    );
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
    const endpoint = joinEndpointUrl(normalizedBase, '/responses', ctx.provider);
    const headers = buildAdapterHeaders(ctx.provider, {
      protocolDefaults: getOpenAiProtocolDefaults(ctx.provider),
      extraHeaders: request.customHeaders,
      includeContentType: true,
      accept: 'text/event-stream',
    });
    const payload = buildOpenAiResponsesPayload(request, true);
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
    const toolCallsByOutputIndex = new Map<
      number,
      { id: string; name: string; argumentsJson: string; toolIndex: number }
    >();
    let nextToolIndex = 0;

    try {
      for await (const { frame, receivedAtMs } of stream.frames) {
        const rawData = frame.data.trim();
        if (!rawData) continue;
        if (rawData === '[DONE]') break;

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

        if (eventType === 'response.created' || eventType === 'response.in_progress') {
          const resp = parsed['response'] as Record<string, unknown> | undefined;
          if (resp && typeof resp['id'] === 'string') {
            responseId = resp['id'];
          }
          continue;
        }

        if (eventType === 'response.output_text.delta') {
          const deltaText = typeof parsed['delta'] === 'string' ? parsed['delta'] : '';
          if (deltaText.length > 0) {
            if (ttftMs === null) {
              ttftMs = receivedAtMs;
              stream.metrics.ttftMs = ttftMs;
            }
            contentAcc += deltaText;
            yield {
              type: 'delta',
              text: deltaText,
              index: typeof parsed['output_index'] === 'number' ? parsed['output_index'] : 0,
            };
          }
          continue;
        }

        if (
          eventType === 'response.reasoning_summary_text.delta' ||
          eventType === 'response.reasoning_text.delta' ||
          eventType === 'response.reasoning.delta'
        ) {
          const deltaText = typeof parsed['delta'] === 'string' ? parsed['delta'] : '';
          if (deltaText.length > 0) {
            if (ttftMs === null) {
              ttftMs = receivedAtMs;
              stream.metrics.ttftMs = ttftMs;
            }
            reasoningAcc += deltaText;
            yield {
              type: 'reasoning_delta',
              text: deltaText,
              index: typeof parsed['output_index'] === 'number' ? parsed['output_index'] : 0,
            };
          }
          continue;
        }

        if (eventType === 'response.output_item.added') {
          const item = parsed['item'] as Record<string, unknown> | undefined;
          const outputIdx = typeof parsed['output_index'] === 'number' ? parsed['output_index'] : 0;
          if (item && item['type'] === 'function_call') {
            const toolIdx = nextToolIndex++;
            const callId =
              (typeof item['call_id'] === 'string' && item['call_id']) ||
              (typeof item['id'] === 'string' && item['id']) ||
              `call_${toolIdx}`;
            const name = typeof item['name'] === 'string' ? item['name'] : '';
            toolCallsByOutputIndex.set(outputIdx, {
              id: callId,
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
              id: callId,
              name,
              argumentsDelta: '',
            };
          }
          continue;
        }

        if (eventType === 'response.function_call_arguments.delta') {
          const outputIdx = typeof parsed['output_index'] === 'number' ? parsed['output_index'] : 0;
          const argsDelta = typeof parsed['delta'] === 'string' ? parsed['delta'] : '';
          let entry = toolCallsByOutputIndex.get(outputIdx);
          if (!entry) {
            const toolIdx = nextToolIndex++;
            entry = {
              id: typeof parsed['item_id'] === 'string' ? parsed['item_id'] : `call_${toolIdx}`,
              name: '',
              argumentsJson: '',
              toolIndex: toolIdx,
            };
            toolCallsByOutputIndex.set(outputIdx, entry);
          }
          entry.argumentsJson += argsDelta;
          if (ttftMs === null) {
            ttftMs = receivedAtMs;
            stream.metrics.ttftMs = ttftMs;
          }
          yield {
            type: 'tool_call_delta',
            index: entry.toolIndex,
            argumentsDelta: argsDelta,
          };
          continue;
        }

        if (eventType === 'response.completed') {
          const resp = (parsed['response'] ?? parsed) as Record<string, unknown>;
          if (typeof resp['id'] === 'string') {
            responseId = resp['id'];
          }
          const completedUsage = extractResponsesUsage(resp['usage']);
          if (completedUsage) {
            usage = completedUsage;
            stream.metrics.inputTokens = completedUsage.inputTokens ?? null;
            stream.metrics.outputTokens = completedUsage.outputTokens ?? null;
            yield { type: 'usage', usage: completedUsage };
          }
          const extracted = extractResponseOutput(resp);
          if (!contentAcc && extracted.content) {
            contentAcc = extracted.content;
          }
          if (!reasoningAcc && extracted.reasoningContent) {
            reasoningAcc = extracted.reasoningContent;
          }
          finishReason = mapResponsesFinishReason(
            resp['status'] ?? 'completed',
            resp['incomplete_details'],
            toolCallsByOutputIndex.size > 0 || extracted.toolCalls.length > 0,
          );
          break;
        }

        if (eventType === 'response.failed' || eventType === 'error') {
          const respObj =
            parsed['response'] && typeof parsed['response'] === 'object'
              ? (parsed['response'] as Record<string, unknown>)
              : parsed;
          const normalized = classifyHttpResponseError({
            status: stream.status >= 400 ? stream.status : 500,
            parsedBody: respObj,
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
      const toolCalls: ToolCall[] = Array.from(toolCallsByOutputIndex.values())
        .sort((a, b) => a.toolIndex - b.toolIndex)
        .map(({ id, name, argumentsJson }) => ({ id, name, argumentsJson }));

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
