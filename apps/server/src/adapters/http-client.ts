import http from 'node:http';
import https from 'node:https';
import type {
  ErrorCategory,
  HeaderMap,
  ProtocolFamily,
  RequestType,
  SseEventFrame,
} from '@apitester/shared';
import type { RequestLogRepository } from '../db/repositories/interfaces.js';
import { redactHeaders, redactValue } from '../security/masking.js';
import { assertSafeOutboundUrl } from '../security/ssrf.js';
import {
  ProviderAdapterError,
  classifyError,
  classifyHttpResponseError,
  scrubSecrets,
} from './error-classifier.js';

export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
export const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_LOG_BODY_CHARS = 32_768;

const insecureHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
});

const strictHttpsAgent = new https.Agent({
  rejectUnauthorized: true,
  keepAlive: true,
});

export interface TargetUrlValidationOptions {
  allowPrivateNetwork?: boolean;
  resolveDns?: boolean;
}

export async function validateTargetUrl(
  rawUrl: string,
  options: TargetUrlValidationOptions = {},
): Promise<URL> {
  return assertSafeOutboundUrl(rawUrl, {
    allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    resolveDns: options.resolveDns ?? true,
  });
}

export interface HttpTimingMetrics {
  startedAt: string;
  connectionLatencyMs: number | null;
  headersLatencyMs: number | null;
  firstByteMs: number | null;
  totalLatencyMs: number;
}

export interface HttpLogContext {
  requestLogs?: RequestLogRepository;
  providerId?: string | null;
  modelId?: string | null;
  modelKey?: string | null;
  conversationId?: string | null;
  requestType: RequestType;
  secretsToRedact?: Array<string | null | undefined>;
}

export interface HttpRequestOptions<T = unknown> {
  method: 'GET' | 'POST' | 'HEAD';
  url: string;
  headers?: HeaderMap;
  body?: unknown;
  allowPrivateNetwork?: boolean;
  tlsVerify?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  idempotentRetry?: boolean;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  protocol?: ProtocolFamily;
  throwOnHttpError?: boolean;
  logContext?: HttpLogContext;
  extractLogUsage?: (
    data: T | null,
  ) => { inputTokens?: number | null; outputTokens?: number | null } | undefined;
}

export interface HttpJsonResponse<T = unknown> {
  status: number;
  headers: HeaderMap;
  bodyText: string;
  data: T | null;
  timing: HttpTimingMetrics;
}

export interface SseStreamMetrics {
  ttftMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  responsePreview?: string | null;
  errorCategory?: ErrorCategory | null;
  errorMessage?: string | null;
  success?: boolean;
}

export interface SseFrameWithTiming {
  frame: SseEventFrame;
  receivedAtMs: number;
}

export interface SseStreamResult {
  status: number;
  headers: HeaderMap;
  timing: HttpTimingMetrics;
  frames: AsyncIterable<SseFrameWithTiming>;
  metrics: SseStreamMetrics;
}

export function computeTokensPerSec(
  outputTokens: number | null | undefined,
  totalLatencyMs: number,
): number | null {
  if (outputTokens == null || outputTokens <= 0 || !Number.isFinite(totalLatencyMs) || totalLatencyMs <= 0) {
    return null;
  }
  const durationSec = Math.max(totalLatencyMs, 1) / 1000;
  return Math.round((outputTokens / durationSec) * 100) / 100;
}

function normalizeNodeHeaders(raw: http.IncomingHttpHeaders): HeaderMap {
  const out: HeaderMap = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    out[key] = Array.isArray(val) ? val.join(', ') : val;
  }
  return out;
}

