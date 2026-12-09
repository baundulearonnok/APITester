import { z } from 'zod';
import { ErrorCategorySchema } from './errors.js';
import { HeaderMapSchema } from './providers.js';

export const RequestTypeSchema = z.enum([
  'chat',
  'stream',
  'discover_models',
  'test_model',
  'health_check',
]);

export type RequestType = z.infer<typeof RequestTypeSchema>;

export const RequestLogRecordSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().nullable().optional(),
  modelId: z.string().nullable().optional(),
  modelKey: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  requestType: RequestTypeSchema,
  method: z.string().min(1),
  targetUrl: z.string().min(1),
  requestHeadersRedacted: HeaderMapSchema.default({}),
  requestBodyRedacted: z.string().nullable().optional(),
  responseStatus: z.number().int().nullable().optional(),
  responseHeadersRedacted: HeaderMapSchema.default({}),
  responseBodyRedacted: z.string().nullable().optional(),
  ttftMs: z.number().nonnegative().nullable().optional(),
  totalLatencyMs: z.number().nonnegative().nullable().optional(),
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  success: z.boolean(),
  errorCategory: ErrorCategorySchema.nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  createdAt: z.string(),
});

export type RequestLogRecord = z.infer<typeof RequestLogRecordSchema>;

export const ThemePreferenceSchema = z.enum(['dark', 'light', 'system']);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const AppSettingsSchema = z.object({
  theme: ThemePreferenceSchema.default('dark'),
  defaultTimeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
  allowPrivateNetworkDefault: z.boolean().default(false),
  redactLogsByDefault: z.boolean().default(true),
  autoSaveConversations: z.boolean().default(true),
  compactDensity: z.boolean().default(false),
  updatedAt: z.string(),
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const UpdateAppSettingsInputSchema = AppSettingsSchema.omit({ updatedAt: true }).partial();
export type UpdateAppSettingsInput = z.infer<typeof UpdateAppSettingsInputSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('modelpilot-server'),
  version: z.string(),
  uptimeSec: z.number().nonnegative(),
  dbReady: z.boolean(),
  dbDriver: z.literal('node:sqlite'),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
