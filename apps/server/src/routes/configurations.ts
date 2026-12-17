import {
  ChatParametersSchema,
  ConfigurationExportRequestSchema,
  CreateConfigurationInputSchema,
  HeaderMapSchema,
  ProtocolFamilySchema,
  AuthSchemeSchema,
  ProviderCapabilitiesSchema,
  ProviderPresetIdSchema,
  UpdateConfigurationInputSchema,
  type ConfigurationExportBundle,
  type ConfigurationProfile,
  type ExportedCredential,
  type ExportedProvider,
  type Provider,
} from '@apitester/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { CryptoVaultError, maskSecret } from '../security/index.js';
import {
  buildError,
  parseWithZod,
  sendApiError,
  sendNotFound,
  validateHttpProtocolUrl,
} from './helpers.js';

const DuplicateConfigurationBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .optional();

const ImportCredentialSchema = z.object({
  label: z.string().trim().min(1).max(120).default('Default'),
  maskedValue: z.string().optional(),
  isDefault: z.boolean().optional().default(true),
  secret: z.string().min(1).optional(),
});

const ImportProviderSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(120).optional(),
  presetId: ProviderPresetIdSchema.nullable().optional(),
  protocol: ProtocolFamilySchema,
  baseUrl: z.string().trim().url(),
  authScheme: AuthSchemeSchema.optional().default('bearer'),
  authHeaderName: z.string().trim().min(1).max(120).nullable().optional(),
  customHeaders: HeaderMapSchema.optional().default({}),
  allowPrivateNetwork: z.boolean().optional().default(false),
  tlsVerify: z.boolean().optional().default(true),
  apiVersion: z.string().trim().min(1).max(80).nullable().optional(),
  organizationId: z.string().trim().min(1).max(160).nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional().default(60_000),
  enabled: z.boolean().optional().default(true),
  capabilities: ProviderCapabilitiesSchema.partial().optional(),
  credentials: z.array(ImportCredentialSchema).optional().default([]),
});

const ImportConfigurationSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  providerId: z.string().min(1).nullable().optional(),
  modelKey: z.string().trim().min(1).nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  parameters: ChatParametersSchema.optional().default({ stream: true }),
  customHeaders: HeaderMapSchema.optional().default({}),
  isDefault: z.boolean().optional().default(false),
});

const ConfigurationImportRequestSchema = z.object({
  version: z.literal('1.0').optional().default('1.0'),
  exportedAt: z.string().optional(),
  includesSecrets: z.boolean().optional(),
  providers: z.array(ImportProviderSchema).optional().default([]),
  configurations: z.array(ImportConfigurationSchema).optional().default([]),
});

