import type { z } from 'zod';
import type {
  AppSettings,
  ConfigurationProfile,
  CreateConfigurationInputSchema,
  CreateCredentialInputSchema,
  CreateModelInputSchema,
  CreateProviderInputSchema,
  CredentialSummary,
  DiagnosticsSummary,
  GlobalSearchResponse,
  HealthResponse,
  ModelDiscoveryResult,
  ModelHealthStatus,
  ModelRecord,
  ModelTestKind,
  ModelTestResult,
  ModelWithHealth,
  NormalizedError,
  ProtocolDetectionMode,
  ProtocolDetectionResult,
  ProtocolFamily,
  Provider,
  ProviderDiagnosticResult,
  QuickConnectRequest,
  QuickConnectRequestSchema,
  QuickConnectSseEvent,
  RunModelTestInputSchema,
  UpdateAppSettingsInput,
  UpdateProviderInput,
} from '@apitester/shared';

export type CreateProviderPayload = z.input<typeof CreateProviderInputSchema>;
export type CreateCredentialPayload = z.input<typeof CreateCredentialInputSchema>;
export type CreateModelPayload = z.input<typeof CreateModelInputSchema>;
export type RunModelTestPayload = z.input<typeof RunModelTestInputSchema>;
export type QuickConnectPayload = z.input<typeof QuickConnectRequestSchema>;
export type CreateConfigurationPayload = z.input<typeof CreateConfigurationInputSchema>;

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export class ApiClientError extends Error {
  readonly status: number;
  readonly normalized?: NormalizedError;

  constructor(message: string, status: number, normalized?: NormalizedError) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.normalized = normalized;
  }
}

export interface ProviderWithCredentials extends Provider {
  credentials?: CredentialSummary[];
  hasCredential?: boolean;
  defaultCredentialMasked?: string | null;
  latestDiagnostic?: ProviderDiagnosticResult | null;
}

export interface ProviderDetailResponse {
  provider: Provider;
  credentials: CredentialSummary[];
}

export interface ModelsSummary {
  total: number;
  available: number;
  slow: number;
  unavailable: number;
  unknown: number;
  avgLatencyMs: number | null;
}

export interface ModelsListResponse {
  models: ModelWithHealth[];
  summary: ModelsSummary;
}

export interface ModelListFilters {
  providerId?: string;
  protocol?: ProtocolFamily | 'all';
  status?: ModelHealthStatus | 'all';
  search?: string;
  favoritesOnly?: boolean;
}

export interface BatchTestRequest {
  providerId?: string;
  modelIds?: string[];
  items?: RunModelTestPayload[];
  testKind?: ModelTestKind;
  prompt?: string;
  stream?: boolean;
  concurrency?: number;
}

export interface BatchTestResponse {
  results: ModelTestResult[];
  total: number;
  succeeded: number;
  failed: number;
}

function buildUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  const text = await response.text().catch(() => '');
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: NormalizedError | string; message?: string };
      if (parsed.error && typeof parsed.error === 'object' && 'message' in parsed.error) {
        return new ApiClientError(parsed.error.message, response.status, parsed.error);
      }
      if (typeof parsed.error === 'string') {
        return new ApiClientError(parsed.error, response.status);
      }
      if (typeof parsed.message === 'string') {
        return new ApiClientError(parsed.message, response.status);
      }
    } catch {
      // Fall back to plain text error
    }
  }
  return new ApiClientError(text || response.statusText || `HTTP ${response.status}`, response.status);
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(buildUrl(path), {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export async function listProviders(): Promise<ProviderWithCredentials[]> {
  const data = await requestJson<ProviderWithCredentials[] | { providers: ProviderWithCredentials[] }>(
    '/api/providers',
  );
  return Array.isArray(data) ? data : data.providers ?? [];
}

export async function getProviderDetail(id: string): Promise<ProviderDetailResponse> {
  const data = await requestJson<ProviderDetailResponse | ProviderWithCredentials>(
    `/api/providers/${encodeURIComponent(id)}`,
  );
  if ('provider' in data) {
    return data;
  }
  return {
    provider: data,
    credentials: data.credentials ?? [],
  };
}

export async function createProvider(input: CreateProviderPayload): Promise<ProviderDetailResponse> {
  const data = await requestJson<ProviderDetailResponse | ProviderWithCredentials>('/api/providers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if ('provider' in data) return data;
  return { provider: data, credentials: data.credentials ?? [] };
}

export async function updateProvider(
  id: string,
  input: UpdateProviderInput,
): Promise<Provider> {
  const data = await requestJson<Provider | { provider: Provider }>(
    `/api/providers/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
  return 'provider' in data ? data.provider : data;
}

export async function deleteProvider(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function duplicateProvider(id: string): Promise<ProviderDetailResponse> {
  const data = await requestJson<ProviderDetailResponse | ProviderWithCredentials>(
    `/api/providers/${encodeURIComponent(id)}/duplicate`,
    { method: 'POST' },
  );
  if ('provider' in data) return data;
  return { provider: data, credentials: data.credentials ?? [] };
}

export async function addProviderCredential(
  providerId: string,
  input: CreateCredentialPayload,
): Promise<CredentialSummary> {
  const data = await requestJson<CredentialSummary | { credential: CredentialSummary }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return 'credential' in data ? data.credential : data;
}

export async function rotateProviderCredential(
  providerId: string,
  credId: string,
  secret: string,
): Promise<CredentialSummary> {
  const data = await requestJson<CredentialSummary | { credential: CredentialSummary }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/rotate`,
    {
      method: 'POST',
      body: JSON.stringify({ secret }),
    },
  );
  return 'credential' in data ? data.credential : data;
}

export async function setDefaultProviderCredential(
  providerId: string,
  credId: string,
): Promise<{ updated: boolean }> {
  return requestJson<{ updated: boolean }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/default`,
    { method: 'PATCH' },
  );
}

export async function deleteProviderCredential(
  providerId: string,
  credId: string,
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}`,
    { method: 'DELETE' },
  );
}

export async function detectProviderProtocol(
  providerId: string,
  options?: { detectionMode?: ProtocolDetectionMode },
): Promise<ProtocolDetectionResult> {
  const data = await requestJson<ProtocolDetectionResult | { detection: ProtocolDetectionResult }>(
    `/api/providers/${encodeURIComponent(providerId)}/detect`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
  return 'detection' in data ? data.detection : data;
}

export async function testProviderConnection(
  providerId: string,
  options?: { testPrompt?: string; modelKey?: string },
): Promise<ProviderDiagnosticResult> {
  const data = await requestJson<ProviderDiagnosticResult | { result: ProviderDiagnosticResult }>(
    `/api/providers/${encodeURIComponent(providerId)}/test`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
  return 'result' in data ? data.result : data;
}

export async function detectQuickConnect(
  input: {
    baseUrl: string;
    apiKey?: string;
    detectionMode?: ProtocolDetectionMode;
    authScheme?: QuickConnectRequest['authScheme'];
    authHeaderName?: string | null;
    customHeaders?: Record<string, string>;
    allowPrivateNetwork?: boolean;
    tlsVerify?: boolean;
    apiVersion?: string | null;
    organizationId?: string | null;
    timeoutMs?: number;
  },
  signal?: AbortSignal,
): Promise<ProtocolDetectionResult> {
  const data = await requestJson<ProtocolDetectionResult | { detection: ProtocolDetectionResult }>(
    '/api/quick-connect/detect',
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    },
  );
  return 'detection' in data ? data.detection : data;
}

export interface StreamQuickConnectOptions {
  signal?: AbortSignal;
  onEvent: (event: QuickConnectSseEvent) => void;
}

export async function streamQuickConnect(
  input: QuickConnectPayload,
  options: StreamQuickConnectOptions,
): Promise<void> {
  const response = await fetch(buildUrl('/api/quick-connect/stream'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(input),
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (!response.body) {
    throw new ApiClientError('Empty SSE response body from /api/quick-connect/stream', 500);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushChunk = (chunkText: string) => {
    const blocks = chunkText.split(/\r?\n\r?\n/);
    const remainder = blocks.pop() ?? '';
    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) continue;
      const payload = dataLines.join('\n').trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as QuickConnectSseEvent;
        options.onEvent(parsed);
      } catch {
        // Ignore malformed SSE comment/keepalive payloads
      }
    }
    return remainder;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        flushChunk(`${buffer}\n\n`);
      }
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    buffer = flushChunk(buffer);
  }
}

function computeModelsSummary(models: ModelWithHealth[]): ModelsSummary {
  let available = 0;
  let slow = 0;
  let unavailable = 0;
  let unknown = 0;
  const latencies: number[] = [];

  for (const model of models) {
    switch (model.healthStatus) {
      case 'available':
        available += 1;
        break;
      case 'slow':
        slow += 1;
        break;
      case 'unavailable':
      case 'auth_error':
      case 'rate_limited':
      case 'timeout':
        unavailable += 1;
        break;
      default:
        unknown += 1;
        break;
    }
    const lat = model.latestTest?.totalLatencyMs;
    if (typeof lat === 'number' && Number.isFinite(lat)) {
      latencies.push(lat);
    }
  }

  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, val) => sum + val, 0) / latencies.length)
      : null;

  return {
    total: models.length,
    available,
    slow,
    unavailable,
    unknown,
    avgLatencyMs,
  };
}

