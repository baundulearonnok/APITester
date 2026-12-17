import { z } from 'zod';
import {
  ChatParametersSchema,
  FinishReasonSchema,
  TimingMetricsSchema,
  UsageMetricsSchema,
} from './chat.js';
import {
  ConfigurationProfileSchema,
  ConversationSchema,
  PromptTemplateSchema,
} from './configurations.js';
import { ErrorCategorySchema, NormalizedErrorSchema } from './errors.js';
import { ModelRecordSchema, ModelTestResultSchema } from './models.js';
import {
  AuthSchemeSchema,
  ProtocolFamilySchema,
  ProviderPresetIdSchema,
} from './protocols.js';
import { HeaderMapSchema, ProviderSchema } from './providers.js';

export const ProtocolDetectionModeSchema = z.enum([
  'auto',
  'openai_compatible',
  'openai_responses',
  'anthropic_messages',
]);

export type ProtocolDetectionMode = z.infer<typeof ProtocolDetectionModeSchema>;

export const EndpointSupportStatusSchema = z.enum(['supported', 'unsupported', 'unknown']);
export type EndpointSupportStatus = z.infer<typeof EndpointSupportStatusSchema>;

export const ProtocolDetectionConfidenceSchema = z.enum(['high', 'medium', 'low', 'none']);
export type ProtocolDetectionConfidence = z.infer<typeof ProtocolDetectionConfidenceSchema>;

export const ProtocolDetectionEvidenceSchema = z.object({
  endpoint: z.string(),
  method: z.enum(['GET', 'POST', 'HEAD']),
  status: z.number().int().nullable().optional(),
  support: EndpointSupportStatusSchema,
  note: z.string(),
});

export type ProtocolDetectionEvidence = z.infer<typeof ProtocolDetectionEvidenceSchema>;

export const ProtocolDetectionResultSchema = z.object({
  normalizedBaseUrl: z.string(),
  detectedProtocol: ProtocolFamilySchema,
  detectedAuthScheme: AuthSchemeSchema,
  confidence: ProtocolDetectionConfidenceSchema,
  endpoints: z.object({
    models: EndpointSupportStatusSchema,
    chatCompletions: EndpointSupportStatusSchema,
    responses: EndpointSupportStatusSchema,
    anthropicMessages: EndpointSupportStatusSchema,
  }),
  authValid: z.boolean().nullable(),
  httpStatus: z.number().int().nullable().optional(),
  responseTimeMs: z.number().nonnegative(),
  evidence: z.array(z.string()),
  evidenceDetails: z.array(ProtocolDetectionEvidenceSchema).optional(),
  error: NormalizedErrorSchema.nullable().optional(),
  detectedAt: z.string(),
});

export type ProtocolDetectionResult = z.infer<typeof ProtocolDetectionResultSchema>;

export const ModelHealthStatusSchema = z.enum([
  'available',
  'slow',
  'unavailable',
  'auth_error',
  'rate_limited',
  'timeout',
  'unknown',
]);

export type ModelHealthStatus = z.infer<typeof ModelHealthStatusSchema>;

export const ModelWithHealthSchema = ModelRecordSchema.extend({
  isFavorite: z.boolean().optional(),
  lastUsedAt: z.string().nullable().optional(),
  latestTest: ModelTestResultSchema.nullable().optional(),
  healthStatus: ModelHealthStatusSchema,
});

export type ModelWithHealth = z.infer<typeof ModelWithHealthSchema>;

export const QuickConnectStepSchema = z.enum([
  'validating',
  'detecting_protocol',
  'authenticating',
  'fetching_models',
  'testing_models',
  'finalizing',
]);

export type QuickConnectStep = z.infer<typeof QuickConnectStepSchema>;

export const QuickConnectRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  presetId: ProviderPresetIdSchema.nullable().optional(),
  baseUrl: z.string().trim().url(),
  apiKey: z.string().trim().min(1).optional(),
  authScheme: AuthSchemeSchema.optional(),
  authHeaderName: z.string().trim().min(1).max(120).nullable().optional(),
  detectionMode: ProtocolDetectionModeSchema.optional().default('auto'),
  allowPrivateNetwork: z.boolean().optional().default(false),
  tlsVerify: z.boolean().optional().default(true),
  apiVersion: z.string().trim().min(1).max(80).nullable().optional(),
  organizationId: z.string().trim().min(1).max(160).nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional().default(30_000),
  customHeaders: HeaderMapSchema.optional().default({}),
  testModels: z.boolean().optional().default(true),
  maxModelsToTest: z.number().int().min(1).max(100).optional().default(100),
  testPrompt: z.string().trim().min(1).max(2000).optional(),
  saveProvider: z.boolean().optional().default(true),
});

export type QuickConnectRequest = z.infer<typeof QuickConnectRequestSchema>;

export const QuickConnectSseEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('step'),
    step: QuickConnectStepSchema,
    status: z.enum(['started', 'completed', 'skipped', 'failed']),
    message: z.string(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('detection'),
    result: ProtocolDetectionResultSchema,
  }),
  z.object({
    type: z.literal('models_discovered'),
    models: z.array(ModelRecordSchema),
    totalCount: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('model_test_progress'),
    modelKey: z.string(),
    index: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    status: z.enum(['running', 'completed']),
    result: ModelTestResultSchema.optional(),
  }),
  z.object({
    type: z.literal('partial_error'),
    step: QuickConnectStepSchema,
    error: NormalizedErrorSchema,
  }),
  z.object({
    type: z.literal('complete'),
    provider: ProviderSchema.nullable().optional(),
    detection: ProtocolDetectionResultSchema,
    models: z.array(ModelWithHealthSchema),
    testResults: z.array(ModelTestResultSchema),
    warnings: z.array(NormalizedErrorSchema).default([]),
    completedAt: z.string(),
  }),
  z.object({
    type: z.literal('error'),
    step: QuickConnectStepSchema.optional(),
    error: NormalizedErrorSchema,
  }),
]);

