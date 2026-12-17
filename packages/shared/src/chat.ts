import { z } from 'zod';
import { NormalizedErrorSchema } from './errors.js';
import { HeaderMapSchema } from './providers.js';

export const MessageRoleSchema = z.enum(['system', 'user', 'assistant', 'tool']);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const ContentPartSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    text: z.string(),
  }),
  z.object({
    type: z.literal('image_url'),
    url: z.string(),
    mimeType: z.string().optional(),
  }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal('tool_result'),
    toolCallId: z.string(),
    content: z.string(),
    isError: z.boolean().optional(),
  }),
]);

export type ContentPart = z.infer<typeof ContentPartSchema>;

export const ToolDefinitionSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  parameters: z.record(z.unknown()).default({ type: 'object', properties: {} }),
});

export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  argumentsJson: z.string(),
});

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ChatParametersSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  maxTokens: z.number().int().positive().max(1_000_000).optional(),
  stopSequences: z.array(z.string()).max(16).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  seed: z.number().int().optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  jsonMode: z.boolean().optional(),
  stream: z.boolean().optional().default(true),
  extraParams: z.record(z.unknown()).optional(),
});

export type ChatParameters = z.infer<typeof ChatParametersSchema>;

export const ChatMessageInputSchema = z.object({
  role: MessageRoleSchema,
  content: z.union([z.string(), z.array(ContentPartSchema)]),
  name: z.string().optional(),
  toolCallId: z.string().optional(),
  toolCalls: z.array(ToolCallSchema).optional(),
});

export type ChatMessageInput = z.infer<typeof ChatMessageInputSchema>;

export const NormalizedChatRequestSchema = z.object({
  providerId: z.string().min(1),
  credentialId: z.string().min(1).optional(),
  modelKey: z.string().trim().min(1),
  configurationId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  messages: z.array(ChatMessageInputSchema).min(1),
  systemPrompt: z.string().optional(),
  tools: z.array(ToolDefinitionSchema).optional(),
  parameters: ChatParametersSchema.optional().default({ stream: true }),
  customHeaders: HeaderMapSchema.optional(),
  saveToHistory: z.boolean().optional().default(true),
});

export type NormalizedChatRequest = z.infer<typeof NormalizedChatRequestSchema>;

export const UsageMetricsSchema = z.object({
  inputTokens: z.number().int().nonnegative().nullable().optional(),
  outputTokens: z.number().int().nonnegative().nullable().optional(),
  totalTokens: z.number().int().nonnegative().nullable().optional(),
  reasoningTokens: z.number().int().nonnegative().nullable().optional(),
  cachedInputTokens: z.number().int().nonnegative().nullable().optional(),
  estimatedCostUsd: z.number().nonnegative().nullable().optional(),
});

export type UsageMetrics = z.infer<typeof UsageMetricsSchema>;

export const TimingMetricsSchema = z.object({
  startedAt: z.string(),
  ttftMs: z.number().nonnegative().nullable().optional(),
  totalLatencyMs: z.number().nonnegative(),
  tokensPerSec: z.number().nonnegative().nullable().optional(),
});

export type TimingMetrics = z.infer<typeof TimingMetricsSchema>;

export const FinishReasonSchema = z.enum([
  'stop',
  'length',
  'tool_calls',
  'content_filter',
  'error',
  'aborted',
  'unknown',
]);

export type FinishReason = z.infer<typeof FinishReasonSchema>;

export const NormalizedChatResponseSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  modelKey: z.string(),
  conversationId: z.string().nullable().optional(),
  messageId: z.string().nullable().optional(),
  content: z.string(),
  reasoningContent: z.string().nullable().optional(),
  toolCalls: z.array(ToolCallSchema).default([]),
  finishReason: FinishReasonSchema,
  usage: UsageMetricsSchema,
  timing: TimingMetricsSchema,
  rawStatus: z.number().int().optional(),
  rawResponseHeaders: HeaderMapSchema.optional(),
});

export type NormalizedChatResponse = z.infer<typeof NormalizedChatResponseSchema>;

export const NormalizedStreamEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    requestId: z.string(),
    providerId: z.string(),
    modelKey: z.string(),
    conversationId: z.string().nullable().optional(),
    messageId: z.string().nullable().optional(),
    startedAt: z.string(),
  }),
  z.object({
    type: z.literal('delta'),
    text: z.string(),
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('reasoning_delta'),
    text: z.string(),
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('tool_call_delta'),
    index: z.number().int().nonnegative(),
    id: z.string().optional(),
    name: z.string().optional(),
    argumentsDelta: z.string(),
  }),
  z.object({
    type: z.literal('usage'),
    usage: UsageMetricsSchema,
  }),
  z.object({
    type: z.literal('fallback'),
    fromProviderId: z.string(),
    fromModelKey: z.string(),
    toProviderId: z.string(),
    toModelKey: z.string(),
    reason: NormalizedErrorSchema,
    attempt: z.number().int().positive(),
    pruned: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('done'),
    finishReason: FinishReasonSchema,
    usage: UsageMetricsSchema.optional(),
    timing: TimingMetricsSchema,
    response: NormalizedChatResponseSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    error: NormalizedErrorSchema,
    timing: TimingMetricsSchema.optional(),
  }),
]);

export type NormalizedStreamEvent = z.infer<typeof NormalizedStreamEventSchema>;

export const SseEventFrameSchema = z.object({
  id: z.string().optional(),
  event: z.string().optional(),
  data: z.string(),
  retry: z.number().int().nonnegative().optional(),
});

export type SseEventFrame = z.infer<typeof SseEventFrameSchema>;
