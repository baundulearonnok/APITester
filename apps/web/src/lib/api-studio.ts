import type { z } from 'zod';
import type {
  AppSettings,
  CompareRequest,
  CompareSseEvent,
  ConfigurationExportBundle,
  ConfigurationExportRequest,
  ConfigurationProfile,
  Conversation,
  CreateConfigurationInput,
  CreateConversationInput,
  CreateCredentialInputSchema,
  CreateModelInputSchema,
  CreatePromptTemplateInput,
  CreateProviderInputSchema,
  CredentialSummary,
  ModelDiscoveryResult,
  ModelRecord,
  ModelTestKind,
  ModelTestResult,
  ModelWithHealth,
  NormalizedChatRequest,
  NormalizedError,
  NormalizedStreamEvent,
  PromptTemplate,
  ProtocolDetectionMode,
  ProtocolDetectionResult,
  ProtocolFamily,
  Provider,
  ProviderDiagnosticResult,
  RequestLogRecord,
  RequestType,
  RunModelTestInputSchema,
  UpdateAppSettingsInput,
  UpdateConfigurationInput,
  UpdatePromptTemplateInput,
  UpdateProviderInput,
  MessageRecord,
} from '@apitester/shared';
import { ConfigurationExportRequestSchema } from '@apitester/shared';
import type { DiagnosticsSummary } from '@apitester/shared';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export type WorkbenchTab = 'tester' | 'models' | 'config';

export interface StudioNotification {
  type: 'success' | 'warning' | 'error' | 'info';
  title: string;
  message?: string;
}

export interface StudioPageProps {
  activeProviderId?: string | null;
  activeModelKey?: string | null;
  activeConfigurationId?: string | null;
  initialMode?: 'chat' | 'compare';
  initialCompareTargets?: Array<{ providerId: string; modelKey: string }>;
  onSelectActiveModel?: (providerId: string, modelKey: string) => void;
  onNavigate?: (tab: WorkbenchTab) => void;
  onOpenTester?: () => void;
  onNotify?: (n: StudioNotification) => void;
}

export class ApiStudioError extends Error {
  readonly status: number;
  readonly normalizedError?: NormalizedError;

  constructor(message: string, status: number, normalizedError?: NormalizedError) {
    super(message);
    this.name = 'ApiStudioError';
    this.status = status;
    this.normalizedError = normalizedError;
  }
}

