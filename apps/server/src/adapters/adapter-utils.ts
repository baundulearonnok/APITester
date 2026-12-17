import type {
  HeaderMap,
  ModelDiscoveryResult,
  ModelRecord,
  ProtocolFamily,
  ProviderDiagnosticResult,
  RequestType,
  TimingMetrics,
} from '@apitester/shared';
import {
  ProviderAdapterError,
  classifyError,
} from './error-classifier.js';
import {
  computeTokensPerSec,
  requestJson,
  type HttpLogContext,
} from './http-client.js';
import type { AdapterExecutionContext, AdapterProviderConfig } from './types.js';

const ENDPOINT_SUFFIXES = [
  '/chat/completions',
  '/completions',
  '/responses',
  '/messages',
  '/models',
] as const;

export function normalizeProviderBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ProviderAdapterError({
      code: 'INVALID_BASE_URL',
      category: 'invalid_request',
      message: `Invalid provider base URL: "${trimmed}"`,
      retryable: false,
      remediationHint: 'Provide a valid HTTP or HTTPS base URL such as https://api.openai.com/v1.',
    });
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');

  // Strip known endpoint suffixes so users pasting full endpoint URLs don't get duplicated paths.
  let stripped = true;
  while (stripped) {
    stripped = false;
    const lowerPath = pathname.toLowerCase();
    for (const suffix of ENDPOINT_SUFFIXES) {
      if (lowerPath.endsWith(suffix)) {
        pathname = pathname.slice(0, pathname.length - suffix.length).replace(/\/+$/, '');
        stripped = true;
        break;
      }
    }
  }

  // Collapse accidental duplicate trailing /v1/v1 segments.
  pathname = pathname.replace(/(?:\/v1){2,}$/i, '/v1');

  // Bare host URLs (e.g. https://api.openai.com or https://api.anthropic.com) normalize to /v1.
  if (pathname === '' || pathname === '/') {
    pathname = '/v1';
  }

  return `${parsed.origin}${pathname}`;
}

export function joinEndpointUrl(
  normalizedBaseUrl: string,
  suffix: string,
  provider?: Pick<AdapterProviderConfig, 'authScheme' | 'authHeaderName' | 'apiKey'>,
): string {
  const cleanBase = normalizedBaseUrl.replace(/\/+$/, '');
  const cleanSuffix = suffix.startsWith('/') ? suffix : `/${suffix}`;
  const fullUrl = cleanBase.toLowerCase().endsWith(cleanSuffix.toLowerCase())
    ? cleanBase
    : `${cleanBase}${cleanSuffix}`;

  if (provider?.authScheme === 'query_param' && provider.apiKey) {
    const url = new URL(fullUrl);
    const paramName = provider.authHeaderName?.trim() || 'key';
    url.searchParams.set(paramName, provider.apiKey);
    return url.toString();
  }

  return fullUrl;
}

export function buildAuthHeaders(provider: AdapterProviderConfig): HeaderMap {
  const apiKey = provider.apiKey?.trim();
  if (!apiKey || provider.authScheme === 'none' || provider.authScheme === 'query_param') {
    return {};
  }

  switch (provider.authScheme) {
    case 'bearer':
      return {
        Authorization: apiKey.toLowerCase().startsWith('bearer ') ? apiKey : `Bearer ${apiKey}`,
      };
    case 'x_api_key':
      return {
        'x-api-key': apiKey,
      };
    case 'api_key_header':
      return {
        [provider.authHeaderName?.trim() || 'api-key']: apiKey,
      };
    case 'custom_header':
      return {
        [provider.authHeaderName?.trim() || 'Authorization']: apiKey,
      };
    default:
      return {};
  }
}

function setHeaderCaseInsensitive(target: HeaderMap, key: string, value: string): void {
  const lower = key.toLowerCase();
  for (const existingKey of Object.keys(target)) {
    if (existingKey.toLowerCase() === lower && existingKey !== key) {
      delete target[existingKey];
    }
  }
  target[key] = value;
}

