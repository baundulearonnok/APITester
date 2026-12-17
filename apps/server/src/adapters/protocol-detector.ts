import type {
  AuthScheme,
  HeaderMap,
  ProtocolDetectionConfidence,
  ProtocolDetectionEvidence,
  ProtocolDetectionMode,
  ProtocolDetectionResult,
  ProtocolFamily,
} from '@apitester/shared';
import type { RequestLogRepository } from '../db/repositories/interfaces.js';
import {
  buildAdapterHeaders,
  joinEndpointUrl,
  normalizeProviderBaseUrl,
  parseModelsPayload,
} from './adapter-utils.js';
import { DEFAULT_ANTHROPIC_VERSION } from './anthropic-messages.js';
import {
  classifyError,
  classifyHttpResponseError,
  scrubSecrets,
} from './error-classifier.js';
import { requestJson, validateTargetUrl } from './http-client.js';
import type { AdapterProviderConfig } from './types.js';

export interface DetectProtocolInput {
  baseUrl: string;
  apiKey?: string;
  authScheme?: AuthScheme;
  authHeaderName?: string | null;
  detectionMode?: ProtocolDetectionMode;
  allowPrivateNetwork?: boolean;
  tlsVerify?: boolean;
  apiVersion?: string | null;
  organizationId?: string | null;
  timeoutMs?: number;
  customHeaders?: HeaderMap;
  probeCapabilities?: boolean;
  probeAllEndpoints?: boolean;
  probeModelKey?: string;
  requestLogs?: RequestLogRepository;
}

type DetectionCandidateProtocol = 'openai_compatible' | 'openai_responses' | 'anthropic_messages';

interface UrlHints {
  preferredProtocol: DetectionCandidateProtocol | null;
  isAnthropicHint: boolean;
  isResponsesHint: boolean;
  notes: string[];
}

function inspectHints(input: DetectProtocolInput): UrlHints {
  const notes: string[] = [];
  const rawLower = input.baseUrl.trim().toLowerCase().replace(/\/+$/, '');
  let preferredProtocol: DetectionCandidateProtocol | null = null;
  let isAnthropicHint = false;
  let isResponsesHint = false;

  let hostname = '';
  let pathname = '';
  try {
    const parsed = new URL(input.baseUrl.trim());
    hostname = parsed.hostname.toLowerCase();
    pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    // URL validation happens later
  }

  if (pathname.endsWith('/messages')) {
    preferredProtocol = 'anthropic_messages';
    isAnthropicHint = true;
    notes.push('Base URL ends with /messages (Anthropic Messages pattern).');
  } else if (pathname.endsWith('/responses')) {
    preferredProtocol = 'openai_responses';
    isResponsesHint = true;
    notes.push('Base URL ends with /responses (OpenAI Responses pattern).');
  } else if (pathname.endsWith('/chat/completions')) {
    preferredProtocol = 'openai_compatible';
    notes.push('Base URL ends with /chat/completions (OpenAI Chat Completions pattern).');
  }

  if (hostname.includes('anthropic.com') || pathname.includes('/anthropic')) {
    isAnthropicHint = true;
    if (!preferredProtocol) preferredProtocol = 'anthropic_messages';
    notes.push('Host/path pattern indicates Anthropic API.');
  } else if (pathname.endsWith('/v1') || pathname === '' || pathname === '/') {
    notes.push('Path pattern matches standard /v1 API prefix.');
  }

  if (input.apiKey?.trim().startsWith('sk-ant-')) {
    isAnthropicHint = true;
    if (!preferredProtocol) preferredProtocol = 'anthropic_messages';
    notes.push('API key prefix matches Anthropic pattern.');
  }

  const headerKeys = Object.keys(input.customHeaders ?? {}).map((k) => k.toLowerCase());
  if (headerKeys.includes('anthropic-version') || headerKeys.includes('x-api-key')) {
    isAnthropicHint = true;
    if (!preferredProtocol) preferredProtocol = 'anthropic_messages';
    notes.push('Custom headers include Anthropic-specific headers.');
  }

  return {
    preferredProtocol,
    isAnthropicHint,
    isResponsesHint,
    notes,
  };
}

