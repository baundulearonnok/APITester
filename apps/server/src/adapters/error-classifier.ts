import type { ErrorCategory, NormalizedError, ProtocolFamily } from '@apitester/shared';
import { redactTextSecrets, redactValue } from '../security/masking.js';
import { SsrfBlockedError } from '../security/ssrf.js';

export interface ClassifyErrorContext {
  statusCode?: number;
  endpoint?: string;
  protocol?: ProtocolFamily;
  requestId?: string;
  isTimeout?: boolean;
  aborted?: boolean;
  isParseError?: boolean;
  secretsToRedact?: Array<string | null | undefined>;
}

export interface HttpErrorClassificationInput {
  status: number;
  bodyText?: string;
  parsedBody?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  endpoint?: string;
  protocol?: ProtocolFamily;
  secretsToRedact?: Array<string | null | undefined>;
}

export class ProviderAdapterError extends Error {
  readonly normalized: NormalizedError;

  constructor(normalized: NormalizedError, options?: { cause?: unknown }) {
    super(normalized.message, options);
    this.name = 'ProviderAdapterError';
    this.normalized = normalized;
  }
}

const NETWORK_TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNABORTED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

const TLS_ERROR_CODES = new Set([
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

export function scrubSecrets(
  text: string,
  secretsToRedact?: Array<string | null | undefined>,
): string {
  let cleaned = redactTextSecrets(text);
  if (secretsToRedact) {
    for (const secret of secretsToRedact) {
      if (secret && secret.trim().length > 0) {
        cleaned = cleaned.split(secret).join('[REDACTED]');
        cleaned = cleaned.split(secret.trim()).join('[REDACTED]');
      }
    }
  }
  return cleaned;
}

function scrubRawDetails(
  details: Record<string, unknown> | undefined,
  secretsToRedact?: Array<string | null | undefined>,
): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const redacted = redactValue(details) as Record<string, unknown>;
  if (!secretsToRedact || secretsToRedact.every((s) => !s || !s.trim())) {
    return redacted;
  }
  try {
    const serialized = JSON.stringify(redacted);
    const scrubbed = scrubSecrets(serialized, secretsToRedact);
    return JSON.parse(scrubbed) as Record<string, unknown>;
  } catch {
    return redacted;
  }
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function extractProviderErrorFields(
  parsedBody: unknown,
  bodyText?: string,
): { message?: string; providerCode?: string; providerType?: string; requestId?: string } {
  if (parsedBody && typeof parsedBody === 'object') {
    const record = parsedBody as Record<string, unknown>;
    const errObj =
      record['error'] && typeof record['error'] === 'object'
        ? (record['error'] as Record<string, unknown>)
        : undefined;

    const message =
      (typeof errObj?.['message'] === 'string' && errObj['message']) ||
      (typeof record['message'] === 'string' && record['message']) ||
      (typeof record['detail'] === 'string' && record['detail']) ||
      (typeof record['error'] === 'string' && record['error']) ||
      undefined;

    const providerCode =
      (typeof errObj?.['code'] === 'string' && errObj['code']) ||
      (typeof errObj?.['type'] === 'string' && errObj['type']) ||
      (typeof record['code'] === 'string' && record['code']) ||
      (typeof record['type'] === 'string' && record['type']) ||
      undefined;

    const providerType =
      (typeof errObj?.['type'] === 'string' && errObj['type']) ||
      (typeof record['type'] === 'string' && record['type']) ||
      undefined;

    const requestId =
      (typeof record['request_id'] === 'string' && record['request_id']) ||
      (typeof errObj?.['request_id'] === 'string' && errObj['request_id']) ||
      undefined;

    return { message, providerCode, providerType, requestId };
  }

  if (bodyText && bodyText.trim()) {
    return { message: bodyText.trim().slice(0, 500) };
  }

  return {};
}

function matchesAny(haystack: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(haystack));
}

export function classifyHttpResponseError(input: HttpErrorClassificationInput): NormalizedError {
  const { status, bodyText, parsedBody, headers, endpoint, protocol, secretsToRedact } = input;
  const extracted = extractProviderErrorFields(parsedBody, bodyText);
  const requestId =
    extracted.requestId ||
    getHeaderCaseInsensitive(headers, 'x-request-id') ||
    getHeaderCaseInsensitive(headers, 'request-id') ||
    getHeaderCaseInsensitive(headers, 'anthropic-request-id') ||
    getHeaderCaseInsensitive(headers, 'cf-ray');

  const rawMessage = extracted.message || `Provider returned HTTP ${status}`;
  const combined = `${extracted.providerCode ?? ''} ${extracted.providerType ?? ''} ${rawMessage}`.toLowerCase();

  let category: ErrorCategory = 'unknown';
  let code = `HTTP_${status}`;
  let retryable = false;
  let remediationHint: string | undefined;

  // 1. Quota / billing (can arrive as 402, 403, or 429)
  if (
    status === 402 ||
    matchesAny(combined, [
      /insufficient_quota/,
      /exceeded your current quota/,
      /\bquota\b/,
      /\bbilling\b/,
      /credit balance/,
      /out of credits/,
      /payment required/,
      /top[\s-]?up/,
      /\bbalance\b/,
      /insufficient.*(funds|balance|credits?)/,
      /requires at least one/,
      /no credits?\b/,
      /add credits?/,
    ])
  ) {
    category = 'quota';
    code = 'QUOTA_EXCEEDED';
    retryable = false;
    remediationHint =
      'This account or model has no remaining credit/balance. Top up with the provider or switch to another model.';
  }
  // 2. Rate limit
  else if (
    status === 429 ||
    matchesAny(combined, [/rate_limit/, /rate limit/, /too many requests/, /overloaded_error/])
  ) {
    category = 'rate_limit';
    code = 'RATE_LIMITED';
    retryable = true;
    remediationHint = 'Wait briefly and retry, or lower request concurrency.';
  }
  // 3. Auth (401 / 403 or explicit auth errors)
  else if (
    status === 401 ||
    status === 403 ||
    matchesAny(combined, [
      /invalid_api_key/,
      /authentication_error/,
      /permission_error/,
      /invalid x-api-key/,
      /incorrect api key/,
      /unauthorized/,
      /forbidden/,
      /missing.*api.?key/,
      /invalid.*api.?key/,
    ])
  ) {
    category = 'auth';
    code = status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED';
    retryable = false;
    remediationHint = 'Verify the API key, auth scheme, and required organization/version headers.';
  }
  // 4. Model not found (can arrive as 400 or 404)
  else if (
    extracted.providerCode === 'model_not_found' ||
    matchesAny(combined, [
      /model_not_found/,
      /model .* not found/,
      /model .* does not exist/,
      /unknown model/,
      /no such model/,
      /invalid model/,
      /does not have access to model/,
    ]) ||
    (extracted.providerType === 'not_found_error' && /\bmodel\b/i.test(combined))
  ) {
    category = 'model_not_found';
    code = 'MODEL_NOT_FOUND';
    retryable = false;
    remediationHint = 'Confirm the model key exists on this provider and is enabled for your account.';
  }
  // 5. Unsupported endpoint / method / protocol (404/405/501 when not model_not_found)
  else if (
    status === 404 ||
    status === 405 ||
    status === 501 ||
    matchesAny(combined, [
      /unsupported endpoint/,
      /unknown endpoint/,
      /unrecognized request url/,
      /not implemented/,
      /method not allowed/,
      /invalid url/,
    ])
  ) {
    category = 'unsupported';
    code = 'UNSUPPORTED_ENDPOINT';
    retryable = false;
    remediationHint =
      'Check the base URL and selected protocol family; this endpoint is not supported by the target server.';
  }
  // 6. Timeout HTTP status
  else if (status === 408 || status === 504) {
    category = 'timeout';
    code = status === 504 ? 'GATEWAY_TIMEOUT' : 'REQUEST_TIMEOUT';
    retryable = true;
    remediationHint = 'Increase timeoutMs or retry the request.';
  }
  // 7. Invalid request (400 / 413 / 422, including context length exceeded)
  else if (status === 400 || status === 413 || status === 422) {
    category = 'invalid_request';
    if (
      matchesAny(combined, [
        /context_length_exceeded/,
        /maximum context length/,
        /too many tokens/,
        /prompt is too long/,
        /token limit/,
        /context window/,
      ])
    ) {
      code = 'CONTEXT_LENGTH_EXCEEDED';
      remediationHint = 'Reduce message history, system prompt, or maxTokens to fit within the model context window.';
    } else {
      code = 'INVALID_REQUEST';
      remediationHint = 'Check request parameters, message format, and model compatibility.';
    }
    retryable = false;
  }
  // 8. Server errors (5xx)
  else if (status >= 500 && status <= 599) {
    category = 'server_error';
    code = 'PROVIDER_SERVER_ERROR';
    retryable = true;
    remediationHint = 'The upstream provider encountered a temporary error. Try again shortly.';
  }

  const safeMessage = scrubSecrets(rawMessage, secretsToRedact) || `HTTP ${status}`;
  const rawDetails = scrubRawDetails(
    {
      endpoint,
      protocol,
      statusCode: status,
      ...(parsedBody && typeof parsedBody === 'object' ? { body: parsedBody } : {}),
    },
    secretsToRedact,
  );

  return {
    code,
    category,
    message: safeMessage,
    statusCode: status,
    providerCode: extracted.providerCode,
    requestId,
    retryable,
    remediationHint,
    rawDetails,
  };
}

const DEAD_MODEL_CATEGORIES = new Set<ErrorCategory>([
  'quota',
  'model_not_found',
  'unsupported',
]);

const NON_DEAD_CATEGORIES = new Set<ErrorCategory>([
  'aborted',
  'invalid_request',
  'validation_error',
  'encryption_error',
  'parse_error',
  'rate_limit',
  'timeout',
  'network',
  'server_error',
]);

/**
 * Returns true when an error means the model itself is unusable for this
 * account (quota/balance exhausted, missing, unsupported, or permission
 * denied with 403) and should be removed from the saved inventory.
 *
 * Transient failures (rate limits, timeouts, 5xx, network hiccups) and
 * account-wide 401 auth errors are deliberately NOT treated as dead models.
 */
export function isDeadModelError(error: NormalizedError | null | undefined): boolean {
  if (!error) return false;
  if (NON_DEAD_CATEGORIES.has(error.category)) return false;
  if (DEAD_MODEL_CATEGORIES.has(error.category)) return true;
  if (error.category === 'auth') {
    return error.statusCode === 403;
  }
  const status = error.statusCode ?? null;
  return status === 402 || status === 403 || status === 404 || status === 410;
}

function getErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record['code'] === 'string') return record['code'];
  if (record['cause'] && typeof record['cause'] === 'object') {
    const causeCode = (record['cause'] as Record<string, unknown>)['code'];
    if (typeof causeCode === 'string') return causeCode;
  }
  return undefined;
}

