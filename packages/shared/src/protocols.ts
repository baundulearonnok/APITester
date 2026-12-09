import { z } from 'zod';

export const ProtocolFamilySchema = z.enum([
  'openai_compatible',
  'openai_responses',
  'anthropic_messages',
  'google_gemini',
  'ollama',
  'azure_openai',
  'custom_http',
]);

export type ProtocolFamily = z.infer<typeof ProtocolFamilySchema>;

export const AuthSchemeSchema = z.enum([
  'bearer',
  'x_api_key',
  'api_key_header',
  'query_param',
  'none',
  'custom_header',
]);

export type AuthScheme = z.infer<typeof AuthSchemeSchema>;

export const ProviderPresetIdSchema = z.enum([
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'deepseek',
  'groq',
  'together',
  'ollama',
  'lmstudio',
  'vllm',
  'azure',
  'custom',
]);

export type ProviderPresetId = z.infer<typeof ProviderPresetIdSchema>;

export const ProviderCapabilitiesSchema = z.object({
  supportsChat: z.boolean().default(true),
  supportsStreaming: z.boolean().default(true),
  supportsModelsEndpoint: z.boolean().default(true),
  supportsSystemPrompt: z.boolean().default(true),
  supportsTemperature: z.boolean().default(true),
  supportsTopP: z.boolean().default(true),
  supportsMaxTokens: z.boolean().default(true),
  supportsStopSequences: z.boolean().default(true),
  supportsTools: z.boolean().default(false),
  supportsJsonMode: z.boolean().default(false),
  supportsVision: z.boolean().default(false),
  supportsReasoning: z.boolean().default(false),
  maxContextWindow: z.number().int().positive().nullable().optional(),
  customFields: z.record(z.unknown()).default({}),
});

export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;
