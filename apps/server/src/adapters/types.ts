import type {
  AuthScheme,
  HeaderMap,
  ModelDiscoveryResult,
  NormalizedChatRequest,
  NormalizedChatResponse,
  NormalizedStreamEvent,
  ProtocolFamily,
  ProviderDiagnosticResult,
} from '@apitester/shared';
import type { RequestLogRepository } from '../db/repositories/interfaces.js';

export interface AdapterProviderConfig {
  id: string;
  name?: string;
  protocol: ProtocolFamily;
  baseUrl: string;
  authScheme: AuthScheme;
  authHeaderName?: string | null;
  apiKey?: string | null;
  customHeaders?: HeaderMap;
  allowPrivateNetwork?: boolean;
  tlsVerify?: boolean;
  apiVersion?: string | null;
  organizationId?: string | null;
  timeoutMs?: number;
}

export interface AdapterExecutionContext {
  provider: AdapterProviderConfig;
  requestLogs?: RequestLogRepository;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  conversationId?: string | null;
  modelId?: string | null;
}

export interface ProviderAdapter {
  readonly protocol: ProtocolFamily;
  normalizeBaseUrl(baseUrl: string): string;
  buildAuthHeaders(provider: AdapterProviderConfig): HeaderMap;
  buildHeaders(provider: AdapterProviderConfig, extraHeaders?: HeaderMap): HeaderMap;
  discoverModels(ctx: AdapterExecutionContext): Promise<ModelDiscoveryResult>;
  chat(request: NormalizedChatRequest, ctx: AdapterExecutionContext): Promise<NormalizedChatResponse>;
  streamChat(
    request: NormalizedChatRequest,
    ctx: AdapterExecutionContext,
  ): AsyncIterable<NormalizedStreamEvent>;
  healthCheck(ctx: AdapterExecutionContext): Promise<ProviderDiagnosticResult>;
}