export async function listModels(filters?: ModelListFilters): Promise<ModelsListResponse> {
  const params = new URLSearchParams();
  if (filters?.providerId && filters.providerId !== 'all') {
    params.set('providerId', filters.providerId);
  }
  if (filters?.protocol && filters.protocol !== 'all') {
    params.set('protocol', filters.protocol);
  }
  if (filters?.status && filters.status !== 'all') {
    params.set('status', filters.status);
  }
  if (filters?.search?.trim()) {
    params.set('search', filters.search.trim());
  }
  if (filters?.favoritesOnly) {
    params.set('favoritesOnly', 'true');
  }

  const query = params.toString();
  const data = await requestJson<ModelsListResponse | ModelWithHealth[]>(
    `/api/models${query ? `?${query}` : ''}`,
  );
  if (Array.isArray(data)) {
    return { models: data, summary: computeModelsSummary(data) };
  }
  const models = data.models ?? [];
  return {
    models,
    summary: data.summary ?? computeModelsSummary(models),
  };
}

export async function createManualModel(input: CreateModelPayload): Promise<ModelRecord> {
  const data = await requestJson<ModelRecord | { model: ModelRecord }>('/api/models', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return 'model' in data ? data.model : data;
}

export async function toggleModelFavorite(
  id: string,
  isFavorite?: boolean,
): Promise<ModelRecord> {
  const data = await requestJson<ModelRecord | { model: ModelRecord }>(
    `/api/models/${encodeURIComponent(id)}/favorite`,
    {
      method: 'PATCH',
      body: JSON.stringify(isFavorite === undefined ? {} : { isFavorite }),
    },
  );
  return 'model' in data ? data.model : data;
}

export async function deleteModel(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listModelTests(
  id: string,
  limit = 20,
): Promise<ModelTestResult[]> {
  const data = await requestJson<ModelTestResult[] | { tests: ModelTestResult[] }>(
    `/api/models/${encodeURIComponent(id)}/tests?limit=${limit}`,
  );
  return Array.isArray(data) ? data : data.tests ?? [];
}

export interface SaveFunctionalModelsResponse {
  models: ModelRecord[];
}

export interface SyncFunctionalModelsOptions {
  testAll?: boolean;
  pruneDead?: boolean;
  prompt?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface SyncProviderFunctionalResponse {
  functionalModels: ModelWithHealth[];
  testedCount: number;
  removedCount: number;
}

export interface PruneUnavailableResponse {
  prunedCount: number;
  remainingCount: number;
}

export async function saveFunctionalModels(
  providerId: string,
  models: Array<Omit<CreateModelPayload, 'providerId'>>,
): Promise<SaveFunctionalModelsResponse> {
  const data = await requestJson<SaveFunctionalModelsResponse | ModelRecord[]>(
    `/api/providers/${encodeURIComponent(providerId)}/models/save-functional`,
    {
      method: 'POST',
      body: JSON.stringify({ models }),
    },
  );
  return Array.isArray(data) ? { models: data } : data;
}

export async function syncProviderFunctionalModels(
  providerId: string,
  options?: SyncFunctionalModelsOptions,
): Promise<SyncProviderFunctionalResponse> {
  return requestJson<SyncProviderFunctionalResponse>(
    `/api/providers/${encodeURIComponent(providerId)}/models/sync-functional`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function pruneUnavailableModels(options?: {
  providerId?: string;
  includeUntested?: boolean;
}): Promise<PruneUnavailableResponse> {
  return requestJson<PruneUnavailableResponse>('/api/models/prune-unavailable', {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  });
}

export async function copyCredentialSecret(
  providerId: string,
  credId: string,
): Promise<{ secret: string }> {
  return requestJson<{ secret: string }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/secret`,
    {
      method: 'POST',
      body: JSON.stringify({ confirmCopy: true }),
    },
  );
}

export async function discoverModels(providerId: string): Promise<ModelDiscoveryResult> {
  return requestJson<ModelDiscoveryResult>(
    `/api/providers/${encodeURIComponent(providerId)}/models/discover`,
    {
      method: 'POST',
    },
  );
}

export async function runModelTest(input: RunModelTestPayload): Promise<ModelTestResult> {
  const data = await requestJson<ModelTestResult | { result: ModelTestResult }>(
    '/api/models/test',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return 'result' in data ? data.result : data;
}

export async function runModelBatchTest(input: BatchTestRequest): Promise<BatchTestResponse> {
  return requestJson<BatchTestResponse>('/api/models/test-batch', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getSettings(): Promise<AppSettings> {
  const data = await requestJson<AppSettings | { settings: AppSettings }>('/api/settings');
  return 'settings' in data ? data.settings : data;
}

export async function updateSettings(input: UpdateAppSettingsInput): Promise<AppSettings> {
  const data = await requestJson<AppSettings | { settings: AppSettings }>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return 'settings' in data ? data.settings : data;
}

export function globalSearch(query: string, signal?: AbortSignal): Promise<GlobalSearchResponse> {
  const params = new URLSearchParams({ q: query });
  return requestJson<GlobalSearchResponse>(`/api/search?${params.toString()}`, { signal });
}

export async function listConfigurations(): Promise<ConfigurationProfile[]> {
  const data = await requestJson<
    ConfigurationProfile[] | { configurations: ConfigurationProfile[] }
  >('/api/configurations');
  return Array.isArray(data) ? data : data.configurations ?? [];
}

export async function createConfiguration(
  input: CreateConfigurationPayload,
): Promise<ConfigurationProfile> {
  const data = await requestJson<ConfigurationProfile | { configuration: ConfigurationProfile }>(
    '/api/configurations',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return 'configuration' in data ? data.configuration : data;
}

export async function activateConfiguration(id: string): Promise<ConfigurationProfile> {
  const data = await requestJson<ConfigurationProfile | { configuration: ConfigurationProfile }>(
    `/api/configurations/${encodeURIComponent(id)}/activate`,
    { method: 'POST' },
  );
  return 'configuration' in data ? data.configuration : data;
}

export function getDiagnosticsSummary(): Promise<DiagnosticsSummary> {
  return requestJson<DiagnosticsSummary>('/api/diagnostics/summary');
}