function redactSerializedBody(
  body: unknown,
  secretsToRedact?: Array<string | null | undefined>,
): string | null {
  if (body === undefined || body === null) return null;
  let redactedStr: string;
  if (typeof body === 'string') {
    const val = redactValue(body);
    redactedStr = typeof val === 'string' ? val : JSON.stringify(val);
  } else {
    redactedStr = JSON.stringify(redactValue(body));
  }
  const scrubbed = scrubSecrets(redactedStr, secretsToRedact);
  return scrubbed.length > MAX_LOG_BODY_CHARS
    ? `${scrubbed.slice(0, MAX_LOG_BODY_CHARS)}...[truncated]`
    : scrubbed;
}

function redactHeadersSafely(
  headers: Record<string, string | string[] | undefined>,
  secretsToRedact?: Array<string | null | undefined>,
): Record<string, string> {
  const redacted = redactHeaders(headers);
  if (!secretsToRedact || secretsToRedact.length === 0) {
    return redacted;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(redacted)) {
    out[k] = scrubSecrets(v, secretsToRedact);
  }
  return out;
}

function safeRecordRequestLog(
  logContext: HttpLogContext | undefined,
  entry: {
    method: string;
    targetUrl: string;
    requestHeaders: HeaderMap;
    requestBody?: unknown;
    responseStatus?: number | null;
    responseHeaders?: HeaderMap;
    responseBody?: unknown;
    ttftMs?: number | null;
    totalLatencyMs?: number | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    success: boolean;
    errorCategory?: ErrorCategory | null;
    errorMessage?: string | null;
  },
): void {
  if (!logContext?.requestLogs) return;
  const secrets = logContext.secretsToRedact;
  const payload = {
    providerId: logContext.providerId ?? null,
    modelId: logContext.modelId ?? null,
    modelKey: logContext.modelKey ?? null,
    conversationId: logContext.conversationId ?? null,
    requestType: logContext.requestType,
    method: entry.method,
    targetUrl: scrubSecrets(entry.targetUrl, secrets),
    requestHeadersRedacted: redactHeadersSafely(entry.requestHeaders, secrets),
    requestBodyRedacted: redactSerializedBody(entry.requestBody, secrets),
    responseStatus: entry.responseStatus ?? null,
    responseHeadersRedacted: redactHeadersSafely(entry.responseHeaders ?? {}, secrets),
    responseBodyRedacted: redactSerializedBody(entry.responseBody, secrets),
    ttftMs: entry.ttftMs ?? null,
    totalLatencyMs: entry.totalLatencyMs ?? null,
    inputTokens: entry.inputTokens ?? null,
    outputTokens: entry.outputTokens ?? null,
    success: entry.success,
    errorCategory: entry.errorCategory ?? null,
    errorMessage: entry.errorMessage ? scrubSecrets(entry.errorMessage, secrets) : null,
  };
  try {
    logContext.requestLogs.create(payload);
  } catch {
    // Fallback when provider/model/conversation IDs refer to unsaved ad-hoc configs (FK constraint)
    try {
      logContext.requestLogs.create({
        ...payload,
        providerId: null,
        modelId: null,
        conversationId: null,
      });
    } catch {
      // Logging failures must not mask transport results
    }
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface RawResponseHandle {
  res: http.IncomingMessage;
  req: http.ClientRequest;
  timing: {
    startedAt: string;
    startPerf: number;
    connectionLatencyMs: number | null;
    headersLatencyMs: number | null;
  };
  cleanupTimeout: () => void;
  wasTimedOut: () => boolean;
  wasExternallyAborted: () => boolean;
}

async function openNodeHttpRequest(
  parsedUrl: URL,
  options: {
    method: 'GET' | 'POST' | 'HEAD';
    headers: HeaderMap;
    bodyString?: string;
    tlsVerify: boolean;
    timeoutMs: number;
    signal?: AbortSignal;
    protocol?: ProtocolFamily;
    secretsToRedact?: Array<string | null | undefined>;
  },
): Promise<RawResponseHandle> {
  const startedAt = new Date().toISOString();
  const startPerf = performance.now();
  let connectionLatencyMs: number | null = null;
  let timedOut = false;
  let externallyAborted = Boolean(options.signal?.aborted);

  if (externallyAborted) {
    throw new ProviderAdapterError(
      classifyError(new DOMException('Request aborted', 'AbortError'), {
        aborted: true,
        endpoint: parsedUrl.toString(),
        protocol: options.protocol,
        secretsToRedact: options.secretsToRedact,
      }),
    );
  }

  return new Promise<RawResponseHandle>((resolve, reject) => {
    const isHttps = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const agent = isHttps
      ? options.tlsVerify
        ? strictHttpsAgent
        : insecureHttpsAgent
      : undefined;

    const reqHeaders: Record<string, string> = { ...options.headers };
    if (options.bodyString !== undefined && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(options.bodyString, 'utf8'));
    }

    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      options.signal?.removeEventListener('abort', onExternalAbort);
    };

    const req = transport.request(
      parsedUrl,
      {
        method: options.method,
        headers: reqHeaders,
        agent,
      },
      (res) => {
        if (settled) return;
        settled = true;
        const headersLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
        resolve({
          res,
          req,
          timing: {
            startedAt,
            startPerf,
            connectionLatencyMs,
            headersLatencyMs,
          },
          cleanupTimeout: cleanup,
          wasTimedOut: () => timedOut,
          wasExternallyAborted: () => externallyAborted,
        });
      },
    );

    const onExternalAbort = () => {
      externallyAborted = true;
      req.destroy(new DOMException('Request aborted', 'AbortError'));
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    timeoutHandle = setTimeout(() => {
      timedOut = true;
      req.destroy(new DOMException(`Request timed out after ${options.timeoutMs}ms`, 'TimeoutError'));
    }, options.timeoutMs);

    req.on('socket', (socket) => {
      if (!socket.connecting) {
        connectionLatencyMs = 0;
        return;
      }
      const eventName = isHttps ? 'secureConnect' : 'connect';
      socket.once(eventName, () => {
        if (connectionLatencyMs === null) {
          connectionLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
        }
      });
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new ProviderAdapterError(
          classifyError(err, {
            isTimeout: timedOut,
            aborted: externallyAborted,
            endpoint: parsedUrl.toString(),
            protocol: options.protocol,
            secretsToRedact: options.secretsToRedact,
          }),
          { cause: err },
        ),
      );
    });

    if (options.bodyString !== undefined) {
      req.write(options.bodyString, 'utf8');
    }
    req.end();
  });
}