function buildProbeProvider(
  input: DetectProtocolInput,
  normalizedBaseUrl: string,
  protocol: ProtocolFamily,
  authScheme: AuthScheme,
): AdapterProviderConfig {
  return {
    id: 'protocol-detector',
    name: 'Protocol Detector',
    protocol,
    baseUrl: normalizedBaseUrl,
    authScheme,
    authHeaderName: input.authHeaderName ?? null,
    apiKey: input.apiKey ?? null,
    customHeaders: input.customHeaders ?? {},
    allowPrivateNetwork: input.allowPrivateNetwork ?? false,
    tlsVerify: input.tlsVerify ?? true,
    apiVersion: input.apiVersion ?? null,
    organizationId: input.organizationId ?? null,
    timeoutMs: input.timeoutMs ?? 15_000,
  };
}

function isProtocolResponseValid(protocol: DetectionCandidateProtocol, data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const obj = data as Record<string, unknown>;
  switch (protocol) {
    case 'openai_compatible':
      return Array.isArray(obj['choices']);
    case 'openai_responses':
      return Array.isArray(obj['output']) || typeof obj['output_text'] === 'string';
    case 'anthropic_messages':
      return Array.isArray(obj['content']) || obj['type'] === 'message';
  }
}

export async function detectProtocol(
  input: DetectProtocolInput,
): Promise<ProtocolDetectionResult> {
  const startPerf = performance.now();
  const detectedAt = new Date().toISOString();
  const detectionMode: ProtocolDetectionMode = input.detectionMode ?? 'auto';
  const secretsToRedact = input.apiKey ? [input.apiKey] : [];
  const evidence: string[] = [];
  const evidenceDetails: ProtocolDetectionEvidence[] = [];

  const endpoints: ProtocolDetectionResult['endpoints'] = {
    models: 'unknown',
    chatCompletions: 'unknown',
    responses: 'unknown',
    anthropicMessages: 'unknown',
  };

  // 1. Validate SSRF and URL syntax before any outbound connection
  try {
    await validateTargetUrl(input.baseUrl.trim(), {
      allowPrivateNetwork: input.allowPrivateNetwork ?? false,
    });
  } catch (err) {
    const normalizedErr = classifyError(err, {
      endpoint: input.baseUrl,
      secretsToRedact,
    });
    evidence.push(`URL validation blocked: ${normalizedErr.message}`);
    return {
      normalizedBaseUrl: input.baseUrl.trim(),
      detectedProtocol: detectionMode === 'auto' ? 'openai_compatible' : detectionMode,
      detectedAuthScheme: input.authScheme ?? (input.apiKey ? 'bearer' : 'none'),
      confidence: 'none',
      endpoints,
      authValid: null,
      httpStatus: null,
      responseTimeMs: Math.round((performance.now() - startPerf) * 100) / 100,
      evidence,
      evidenceDetails,
      error: normalizedErr,
      detectedAt,
    };
  }

  const normalizedBaseUrl = normalizeProviderBaseUrl(input.baseUrl);
  const hints = inspectHints(input);
  evidence.push(...hints.notes);

  let detectedAuthScheme: AuthScheme =
    input.authScheme ??
    (detectionMode === 'anthropic_messages' || (detectionMode === 'auto' && hints.isAnthropicHint)
      ? input.apiKey
        ? 'x_api_key'
        : 'none'
      : input.apiKey
        ? 'bearer'
        : 'none');

  let detectedProtocol: ProtocolFamily =
    detectionMode !== 'auto'
      ? detectionMode
      : hints.preferredProtocol ?? 'openai_compatible';

  let authValid: boolean | null = null;
  let lastHttpStatus: number | null = null;
  let firstDiscoveredModel: string | undefined = input.probeModelKey;
  const discoveredModelKeys: string[] = [];
  let modelsLookAnthropic = false;
  let networkError: ProtocolDetectionResult['error'] = null;

  // 2. Test GET /models (auth & model discovery)
  const modelsUrl = joinEndpointUrl(
    normalizedBaseUrl,
    '/models',
    buildProbeProvider(input, normalizedBaseUrl, detectedProtocol, detectedAuthScheme),
  );

  const runModelsProbe = async (scheme: AuthScheme, includeAnthropicHeaders: boolean) => {
    const providerCfg = buildProbeProvider(input, normalizedBaseUrl, detectedProtocol, scheme);
    const headers = buildAdapterHeaders(providerCfg, {
      protocolDefaults: includeAnthropicHeaders
        ? { 'anthropic-version': input.apiVersion?.trim() || DEFAULT_ANTHROPIC_VERSION }
        : input.organizationId
          ? { 'OpenAI-Organization': input.organizationId }
          : undefined,
      accept: 'application/json',
    });

    return requestJson<unknown>({
      method: 'GET',
      url: modelsUrl,
      headers,
      allowPrivateNetwork: input.allowPrivateNetwork ?? false,
      tlsVerify: input.tlsVerify ?? true,
      timeoutMs: input.timeoutMs ?? 15_000,
      maxRetries: 1,
      retryBaseDelayMs: 50,
      idempotentRetry: true,
      throwOnHttpError: false,
      protocol: detectedProtocol,
      logContext: input.requestLogs
        ? {
            requestLogs: input.requestLogs,
            providerId: null,
            requestType: 'health_check',
            secretsToRedact,
          }
        : undefined,
    });
  };

  try {
    let modelsRes = await runModelsProbe(
      detectedAuthScheme,
      detectionMode === 'anthropic_messages' || detectedAuthScheme === 'x_api_key' || hints.isAnthropicHint,
    );

    // In auto mode with implicit auth, if bearer got 401/403, try x-api-key once on GET /models
    if (
      detectionMode === 'auto' &&
      !input.authScheme &&
      input.apiKey &&
      detectedAuthScheme === 'bearer' &&
      (modelsRes.status === 401 || modelsRes.status === 403)
    ) {
      const retryAnthropicModels = await runModelsProbe('x_api_key', true);
      if (retryAnthropicModels.status >= 200 && retryAnthropicModels.status < 300) {
        modelsRes = retryAnthropicModels;
        detectedAuthScheme = 'x_api_key';
        evidence.push('GET /models succeeded after switching auth scheme to x-api-key.');
      }
    }

    lastHttpStatus = modelsRes.status;

    if (modelsRes.status >= 200 && modelsRes.status < 300) {
      const parsedModels = parseModelsPayload(modelsRes.data, 'protocol-detector');
      const hasModelsShape =
        modelsRes.data !== null &&
        typeof modelsRes.data === 'object' &&
        (Array.isArray(modelsRes.data) ||
          Array.isArray((modelsRes.data as Record<string, unknown>)['data']) ||
          Array.isArray((modelsRes.data as Record<string, unknown>)['models']));

      if (hasModelsShape) {
        endpoints.models = 'supported';
        authValid = true;
        for (const m of parsedModels) {
          if (m.modelKey && !discoveredModelKeys.includes(m.modelKey)) {
            discoveredModelKeys.push(m.modelKey);
          }
        }
        if (!firstDiscoveredModel && parsedModels[0]) {
          firstDiscoveredModel = parsedModels[0].modelKey;
        }
        modelsLookAnthropic =
          parsedModels.length > 0 &&
          parsedModels.every((m) => m.modelKey.toLowerCase().startsWith('claude'));
        const note = `GET /models returned ${modelsRes.status} (${parsedModels.length} models).`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: '/models',
          method: 'GET',
          status: modelsRes.status,
          support: 'supported',
          note,
        });
      } else {
        endpoints.models = 'unknown';
        const note = `GET /models returned ${modelsRes.status} without a recognized models array.`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: '/models',
          method: 'GET',
          status: modelsRes.status,
          support: 'unknown',
          note,
        });
      }
    } else if (modelsRes.status === 401 || modelsRes.status === 403) {
      const classified = classifyHttpResponseError({
        status: modelsRes.status,
        bodyText: modelsRes.bodyText,
        parsedBody: modelsRes.data,
        headers: modelsRes.headers,
        endpoint: modelsUrl,
        protocol: detectedProtocol,
        secretsToRedact,
      });

      if (classified.category === 'quota') {
        // Billing/top-up restriction: the endpoint is reachable and the auth
        // scheme was accepted, but the account has no balance. Do not fail
        // authentication; continue so discovery/testing can skip dead models.
        const note = `GET /models returned ${modelsRes.status} (quota/billing restriction: ${classified.message}).`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: '/models',
          method: 'GET',
          status: modelsRes.status,
          support: 'unknown',
          note,
        });
      } else {
        authValid = false;
        networkError = classified;
        const note = `GET /models returned ${modelsRes.status} (authentication failed).`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: '/models',
          method: 'GET',
          status: modelsRes.status,
          support: 'unknown',
          note,
        });
      }
    } else if (modelsRes.status === 404 || modelsRes.status === 405 || modelsRes.status === 501) {
      endpoints.models = 'unsupported';
      const note = `GET /models returned ${modelsRes.status} (unsupported).`;
      evidence.push(note);
      evidenceDetails.push({
        endpoint: '/models',
        method: 'GET',
        status: modelsRes.status,
        support: 'unsupported',
        note,
      });
    } else {
      const note = `GET /models returned ${modelsRes.status}.`;
      evidence.push(note);
      evidenceDetails.push({
        endpoint: '/models',
        method: 'GET',
        status: modelsRes.status,
        support: 'unknown',
        note,
      });
    }
  } catch (err) {
    networkError = classifyError(err, {
      endpoint: modelsUrl,
      protocol: detectedProtocol,
      secretsToRedact,
    });
    evidence.push(`GET /models failed: ${scrubSecrets(networkError.message, secretsToRedact)}`);
    evidenceDetails.push({
      endpoint: '/models',
      method: 'GET',
      status: networkError.statusCode ?? null,
      support: 'unknown',
      note: networkError.message,
    });

    return {
      normalizedBaseUrl,
      detectedProtocol,
      detectedAuthScheme,
      confidence: 'none',
      endpoints,
      authValid: null,
      httpStatus: networkError.statusCode ?? null,
      responseTimeMs: Math.round((performance.now() - startPerf) * 100) / 100,
      evidence,
      evidenceDetails,
      error: networkError,
      detectedAt,
    };
  }

  // 3. Minimal non-destructive capability probes ONLY when needed
  const shouldProbe = input.probeCapabilities !== false && authValid !== false;
  let verifiedProtocol: DetectionCandidateProtocol | null = null;

  const probeCandidate = async (
    candidate: DetectionCandidateProtocol,
  ): Promise<'supported' | 'unsupported' | 'unknown' | 'auth_failed'> => {
    const suffix =
      candidate === 'openai_compatible'
        ? '/chat/completions'
        : candidate === 'openai_responses'
          ? '/responses'
          : '/messages';

    const probeScheme: AuthScheme =
      input.authScheme ??
      (candidate === 'anthropic_messages' && input.apiKey
        ? hints.isAnthropicHint || detectedAuthScheme === 'x_api_key'
          ? 'x_api_key'
          : detectedAuthScheme
        : detectedAuthScheme);

    const providerCfg = buildProbeProvider(input, normalizedBaseUrl, candidate, probeScheme);
    const endpointUrl = joinEndpointUrl(normalizedBaseUrl, suffix, providerCfg);

    const headers = buildAdapterHeaders(providerCfg, {
      protocolDefaults:
        candidate === 'anthropic_messages'
          ? { 'anthropic-version': input.apiVersion?.trim() || DEFAULT_ANTHROPIC_VERSION }
          : input.organizationId
            ? { 'OpenAI-Organization': input.organizationId }
            : undefined,
      includeContentType: true,
      accept: 'application/json',
    });

    // Try several probe models in order. Providers may expose models that are
    // listed by /models but unusable on this account (e.g. 403 top-up required,
    // 404 model_not_found). Those must be skipped rather than treated as a
    // provider-wide authentication or endpoint failure.
    const candidateModels: string[] = [];
    const pushProbeModel = (key: string | undefined | null) => {
      const trimmed = key?.trim();
      if (trimmed && !candidateModels.includes(trimmed) && candidateModels.length < 5) {
        candidateModels.push(trimmed);
      }
    };
    pushProbeModel(firstDiscoveredModel);
    for (const key of discoveredModelKeys) {
      pushProbeModel(key);
    }
    pushProbeModel(input.probeModelKey);
    pushProbeModel(
      candidate === 'anthropic_messages' ? 'claude-3-5-sonnet-latest' : 'gpt-4o-mini',
    );
    const guessedOnly = !discoveredModelKeys.length && !input.probeModelKey;

    let lastOutcome: 'supported' | 'unsupported' | 'unknown' | 'auth_failed' = 'unknown';
    let sawInaccessibleModel = false;

    for (const probeModel of candidateModels) {
      const body =
        candidate === 'openai_compatible'
          ? {
              model: probeModel,
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
              stream: false,
            }
          : candidate === 'openai_responses'
            ? {
                model: probeModel,
                input: [{ role: 'user', content: 'ping' }],
                max_output_tokens: 1,
                stream: false,
              }
            : {
                model: probeModel,
                messages: [{ role: 'user', content: 'ping' }],
                max_tokens: 1,
                stream: false,
              };

      try {
        const res = await requestJson<unknown>({
          method: 'POST',
          url: endpointUrl,
          headers,
          body,
          allowPrivateNetwork: input.allowPrivateNetwork ?? false,
          tlsVerify: input.tlsVerify ?? true,
          timeoutMs: input.timeoutMs ?? 15_000,
          idempotentRetry: false,
          throwOnHttpError: false,
          protocol: candidate,
          logContext: input.requestLogs
            ? {
                requestLogs: input.requestLogs,
                providerId: null,
                modelKey: probeModel,
                requestType: 'health_check',
                secretsToRedact,
              }
            : undefined,
        });

        lastHttpStatus = res.status;

        if (res.status >= 200 && res.status < 300) {
          if (isProtocolResponseValid(candidate, res.data)) {
            authValid = true;
            if (!input.authScheme && candidate === 'anthropic_messages') {
              detectedAuthScheme = probeScheme;
            }
            const note = `POST ${suffix} returned ${res.status} with valid ${candidate} payload (model: ${probeModel}).`;
            evidence.push(note);
            evidenceDetails.push({
              endpoint: suffix,
              method: 'POST',
              status: res.status,
              support: 'supported',
              note,
            });
            return 'supported';
          }
          const note = `POST ${suffix} returned ${res.status} but payload did not match ${candidate} schema.`;
          evidence.push(note);
          evidenceDetails.push({
            endpoint: suffix,
            method: 'POST',
            status: res.status,
            support: 'unknown',
            note,
          });
          return 'unknown';
        }

        if (res.status === 401 || res.status === 403) {
          const classified = classifyHttpResponseError({
            status: res.status,
            bodyText: res.bodyText,
            parsedBody: res.data,
            headers: res.headers,
            endpoint: endpointUrl,
            protocol: candidate,
            secretsToRedact,
          });

          if (res.status === 403 && classified.category !== 'auth') {
            // Model-level or billing restriction (e.g. quota/top-up, region
            // restriction). Skip this probe model and try the next one.
            sawInaccessibleModel = true;
            lastOutcome = 'unknown';
            const note = `POST ${suffix} with model "${probeModel}" returned ${res.status} (${classified.category}); skipping model.`;
            evidence.push(note);
            evidenceDetails.push({
              endpoint: suffix,
              method: 'POST',
              status: res.status,
              support: 'unknown',
              note,
            });
            continue;
          }

          authValid = false;
          networkError = classified;
          const note = `POST ${suffix} returned ${res.status} (authentication failed).`;
          evidence.push(note);
          evidenceDetails.push({
            endpoint: suffix,
            method: 'POST',
            status: res.status,
            support: 'unknown',
            note,
          });
          return 'auth_failed';
        }

        if (res.status === 404 || res.status === 405 || res.status === 501) {
          const classified = classifyHttpResponseError({
            status: res.status,
            bodyText: res.bodyText,
            parsedBody: res.data,
            headers: res.headers,
            endpoint: endpointUrl,
            protocol: candidate,
            secretsToRedact,
          });

          if (classified.category === 'model_not_found' || classified.category === 'quota') {
            // The model is inaccessible on this account; try the next probe
            // model before deciding the endpoint is unsupported.
            sawInaccessibleModel = true;
            lastOutcome =
              classified.category === 'model_not_found' && guessedOnly
                ? 'supported'
                : 'unknown';
            const note = `POST ${suffix} with model "${probeModel}" returned ${res.status} (${classified.category}); skipping model.`;
            evidence.push(note);
            evidenceDetails.push({
              endpoint: suffix,
              method: 'POST',
              status: res.status,
              support: 'unknown',
              note,
            });
            continue;
          }

          const note = `POST ${suffix} returned ${res.status} (unsupported).`;
          evidence.push(note);
          evidenceDetails.push({
            endpoint: suffix,
            method: 'POST',
            status: res.status,
            support: 'unsupported',
            note,
          });
          return 'unsupported';
        }

        const classified = classifyHttpResponseError({
          status: res.status,
          bodyText: res.bodyText,
          parsedBody: res.data,
          headers: res.headers,
          endpoint: endpointUrl,
          protocol: candidate,
          secretsToRedact,
        });

        if (
          classified.category === 'model_not_found' ||
          classified.category === 'quota'
        ) {
          // Model-specific failure: skip to the next probe model.
          sawInaccessibleModel = true;
          lastOutcome =
            classified.category === 'model_not_found' && guessedOnly ? 'supported' : 'unknown';
          const note = `POST ${suffix} with model "${probeModel}" returned ${res.status} (${classified.category}); skipping model.`;
          evidence.push(note);
          evidenceDetails.push({
            endpoint: suffix,
            method: 'POST',
            status: res.status,
            support: 'unknown',
            note,
          });
          continue;
        }

        const note = `POST ${suffix} returned ${res.status} (${classified.category}).`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: suffix,
          method: 'POST',
          status: res.status,
          support: 'unknown',
          note,
        });
        return 'unknown';
      } catch (err) {
        const classified = classifyError(err, {
          endpoint: endpointUrl,
          protocol: candidate,
          secretsToRedact,
        });
        networkError = classified;
        const note = `POST ${suffix} probe failed: ${classified.message}`;
        evidence.push(note);
        evidenceDetails.push({
          endpoint: suffix,
          method: 'POST',
          status: classified.statusCode ?? null,
          support: 'unknown',
          note,
        });
        return 'unknown';
      }
    }

    if (sawInaccessibleModel) {
      // Every probe model was rejected for model/account-level reasons, but the
      // endpoint itself answered (it is not a 404-unsupported protocol).
      const note = `POST ${suffix} endpoint responded; probe model(s) were inaccessible on this account, continuing with discovered models.`;
      evidence.push(note);
      evidenceDetails.push({
        endpoint: suffix,
        method: 'POST',
        status: lastHttpStatus,
        support: 'supported',
        note,
      });
      return 'supported';
    }

    return lastOutcome;
  };

  if (shouldProbe) {
    let candidates: DetectionCandidateProtocol[];
    if (detectionMode !== 'auto') {
      candidates = [detectionMode];
    } else if (hints.isAnthropicHint || (modelsLookAnthropic && !hints.isResponsesHint)) {
      candidates = ['anthropic_messages', 'openai_compatible', 'openai_responses'];
    } else if (hints.isResponsesHint) {
      candidates = ['openai_responses', 'openai_compatible', 'anthropic_messages'];
    } else {
      candidates = ['openai_compatible', 'openai_responses', 'anthropic_messages'];
    }

    for (const candidate of candidates) {
      const outcome = await probeCandidate(candidate);
      const mappedStatus =
        outcome === 'supported'
          ? 'supported'
          : outcome === 'unsupported'
            ? 'unsupported'
            : 'unknown';

      if (candidate === 'openai_compatible') endpoints.chatCompletions = mappedStatus;
      else if (candidate === 'openai_responses') endpoints.responses = mappedStatus;
      else if (candidate === 'anthropic_messages') endpoints.anthropicMessages = mappedStatus;

      if (outcome === 'auth_failed') {
        break;
      }
      if (outcome === 'supported') {
        if (!verifiedProtocol) {
          verifiedProtocol = candidate;
          detectedProtocol = candidate;
        }
        if (!input.probeAllEndpoints) {
          break;
        }
      }
    }
  } else if (detectionMode === 'auto' && modelsLookAnthropic) {
    detectedProtocol = 'anthropic_messages';
    if (!input.authScheme && input.apiKey) {
      detectedAuthScheme = 'x_api_key';
    }
  }

  let confidence: ProtocolDetectionConfidence = 'low';
  if (authValid === false) {
    confidence = 'low';
  } else if (verifiedProtocol !== null) {
    confidence = 'high';
  } else if (endpoints.models === 'supported') {
    confidence = 'medium';
  } else if (networkError && networkError.category !== 'auth') {
    confidence = 'none';
  } else if (hints.preferredProtocol !== null) {
    confidence = 'low';
  } else {
    confidence = 'none';
  }

  return {
    normalizedBaseUrl,
    detectedProtocol,
    detectedAuthScheme,
    confidence,
    endpoints,
    authValid,
    httpStatus: lastHttpStatus,
    responseTimeMs: Math.round((performance.now() - startPerf) * 100) / 100,
    evidence,
    evidenceDetails,
    error: networkError,
    detectedAt,
  };
}
