import type { ErrorCategory, NormalizedError } from '@apitester/shared';
import type { FastifyReply } from 'fastify';
import { ZodError, type ZodTypeAny, type z } from 'zod';

export function buildError(
  code: string,
  category: ErrorCategory,
  message: string,
  options?: {
    statusCode?: number;
    remediationHint?: string;
    rawDetails?: Record<string, unknown>;
  },
): NormalizedError {
  return {
    code,
    category,
    message,
    statusCode: options?.statusCode,
    retryable: false,
    remediationHint: options?.remediationHint,
    rawDetails: options?.rawDetails,
  };
}

export function sendApiError(
  reply: FastifyReply,
  statusCode: number,
  error: NormalizedError,
): FastifyReply {
  return reply.code(statusCode).send({ error });
}

export function sendNotFound(
  reply: FastifyReply,
  entity: string,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    404,
    buildError('NOT_FOUND', 'invalid_request', `${entity} "${id}" was not found`, {
      statusCode: 404,
    }),
  );
}

export function sendValidationError(
  reply: FastifyReply,
  err: ZodError,
): FastifyReply {
  const issues = err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  const firstMsg = issues[0]
    ? `${issues[0].path ? `${issues[0].path}: ` : ''}${issues[0].message}`
    : 'Invalid request payload';
  return sendApiError(
    reply,
    400,
    buildError('VALIDATION_ERROR', 'validation_error', firstMsg, {
      statusCode: 400,
      rawDetails: { issues },
    }),
  );
}

export function parseWithZod<TSchema extends ZodTypeAny>(
  schema: TSchema,
  payload: unknown,
  reply: FastifyReply,
): { ok: true; data: z.output<TSchema> } | { ok: false } {
  const result = schema.safeParse(payload);
  if (!result.success) {
    sendValidationError(reply, result.error);
    return { ok: false };
  }
  return { ok: true, data: result.data as z.output<TSchema> };
}

export function validateHttpProtocolUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `Unsupported URL scheme "${parsed.protocol}"; only http: and https: are allowed`;
    }
    if (parsed.username || parsed.password) {
      return 'Embedded credentials in baseUrl are not allowed';
    }
    return null;
  } catch {
    return 'baseUrl must be a valid http(s) URL';
  }
}

/**
 * Builds the 409 returned when an API key is already stored somewhere.
 * The message names the existing location so the user can go find it instead
 * of guessing why the save was rejected.
 */
export function sendDuplicateCredentialError(
  reply: FastifyReply,
  conflict: { providerId: string; providerName: string; credentialLabel: string },
  options?: { sameProvider?: boolean },
): FastifyReply {
  const where = options?.sameProvider
    ? `on this provider as "${conflict.credentialLabel}"`
    : `on the provider "${conflict.providerName}" as "${conflict.credentialLabel}"`;
  return sendApiError(
    reply,
    409,
    buildError(
      'DUPLICATE_CREDENTIAL',
      'validation_error',
      `This API key is already stored ${where}.`,
      {
        statusCode: 409,
        remediationHint: options?.sameProvider
          ? 'Rotate the existing key instead of adding a second copy, or use a different key.'
          : 'Each provider needs its own key. Remove it from the other provider first, or use a different key.',
        rawDetails: {
          existingProviderId: conflict.providerId,
          existingProviderName: conflict.providerName,
          existingCredentialLabel: conflict.credentialLabel,
        },
      },
    ),
  );
}