export function mergeHeadersCaseInsensitive(...maps: Array<HeaderMap | undefined>): HeaderMap {
  const result: HeaderMap = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [k, v] of Object.entries(map)) {
      if (v !== undefined) {
        setHeaderCaseInsensitive(result, k, v);
      }
    }
  }
  return result;
}

export function buildAdapterHeaders(
  provider: AdapterProviderConfig,
  options: {
    protocolDefaults?: HeaderMap;
    extraHeaders?: HeaderMap;
    accept?: string;
    includeContentType?: boolean;
  } = {},
): HeaderMap {
  const baseHeaders: HeaderMap = {};
  if (options.includeContentType) {
    baseHeaders['Content-Type'] = 'application/json';
  }
  if (options.accept) {
    baseHeaders['Accept'] = options.accept;
  }

  return mergeHeadersCaseInsensitive(
    baseHeaders,
    options.protocolDefaults,
    buildAuthHeaders(provider),
    provider.customHeaders,
    options.extraHeaders,
  );
}

export function buildLogContext(
  ctx: AdapterExecutionContext,
  requestType: RequestType,
  modelKey?: string,
): HttpLogContext {
  return {
    requestLogs: ctx.requestLogs,
    providerId: ctx.provider.id,
    modelId: ctx.modelId ?? null,
    modelKey: modelKey ?? null,
    conversationId: ctx.conversationId ?? null,
    requestType,
    secretsToRedact: ctx.provider.apiKey ? [ctx.provider.apiKey] : [],
  };
}

export function computeSafeTiming(
  startedAt: string,
  totalLatencyMs: number,
  ttftMs: number | null,
  outputTokens?: number | null,
): TimingMetrics {
  return {
    startedAt,
    ttftMs: ttftMs ?? totalLatencyMs,
    totalLatencyMs,
    tokensPerSec: computeTokensPerSec(outputTokens, totalLatencyMs),
  };
}