async function readIncomingBody(
  handle: RawResponseHandle,
  maxResponseBytes: number,
  targetUrl: string,
  protocol?: ProtocolFamily,
  secretsToRedact?: Array<string | null | undefined>,
): Promise<{ bodyText: string; firstByteMs: number | null; totalLatencyMs: number }> {
  const { res, req, timing, cleanupTimeout, wasTimedOut, wasExternallyAborted } = handle;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let firstByteMs: number | null = null;
    let settled = false;

    const finishError = (err: unknown, isParseError = false) => {
      if (settled) return;
      settled = true;
      cleanupTimeout();
      reject(
        err instanceof ProviderAdapterError
          ? err
          : new ProviderAdapterError(
              classifyError(err, {
                isTimeout: wasTimedOut(),
                aborted: wasExternallyAborted(),
                isParseError,
                endpoint: targetUrl,
                protocol,
                secretsToRedact,
              }),
              { cause: err },
            ),
      );
    };

    res.on('data', (chunk: Buffer) => {
      if (firstByteMs === null) {
        firstByteMs = Math.round((performance.now() - timing.startPerf) * 100) / 100;
      }
      totalBytes += chunk.length;
      if (totalBytes > maxResponseBytes) {
        const sizeErr = new ProviderAdapterError({
          code: 'RESPONSE_TOO_LARGE',
          category: 'parse_error',
          message: `Provider response exceeded ${maxResponseBytes} byte safety cap`,
          retryable: false,
        });
        req.destroy();
        res.destroy();
        finishError(sizeErr);
        return;
      }
      chunks.push(chunk);
    });

    res.on('end', () => {
      if (settled) return;
      settled = true;
      cleanupTimeout();
      const totalLatencyMs = Math.round((performance.now() - timing.startPerf) * 100) / 100;
      const bodyText = Buffer.concat(chunks).toString('utf8');
      resolve({ bodyText, firstByteMs, totalLatencyMs });
    });

    res.on('error', (err) => finishError(err));
    req.on('error', (err) => finishError(err));
  });
}