export const configurationsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/api/configurations', async () => {
    return {
      configurations: fastify.repos.configurations.list(),
    };
  });

  fastify.post('/api/configurations', async (request, reply) => {
    const parsed = parseWithZod(CreateConfigurationInputSchema, request.body, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId) {
      const provider = fastify.repos.providers.findById(parsed.data.providerId);
      if (!provider) {
        return sendApiError(
          reply,
          400,
          buildError(
            'INVALID_PROVIDER_REFERENCE',
            'validation_error',
            `Referenced provider "${parsed.data.providerId}" does not exist`,
            { statusCode: 400 },
          ),
        );
      }
    }

    const configuration = fastify.repos.configurations.create(parsed.data);
    return reply.code(201).send({ configuration });
  });

  fastify.patch<{ Params: { id: string } }>('/api/configurations/:id', async (request, reply) => {
    const parsed = parseWithZod(UpdateConfigurationInputSchema, request.body, reply);
    if (!parsed.ok) return;

    if (parsed.data.providerId) {
      const provider = fastify.repos.providers.findById(parsed.data.providerId);
      if (!provider) {
        return sendApiError(
          reply,
          400,
          buildError(
            'INVALID_PROVIDER_REFERENCE',
            'validation_error',
            `Referenced provider "${parsed.data.providerId}" does not exist`,
            { statusCode: 400 },
          ),
        );
      }
    }

    const configuration = fastify.repos.configurations.update(request.params.id, parsed.data);
    if (!configuration) {
      return sendNotFound(reply, 'Configuration', request.params.id);
    }
    return { configuration };
  });

  fastify.post<{ Params: { id: string } }>(
    '/api/configurations/:id/duplicate',
    async (request, reply) => {
      const source = fastify.repos.configurations.findById(request.params.id);
      if (!source) {
        return sendNotFound(reply, 'Configuration', request.params.id);
      }

      const parsedBody = parseWithZod(DuplicateConfigurationBodySchema, request.body, reply);
      if (!parsedBody.ok) return;

      const configuration = fastify.repos.configurations.create({
        name: parsedBody.data?.name ?? `${source.name} (Copy)`,
        description: source.description,
        providerId: source.providerId,
        modelKey: source.modelKey,
        systemPrompt: source.systemPrompt,
        parameters: source.parameters,
        customHeaders: source.customHeaders,
        isDefault: false,
      });

      return reply.code(201).send({ configuration });
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/api/configurations/:id/activate',
    async (request, reply) => {
      const existing = fastify.repos.configurations.findById(request.params.id);
      if (!existing) {
        return sendNotFound(reply, 'Configuration', request.params.id);
      }

      const configuration = fastify.repos.configurations.update(existing.id, { isDefault: true })!;
      const settingsPatch: {
        activeConfigurationId: string;
        activeProviderId?: string | null;
        activeModelKey?: string | null;
      } = {
        activeConfigurationId: configuration.id,
      };
      if (configuration.providerId !== undefined) {
        settingsPatch.activeProviderId = configuration.providerId ?? null;
      }
      if (configuration.modelKey !== undefined) {
        settingsPatch.activeModelKey = configuration.modelKey ?? null;
      }

      const settings = fastify.repos.appSettings.update(settingsPatch);
      return { configuration, settings };
    },
  );

  fastify.delete<{ Params: { id: string } }>('/api/configurations/:id', async (request, reply) => {
    const deleted = fastify.repos.configurations.delete(request.params.id);
    if (!deleted) {
      return sendNotFound(reply, 'Configuration', request.params.id);
    }
    const settings = fastify.repos.appSettings.get();
    if (settings.activeConfigurationId === request.params.id) {
      fastify.repos.appSettings.update({ activeConfigurationId: null });
    }
    return { deleted: true, id: request.params.id };
  });

  fastify.post('/api/configurations/export', async (request, reply) => {
    const parsed = parseWithZod(ConfigurationExportRequestSchema, request.body ?? {}, reply);
    if (!parsed.ok) return;

    const { configurationIds, providerIds, includeSecrets, confirmSecretExport } = parsed.data;
    const allowSecrets = Boolean(includeSecrets && confirmSecretExport);

    const allConfigs = fastify.repos.configurations.list();
    const selectedConfigs = configurationIds
      ? allConfigs.filter((c) => configurationIds.includes(c.id))
      : allConfigs;

    const allProviders = fastify.repos.providers.list();
    let selectedProviders: Provider[];
    if (providerIds) {
      selectedProviders = allProviders.filter((p) => providerIds.includes(p.id));
    } else if (configurationIds) {
      const referencedIds = new Set(
        selectedConfigs.map((c) => c.providerId).filter((id): id is string => Boolean(id)),
      );
      selectedProviders = allProviders.filter((p) => referencedIds.has(p.id));
    } else {
      selectedProviders = allProviders;
    }

    const exportedProviders: ExportedProvider[] = [];
    for (const provider of selectedProviders) {
      const credSummaries = fastify.repos.credentials.listByProvider(provider.id);
      const exportedCredentials: ExportedCredential[] = [];

      for (const summary of credSummaries) {
        const entry: ExportedCredential = {
          label: summary.label,
          maskedValue: summary.maskedValue,
          isDefault: summary.isDefault,
        };
        if (allowSecrets) {
          const stored = fastify.repos.credentials.findById(summary.id);
          if (stored) {
            try {
              entry.secret = fastify.vault.decrypt(stored.encryptedSecret, provider.id);
            } catch (err) {
              const msg =
                err instanceof CryptoVaultError ? err.message : 'Failed to decrypt credential for export';
              return sendApiError(
                reply,
                500,
                buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
              );
            }
          }
        }
        exportedCredentials.push(entry);
      }

      exportedProviders.push({
        ...provider,
        credentials: exportedCredentials,
      });
    }

    const bundle: ConfigurationExportBundle = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      includesSecrets: allowSecrets,
      configurations: selectedConfigs,
      providers: exportedProviders,
    };

    return bundle;
  });

  fastify.post('/api/configurations/import', async (request, reply) => {
    const parsed = parseWithZod(ConfigurationImportRequestSchema, request.body, reply);
    if (!parsed.ok) return;

    const warnings: string[] = [];
    const providerIdMap = new Map<string, string>();
    const importedProviders: Provider[] = [];

    for (const rawProvider of parsed.data.providers) {
      const urlErr = validateHttpProtocolUrl(rawProvider.baseUrl);
      if (urlErr) {
        return sendApiError(
          reply,
          400,
          buildError(
            'INVALID_IMPORT_PROVIDER',
            'validation_error',
            `Provider "${rawProvider.name}": ${urlErr}`,
            { statusCode: 400 },
          ),
        );
      }
    }

    for (const rawProvider of parsed.data.providers) {
      const createdProvider = fastify.repos.providers.create({
        name: rawProvider.name,
        slug: rawProvider.slug,
        presetId: rawProvider.presetId,
        protocol: rawProvider.protocol,
        baseUrl: rawProvider.baseUrl,
        authScheme: rawProvider.authScheme,
        authHeaderName: rawProvider.authHeaderName,
        customHeaders: rawProvider.customHeaders,
        allowPrivateNetwork: rawProvider.allowPrivateNetwork,
        tlsVerify: rawProvider.tlsVerify,
        apiVersion: rawProvider.apiVersion,
        organizationId: rawProvider.organizationId,
        timeoutMs: rawProvider.timeoutMs,
        enabled: rawProvider.enabled,
        capabilities: rawProvider.capabilities,
      });

      if (rawProvider.id) {
        providerIdMap.set(rawProvider.id, createdProvider.id);
      }

      let hasDefaultCred = false;
      for (const cred of rawProvider.credentials) {
        if (!cred.secret) {
          warnings.push(
            `Skipped credential "${cred.label}" for imported provider "${createdProvider.name}" because the bundle did not include its plaintext secret.`,
          );
          continue;
        }
        try {
          const fingerprint = fastify.vault.fingerprintSecret(cred.secret);
          const conflict = fastify.repos.credentials.findByFingerprint(fingerprint);
          if (conflict) {
            warnings.push(
              `Skipped credential "${cred.label}" for "${createdProvider.name}": the same API key is already stored on "${conflict.providerName}".`,
            );
            continue;
          }
          const encryptedSecret = fastify.vault.encrypt(cred.secret, createdProvider.id);
          const isDefault = cred.isDefault && !hasDefaultCred;
          if (isDefault) hasDefaultCred = true;
          fastify.repos.credentials.create({
            providerId: createdProvider.id,
            label: cred.label,
            encryptedSecret,
            maskedValue: maskSecret(cred.secret),
            isDefault,
            secretFingerprint: fingerprint,
          });
        } catch (err) {
          const msg =
            err instanceof CryptoVaultError ? err.message : 'Failed to encrypt imported credential';
          return sendApiError(
            reply,
            500,
            buildError('ENCRYPTION_FAILED', 'encryption_error', msg, { statusCode: 500 }),
          );
        }
      }

      importedProviders.push(createdProvider);
    }

    const importedConfigurations: ConfigurationProfile[] = [];
    for (const rawConfig of parsed.data.configurations) {
      let resolvedProviderId: string | null = null;
      if (rawConfig.providerId) {
        const mapped = providerIdMap.get(rawConfig.providerId);
        if (mapped) {
          resolvedProviderId = mapped;
        } else if (fastify.repos.providers.findById(rawConfig.providerId)) {
          resolvedProviderId = rawConfig.providerId;
        } else {
          warnings.push(
            `Configuration "${rawConfig.name}" referenced unknown provider "${rawConfig.providerId}"; cleared provider binding.`,
          );
        }
      }

      const createdConfig = fastify.repos.configurations.create({
        name: rawConfig.name,
        description: rawConfig.description ?? null,
        providerId: resolvedProviderId,
        modelKey: rawConfig.modelKey ?? null,
        systemPrompt: rawConfig.systemPrompt ?? null,
        parameters: rawConfig.parameters,
        customHeaders: rawConfig.customHeaders,
        isDefault: false,
      });
      importedConfigurations.push(createdConfig);
    }

    return reply.code(201).send({
      importedConfigurations: importedConfigurations.length,
      importedProviders: importedProviders.length,
      configurations: importedConfigurations,
      providers: importedProviders,
      warnings,
    });
  });
};