export function parseModelsPayload(data: unknown, providerId: string): ModelRecord[] {
  const now = new Date().toISOString();
  let items: unknown[] = [];

  if (Array.isArray(data)) {
    items = data;
  } else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj['data'])) {
      items = obj['data'];
    } else if (Array.isArray(obj['models'])) {
      items = obj['models'];
    }
  }

  const seen = new Set<string>();
  const models: ModelRecord[] = [];

  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawId =
      (typeof rec['id'] === 'string' && rec['id']) ||
      (typeof rec['name'] === 'string' && rec['name']) ||
      (typeof rec['model'] === 'string' && rec['model']);
    if (!rawId) continue;

    const modelKey = rawId.trim();
    if (!modelKey || seen.has(modelKey)) continue;
    seen.add(modelKey);

    const displayName =
      (typeof rec['display_name'] === 'string' && rec['display_name'].trim()) ||
      (typeof rec['name'] === 'string' && rec['name'].trim()) ||
      modelKey;

    const contextWindow =
      typeof rec['context_window'] === 'number' && rec['context_window'] > 0
        ? Math.floor(rec['context_window'])
        : typeof rec['context_length'] === 'number' && rec['context_length'] > 0
          ? Math.floor(rec['context_length'])
          : null;

    const maxOutputTokens =
      typeof rec['max_output_tokens'] === 'number' && rec['max_output_tokens'] > 0
        ? Math.floor(rec['max_output_tokens'])
        : typeof rec['max_tokens'] === 'number' && rec['max_tokens'] > 0
          ? Math.floor(rec['max_tokens'])
          : null;

    const tags: string[] = [];
    if (typeof rec['owned_by'] === 'string' && rec['owned_by'].trim()) {
      tags.push(rec['owned_by'].trim());
    }

    models.push({
      id: `${providerId}:${modelKey}`,
      providerId,
      modelKey,
      displayName,
      source: 'discovered',
      contextWindow,
      maxOutputTokens,
      capabilities: {
        chat: true,
        streaming: true,
      },
      pricingInputPer1M: null,
      pricingOutputPer1M: null,
      tags,
      enabled: true,
      isFavorite: false,
      lastUsedAt: null,
      discoveredAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  return models;
}

export async function runStandardModelsDiscovery(params: {
  protocol: ProtocolFamily;
  ctx: AdapterExecutionContext;
  headers: HeaderMap;
  requestType?: RequestType;
}): Promise<ModelDiscoveryResult> {
  const { protocol, ctx, headers, requestType = 'discover_models' } = params;
  const startPerf = performance.now();
  const normalizedBaseUrl = normalizeProviderBaseUrl(ctx.provider.baseUrl);
  const endpoint = joinEndpointUrl(normalizedBaseUrl, '/models', ctx.provider);

  try {
    const response = await requestJson<unknown>({
      method: 'GET',
      url: endpoint,
      headers,
      allowPrivateNetwork: ctx.provider.allowPrivateNetwork ?? false,
      tlsVerify: ctx.provider.tlsVerify ?? true,
      timeoutMs: ctx.timeoutMs ?? ctx.provider.timeoutMs,
      maxRetries: ctx.maxRetries,
      retryBaseDelayMs: ctx.retryBaseDelayMs,
      signal: ctx.signal,
      protocol,
      idempotentRetry: true,
      logContext: buildLogContext(ctx, requestType),
    });

    if (
      response.data === null ||
      (typeof response.data !== 'object' && !Array.isArray(response.data))
    ) {
      const parseErr = classifyError(new SyntaxError('Models response is not a JSON object or array'), {
        isParseError: true,
        endpoint,
        protocol,
        secretsToRedact: ctx.provider.apiKey ? [ctx.provider.apiKey] : [],
      });
      return {
        providerId: ctx.provider.id,
        protocol,
        endpoint,
        models: [],
        latencyMs: response.timing.totalLatencyMs,
        rawCount: 0,
        error: parseErr,
      };
    }

    const models = parseModelsPayload(response.data, ctx.provider.id);
    return {
      providerId: ctx.provider.id,
      protocol,
      endpoint,
      models,
      latencyMs: response.timing.totalLatencyMs,
      rawCount: models.length,
      error: null,
    };
  } catch (err) {
    const latencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
    const normalized = classifyError(err, {
      endpoint,
      protocol,
      secretsToRedact: ctx.provider.apiKey ? [ctx.provider.apiKey] : [],
    });
    return {
      providerId: ctx.provider.id,
      protocol,
      endpoint,
      models: [],
      latencyMs,
      rawCount: 0,
      error: normalized,
    };
  }
}

export async function runStandardHealthCheck(params: {
  protocol: ProtocolFamily;
  ctx: AdapterExecutionContext;
  headers: HeaderMap;
}): Promise<ProviderDiagnosticResult> {
  const discovery = await runStandardModelsDiscovery({
    protocol: params.protocol,
    ctx: params.ctx,
    headers: params.headers,
    requestType: 'health_check',
  });

  const checkedAt = new Date().toISOString();
  if (!discovery.error) {
    return {
      providerId: params.ctx.provider.id,
      status: discovery.latencyMs > 2500 ? 'degraded' : 'ok',
      reachable: true,
      authValid: true,
      latencyMs: discovery.latencyMs,
      httpStatus: 200,
      endpointTested: discovery.endpoint,
      discoveredModelsCount: discovery.models.length,
      error: null,
      checkedAt,
    };
  }

  const err = discovery.error;
  const reachable =
    err.category !== 'network' &&
    err.category !== 'timeout' &&
    err.category !== 'ssrf_blocked' &&
    err.category !== 'aborted';
  const authValid = err.category === 'auth' ? false : reachable ? null : null;

  return {
    providerId: params.ctx.provider.id,
    status: 'error',
    reachable,
    authValid,
    latencyMs: discovery.latencyMs,
    httpStatus: err.statusCode ?? null,
    endpointTested: discovery.endpoint,
    discoveredModelsCount: 0,
    error: err,
    checkedAt,
  };
}
