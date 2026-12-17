import {
  CreateCredentialInputSchema,
  CreateProviderInputSchema,
  UpdateProviderInputSchema,
  type CredentialSummary,
  type Provider,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { CryptoVaultError, maskSecret } from '../security/index.js';
import {
  buildError,
  parseWithZod,
  sendApiError,
  sendDuplicateCredentialError,
  sendNotFound,
  validateHttpProtocolUrl,
} from './helpers.js';

const DuplicateProviderBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .optional();

const RotateCredentialBodySchema = z.object({
  secret: z.string().min(1),
});

const CopyCredentialSecretBodySchema = z.object({
  confirmCopy: z.literal(true),
});

function formatProviderWithCredentials(
  provider: Provider,
  credentials: CredentialSummary[],
) {
  const defaultCred = credentials.find((c) => c.isDefault) ?? credentials[0] ?? null;
  return {
    ...provider,
    credentials,
    hasCredential: credentials.length > 0,
    defaultCredentialMasked: defaultCred?.maskedValue ?? null,
  };
}

export const providersRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/providers', async () => {
    const providers = fastify.repos.providers.list();
    return {
      providers: providers.map((provider) => {
        const credentials = fastify.repos.credentials.listByProvider(provider.id);
        return formatProviderWithCredentials(provider, credentials);
      }),
    };
  });

  fastify.post('/api/providers', async (request, reply) => {
    const parsed = parseWithZod(CreateProviderInputSchema, request.body, reply);
    if (!parsed.ok) return;

    const urlErr = validateHttpProtocolUrl(parsed.data.baseUrl);
    if (urlErr) {
      return sendApiError(
        reply,
        400,
        buildError('INVALID_BASE_URL', 'validation_error', urlErr, { statusCode: 400 }),
      );
    }

    const provider = fastify.repos.providers.create(parsed.data);
    let credentials: CredentialSummary[] = [];

    if (parsed.data.apiKey) {
      const fingerprint = fastify.vault.fingerprintSecret(parsed.data.apiKey);
      const conflict = fastify.repos.credentials.findByFingerprint(
        fingerprint,
        'provider',
        provider.id,
      );
      if (conflict) {
        fastify.repos.providers.delete(provider.id);
        return sendDuplicateCredentialError(reply, conflict);
      }
      try {
        const encryptedSecret = fastify.vault.encrypt(parsed.data.apiKey, provider.id);
        const maskedValue = maskSecret(parsed.data.apiKey);
        const createdCred = fastify.repos.credentials.create({
          providerId: provider.id,
          label: parsed.data.credentialLabel ?? 'Default',
          encryptedSecret,
          maskedValue,
          isDefault: true,
          secretFingerprint: fingerprint,
        });
        credentials = [createdCred];
      } catch (err) {
        fastify.repos.providers.delete(provider.id);
        const msg = err instanceof CryptoVaultError ? err.message : 'Failed to encrypt API key';
        return sendApiError(
          reply,
          500,
          buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
        );
      }
    }

    return reply.code(201).send({
      provider: formatProviderWithCredentials(provider, credentials),
      credentials,
    });
  });

  fastify.get<{ Params: { id: string } }>('/api/providers/:id', async (request, reply) => {
    const provider = fastify.repos.providers.findById(request.params.id);
    if (!provider) {
      return sendNotFound(reply, 'Provider', request.params.id);
    }
    const credentials = fastify.repos.credentials.listByProvider(provider.id);
    return {
      provider: formatProviderWithCredentials(provider, credentials),
      credentials,
    };
  });

  fastify.patch<{ Params: { id: string } }>('/api/providers/:id', async (request, reply) => {
    const parsed = parseWithZod(UpdateProviderInputSchema, request.body, reply);
    if (!parsed.ok) return;

    if (parsed.data.baseUrl !== undefined) {
      const urlErr = validateHttpProtocolUrl(parsed.data.baseUrl);
      if (urlErr) {
        return sendApiError(
          reply,
          400,
          buildError('INVALID_BASE_URL', 'validation_error', urlErr, { statusCode: 400 }),
        );
      }
    }

    const updated = fastify.repos.providers.update(request.params.id, parsed.data);
    if (!updated) {
      return sendNotFound(reply, 'Provider', request.params.id);
    }
    const credentials = fastify.repos.credentials.listByProvider(updated.id);
    return {
      provider: formatProviderWithCredentials(updated, credentials),
      credentials,
    };
  });

  fastify.delete<{ Params: { id: string } }>('/api/providers/:id', async (request, reply) => {
    const deleted = fastify.repos.providers.delete(request.params.id);
    if (!deleted) {
      return sendNotFound(reply, 'Provider', request.params.id);
    }
    const settings = fastify.repos.appSettings.get();
    if (settings.activeProviderId === request.params.id) {
      fastify.repos.appSettings.update({
        activeProviderId: null,
        activeModelKey: null,
      });
    }
    return { deleted: true, id: request.params.id };
  });

  fastify.post<{ Params: { id: string } }>('/api/providers/:id/duplicate', async (request, reply) => {
    const source = fastify.repos.providers.findById(request.params.id);
    if (!source) {
      return sendNotFound(reply, 'Provider', request.params.id);
    }

    const parsedBody = parseWithZod(DuplicateProviderBodySchema, request.body, reply);
    if (!parsedBody.ok) return;

    const duplicated = fastify.repos.providers.create({
      name: parsedBody.data?.name ?? `${source.name} (Copy)`,
      presetId: source.presetId,
      protocol: source.protocol,
      baseUrl: source.baseUrl,
      authScheme: source.authScheme,
      authHeaderName: source.authHeaderName,
      customHeaders: source.customHeaders,
      allowPrivateNetwork: source.allowPrivateNetwork,
      tlsVerify: source.tlsVerify,
      apiVersion: source.apiVersion,
      organizationId: source.organizationId,
      timeoutMs: source.timeoutMs,
      enabled: source.enabled,
      capabilities: source.capabilities,
    });

    const sourceCreds = fastify.repos.credentials.listByProvider(source.id);
    const copiedCreds: CredentialSummary[] = [];

    for (const summary of sourceCreds) {
      const stored = fastify.repos.credentials.findById(summary.id);
      if (!stored) continue;
      try {
        const plaintext = fastify.vault.decrypt(stored.encryptedSecret, source.id);
        const reEncrypted = fastify.vault.encrypt(plaintext, duplicated.id);
        const created = fastify.repos.credentials.create({
          providerId: duplicated.id,
          label: stored.label,
          encryptedSecret: reEncrypted,
          maskedValue: maskSecret(plaintext),
          isDefault: stored.isDefault,
          secretFingerprint: fastify.vault.fingerprintSecret(plaintext),
        });
        copiedCreds.push(created);
      } catch (err) {
        fastify.repos.providers.delete(duplicated.id);
        const msg = err instanceof CryptoVaultError ? err.message : 'Failed to duplicate encrypted credential';
        return sendApiError(
          reply,
          500,
          buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
        );
      }
    }

    return reply.code(201).send({
      provider: formatProviderWithCredentials(duplicated, copiedCreds),
      credentials: copiedCreds,
    });
  });

  fastify.post<{ Params: { id: string } }>('/api/providers/:id/credentials', async (request, reply) => {
    const provider = fastify.repos.providers.findById(request.params.id);
    if (!provider) {
      return sendNotFound(reply, 'Provider', request.params.id);
    }

    const parsed = parseWithZod(CreateCredentialInputSchema, request.body, reply);
    if (!parsed.ok) return;

    const fingerprint = fastify.vault.fingerprintSecret(parsed.data.secret);
    const conflict = fastify.repos.credentials.findByFingerprint(
      fingerprint,
      'provider',
      provider.id,
    );
    if (conflict) {
      return sendDuplicateCredentialError(reply, conflict, { sameProvider: true });
    }

    try {
      const encryptedSecret = fastify.vault.encrypt(parsed.data.secret, provider.id);
      const maskedValue = maskSecret(parsed.data.secret);
      const credential = fastify.repos.credentials.create({
        providerId: provider.id,
        label: parsed.data.label,
        encryptedSecret,
        maskedValue,
        isDefault: parsed.data.isDefault,
        secretFingerprint: fingerprint,
      });
      return reply.code(201).send({ credential });
    } catch (err) {
      const msg = err instanceof CryptoVaultError ? err.message : 'Failed to encrypt credential';
      return sendApiError(
        reply,
        500,
        buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
      );
    }
  });

  fastify.patch<{ Params: { id: string; credId: string } }>(
    '/api/providers/:id/credentials/:credId/default',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const ok = fastify.repos.credentials.setDefault(provider.id, request.params.credId);
      if (!ok) {
        return sendNotFound(reply, 'Credential', request.params.credId);
      }

      return {
        updated: true,
        credentials: fastify.repos.credentials.listByProvider(provider.id),
      };
    },
  );

  fastify.post<{ Params: { id: string; credId: string } }>(
    '/api/providers/:id/credentials/:credId/rotate',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const existing = fastify.repos.credentials.findById(request.params.credId);
      if (!existing || existing.providerId !== provider.id) {
        return sendNotFound(reply, 'Credential', request.params.credId);
      }

      const parsed = parseWithZod(RotateCredentialBodySchema, request.body, reply);
      if (!parsed.ok) return;

      const fingerprint = fastify.vault.fingerprintSecret(parsed.data.secret);
      const conflict = fastify.repos.credentials.findByFingerprint(
        fingerprint,
        'provider',
        provider.id,
      );
      if (conflict && conflict.credentialId !== existing.id) {
        return sendDuplicateCredentialError(reply, conflict, { sameProvider: true });
      }

      try {
        const encryptedSecret = fastify.vault.encrypt(parsed.data.secret, provider.id);
        const maskedValue = maskSecret(parsed.data.secret);
        const credential = fastify.repos.credentials.rotateSecret(
          existing.id,
          encryptedSecret,
          maskedValue,
          fingerprint,
        );
        if (!credential) {
          return sendNotFound(reply, 'Credential', request.params.credId);
        }
        return { credential };
      } catch (err) {
        const msg = err instanceof CryptoVaultError ? err.message : 'Failed to rotate credential';
        return sendApiError(
          reply,
          500,
          buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
        );
      }
    },
  );

  fastify.delete<{ Params: { id: string; credId: string } }>(
    '/api/providers/:id/credentials/:credId',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const existing = fastify.repos.credentials.findById(request.params.credId);
      if (!existing || existing.providerId !== provider.id) {
        return sendNotFound(reply, 'Credential', request.params.credId);
      }

      fastify.repos.credentials.delete(existing.id);
      return { deleted: true, id: existing.id };
    },
  );

  fastify.post<{ Params: { id: string; credId: string } }>(
    '/api/providers/:id/credentials/:credId/secret',
    async (request, reply) => {
      const provider = fastify.repos.providers.findById(request.params.id);
      if (!provider) {
        return sendNotFound(reply, 'Provider', request.params.id);
      }

      const existing = fastify.repos.credentials.findById(request.params.credId);
      if (!existing || existing.providerId !== provider.id) {
        return sendNotFound(reply, 'Credential', request.params.credId);
      }

      const parsed = parseWithZod(CopyCredentialSecretBodySchema, request.body, reply);
      if (!parsed.ok) return;

      try {
        const secret = fastify.vault.decrypt(existing.encryptedSecret, provider.id);
        return reply.header('Cache-Control', 'no-store').send({ secret });
      } catch (err) {
        const msg = err instanceof CryptoVaultError ? err.message : 'Failed to decrypt credential';
        return sendApiError(
          reply,
          500,
          buildError('DECRYPT_FAILED', 'encryption_error', msg, { statusCode: 500 }),
        );
      }
    },
  );
};