function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined | null>): string {
  const base = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

async function parseErrorResponse(response: Response): Promise<ApiStudioError> {
  const raw = await response.text().catch(() => response.statusText);
  try {
    const parsed = JSON.parse(raw) as { error?: NormalizedError | string; message?: string };
    if (parsed?.error && typeof parsed.error === 'object' && 'message' in parsed.error) {
      return new ApiStudioError(parsed.error.message, response.status, parsed.error);
    }
    if (typeof parsed?.error === 'string') {
      return new ApiStudioError(parsed.error, response.status);
    }
    if (typeof parsed?.message === 'string') {
      return new ApiStudioError(parsed.message, response.status);
    }
  } catch {
    // Non-JSON error body
  }
  return new ApiStudioError(raw || `HTTP ${response.status}`, response.status);
}

export async function studioFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = buildUrl(path);
  const headers: Record<string, string> = {
    ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  const response = await fetch(url, {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') || contentType === '') {
    const text = await response.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  return (await response.text()) as unknown as T;
}

function unwrapArray<T>(data: unknown, keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
    }
  }
  return [];
}

function unwrapObject<T>(data: unknown, key: string): T {
  if (data && typeof data === 'object' && key in (data as Record<string, unknown>)) {
    return (data as Record<string, unknown>)[key] as T;
  }
  return data as T;
}

// ---------- Providers & Models ----------

export async function fetchProviders(): Promise<Provider[]> {
  const res = await studioFetch<unknown>('/api/providers');
  return unwrapArray<Provider>(res, ['providers', 'items', 'data']);
}

export interface ModelsListResponse {
  models: ModelWithHealth[];
  summary?: {
    total: number;
    available: number;
    slow: number;
    unavailable: number;
    avgLatencyMs: number | null;
  };
}

export async function fetchModels(filter?: {
  providerId?: string;
  protocol?: string;
  status?: string;
  search?: string;
  favoritesOnly?: boolean;
}): Promise<ModelsListResponse> {
  const path = buildUrl('/api/models', filter);
  const res = await studioFetch<unknown>(path);
  if (Array.isArray(res)) {
    return { models: res as ModelWithHealth[] };
  }
  const obj = res as Record<string, unknown>;
  return {
    models: unwrapArray<ModelWithHealth>(obj, ['models', 'items', 'data']),
    summary: obj.summary as ModelsListResponse['summary'],
  };
}

// ---------- Settings ----------

export async function fetchSettings(): Promise<AppSettings> {
  const res = await studioFetch<unknown>('/api/settings');
  return unwrapObject<AppSettings>(res, 'settings');
}

export async function updateSettings(input: UpdateAppSettingsInput): Promise<AppSettings> {
  const res = await studioFetch<unknown>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return unwrapObject<AppSettings>(res, 'settings');
}

// ---------- Conversations ----------

export interface ConversationDetail {
  conversation: Conversation;
  messages: MessageRecord[];
}

export interface ContextAdaptationPreview {
  transferable: boolean;
  sourceProtocol?: ProtocolFamily | null;
  targetProtocol: ProtocolFamily;
  warnings: string[];
  adaptedCount: number;
  droppedCount: number;
}

export async function fetchConversations(params?: {
  search?: string;
  includeArchived?: boolean;
}): Promise<Conversation[]> {
  const path = buildUrl('/api/conversations', params);
  const res = await studioFetch<unknown>(path);
  return unwrapArray<Conversation>(res, ['conversations', 'items', 'data']);
}

export async function createConversation(input: CreateConversationInput): Promise<Conversation> {
  const res = await studioFetch<unknown>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<Conversation>(res, 'conversation');
}

export async function fetchConversationDetail(id: string): Promise<ConversationDetail> {
  const res = await studioFetch<Record<string, unknown>>(`/api/conversations/${encodeURIComponent(id)}`);
  if ('conversation' in res) {
    return {
      conversation: res.conversation as Conversation,
      messages: Array.isArray(res.messages) ? (res.messages as MessageRecord[]) : [],
    };
  }
  const { messages, ...rest } = res;
  return {
    conversation: rest as unknown as Conversation,
    messages: Array.isArray(messages) ? (messages as MessageRecord[]) : [],
  };
}

export async function updateConversation(
  id: string,
  patch: Partial<
    Pick<
      Conversation,
      'title' | 'providerId' | 'modelKey' | 'configurationId' | 'systemPrompt' | 'pinned' | 'archived'
    >
  >,
): Promise<Conversation> {
  const res = await studioFetch<unknown>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return unwrapObject<Conversation>(res, 'conversation');
}

export async function deleteConversation(id: string): Promise<void> {
  await studioFetch<void>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function exportConversation(
  id: string,
  format: 'markdown' | 'json',
): Promise<{ content: string; filename: string; mimeType: string }> {
  const url = buildUrl(`/api/conversations/${encodeURIComponent(id)}/export`, { format });
  const response = await fetch(url);
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  const text = await response.text();
  if (format === 'markdown') {
    return {
      content: text,
      filename: `conversation-${id}.md`,
      mimeType: 'text/markdown;charset=utf-8',
    };
  }
  return {
    content: text,
    filename: `conversation-${id}.json`,
    mimeType: 'application/json;charset=utf-8',
  };
}

export async function previewConversationAdaptation(
  conversationId: string,
  target: { providerId: string; modelKey?: string; protocol?: ProtocolFamily },
): Promise<ContextAdaptationPreview> {
  return studioFetch<ContextAdaptationPreview>(
    `/api/conversations/${encodeURIComponent(conversationId)}/adapt-preview`,
    {
      method: 'POST',
      body: JSON.stringify(target),
    },
  );
}

export async function truncateConversationMessage(
  conversationId: string,
  messageId: string,
): Promise<{ deletedCount?: number }> {
  return studioFetch<{ deletedCount?: number }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/truncate`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function deleteConversationMessage(
  conversationId: string,
  messageId: string,
): Promise<void> {
  await studioFetch<void>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    { method: 'DELETE' },
  );
}

// ---------- SSE Parser & Streams ----------

async function readSseStream<TEvent>(
  response: Response,
  onEvent: (event: TEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new ApiStudioError('Streaming response body unavailable', response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload) as TEvent;
      onEvent(parsed);
    } catch {
      // Ignore malformed heartbeat/comment frame
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        break;
      }
      const { value, done } = await reader.read();
      if (done) {
        if (buffer.trim()) {
          processBlock(buffer);
        }
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let separatorIndex = buffer.search(/\r?\n\r?\n/);
      while (separatorIndex !== -1) {
        const block = buffer.slice(0, separatorIndex);
        const match = buffer.slice(separatorIndex).match(/^\r?\n\r?\n/);
        const sepLen = match ? match[0].length : 2;
        buffer = buffer.slice(separatorIndex + sepLen);
        if (block.trim()) {
          processBlock(block);
        }
        separatorIndex = buffer.search(/\r?\n\r?\n/);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function streamChat(
  request: NormalizedChatRequest,
  options: {
    onEvent: (event: NormalizedStreamEvent) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  const response = await fetch(buildUrl('/api/chat/stream'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(request),
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  await readSseStream<NormalizedStreamEvent>(response, options.onEvent, options.signal);
}

export async function streamCompare(
  request: CompareRequest & { compareId?: string },
  options: {
    onRunId?: (runId: string) => void;
    onEvent: (event: CompareSseEvent) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  const response = await fetch(buildUrl('/api/compare/stream'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(request),
    signal: options.signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const runId = response.headers.get('X-Compare-Run-Id');
  if (runId) {
    options.onRunId?.(runId);
  }

  await readSseStream<CompareSseEvent>(response, options.onEvent, options.signal);
}

export async function cancelCompareTarget(payload: {
  runId?: string;
  compareId?: string;
  targetIndex: number;
  targetId?: string;
}): Promise<{ cancelled?: boolean }> {
  return studioFetch<{ cancelled?: boolean }>('/api/compare/cancel', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ---------- Diagnostics & Request Logs ----------

export interface DiagnosticsLogsResponse {
  logs: RequestLogRecord[];
  total?: number;
}

export async function fetchDiagnosticsSummary(): Promise<DiagnosticsSummary> {
  const res = await studioFetch<unknown>('/api/diagnostics/summary');
  return unwrapObject<DiagnosticsSummary>(res, 'summary');
}

export async function fetchDiagnosticsLogs(query?: {
  providerId?: string;
  conversationId?: string;
  requestType?: RequestType;
  success?: boolean;
  limit?: number;
  offset?: number;
}): Promise<DiagnosticsLogsResponse> {
  const path = buildUrl('/api/diagnostics/logs', query);
  const res = await studioFetch<unknown>(path);
  if (Array.isArray(res)) {
    return { logs: res as RequestLogRecord[], total: res.length };
  }
  const obj = res as Record<string, unknown>;
  return {
    logs: unwrapArray<RequestLogRecord>(obj, ['logs', 'items', 'data']),
    total: typeof obj.total === 'number' ? obj.total : undefined,
  };
}

export async function fetchDiagnosticsLogDetail(id: string): Promise<RequestLogRecord> {
  const res = await studioFetch<unknown>(`/api/diagnostics/logs/${encodeURIComponent(id)}`);
  return unwrapObject<RequestLogRecord>(res, 'log');
}

export async function clearDiagnosticsLogs(beforeIso?: string): Promise<{ deletedCount?: number }> {
  const path = buildUrl('/api/diagnostics/logs', beforeIso ? { before: beforeIso } : undefined);
  return studioFetch<{ deletedCount?: number }>(path, { method: 'DELETE' });
}

// ---------- Configurations ----------

export async function fetchConfigurations(): Promise<ConfigurationProfile[]> {
  const res = await studioFetch<unknown>('/api/configurations');
  return unwrapArray<ConfigurationProfile>(res, ['configurations', 'items', 'data']);
}

export async function createConfiguration(
  input: CreateConfigurationInput,
): Promise<ConfigurationProfile> {
  const res = await studioFetch<unknown>('/api/configurations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<ConfigurationProfile>(res, 'configuration');
}

export async function updateConfiguration(
  id: string,
  input: UpdateConfigurationInput,
): Promise<ConfigurationProfile> {
  const res = await studioFetch<unknown>(`/api/configurations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return unwrapObject<ConfigurationProfile>(res, 'configuration');
}

export async function duplicateConfiguration(id: string): Promise<ConfigurationProfile> {
  const res = await studioFetch<unknown>(`/api/configurations/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return unwrapObject<ConfigurationProfile>(res, 'configuration');
}

export async function activateConfiguration(id: string): Promise<{
  configuration: ConfigurationProfile;
  settings?: AppSettings;
}> {
  const res = await studioFetch<Record<string, unknown>>(
    `/api/configurations/${encodeURIComponent(id)}/activate`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  if ('configuration' in res) {
    return {
      configuration: res.configuration as ConfigurationProfile,
      settings: res.settings as AppSettings | undefined,
    };
  }
  return { configuration: res as unknown as ConfigurationProfile };
}

export async function deleteConfiguration(id: string): Promise<void> {
  await studioFetch<void>(`/api/configurations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function exportConfigurations(
  request: ConfigurationExportRequest,
): Promise<ConfigurationExportBundle> {
  const validated = ConfigurationExportRequestSchema.parse(request);
  return studioFetch<ConfigurationExportBundle>('/api/configurations/export', {
    method: 'POST',
    body: JSON.stringify(validated),
  });
}

export async function importConfigurations(bundle: unknown): Promise<{
  importedConfigurations?: number;
  importedProviders?: number;
  configurations?: ConfigurationProfile[];
}> {
  return studioFetch('/api/configurations/import', {
    method: 'POST',
    body: JSON.stringify(bundle),
  });
}

// ---------- Prompt Library ----------

export async function fetchPrompts(filter?: {
  category?: string;
  favoritesOnly?: boolean;
}): Promise<PromptTemplate[]> {
  const path = buildUrl('/api/prompts', filter);
  const res = await studioFetch<unknown>(path);
  return unwrapArray<PromptTemplate>(res, ['prompts', 'items', 'data']);
}

export async function createPrompt(input: CreatePromptTemplateInput): Promise<PromptTemplate> {
  const res = await studioFetch<unknown>('/api/prompts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<PromptTemplate>(res, 'prompt');
}

export async function updatePrompt(
  id: string,
  input: UpdatePromptTemplateInput,
): Promise<PromptTemplate> {
  const res = await studioFetch<unknown>(`/api/prompts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return unwrapObject<PromptTemplate>(res, 'prompt');
}

export async function deletePrompt(id: string): Promise<void> {
  await studioFetch<void>(`/api/prompts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------- Provider & Model Management Actions ----------

export interface ProviderWithCreds extends Provider {
  credentials?: CredentialSummary[];
  hasCredential?: boolean;
  defaultCredentialMasked?: string | null;
}

export interface ProviderDetailData {
  provider: Provider;
  credentials: CredentialSummary[];
}

export async function fetchProviderDetail(id: string): Promise<ProviderDetailData> {
  const res = await studioFetch<ProviderDetailData | ProviderWithCreds>(
    `/api/providers/${encodeURIComponent(id)}`,
  );
  if ('provider' in res) return res;
  return { provider: res, credentials: res.credentials ?? [] };
}

export async function createProviderRecord(
  input: z.input<typeof CreateProviderInputSchema>,
): Promise<ProviderDetailData> {
  const res = await studioFetch<ProviderDetailData | ProviderWithCreds>('/api/providers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if ('provider' in res) return res;
  return { provider: res, credentials: res.credentials ?? [] };
}

export async function updateProviderRecord(
  id: string,
  input: UpdateProviderInput,
): Promise<Provider> {
  const res = await studioFetch<unknown>(`/api/providers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return unwrapObject<Provider>(res, 'provider');
}

export async function duplicateProviderRecord(id: string): Promise<ProviderDetailData> {
  const res = await studioFetch<ProviderDetailData | ProviderWithCreds>(
    `/api/providers/${encodeURIComponent(id)}/duplicate`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  if ('provider' in res) return res;
  return { provider: res, credentials: res.credentials ?? [] };
}

export async function deleteProviderRecord(id: string): Promise<void> {
  await studioFetch<void>(`/api/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function addProviderCred(
  providerId: string,
  input: z.input<typeof CreateCredentialInputSchema>,
): Promise<CredentialSummary> {
  const res = await studioFetch<unknown>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return unwrapObject<CredentialSummary>(res, 'credential');
}

export async function rotateProviderCred(
  providerId: string,
  credId: string,
  secret: string,
): Promise<CredentialSummary> {
  const res = await studioFetch<unknown>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/rotate`,
    { method: 'POST', body: JSON.stringify({ secret }) },
  );
  return unwrapObject<CredentialSummary>(res, 'credential');
}

export async function setDefaultProviderCred(providerId: string, credId: string): Promise<void> {
  await studioFetch<void>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/default`,
    { method: 'PATCH', body: JSON.stringify({}) },
  );
}

export async function deleteProviderCred(providerId: string, credId: string): Promise<void> {
  await studioFetch<void>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}`,
    { method: 'DELETE' },
  );
}

export async function detectProviderProto(
  providerId: string,
  detectionMode?: ProtocolDetectionMode,
): Promise<ProtocolDetectionResult> {
  const res = await studioFetch<unknown>(
    `/api/providers/${encodeURIComponent(providerId)}/detect`,
    { method: 'POST', body: JSON.stringify(detectionMode ? { detectionMode } : {}) },
  );
  return unwrapObject<ProtocolDetectionResult>(res, 'detection');
}

export async function testProviderConn(providerId: string): Promise<ProviderDiagnosticResult> {
  const res = await studioFetch<unknown>(
    `/api/providers/${encodeURIComponent(providerId)}/test`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  return unwrapObject<ProviderDiagnosticResult>(res, 'result');
}

export async function discoverProviderModels(providerId: string): Promise<ModelDiscoveryResult> {
  return studioFetch<ModelDiscoveryResult>(
    `/api/providers/${encodeURIComponent(providerId)}/models/discover`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function createManualModelRecord(
  input: z.input<typeof CreateModelInputSchema>,
): Promise<ModelRecord> {
  const res = await studioFetch<unknown>('/api/models', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<ModelRecord>(res, 'model');
}

export async function toggleModelFavoriteRecord(
  id: string,
  isFavorite?: boolean,
): Promise<ModelRecord> {
  const res = await studioFetch<unknown>(`/api/models/${encodeURIComponent(id)}/favorite`, {
    method: 'PATCH',
    body: JSON.stringify(isFavorite === undefined ? {} : { isFavorite }),
  });
  return unwrapObject<ModelRecord>(res, 'model');
}

export async function deleteModelRecord(id: string): Promise<void> {
  await studioFetch<void>(`/api/models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchModelTests(id: string, limit = 20): Promise<ModelTestResult[]> {
  const res = await studioFetch<unknown>(
    `/api/models/${encodeURIComponent(id)}/tests?limit=${limit}`,
  );
  return unwrapArray<ModelTestResult>(res, ['tests', 'items', 'data']);
}

export async function executeModelTest(
  input: z.input<typeof RunModelTestInputSchema>,
): Promise<ModelTestResult> {
  const res = await studioFetch<unknown>('/api/models/test', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<ModelTestResult>(res, 'result');
}

export async function executeModelBatchTest(input: {
  items: Array<z.input<typeof RunModelTestInputSchema>>;
  testKind?: ModelTestKind;
}): Promise<{ results: ModelTestResult[]; total: number; succeeded: number; failed: number }> {
  return studioFetch('/api/models/test-batch', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function copyProviderCredentialSecret(
  providerId: string,
  credId: string,
): Promise<string> {
  const res = await studioFetch<{ secret: string }>(
    `/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credId)}/secret`,
    {
      method: 'POST',
      body: JSON.stringify({ confirmCopy: true }),
    },
  );
  return res.secret;
}

export async function pruneUnavailableModels(options?: {
  providerId?: string;
  includeUntested?: boolean;
}): Promise<{ prunedCount: number; remainingCount: number }> {
  return studioFetch<{ prunedCount: number; remainingCount: number }>(
    '/api/models/prune-unavailable',
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function syncProviderFunctionalModels(
  providerId: string,
  options?: {
    testAll?: boolean;
    pruneDead?: boolean;
    prompt?: string;
    maxTokens?: number;
    timeoutMs?: number;
  },
): Promise<{
  functionalModels: ModelWithHealth[];
  testedCount: number;
  removedCount: number;
}> {
  return studioFetch(
    `/api/providers/${encodeURIComponent(providerId)}/models/sync-functional`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function syncAllFunctionalModels(options?: {
  pruneDead?: boolean;
}): Promise<{
  providersSynced: number;
  testedCount: number;
  functionalCount: number;
  removedCount: number;
}> {
  return studioFetch('/api/models/sync-functional', {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  });
}
