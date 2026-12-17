import type {
  AppSettings,
  ConfigurationProfile,
  Conversation,
  CreateConfigurationInput,
  CreateConversationInput,
  CreateModelInput,
  CreatePromptTemplateInput,
  CreateProviderInput,
  CredentialSummary,
  MessageRecord,
  ModelRecord,
  ModelTestResult,
  PromptTemplate,
  Provider,
  ProviderCapabilities,
  RequestLogRecord,
  UpdateAppSettingsInput,
  UpdateConfigurationInput,
  UpdatePromptTemplateInput,
  UpdateProviderInput,
} from '@apitester/shared';

export interface StoredCredentialRecord extends CredentialSummary {
  encryptedSecret: string;
}

export interface CreateStoredCredentialParams {
  providerId: string;
  label: string;
  encryptedSecret: string;
  maskedValue: string;
  isDefault: boolean;
  /** HMAC fingerprint of the plaintext, used to reject duplicate API keys. */
  secretFingerprint?: string | null;
}

/** Describes where an already-stored copy of the same API key lives. */
export interface CredentialConflict {
  credentialId: string;
  credentialLabel: string;
  providerId: string;
  providerName: string;
}

/**
 * Duplicate detection is scoped per provider: the same key may legitimately
 * exist on two different provider connections (e.g. a duplicated provider).
 */
export type CredentialConflictScope = 'provider' | 'global';

export interface AppendMessageParams {
  conversationId: string;
  role: MessageRecord['role'];
  content: string;
  reasoningContent?: string | null;
  toolCalls?: MessageRecord['toolCalls'];
  providerId?: string | null;
  modelKey?: string | null;
  status?: MessageRecord['status'];
  usage?: MessageRecord['usage'];
  timing?: MessageRecord['timing'];
  error?: MessageRecord['error'];
}

export interface CreateRequestLogParams {
  providerId?: string | null;
  modelId?: string | null;
  modelKey?: string | null;
  conversationId?: string | null;
  requestType: RequestLogRecord['requestType'];
  method: string;
  targetUrl: string;
  requestHeadersRedacted: Record<string, string>;
  requestBodyRedacted?: string | null;
  responseStatus?: number | null;
  responseHeadersRedacted?: Record<string, string>;
  responseBodyRedacted?: string | null;
  ttftMs?: number | null;
  totalLatencyMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  success: boolean;
  errorCategory?: RequestLogRecord['errorCategory'];
  errorMessage?: string | null;
}

export interface RequestLogQuery {
  providerId?: string;
  conversationId?: string;
  requestType?: RequestLogRecord['requestType'];
  success?: boolean;
  limit?: number;
  offset?: number;
}

export interface ProviderRepository {
  list(): Provider[];
  findById(id: string): Provider | null;
  findBySlug(slug: string): Provider | null;
  create(input: CreateProviderInput): Provider;
  update(id: string, input: UpdateProviderInput): Provider | null;
  upsertCapabilities(providerId: string, capabilities: Partial<ProviderCapabilities>): ProviderCapabilities;
  delete(id: string): boolean;
}

export interface CredentialRepository {
  listByProvider(providerId: string): CredentialSummary[];
  findById(id: string): StoredCredentialRecord | null;
  findDefaultForProvider(providerId: string): StoredCredentialRecord | null;
  /**
   * Finds an existing credential with the same secret fingerprint.
   * With `providerId` the lookup is scoped to that provider (the rule that
   * blocks duplicates); without it the lookup is global and is used only for
   * diagnostics and backfill reporting.
   */
  findByFingerprint(
    fingerprint: string,
    scope?: CredentialConflictScope,
    providerId?: string,
  ): CredentialConflict | null;
  /** Lists credentials that have no fingerprint yet (pre-migration rows). */
  listWithoutFingerprint(): StoredCredentialRecord[];
  setFingerprint(id: string, fingerprint: string): void;
  create(params: CreateStoredCredentialParams): CredentialSummary;
  setDefault(providerId: string, credentialId: string): boolean;
  rotateSecret(
    id: string,
    encryptedSecret: string,
    maskedValue: string,
    secretFingerprint?: string | null,
  ): CredentialSummary | null;
  delete(id: string): boolean;
}

export interface ModelRepository {
  list(filter?: { providerId?: string; enabledOnly?: boolean; favoritesOnly?: boolean }): ModelRecord[];
  findById(id: string): ModelRecord | null;
  findByProviderAndKey(providerId: string, modelKey: string): ModelRecord | null;
  createManual(input: CreateModelInput): ModelRecord;
  upsertDiscovered(
    providerId: string,
    models: Array<Omit<CreateModelInput, 'providerId'>>,
  ): ModelRecord[];
  setEnabled(id: string, enabled: boolean): ModelRecord | null;
  setFavorite(id: string, isFavorite: boolean): ModelRecord | null;
  touchLastUsed(id: string, timestamp?: string): void;
  delete(id: string): boolean;
}

export interface ModelTestResultRepository {
  listByModel(modelId: string, limit?: number): ModelTestResult[];
  listRecent(limit?: number): ModelTestResult[];
  create(result: Omit<ModelTestResult, 'id' | 'createdAt'>): ModelTestResult;
}

export interface ConfigurationRepository {
  list(): ConfigurationProfile[];
  findById(id: string): ConfigurationProfile | null;
  create(input: CreateConfigurationInput): ConfigurationProfile;
  update(id: string, input: UpdateConfigurationInput): ConfigurationProfile | null;
  delete(id: string): boolean;
}

export interface ConversationRepository {
  list(options?: { includeArchived?: boolean; limit?: number }): Conversation[];
  findById(id: string): Conversation | null;
  create(input: CreateConversationInput): Conversation;
  update(
    id: string,
    patch: Partial<Pick<Conversation, 'title' | 'providerId' | 'modelKey' | 'configurationId' | 'systemPrompt' | 'pinned' | 'archived'>>,
  ): Conversation | null;
  delete(id: string): boolean;
}

export interface MessageRepository {
  listByConversation(conversationId: string): MessageRecord[];
  findById(id: string): MessageRecord | null;
  append(params: AppendMessageParams): MessageRecord;
  update(
    id: string,
    patch: Partial<
      Pick<
        MessageRecord,
        | 'content'
        | 'reasoningContent'
        | 'toolCalls'
        | 'status'
        | 'usage'
        | 'timing'
        | 'error'
        | 'providerId'
        | 'modelKey'
      >
    >,
  ): MessageRecord | null;
  delete(id: string): boolean;
}

export interface PromptLibraryRepository {
  list(filter?: { category?: string; favoritesOnly?: boolean }): PromptTemplate[];
  findById(id: string): PromptTemplate | null;
  create(input: CreatePromptTemplateInput): PromptTemplate;
  update(id: string, input: UpdatePromptTemplateInput): PromptTemplate | null;
  delete(id: string): boolean;
}

export interface RequestLogRepository {
  list(query?: RequestLogQuery): RequestLogRecord[];
  findById(id: string): RequestLogRecord | null;
  create(params: CreateRequestLogParams): RequestLogRecord;
  clearOlderThan(isoTimestamp: string): number;
}

export interface AppSettingsRepository {
  get(): AppSettings;
  update(input: UpdateAppSettingsInput): AppSettings;
}

export interface RepositoriesBundle {
  providers: ProviderRepository;
  credentials: CredentialRepository;
  models: ModelRepository;
  modelTests: ModelTestResultRepository;
  configurations: ConfigurationRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  promptLibrary: PromptLibraryRepository;
  requestLogs: RequestLogRepository;
  appSettings: AppSettingsRepository;
}