export type QuickConnectSseEvent = z.infer<typeof QuickConnectSseEventSchema>;

export const CompareTargetSchema = z.object({
  targetId: z.string().min(1).optional(),
  providerId: z.string().min(1),
  modelKey: z.string().trim().min(1),
  credentialId: z.string().min(1).optional(),
  protocol: ProtocolFamilySchema.optional(),
  parameters: ChatParametersSchema.optional(),
});

export type CompareTarget = z.infer<typeof CompareTargetSchema>;

export const CompareRequestSchema = z.object({
  prompt: z.string().min(1),
  systemPrompt: z.string().optional(),
  targets: z.array(CompareTargetSchema).min(2).max(4),
  parameters: ChatParametersSchema.optional().default({ stream: true }),
});

export type CompareRequest = z.infer<typeof CompareRequestSchema>;

export const CompareSseEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('target_start'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    providerId: z.string(),
    modelKey: z.string(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.literal('target_delta'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('target_reasoning_delta'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('target_usage'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    usage: UsageMetricsSchema,
  }),
  z.object({
    type: z.literal('target_done'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    finishReason: FinishReasonSchema,
    usage: UsageMetricsSchema.optional(),
    timing: TimingMetricsSchema,
    content: z.string(),
    reasoningContent: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('target_error'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    error: NormalizedErrorSchema,
    timing: TimingMetricsSchema.optional(),
  }),
  z.object({
    type: z.literal('target_aborted'),
    targetIndex: z.number().int().nonnegative(),
    targetId: z.string(),
    reason: z.string().optional(),
    timing: TimingMetricsSchema.optional(),
  }),
  z.object({
    type: z.literal('compare_done'),
    completedAt: z.string(),
  }),
]);

export type CompareSseEvent = z.infer<typeof CompareSseEventSchema>;

export const DiagnosticsSummarySchema = z.object({
  totals: z.object({
    totalRequests: z.number().int().nonnegative(),
    successfulRequests: z.number().int().nonnegative(),
    failedRequests: z.number().int().nonnegative(),
    totalInputTokens: z.number().int().nonnegative(),
    totalOutputTokens: z.number().int().nonnegative(),
  }),
  successRate: z.number().min(0).max(1),
  avgLatencyMs: z.number().nonnegative().nullable(),
  p95LatencyMs: z.number().nonnegative().nullable(),
  errorCountsByCategory: z.record(ErrorCategorySchema, z.number().int().nonnegative()),
  recentLatencySeries: z.array(
    z.object({
      timestamp: z.string(),
      latencyMs: z.number().nonnegative().nullable(),
      ttftMs: z.number().nonnegative().nullable().optional(),
      success: z.boolean(),
      providerId: z.string().nullable().optional(),
      modelKey: z.string().nullable().optional(),
    }),
  ),
  providerHealth: z.array(
    z.object({
      providerId: z.string(),
      providerName: z.string(),
      protocol: ProtocolFamilySchema,
      enabled: z.boolean(),
      totalRequests: z.number().int().nonnegative(),
      successRate: z.number().min(0).max(1),
      avgLatencyMs: z.number().nonnegative().nullable(),
      lastStatus: z.enum(['ok', 'degraded', 'error', 'unknown']),
      lastCheckedAt: z.string().nullable().optional(),
    }),
  ),
  endpointHealth: z.array(
    z.object({
      endpoint: z.string(),
      totalRequests: z.number().int().nonnegative(),
      successRate: z.number().min(0).max(1),
      avgLatencyMs: z.number().nonnegative().nullable(),
      lastStatusCode: z.number().int().nullable().optional(),
    }),
  ),
});

export type DiagnosticsSummary = z.infer<typeof DiagnosticsSummarySchema>;

export const ExportedCredentialSchema = z.object({
  label: z.string(),
  maskedValue: z.string(),
  isDefault: z.boolean(),
  secret: z.string().optional(),
});

export type ExportedCredential = z.infer<typeof ExportedCredentialSchema>;

export const ExportedProviderSchema = ProviderSchema.extend({
  credentials: z.array(ExportedCredentialSchema).default([]),
});

export type ExportedProvider = z.infer<typeof ExportedProviderSchema>;

export const ConfigurationExportBundleSchema = z.object({
  version: z.literal('1.0'),
  exportedAt: z.string(),
  includesSecrets: z.boolean().default(false),
  configurations: z.array(ConfigurationProfileSchema),
  providers: z.array(ExportedProviderSchema),
});

export type ConfigurationExportBundle = z.infer<typeof ConfigurationExportBundleSchema>;

export const ConfigurationExportRequestSchema = z
  .object({
    configurationIds: z.array(z.string().min(1)).optional(),
    providerIds: z.array(z.string().min(1)).optional(),
    includeSecrets: z.boolean().optional().default(false),
    confirmSecretExport: z.boolean().optional().default(false),
  })
  .refine((data) => !data.includeSecrets || data.confirmSecretExport, {
    message: 'confirmSecretExport must be true when includeSecrets is enabled',
    path: ['confirmSecretExport'],
  });

export type ConfigurationExportRequest = z.infer<typeof ConfigurationExportRequestSchema>;

export const GlobalSearchResponseSchema = z.object({
  query: z.string(),
  models: z.array(ModelRecordSchema),
  providers: z.array(ProviderSchema),
  conversations: z.array(ConversationSchema),
  prompts: z.array(PromptTemplateSchema),
  configurations: z.array(ConfigurationProfileSchema),
});

export type GlobalSearchResponse = z.infer<typeof GlobalSearchResponseSchema>;
