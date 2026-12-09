import { z } from 'zod';

export const ErrorCategorySchema = z.enum([
  'auth',
  'network',
  'timeout',
  'rate_limit',
  'quota',
  'model_not_found',
  'invalid_request',
  'server_error',
  'ssrf_blocked',
  'parse_error',
  'encryption_error',
  'validation_error',
  'unsupported',
  'aborted',
  'unknown',
]);

export type ErrorCategory = z.infer<typeof ErrorCategorySchema>;

export const NormalizedErrorSchema = z.object({
  code: z.string().min(1),
  category: ErrorCategorySchema,
  message: z.string().min(1),
  statusCode: z.number().int().optional(),
  providerCode: z.string().optional(),
  requestId: z.string().optional(),
  retryable: z.boolean().default(false),
  remediationHint: z.string().optional(),
  rawDetails: z.record(z.unknown()).optional(),
});

export type NormalizedError = z.infer<typeof NormalizedErrorSchema>;

export const ApiErrorEnvelopeSchema = z.object({
  error: NormalizedErrorSchema,
});

export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;
