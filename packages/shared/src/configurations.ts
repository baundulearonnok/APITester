import { z } from 'zod';
import { ChatParametersSchema, MessageRoleSchema, TimingMetricsSchema, ToolCallSchema, UsageMetricsSchema } from './chat.js';
import { NormalizedErrorSchema } from './errors.js';
import { HeaderMapSchema } from './providers.js';

export const ConfigurationProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().nullable().optional(),
  providerId: z.string().nullable().optional(),
  modelKey: z.string().nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  parameters: ChatParametersSchema.default({ stream: true }),
  customHeaders: HeaderMapSchema.default({}),
  isDefault: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ConfigurationProfile = z.infer<typeof ConfigurationProfileSchema>;

export const CreateConfigurationInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  providerId: z.string().min(1).nullable().optional(),
  modelKey: z.string().trim().min(1).nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  parameters: ChatParametersSchema.optional().default({ stream: true }),
  customHeaders: HeaderMapSchema.optional().default({}),
  isDefault: z.boolean().optional().default(false),
});

export type CreateConfigurationInput = z.infer<typeof CreateConfigurationInputSchema>;

export const UpdateConfigurationInputSchema = CreateConfigurationInputSchema.partial();
export type UpdateConfigurationInput = z.infer<typeof UpdateConfigurationInputSchema>;

export const ConversationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  providerId: z.string().nullable().optional(),
  modelKey: z.string().nullable().optional(),
  configurationId: z.string().nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  messageCount: z.number().int().nonnegative().default(0),
  lastMessageAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Conversation = z.infer<typeof ConversationSchema>;

export const CreateConversationInputSchema = z.object({
  title: z.string().trim().min(1).max(200).default('New Session'),
  providerId: z.string().min(1).nullable().optional(),
  modelKey: z.string().trim().min(1).nullable().optional(),
  configurationId: z.string().min(1).nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
});

export type CreateConversationInput = z.infer<typeof CreateConversationInputSchema>;

export const MessageStatusSchema = z.enum([
  'pending',
  'streaming',
  'completed',
  'error',
  'aborted',
]);

export type MessageStatus = z.infer<typeof MessageStatusSchema>;

export const MessageRecordSchema = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  role: MessageRoleSchema,
  content: z.string(),
  reasoningContent: z.string().nullable().optional(),
  toolCalls: z.array(ToolCallSchema).default([]),
  providerId: z.string().nullable().optional(),
  modelKey: z.string().nullable().optional(),
  status: MessageStatusSchema.default('completed'),
  usage: UsageMetricsSchema.nullable().optional(),
  timing: TimingMetricsSchema.nullable().optional(),
  error: NormalizedErrorSchema.nullable().optional(),
  createdAt: z.string(),
});

export type MessageRecord = z.infer<typeof MessageRecordSchema>;

export const PromptTemplateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(160),
  category: z.string().min(1).max(80).default('general'),
  description: z.string().nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  userPrompt: z.string(),
  variables: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  isFavorite: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type PromptTemplate = z.infer<typeof PromptTemplateSchema>;

export const CreatePromptTemplateInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(80).optional().default('general'),
  description: z.string().max(500).nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  userPrompt: z.string().min(1),
  variables: z.array(z.string().trim().min(1)).optional().default([]),
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  isFavorite: z.boolean().optional().default(false),
});

export type CreatePromptTemplateInput = z.infer<typeof CreatePromptTemplateInputSchema>;

export const UpdatePromptTemplateInputSchema = CreatePromptTemplateInputSchema.partial();
export type UpdatePromptTemplateInput = z.infer<typeof UpdatePromptTemplateInputSchema>;
