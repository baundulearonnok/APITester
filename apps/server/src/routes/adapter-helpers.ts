import type { ProtocolFamily, Provider } from '@apitester/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AdapterProviderConfig } from '../adapters/index.js';
import { CryptoVaultError } from '../security/index.js';
import { buildError, sendApiError, sendNotFound } from './helpers.js';

export interface ResolvedAdapterProvider {
  provider: Provider;
  adapterProvider: AdapterProviderConfig;
  apiKey: string | null;
}

export function buildAdapterProviderConfig(
  provider: Provider,
  apiKey: string | null,
  protocolOverride?: ProtocolFamily,
): AdapterProviderConfig {
  return {
    id: provider.id,
    name: provider.name,
    protocol: protocolOverride ?? provider.protocol,
    baseUrl: provider.baseUrl,
    authScheme: provider.authScheme,
    authHeaderName: provider.authHeaderName,
    apiKey,
    customHeaders: provider.customHeaders,
    allowPrivateNetwork: provider.allowPrivateNetwork,
    tlsVerify: provider.tlsVerify,
    apiVersion: provider.apiVersion,
    organizationId: provider.organizationId,
    timeoutMs: provider.timeoutMs,
  };
}

export function resolveAdapterProvider(
  fastify: FastifyInstance,
  providerId: string,
  reply: FastifyReply,
  options?: { credentialId?: string; protocolOverride?: ProtocolFamily },
): ResolvedAdapterProvider | null {
  const provider = fastify.repos.providers.findById(providerId);
  if (!provider) {
    sendNotFound(reply, 'Provider', providerId);
    return null;
  }

  const cred = options?.credentialId
    ? fastify.repos.credentials.findById(options.credentialId)
    : fastify.repos.credentials.findDefaultForProvider(provider.id);

  if (options?.credentialId && (!cred || cred.providerId !== provider.id)) {
    sendNotFound(reply, 'Credential', options.credentialId);
    return null;
  }

  let apiKey: string | null = null;
  if (cred) {
    try {
      apiKey = fastify.vault.decrypt(cred.encryptedSecret, provider.id);
    } catch (err) {
      const msg =
        err instanceof CryptoVaultError ? err.message : 'Failed to decrypt provider credential';
      sendApiError(
        reply,
        500,
        buildError('DECRYPT_FAILED', 'encryption_error', msg, { statusCode: 500 }),
      );
      return null;
    }
  }

  const adapterProvider = buildAdapterProviderConfig(provider, apiKey, options?.protocolOverride);

  return { provider, adapterProvider, apiKey };
}

export interface SseWriter {
  send: (event: unknown) => void;
  close: () => void;
  isClosed: () => boolean;
}

export function beginSseStream(
  reply: FastifyReply,
  extraHeaders?: Record<string, string>,
): { writer: SseWriter; abortController: AbortController } {
  const abortController = new AbortController();
  reply.hijack();

  const existingHeaders = reply.getHeaders();
  const headers: Record<string, string | string[] | number> = {};
  for (const [k, v] of Object.entries(existingHeaders)) {
    if (v !== undefined) {
      headers[k] = v;
    }
  }

  reply.raw.writeHead(200, {
    ...headers,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...(extraHeaders ?? {}),
  });

  let closed = false;
  reply.raw.on('close', () => {
    if (!reply.raw.writableEnded) {
      closed = true;
      abortController.abort(new Error('Client disconnected from SSE stream'));
    }
  });

  const writer: SseWriter = {
    send(event: unknown) {
      if (closed || reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      if (closed || reply.raw.writableEnded) return;
      closed = true;
      reply.raw.end();
    },
    isClosed() {
      return closed || reply.raw.writableEnded;
    },
  };

  return { writer, abortController };
}