export async function requestJson<T = unknown>(
  options: HttpRequestOptions<T>,
): Promise<HttpJsonResponse<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const tlsVerify = options.tlsVerify ?? true;
  const throwOnHttpError = options.throwOnHttpError ?? true;
  const secretsToRedact = options.logContext?.secretsToRedact;

  // Idempotent GET/HEAD retry ONLY — never auto-retry non-idempotent POST completions.
  const canRetry = options.method === 'GET' || options.method === 'HEAD';
  const maxRetries = canRetry && (options.idempotentRetry ?? true) ? (options.maxRetries ?? 2) : 0;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 150;

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    serializedBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = await validateTargetUrl(options.url, {
      allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    });
  } catch (err) {
    const normalized = classifyError(err, {
      endpoint: options.url,
      protocol: options.protocol,
      secretsToRedact,
    });
    safeRecordRequestLog(options.logContext, {
      method: options.method,
      targetUrl: options.url,
      requestHeaders: options.headers ?? {},
      requestBody: options.body,
      totalLatencyMs: 0,
      success: false,
      errorCategory: normalized.category,
      errorMessage: normalized.message,
    });
    throw new ProviderAdapterError(normalized, { cause: err });
  }

  const targetUrlStr = parsedUrl.toString();
  let lastError: ProviderAdapterError | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const backoff = retryBaseDelayMs * 2 ** (attempt - 1);
      try {
        await sleepWithAbort(backoff, options.signal);
      } catch (abortErr) {
        const normalized = classifyError(abortErr, {
          aborted: true,
          endpoint: targetUrlStr,
          protocol: options.protocol,
          secretsToRedact,
        });
        safeRecordRequestLog(options.logContext, {
          method: options.method,
          targetUrl: targetUrlStr,
          requestHeaders: options.headers ?? {},
          requestBody: options.body,
          totalLatencyMs: 0,
          success: false,
          errorCategory: normalized.category,
          errorMessage: normalized.message,
        });
        throw new ProviderAdapterError(normalized, { cause: abortErr });
      }
    }

    const attemptStartPerf = performance.now();
    try {
      const handle = await openNodeHttpRequest(parsedUrl, {
        method: options.method,
        headers: options.headers ?? {},
        bodyString: serializedBody,
        tlsVerify,
        timeoutMs,
        signal: options.signal,
        protocol: options.protocol,
        secretsToRedact,
      });

      const status = handle.res.statusCode ?? 0;
      const responseHeaders = normalizeNodeHeaders(handle.res.headers);
      const { bodyText, firstByteMs, totalLatencyMs } = await readIncomingBody(
        handle,
        maxResponseBytes,
        targetUrlStr,
        options.protocol,
        secretsToRedact,
      );

      let parsedData: T | null = null;
      let parseFailedError: SyntaxError | null = null;
      if (bodyText.trim().length > 0 && options.method !== 'HEAD') {
        try {
          parsedData = JSON.parse(bodyText) as T;
        } catch (err) {
          parseFailedError = err instanceof SyntaxError ? err : new SyntaxError('Invalid JSON');
        }
      }

      const timing: HttpTimingMetrics = {
        startedAt: handle.timing.startedAt,
        connectionLatencyMs: handle.timing.connectionLatencyMs,
        headersLatencyMs: handle.timing.headersLatencyMs,
        firstByteMs,
        totalLatencyMs,
      };

      if (status >= 400) {
        const httpErr = classifyHttpResponseError({
          status,
          bodyText,
          parsedBody: parsedData,
          headers: responseHeaders,
          endpoint: targetUrlStr,
          protocol: options.protocol,
          secretsToRedact,
        });
        const adapterErr = new ProviderAdapterError(httpErr);

        if (canRetry && httpErr.retryable && attempt < maxRetries) {
          lastError = adapterErr;
          continue;
        }

        safeRecordRequestLog(options.logContext, {
          method: options.method,
          targetUrl: targetUrlStr,
          requestHeaders: options.headers ?? {},
          requestBody: options.body,
          responseStatus: status,
          responseHeaders,
          responseBody: parsedData ?? bodyText,
          totalLatencyMs,
          success: false,
          errorCategory: httpErr.category,
          errorMessage: httpErr.message,
        });

        if (throwOnHttpError) {
          throw adapterErr;
        }

        return {
          status,
          headers: responseHeaders,
          bodyText,
          data: parsedData,
          timing,
        };
      }

      if (parseFailedError && options.method !== 'HEAD') {
        const parseErr = classifyError(parseFailedError, {
          isParseError: true,
          endpoint: targetUrlStr,
          protocol: options.protocol,
          secretsToRedact,
        });
        safeRecordRequestLog(options.logContext, {
          method: options.method,
          targetUrl: targetUrlStr,
          requestHeaders: options.headers ?? {},
          requestBody: options.body,
          responseStatus: status,
          responseHeaders,
          responseBody: bodyText,
          totalLatencyMs,
          success: false,
          errorCategory: parseErr.category,
          errorMessage: parseErr.message,
        });
        throw new ProviderAdapterError(parseErr, { cause: parseFailedError });
      }

      const extractedUsage = options.extractLogUsage?.(parsedData);
      safeRecordRequestLog(options.logContext, {
        method: options.method,
        targetUrl: targetUrlStr,
        requestHeaders: options.headers ?? {},
        requestBody: options.body,
        responseStatus: status,
        responseHeaders,
        responseBody: parsedData ?? bodyText,
        ttftMs: totalLatencyMs,
        totalLatencyMs,
        inputTokens: extractedUsage?.inputTokens ?? null,
        outputTokens: extractedUsage?.outputTokens ?? null,
        success: true,
      });

      return {
        status,
        headers: responseHeaders,
        bodyText,
        data: parsedData,
        timing,
      };
    } catch (err) {
      const adapterErr =
        err instanceof ProviderAdapterError
          ? err
          : new ProviderAdapterError(
              classifyError(err, {
                endpoint: targetUrlStr,
                protocol: options.protocol,
                secretsToRedact,
              }),
              { cause: err },
            );

      if (canRetry && adapterErr.normalized.retryable && attempt < maxRetries) {
        lastError = adapterErr;
        continue;
      }

      // Error was not yet logged if openNodeHttpRequest/readIncomingBody threw
      if (adapterErr.normalized.statusCode === undefined) {
        const totalLatencyMs = Math.round((performance.now() - attemptStartPerf) * 100) / 100;
        safeRecordRequestLog(options.logContext, {
          method: options.method,
          targetUrl: targetUrlStr,
          requestHeaders: options.headers ?? {},
          requestBody: options.body,
          totalLatencyMs,
          success: false,
          errorCategory: adapterErr.normalized.category,
          errorMessage: adapterErr.normalized.message,
        });
      }

      throw adapterErr;
    }
  }

  throw lastError ?? new ProviderAdapterError(classifyError(new Error('Request failed')));
}

