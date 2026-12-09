import { z } from 'zod';
import { NormalizedErrorSchema } from './errors.js';
import {
  AuthSchemeSchema,
  ProtocolFamilySchema,
  ProviderCapabilitiesSchema,
  ProviderPresetIdSchema,
} from './protocols.js';

export const HeaderMapSchema = z.record(z.string(), z.string());
export type HeaderMap = z.infer<typeof HeaderMapSchema>;

export const ProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  slug: z.string().min(1).max(120),
  presetId: ProviderPresetIdSchema.nullable().optional(),
  protocol: ProtocolFamilySchema,
  baseUrl: z.string().url(),
  authScheme: AuthSchemeSchema,
  authHeaderName: z.string().nullable().optional(),
  customHeaders: HeaderMapSchema.default({}),
  allowPrivateNetwork: z.boolean().default(false),
  tlsVerify: z.boolean().default(true),
  apiVersion: z.string().nullable().optional(),
  organizationId: z.string().nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
  enabled: z.boolean().default(true),
  capabilities: ProviderCapabilitiesSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Provider = z.infer<typeof ProviderSchema>;

export const CreateProviderInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(120).optional(),
  presetId: ProviderPresetIdSchema.nullable().optional(),
  protocol: ProtocolFamilySchema,
  baseUrl: z.string().trim().url(),
  authScheme: AuthSchemeSchema.default('bearer'),
  authHeaderName: z.string().trim().min(1).max(120).nullable().optional(),
  customHeaders: HeaderMapSchema.optional().default({}),
  allowPrivateNetwork: z.boolean().optional().default(false),
  tlsVerify: z.boolean().optional().default(true),
  apiVersion: z.string().trim().min(1).max(80).nullable().optional(),
  organizationId: z.string().trim().min(1).max(160).nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional().default(60_000),
  enabled: z.boolean().optional().default(true),
  apiKey: z.string().trim().min(1).optional(),
  credentialLabel: z.string().trim().min(1).max(120).optional(),
  capabilities: ProviderCapabilitiesSchema.partial().optional(),
});

export type CreateProviderInput = z.infer<typeof CreateProviderInputSchema>;

export const UpdateProviderInputSchema = CreateProviderInputSchema.partial().omit({
  apiKey: true,
  credentialLabel: true,
});

export type UpdateProviderInput = z.infer<typeof UpdateProviderInputSchema>;

export const CredentialSummarySchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1),
  maskedValue: z.string().min(1),
  isDefault: z.boolean(),
  lastRotatedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CredentialSummary = z.infer<typeof CredentialSummarySchema>;

export const CreateCredentialInputSchema = z.object({
  label: z.string().trim().min(1).max(120).default('Default'),
  secret: z.string().min(1),
  isDefault: z.boolean().optional().default(true),
});

export type CreateCredentialInput = z.infer<typeof CreateCredentialInputSchema>;

export const DiagnosticStatusSchema = z.enum(['ok', 'degraded', 'error']);
export type DiagnosticStatus = z.infer<typeof DiagnosticStatusSchema>;

export const ProviderDiagnosticResultSchema = z.object({
  providerId: z.string().min(1),
  status: DiagnosticStatusSchema,
  reachable: z.boolean(),
  authValid: z.boolean().nullable(),
  latencyMs: z.number().nonnegative(),
  httpStatus: z.number().int().nullable().optional(),
  endpointTested: z.string(),
  discoveredModelsCount: z.number().int().nonnegative().optional(),
  error: NormalizedErrorSchema.nullable().optional(),
  checkedAt: z.string(),
});

export type ProviderDiagnosticResult = z.infer<typeof ProviderDiagnosticResultSchema>;