export function classifyError(
  input: unknown,
  context: ClassifyErrorContext = {},
): NormalizedError {
  const { secretsToRedact } = context;

  if (input instanceof ProviderAdapterError) {
    return {
      ...input.normalized,
      message: scrubSecrets(input.normalized.message, secretsToRedact),
      remediationHint: input.normalized.remediationHint
        ? scrubSecrets(input.normalized.remediationHint, secretsToRedact)
        : undefined,
      rawDetails: scrubRawDetails(input.normalized.rawDetails, secretsToRedact),
    };
  }

  if (input instanceof SsrfBlockedError) {
    return {
      code: 'SSRF_BLOCKED',
      category: 'ssrf_blocked',
      message: scrubSecrets(input.message, secretsToRedact),
      retryable: false,
      remediationHint:
        'Use a public HTTPS endpoint or enable allowPrivateNetwork for trusted local/LAN providers.',
      rawDetails: scrubRawDetails({ reason: input.reason, url: input.url }, secretsToRedact),
    };
  }

  if (context.statusCode !== undefined && context.statusCode >= 400) {
    const message = input instanceof Error ? input.message : String(input ?? '');
    return classifyHttpResponseError({
      status: context.statusCode,
      bodyText: message,
      endpoint: context.endpoint,
      protocol: context.protocol,
      secretsToRedact,
    });
  }

  const errName = input instanceof Error ? input.name : '';
  const errCode = getErrorCode(input);
  const rawMessage = input instanceof Error ? input.message : String(input ?? 'Unknown error');
  const safeMessage = scrubSecrets(rawMessage, secretsToRedact);

  if (
    context.isTimeout ||
    errName === 'TimeoutError' ||
    (errCode && NETWORK_TIMEOUT_CODES.has(errCode))
  ) {
    return {
      code: errCode || 'REQUEST_TIMEOUT',
      category: 'timeout',
      message: safeMessage || 'Request timed out',
      requestId: context.requestId,
      retryable: true,
      remediationHint: 'Increase provider timeoutMs or verify network responsiveness.',
    };
  }

  if (
    context.aborted ||
    errName === 'AbortError' ||
    errCode === 'ABORT_ERR' ||
    /aborted|stream interrupted/i.test(rawMessage)
  ) {
    return {
      code: 'STREAM_ABORTED',
      category: 'aborted',
      message: safeMessage || 'Request or stream was aborted',
      requestId: context.requestId,
      retryable: false,
    };
  }

  if (context.isParseError || input instanceof SyntaxError) {
    return {
      code: 'PARSE_ERROR',
      category: 'parse_error',
      message: safeMessage || 'Failed to parse provider response',
      requestId: context.requestId,
      retryable: false,
      remediationHint: 'Verify that the provider URL points to a compatible JSON/SSE API endpoint.',
    };
  }

  if (
    (errCode && NETWORK_ERROR_CODES.has(errCode)) ||
    /fetch failed|econnrefused|enotfound|econnreset|socket hang up|certificate/i.test(rawMessage)
  ) {
    const isTls = Boolean(errCode && TLS_ERROR_CODES.has(errCode)) || /certificate|tls|ssl/i.test(rawMessage);
    return {
      code: errCode || 'NETWORK_ERROR',
      category: 'network',
      message: safeMessage || 'Network connection failed',
      requestId: context.requestId,
      retryable: !isTls,
      remediationHint: isTls
        ? 'TLS verification failed. Check the certificate or disable tlsVerify only for trusted self-signed endpoints.'
        : 'Verify the base URL, port, and network reachability.',
    };
  }

  return {
    code: errCode || 'UNKNOWN_ERROR',
    category: 'unknown',
    message: safeMessage || 'Unknown adapter error',
    requestId: context.requestId,
    retryable: false,
    rawDetails: scrubRawDetails(
      context.endpoint || context.protocol
        ? { endpoint: context.endpoint, protocol: context.protocol }
        : undefined,
      secretsToRedact,
    ),
  };
}