export async function openSseStream(options: HttpRequestOptions): Promise<SseStreamResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const tlsVerify = options.tlsVerify ?? true;
  const secretsToRedact = options.logContext?.secretsToRedact;

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    serializedBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = await validateTargetUrl(options.url, {
      allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    });
  } catch (err) {
    const normalized = classifyError(err, {
      endpoint: options.url,
      protocol: options.protocol,
      secretsToRedact,
    });
    safeRecordRequestLog(options.logContext, {
      method: options.method,
      targetUrl: options.url,
      requestHeaders: options.headers ?? {},
      requestBody: options.body,
      totalLatencyMs: 0,
      success: false,
      errorCategory: normalized.category,
      errorMessage: normalized.message,
    });
    throw new ProviderAdapterError(normalized, { cause: err });
  }

  const targetUrlStr = parsedUrl.toString();
  const startPerf = performance.now();
  let handle: RawResponseHandle;

  try {
    handle = await openNodeHttpRequest(parsedUrl, {
      method: options.method,
      headers: options.headers ?? {},
      bodyString: serializedBody,
      tlsVerify,
      timeoutMs,
      signal: options.signal,
      protocol: options.protocol,
      secretsToRedact,
    });
  } catch (err) {
    const adapterErr =
      err instanceof ProviderAdapterError
        ? err
        : new ProviderAdapterError(
            classifyError(err, {
              endpoint: targetUrlStr,
              protocol: options.protocol,
              secretsToRedact,
            }),
          );
    const totalLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
    safeRecordRequestLog(options.logContext, {
      method: options.method,
      targetUrl: targetUrlStr,
      requestHeaders: options.headers ?? {},
      requestBody: options.body,
      totalLatencyMs,
      success: false,
      errorCategory: adapterErr.normalized.category,
      errorMessage: adapterErr.normalized.message,
    });
    throw adapterErr;
  }

  const status = handle.res.statusCode ?? 0;
  const responseHeaders = normalizeNodeHeaders(handle.res.headers);

  if (status >= 400) {
    const { bodyText, totalLatencyMs } = await readIncomingBody(
      handle,
      maxResponseBytes,
      targetUrlStr,
      options.protocol,
      secretsToRedact,
    );
    let parsedBody: unknown;
    try {
      parsedBody = bodyText.trim() ? JSON.parse(bodyText) : undefined;
    } catch {
      parsedBody = undefined;
    }
    const httpErr = classifyHttpResponseError({
      status,
      bodyText,
      parsedBody,
      headers: responseHeaders,
      endpoint: targetUrlStr,
      protocol: options.protocol,
      secretsToRedact,
    });
    safeRecordRequestLog(options.logContext, {
      method: options.method,
      targetUrl: targetUrlStr,
      requestHeaders: options.headers ?? {},
      requestBody: options.body,
      responseStatus: status,
      responseHeaders,
      responseBody: parsedBody ?? bodyText,
      totalLatencyMs,
      success: false,
      errorCategory: httpErr.category,
      errorMessage: httpErr.message,
    });
    throw new ProviderAdapterError(httpErr);
  }

  const metrics: SseStreamMetrics = {
    ttftMs: null,
    inputTokens: null,
    outputTokens: null,
    responsePreview: null,
    errorCategory: null,
    errorMessage: null,
    success: true,
  };

  const timing: HttpTimingMetrics = {
    startedAt: handle.timing.startedAt,
    connectionLatencyMs: handle.timing.connectionLatencyMs,
    headersLatencyMs: handle.timing.headersLatencyMs,
    firstByteMs: null,
    totalLatencyMs: 0,
  };

  async function* iterateSseFrames(): AsyncIterable<SseFrameWithTiming> {
    let buffer = '';
    let totalBytes = 0;
    let eventName: string | undefined;
    let eventId: string | undefined;
    let retryMs: number | undefined;
    let dataLines: string[] = [];
    let logged = false;

    const flushFrame = (): SseFrameWithTiming | null => {
      if (dataLines.length === 0 && eventName === undefined && eventId === undefined) {
        return null;
      }
      const frame: SseEventFrame = {
        data: dataLines.join('\n'),
        ...(eventName !== undefined ? { event: eventName } : {}),
        ...(eventId !== undefined ? { id: eventId } : {}),
        ...(retryMs !== undefined ? { retry: retryMs } : {}),
      };
      eventName = undefined;
      eventId = undefined;
      retryMs = undefined;
      dataLines = [];
      return {
        frame,
        receivedAtMs: Math.round((performance.now() - handle.timing.startPerf) * 100) / 100,
      };
    };

    try {
      for await (const rawChunk of handle.res) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (timing.firstByteMs === null) {
          timing.firstByteMs = Math.round((performance.now() - handle.timing.startPerf) * 100) / 100;
        }
        totalBytes += chunk.length;
        if (totalBytes > maxResponseBytes) {
          handle.req.destroy();
          handle.res.destroy();
          throw new ProviderAdapterError({
            code: 'RESPONSE_TOO_LARGE',
            category: 'parse_error',
            message: `SSE stream exceeded ${maxResponseBytes} byte safety cap`,
            retryable: false,
          });
        }

        buffer += chunk.toString('utf8');
        // Normalize CRLF and bare CR to LF for SSE framing
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);

          if (line === '') {
            const emitted = flushFrame();
            if (emitted) yield emitted;
          } else if (line.startsWith(':')) {
            // SSE comment, ignore
          } else {
            const colonIdx = line.indexOf(':');
            const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
            const rawVal = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
            const value = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;

            switch (field) {
              case 'event':
                eventName = value;
                break;
              case 'data':
                dataLines.push(value);
                break;
              case 'id':
                if (!value.includes('\0')) {
                  eventId = value;
                }
                break;
              case 'retry': {
                const parsedRetry = Number.parseInt(value, 10);
                if (!Number.isNaN(parsedRetry) && parsedRetry >= 0) {
                  retryMs = parsedRetry;
                }
                break;
              }
              default:
                break;
            }
          }

          newlineIdx = buffer.indexOf('\n');
        }
      }

      // Handle any trailing buffered line without trailing newline on EOF
      if (buffer.length > 0) {
        const line = buffer;
        buffer = '';
        if (!line.startsWith(':')) {
          const colonIdx = line.indexOf(':');
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          const rawVal = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
          const value = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;
          if (field === 'data') dataLines.push(value);
          else if (field === 'event') eventName = value;
        }
      }

      const remaining = flushFrame();
      if (remaining) {
        yield remaining;
      }

      timing.totalLatencyMs = Math.round((performance.now() - handle.timing.startPerf) * 100) / 100;
    } catch (err) {
      timing.totalLatencyMs = Math.round((performance.now() - handle.timing.startPerf) * 100) / 100;
      const normalized = classifyError(err, {
        isTimeout: handle.wasTimedOut(),
        aborted: handle.wasExternallyAborted(),
        endpoint: targetUrlStr,
        protocol: options.protocol,
        secretsToRedact,
      });
      metrics.success = false;
      metrics.errorCategory = normalized.category;
      metrics.errorMessage = normalized.message;
      throw new ProviderAdapterError(normalized, { cause: err });
    } finally {
      handle.cleanupTimeout();
      if (!logged) {
        logged = true;
        if (timing.totalLatencyMs === 0) {
          timing.totalLatencyMs = Math.round((performance.now() - handle.timing.startPerf) * 100) / 100;
        }
        safeRecordRequestLog(options.logContext, {
          method: options.method,
          targetUrl: targetUrlStr,
          requestHeaders: options.headers ?? {},
          requestBody: options.body,
          responseStatus: status,
          responseHeaders,
          responseBody: metrics.responsePreview ?? null,
          ttftMs: metrics.ttftMs ?? timing.firstByteMs,
          totalLatencyMs: timing.totalLatencyMs,
          inputTokens: metrics.inputTokens ?? null,
          outputTokens: metrics.outputTokens ?? null,
          success: metrics.success ?? true,
          errorCategory: metrics.errorCategory ?? null,
          errorMessage: metrics.errorMessage ?? null,
        });
      }
    }
  }

  return {
    status,
    headers: responseHeaders,
    timing,
    frames: iterateSseFrames(),
    metrics,
  };
}
