import { z } from 'zod';
import { NormalizedErrorSchema } from './errors.js';
import { ProtocolFamilySchema } from './protocols.js';

export const ModelSourceSchema = z.enum(['discovered', 'manual']);
export type ModelSource = z.infer<typeof ModelSourceSchema>;

export const ModelCapabilitiesSchema = z.object({
  chat: z.boolean().optional(),
  streaming: z.boolean().optional(),
  tools: z.boolean().optional(),
  vision: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  jsonMode: z.boolean().optional(),
  embeddings: z.boolean().optional(),
});

export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

export const ModelRecordSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  modelKey: z.string().min(1).max(256),
  displayName: z.string().min(1).max(256),
  source: ModelSourceSchema,
  contextWindow: z.number().int().positive().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
  capabilities: ModelCapabilitiesSchema.default({}),
  pricingInputPer1M: z.number().nonnegative().nullable().optional(),
  pricingOutputPer1M: z.number().nonnegative().nullable().optional(),
  tags: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  isFavorite: z.boolean().default(false),
  lastUsedAt: z.string().nullable().optional(),
  discoveredAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ModelRecord = z.infer<typeof ModelRecordSchema>;

export const CreateModelInputSchema = z.object({
  providerId: z.string().min(1),
  modelKey: z.string().trim().min(1).max(256),
  displayName: z.string().trim().min(1).max(256).optional(),
  contextWindow: z.number().int().positive().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
  capabilities: ModelCapabilitiesSchema.optional().default({}),
  pricingInputPer1M: z.number().nonnegative().nullable().optional(),
  pricingOutputPer1M: z.number().nonnegative().nullable().optional(),
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  enabled: z.boolean().optional().default(true),
});

export type CreateModelInput = z.infer<typeof CreateModelInputSchema>;

export const ModelDiscoveryResultSchema = z.object({
  providerId: z.string().min(1),
  protocol: ProtocolFamilySchema,
  endpoint: z.string(),
  models: z.array(ModelRecordSchema),
  latencyMs: z.number().nonnegative(),
  rawCount: z.number().int().nonnegative(),
  error: NormalizedErrorSchema.nullable().optional(),
});

export type ModelDiscoveryResult = z.infer<typeof ModelDiscoveryResultSchema>;

export const ModelTestKindSchema = z.enum([
  'ping',
  'chat_completion',
  'streaming',
  'tool_call',
  'json_mode',
  'vision',
  'latency_benchmark',
]);

export type ModelTestKind = z.infer<typeof ModelTestKindSchema>;

export const RunModelTestInputSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1).optional(),
  modelKey: z.string().trim().min(1),
  testKind: ModelTestKindSchema.default('chat_completion'),
  prompt: z.string().optional(),
  stream: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
});

export type RunModelTestInput = z.infer<typeof RunModelTestInputSchema>;

export const ModelTestResultSchema = z.object({
  id: z.string().min(1),
  modelId: z.string().nullable().optional(),
  providerId: z.string().nullable().optional(),
  modelKey: z.string().min(1),
  testKind: ModelTestKindSchema,
  success: z.boolean(),
  statusCode: z.number().int().nullable().optional(),
  ttftMs: z.number().nonnegative().nullable().optional(),
  totalLatencyMs: z.number().nonnegative().nullable().optional(),
  tokensPerSec: z.number().nonnegative().nullable().optional(),
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  outputPreview: z.string().nullable().optional(),
  error: NormalizedErrorSchema.nullable().optional(),
  createdAt: z.string(),
});

export type ModelTestResult = z.infer<typeof ModelTestResultSchema>;
