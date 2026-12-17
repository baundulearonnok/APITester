import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadServerConfig } from '../config/env.js';
import {
  adaptMessagesForProtocol,
  classifyModelHealth,
  computeModelSummary,
  enrichModelsWithHealth,
  runWithConcurrency,
  runWithConcurrencySettled,
} from '../services/index.js';

interface TestHarness {
  app: FastifyInstance;
  tempDir: string;
}

const activeHarnesses: TestHarness[] = [];

async function createTestApp(): Promise<TestHarness> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apitester-routes-test-'));
  const config = loadServerConfig({
    HOST: '127.0.0.1',
    PORT: '3141',
    LOG_LEVEL: 'silent',
    DATABASE_PATH: path.join(tempDir, 'test.db'),
    KEYSTORE_PATH: path.join(tempDir, 'keystore.json'),
  });

  const app = await buildApp({ config, useDpapi: false });
  const harness = { app, tempDir };
  activeHarnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop()!;
    await harness.app.close();
    fs.rmSync(harness.tempDir, { recursive: true, force: true });
  }
});

describe('Server Services', () => {
  it('runWithConcurrency bounds parallelism and respects AbortSignal', async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4, 5, 6];

    const results = await runWithConcurrency(
      items,
      async (n) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        return n * 2;
      },
      { limit: 2 },
    );

    expect(results).toEqual([2, 4, 6, 8, 10, 12]);
    expect(maxActive).toBeLessThanOrEqual(2);

    const settled = await runWithConcurrencySettled(
      [1, 2, 3],
      async (n) => {
        if (n === 2) throw new Error('boom');
        return n * 10;
      },
      2,
    );
    expect(settled[0]).toEqual({ status: 'fulfilled', value: 10 });
    expect(settled[1]?.status).toBe('rejected');
    expect(settled[2]).toEqual({ status: 'fulfilled', value: 30 });

    const controller = new AbortController();
    const started: number[] = [];
    await expect(
      runWithConcurrency(
        [1, 2, 3, 4, 5],
        async (n) => {
          started.push(n);
          if (n === 2) {
            controller.abort(new Error('Cancelled by user'));
          }
          await new Promise((r) => setTimeout(r, 20));
          return n;
        },
        { limit: 1, signal: controller.signal },
      ),
    ).rejects.toThrow('Cancelled by user');
    expect(started.length).toBeLessThan(5);
  });

  it('classifyModelHealth and computeModelSummary classify all health statuses accurately', () => {
    const now = new Date().toISOString();
    const baseTest = {
      id: 't1',
      modelId: 'm1',
      providerId: 'p1',
      modelKey: 'gpt-4o',
      testKind: 'chat_completion' as const,
      createdAt: now,
    };

    expect(classifyModelHealth(null, 2500)).toBe('unknown');
    expect(classifyModelHealth({ ...baseTest, success: true, totalLatencyMs: 320 }, 2500)).toBe(
      'available',
    );
    expect(classifyModelHealth({ ...baseTest, success: true, totalLatencyMs: 3100 }, 2500)).toBe(
      'slow',
    );
    expect(
      classifyModelHealth(
        {
          ...baseTest,
          success: false,
          statusCode: 401,
          error: { code: 'AUTH', category: 'auth', message: 'bad key', retryable: false },
        },
        2500,
      ),
    ).toBe('auth_error');
    expect(
      classifyModelHealth(
        {
          ...baseTest,
          success: false,
          statusCode: 429,
          error: { code: 'RL', category: 'rate_limit', message: 'rate limited', retryable: true },
        },
        2500,
      ),
    ).toBe('rate_limited');
    expect(
      classifyModelHealth(
        {
          ...baseTest,
          success: false,
          error: { code: 'TO', category: 'timeout', message: 'timed out', retryable: true },
        },
        2500,
      ),
    ).toBe('timeout');
    expect(
      classifyModelHealth(
        {
          ...baseTest,
          success: false,
          statusCode: 503,
          error: { code: 'ERR', category: 'server_error', message: 'down', retryable: true },
        },
        2500,
      ),
    ).toBe('unavailable');

    const enriched = enrichModelsWithHealth(
      [
        {
          id: 'm1',
          providerId: 'p1',
          modelKey: 'gpt-4o',
          displayName: 'GPT-4o',
          source: 'discovered',
          capabilities: {},
          tags: [],
          enabled: true,
          isFavorite: true,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'm2',
          providerId: 'p1',
          modelKey: 'gpt-4o-mini',
          displayName: 'GPT-4o Mini',
          source: 'discovered',
          capabilities: {},
          tags: [],
          enabled: false,
          isFavorite: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [{ ...baseTest, modelId: 'm1', success: true, totalLatencyMs: 320 }],
      2500,
    );
    const summary = computeModelSummary(enriched);
    expect(summary.total).toBe(2);
    expect(summary.enabled).toBe(1);
    expect(summary.favorites).toBe(1);
    expect(summary.available).toBe(1);
    expect(summary.unknown).toBe(1);
    expect(summary.avgLatencyMs).toBe(320);
  });

  it('adaptMessagesForProtocol emits explicit warnings and counts without silent drops', () => {
    const result = adaptMessagesForProtocol({
      sourceProtocol: 'openai_compatible',
      targetProtocol: 'anthropic_messages',
      systemPrompt: 'Base prompt',
      targetCapabilities: {
        supportsTools: true,
        supportsVision: false,
        supportsSystemPrompt: true,
      },
      messages: [
        { role: 'system', content: 'Inline system rule' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze this' },
            { type: 'image_url', url: 'https://example.com/pic.png' },
          ],
        },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc_1', name: 'lookup', argumentsJson: '{"q":"test"}' }],
        },
        { role: 'tool', toolCallId: 'tc_1', content: '{"ok":true}' },
      ],
    });

    expect(result.transferable).toBe(true);
    expect(result.systemPrompt).toContain('Base prompt');
    expect(result.systemPrompt).toContain('Inline system rule');
    expect(result.droppedCount).toBe(1); // image dropped because supportsVision=false
    expect(result.adaptedCount).toBeGreaterThanOrEqual(2);
    expect(result.warnings.some((w) => w.includes('image'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('system'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('tool'))).toBe(true);
  });
});

describe('CRUD and Workbench Routes Integration', () => {
  it('manages providers, encrypted credentials, masking, rotation, and duplication', async () => {
    const { app } = await createTestApp();
    const rawSecret = 'sk-test-supersecret-key-987654321';

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'OpenAI Primary',
        protocol: 'openai_compatible',
        baseUrl: 'https://api.openai.com/v1',
        authScheme: 'bearer',
        apiKey: rawSecret,
        credentialLabel: 'Main Key',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdBody = createRes.json();
    const providerId = createdBody.provider.id as string;
    expect(createdBody.credentials).toHaveLength(1);
    expect(createdBody.credentials[0].maskedValue).not.toContain('supersecret');
    expect(JSON.stringify(createdBody)).not.toContain(rawSecret);

    // Verify encrypted at rest in SQLite & decryptable via vault with providerId AAD
    const storedCred = app.repos.credentials.findDefaultForProvider(providerId)!;
    expect(storedCred.encryptedSecret.startsWith('v1:')).toBe(true);
    expect(storedCred.encryptedSecret).not.toContain(rawSecret);
    expect(app.vault.decrypt(storedCred.encryptedSecret, providerId)).toBe(rawSecret);

    // Add second credential & set default & rotate
    const secondCredRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials`,
      payload: { label: 'Backup Key', secret: 'sk-backup-abcdef123456', isDefault: false },
    });
    expect(secondCredRes.statusCode).toBe(201);
    const secondCredId = secondCredRes.json().credential.id as string;

    const setDefaultRes = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${providerId}/credentials/${secondCredId}/default`,
    });
    expect(setDefaultRes.statusCode).toBe(200);
    expect(setDefaultRes.json().updated).toBe(true);
    expect(app.repos.credentials.findDefaultForProvider(providerId)?.id).toBe(secondCredId);

    const rotateRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials/${secondCredId}/rotate`,
      payload: { secret: 'sk-rotated-newsecret-999999' },
    });
    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.json().credential.lastRotatedAt).toBeTruthy();
    expect(JSON.stringify(rotateRes.json())).not.toContain('newsecret');

    // Copy credential secret requires confirmCopy=true, sets Cache-Control: no-store, and logs nothing
    const deniedCopyRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials/${secondCredId}/secret`,
      payload: { confirmCopy: false },
    });
    expect(deniedCopyRes.statusCode).toBe(400);

    const allowedCopyRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials/${secondCredId}/secret`,
      payload: { confirmCopy: true },
    });
    expect(allowedCopyRes.statusCode).toBe(200);
    expect(allowedCopyRes.headers['cache-control']).toBe('no-store');
    expect(allowedCopyRes.json().secret).toBe('sk-rotated-newsecret-999999');
    expect(app.repos.requestLogs.list()).toHaveLength(0);

    // Duplicate provider (re-encrypts under new provider ID without exposing plaintext)
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dupId = dupRes.json().provider.id as string;
    expect(dupId).not.toBe(providerId);
    expect(dupRes.json().credentials).toHaveLength(2);
    expect(JSON.stringify(dupRes.json())).not.toContain('newsecret');
    expect(JSON.stringify(dupRes.json())).not.toContain(rawSecret);

    // Update & list & delete credential & delete provider
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/providers/${providerId}`,
      payload: { name: 'OpenAI Updated', tlsVerify: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().provider.name).toBe('OpenAI Updated');
    expect(patchRes.json().provider.tlsVerify).toBe(false);

    const listRes = await app.inject({ method: 'GET', url: '/api/providers' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().providers).toHaveLength(2);

    const delCredRes = await app.inject({
      method: 'DELETE',
      url: `/api/providers/${providerId}/credentials/${secondCredId}`,
    });
    expect(delCredRes.statusCode).toBe(200);

    const delProvRes = await app.inject({ method: 'DELETE', url: `/api/providers/${dupId}` });
    expect(delProvRes.statusCode).toBe(200);

    // Rejects non-http(s) URLs and embedded credentials
    const badUrlRes = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Bad Scheme',
        protocol: 'openai_compatible',
        baseUrl: 'https://user:pass@api.openai.com/v1',
      },
    });
    expect(badUrlRes.statusCode).toBe(400);
    expect(badUrlRes.json().error.category).toBe('validation_error');

    // Missing provider returns 404 NormalizedError envelope
    const notFoundRes = await app.inject({ method: 'GET', url: '/api/providers/missing-id' });
    expect(notFoundRes.statusCode).toBe(404);
    expect(notFoundRes.json().error.code).toBe('NOT_FOUND');
  });

  it('rejects duplicate API keys on one provider while allowing a provider duplicate to keep its keys', async () => {
    const { app } = await createTestApp();
    const apiKey = 'sk-dup-guard-1234567890';

    const pRes = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Primary',
        protocol: 'openai_compatible',
        baseUrl: 'https://api.primary.example.com/v1',
        apiKey,
      },
    });
    expect(pRes.statusCode).toBe(201);
    const providerId = pRes.json().provider.id as string;

    // Same key, same provider -> 409 with an actionable message.
    const dupAddRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials`,
      payload: { label: 'Second copy', secret: apiKey, isDefault: false },
    });
    expect(dupAddRes.statusCode).toBe(409);
    const dupErr = dupAddRes.json().error;
    expect(dupErr.code).toBe('DUPLICATE_CREDENTIAL');
    expect(dupErr.message).toContain('already stored on this provider');
    expect(app.repos.credentials.listByProvider(providerId)).toHaveLength(1);

    // Whitespace/case-insensitive variants are the same key.
    const paddedRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials`,
      payload: { label: 'Padded', secret: `  ${apiKey}  `, isDefault: false },
    });
    expect(paddedRes.statusCode).toBe(409);

    // A genuinely different key is accepted.
    const otherRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials`,
      payload: { label: 'Backup', secret: 'sk-totally-different-999', isDefault: false },
    });
    expect(otherRes.statusCode).toBe(201);

    // Rotating a key to one that another credential already holds is blocked.
    const rotateRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials/${otherRes.json().credential.id}/rotate`,
      payload: { secret: apiKey },
    });
    expect(rotateRes.statusCode).toBe(409);

    // Renaming to its own secret is not a conflict (self-match allowed).
    const selfRotateRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/credentials/${otherRes.json().credential.id}/rotate`,
      payload: { secret: 'sk-totally-different-999' },
    });
    expect(selfRotateRes.statusCode).toBe(200);

    // Duplicating a provider is an explicit multi-key feature and keeps both keys.
    const dupProviderRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/duplicate`,
    });
    expect(dupProviderRes.statusCode).toBe(201);
    expect(dupProviderRes.json().credentials).toHaveLength(2);

    // A brand-new provider reusing a stored key is still allowed (per-provider scope).
    const secondProviderRes = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Secondary',
        protocol: 'openai_compatible',
        baseUrl: 'https://api.secondary.example.com/v1',
        apiKey,
      },
    });
    expect(secondProviderRes.statusCode).toBe(201);
  });

  it('enforces configuration export secret-guard and validates/re-encrypts imports', async () => {
    const { app } = await createTestApp();
    const apiKey = 'sk-config-secret-555555555';

    const pRes = await app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Anthropic Prod',
        protocol: 'anthropic_messages',
        baseUrl: 'https://api.anthropic.com',
        authScheme: 'x_api_key',
        apiKey,
      },
    });
    const providerId = pRes.json().provider.id as string;

    const cfgRes = await app.inject({
      method: 'POST',
      url: '/api/configurations',
      payload: {
        name: 'Claude Strict',
        providerId,
        modelKey: 'claude-sonnet-4-5',
        systemPrompt: 'Be concise.',
        parameters: { temperature: 0.2, stream: true },
      },
    });
    expect(cfgRes.statusCode).toBe(201);
    const configId = cfgRes.json().configuration.id as string;

    // Activate configuration
    const actRes = await app.inject({
      method: 'POST',
      url: `/api/configurations/${configId}/activate`,
      payload: {},
    });
    expect(actRes.statusCode).toBe(200);
    expect(actRes.json().configuration.isDefault).toBe(true);
    expect(actRes.json().settings.activeConfigurationId).toBe(configId);
    expect(actRes.json().settings.activeProviderId).toBe(providerId);

    // Duplicate configuration
    const dupCfgRes = await app.inject({
      method: 'POST',
      url: `/api/configurations/${configId}/duplicate`,
      payload: {},
    });
    expect(dupCfgRes.statusCode).toBe(201);
    expect(dupCfgRes.json().configuration.isDefault).toBe(false);

    // Export WITHOUT secrets (default)
    const safeExportRes = await app.inject({
      method: 'POST',
      url: '/api/configurations/export',
      payload: {},
    });
    expect(safeExportRes.statusCode).toBe(200);
    const safeBundle = safeExportRes.json();
    expect(safeBundle.includesSecrets).toBe(false);
    expect(JSON.stringify(safeBundle)).not.toContain(apiKey);
    expect(safeBundle.providers[0].credentials[0].secret).toBeUndefined();

    // Export WITH includeSecrets=true but WITHOUT confirmSecretExport=true must be rejected!
    const blockedExportRes = await app.inject({
      method: 'POST',
      url: '/api/configurations/export',
      payload: { includeSecrets: true, confirmSecretExport: false },
    });
    expect(blockedExportRes.statusCode).toBe(400);

    // Export WITH both includeSecrets=true and confirmSecretExport=true
    const secretExportRes = await app.inject({
      method: 'POST',
      url: '/api/configurations/export',
      payload: { includeSecrets: true, confirmSecretExport: true },
    });
    expect(secretExportRes.statusCode).toBe(200);
    const secretBundle = secretExportRes.json();
    expect(secretBundle.includesSecrets).toBe(true);
    expect(secretBundle.providers[0].credentials[0].secret).toBe(apiKey);

    // Import into a clean app instance and verify re-encryption & unsafe field stripping
    const { app: app2 } = await createTestApp();
    const dirtyBundle = {
      ...secretBundle,
      providers: secretBundle.providers.map((p: Record<string, unknown>) => ({
        ...p,
        encryptedSecret: 'should-be-stripped',
      })),
    };

    const importRes = await app2.inject({
      method: 'POST',
      url: '/api/configurations/import',
      payload: dirtyBundle,
    });
    expect(importRes.statusCode).toBe(201);
    const imported = importRes.json();
    expect(imported.importedProviders).toBe(1);
    expect(imported.importedConfigurations).toBe(2);

    const newProviderId = imported.providers[0].id as string;
    const reEncrypted = app2.repos.credentials.findDefaultForProvider(newProviderId)!;
    expect(app2.vault.decrypt(reEncrypted.encryptedSecret, newProviderId)).toBe(apiKey);
  });

  it('supports conversations, adapt-preview warnings, message truncation, and MD/JSON export', async () => {
    const { app } = await createTestApp();

    const pOpenAI = app.repos.providers.create({
      name: 'OpenAI',
      protocol: 'openai_compatible',
      baseUrl: 'https://api.openai.com/v1',
      authScheme: 'bearer',
      capabilities: { supportsTools: true, supportsVision: true, supportsSystemPrompt: true },
    });
    const pAnthropic = app.repos.providers.create({
      name: 'Anthropic',
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.anthropic.com',
      authScheme: 'x_api_key',
      capabilities: { supportsTools: true, supportsVision: false, supportsSystemPrompt: true },
    });

    const convRes = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: {
        title: 'Protocol Switch Session',
        providerId: pOpenAI.id,
        modelKey: 'gpt-4o',
        systemPrompt: 'Top system prompt',
      },
    });
    expect(convRes.statusCode).toBe(201);
    const convId = convRes.json().conversation.id as string;

    const m1 = app.repos.messages.append({
      conversationId: convId,
      role: 'user',
      content: 'First question',
    });
    const m2 = app.repos.messages.append({
      conversationId: convId,
      role: 'assistant',
      content: 'Calling tool now',
      reasoningContent: 'Internal reasoning trace',
      toolCalls: [{ id: 'call_1', name: 'search', argumentsJson: '{"q":"hello"}' }],
      providerId: pOpenAI.id,
      modelKey: 'gpt-4o',
    });
    const m3 = app.repos.messages.append({
      conversationId: convId,
      role: 'tool',
      content: '{"results": []}',
    });

    // Context adaptation preview switching to Anthropic
    const adaptRes = await app.inject({
      method: 'POST',
      url: `/api/conversations/${convId}/adapt-preview`,
      payload: { targetProviderId: pAnthropic.id },
    });
    expect(adaptRes.statusCode).toBe(200);
    const preview = adaptRes.json();
    expect(preview.sourceProtocol).toBe('openai_compatible');
    expect(preview.targetProtocol).toBe('anthropic_messages');
    expect(preview.transferable).toBe(true);
    expect(preview.adaptedCount).toBeGreaterThanOrEqual(1);
    expect(preview.warnings.length).toBeGreaterThanOrEqual(2);

    // Export Markdown & JSON
    const mdRes = await app.inject({
      method: 'GET',
      url: `/api/conversations/${convId}/export?format=markdown`,
    });
    expect(mdRes.statusCode).toBe(200);
    expect(mdRes.headers['content-type']).toContain('text/markdown');
    expect(mdRes.body).toContain('# Protocol Switch Session');
    expect(mdRes.body).toContain('First question');

    const jsonRes = await app.inject({
      method: 'GET',
      url: `/api/conversations/${convId}/export?format=json`,
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.json().messages).toHaveLength(3);

    // Truncate from m2 onward (Edit & Resend / Regenerate)
    const truncRes = await app.inject({
      method: 'POST',
      url: `/api/conversations/${convId}/messages/${m2.id}/truncate`,
      payload: {},
    });
    expect(truncRes.statusCode).toBe(200);
    expect(truncRes.json().deletedIds).toEqual([m2.id, m3.id]);
    expect(truncRes.json().deletedCount).toBe(2);
    expect(truncRes.json().remainingCount).toBe(1);
    expect(truncRes.json().messages[0].id).toBe(m1.id);

    // Search conversations
    const searchConvRes = await app.inject({
      method: 'GET',
      url: '/api/conversations?search=Protocol%20Switch',
    });
    expect(searchConvRes.statusCode).toBe(200);
    expect(searchConvRes.json().conversations).toHaveLength(1);
  });

  it('handles prompts, diagnostics summary/logs, settings, models, and global search', async () => {
    const { app } = await createTestApp();

    // Settings
    const getSetRes = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(getSetRes.statusCode).toBe(200);
    expect(getSetRes.json().slowThresholdMs).toBe(2500);

    const patchSetRes = await app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { slowThresholdMs: 1200, concurrentTestLimit: 5 },
    });
    expect(patchSetRes.statusCode).toBe(200);
    expect(patchSetRes.json().slowThresholdMs).toBe(1200);
    expect(patchSetRes.json().concurrentTestLimit).toBe(5);

    // Prompts CRUD
    const promptRes = await app.inject({
      method: 'POST',
      url: '/api/prompts',
      payload: {
        title: 'API Reviewer',
        category: 'engineering',
        userPrompt: 'Review {{endpoint}} for auth issues.',
        variables: ['endpoint'],
        tags: ['security', 'review'],
        isFavorite: true,
      },
    });
    expect(promptRes.statusCode).toBe(201);
    const promptId = promptRes.json().prompt.id as string;

    // Provider + Models + Model Tests
    const provider = app.repos.providers.create({
      name: 'Local Ollama',
      protocol: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      authScheme: 'none',
      allowPrivateNetwork: true,
    });

    const modelRes = await app.inject({
      method: 'POST',
      url: '/api/models',
      payload: {
        providerId: provider.id,
        modelKey: 'qwen2.5-coder:14b',
        displayName: 'Qwen 2.5 Coder 14B',
        tags: ['coding'],
      },
    });
    expect(modelRes.statusCode).toBe(201);
    const modelId = modelRes.json().model.id as string;

    app.repos.modelTests.create({
      modelId,
      providerId: provider.id,
      modelKey: 'qwen2.5-coder:14b',
      testKind: 'chat_completion',
      success: true,
      statusCode: 200,
      ttftMs: 180,
      totalLatencyMs: 1500, // > slowThresholdMs (1200) -> slow
      inputTokens: 10,
      outputTokens: 12,
      outputPreview: 'OK',
      error: null,
    });

    const favRes = await app.inject({
      method: 'PATCH',
      url: `/api/models/${modelId}/favorite`,
      payload: {},
    });
    expect(favRes.statusCode).toBe(200);
    expect(favRes.json().model.isFavorite).toBe(true);

    const listModelsRes = await app.inject({
      method: 'GET',
      url: '/api/models?status=slow&favoritesOnly=true',
    });
    expect(listModelsRes.statusCode).toBe(200);
    expect(listModelsRes.json().models).toHaveLength(1);
    expect(listModelsRes.json().models[0].healthStatus).toBe('slow');
    expect(listModelsRes.json().summary.slow).toBe(1);

    const modelTestsRes = await app.inject({
      method: 'GET',
      url: `/api/models/${modelId}/tests`,
    });
    expect(modelTestsRes.statusCode).toBe(200);
    expect(modelTestsRes.json().tests).toHaveLength(1);

    // Diagnostics logs & summary
    app.repos.requestLogs.create({
      providerId: provider.id,
      modelId,
      modelKey: 'qwen2.5-coder:14b',
      requestType: 'chat',
      method: 'POST',
      targetUrl: 'http://127.0.0.1:11434/v1/chat/completions',
      requestHeadersRedacted: { Authorization: 'Bearer [REDACTED]' },
      responseStatus: 200,
      ttftMs: 120,
      totalLatencyMs: 800,
      inputTokens: 20,
      outputTokens: 30,
      success: true,
    });
    const errLog = app.repos.requestLogs.create({
      providerId: provider.id,
      modelId,
      modelKey: 'qwen2.5-coder:14b',
      requestType: 'chat',
      method: 'POST',
      targetUrl: 'http://127.0.0.1:11434/v1/chat/completions',
      requestHeadersRedacted: { Authorization: 'Bearer [REDACTED]' },
      responseStatus: 429,
      totalLatencyMs: 250,
      success: false,
      errorCategory: 'rate_limit',
      errorMessage: 'Too many requests',
    });

    const diagSummaryRes = await app.inject({
      method: 'GET',
      url: '/api/diagnostics/summary',
    });
    expect(diagSummaryRes.statusCode).toBe(200);
    const summary = diagSummaryRes.json();
    expect(summary.totals.totalRequests).toBe(2);
    expect(summary.totals.successfulRequests).toBe(1);
    expect(summary.totals.failedRequests).toBe(1);
    expect(summary.totals.totalInputTokens).toBe(20);
    expect(summary.totals.totalOutputTokens).toBe(30);
    expect(summary.successRate).toBe(0.5);
    expect(summary.avgLatencyMs).toBe(525);
    expect(summary.p95LatencyMs).toBe(800);
    expect(summary.errorCountsByCategory.rate_limit).toBe(1);
    expect(summary.endpointHealth).toHaveLength(1);
    expect(summary.endpointHealth[0].endpoint).toBe('POST /v1/chat/completions');

    const logDetailRes = await app.inject({
      method: 'GET',
      url: `/api/diagnostics/logs/${errLog.id}`,
    });
    expect(logDetailRes.statusCode).toBe(200);
    expect(logDetailRes.json().log.errorCategory).toBe('rate_limit');

    // Global search across models, providers, conversations, prompts, configurations
    app.repos.conversations.create({ title: 'Qwen Coding Chat', providerId: provider.id });
    app.repos.configurations.create({ name: 'Qwen Preset', providerId: provider.id });

    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=qwen',
    });
    expect(searchRes.statusCode).toBe(200);
    const searchBody = searchRes.json();
    expect(searchBody.models).toHaveLength(1);
    expect(searchBody.conversations).toHaveLength(1);
    expect(searchBody.configurations).toHaveLength(1);

    const promptSearchRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=Reviewer',
    });
    expect(promptSearchRes.statusCode).toBe(200);
    expect(promptSearchRes.json().prompts).toHaveLength(1);
    expect(promptSearchRes.json().prompts[0].id).toBe(promptId);

    // Update and delete prompt
    const patchPromptRes = await app.inject({
      method: 'PATCH',
      url: `/api/prompts/${promptId}`,
      payload: { title: 'API Security Reviewer', isFavorite: false },
    });
    expect(patchPromptRes.statusCode).toBe(200);
    expect(patchPromptRes.json().prompt.title).toBe('API Security Reviewer');

    const delPromptRes = await app.inject({
      method: 'DELETE',
      url: `/api/prompts/${promptId}`,
    });
    expect(delPromptRes.statusCode).toBe(200);

    // Filter models by protocol and search, then delete model
    const filterModelsRes = await app.inject({
      method: 'GET',
      url: `/api/models?providerId=${provider.id}&protocol=openai_compatible&search=qwen`,
    });
    expect(filterModelsRes.statusCode).toBe(200);
    expect(filterModelsRes.json().models).toHaveLength(1);

    const delModelRes = await app.inject({
      method: 'DELETE',
      url: `/api/models/${modelId}`,
    });
    expect(delModelRes.statusCode).toBe(200);

    // Clear logs
    const clearLogsRes = await app.inject({
      method: 'DELETE',
      url: '/api/diagnostics/logs',
    });
    expect(clearLogsRes.statusCode).toBe(200);
    expect(clearLogsRes.json().deletedCount).toBe(2);
  });

  it('saves only functional models and prunes unavailable/untested models cleanly', async () => {
    const { app } = await createTestApp();

    const provider = app.repos.providers.create({
      name: 'Sync CRUD Provider',
      protocol: 'openai_compatible',
      baseUrl: 'https://api.example.com/v1',
      authScheme: 'bearer',
    });

    const saveFnRes = await app.inject({
      method: 'POST',
      url: `/api/providers/${provider.id}/models/save-functional`,
      payload: {
        models: [
          { modelKey: 'alive-1', displayName: 'Alive 1' },
          { modelKey: 'dead-1', displayName: 'Dead 1' },
        ],
      },
    });
    expect(saveFnRes.statusCode).toBe(200);
    expect(saveFnRes.json().models).toHaveLength(2);

    const untestedModel = app.repos.models.createManual({
      providerId: provider.id,
      modelKey: 'untested-1',
    });

    const alive = app.repos.models.findByProviderAndKey(provider.id, 'alive-1')!;
    const dead = app.repos.models.findByProviderAndKey(provider.id, 'dead-1')!;

    app.repos.modelTests.create({
      modelId: alive.id,
      providerId: provider.id,
      modelKey: alive.modelKey,
      testKind: 'ping',
      success: true,
      statusCode: 200,
      totalLatencyMs: 120,
    });
    app.repos.modelTests.create({
      modelId: dead.id,
      providerId: provider.id,
      modelKey: dead.modelKey,
      testKind: 'ping',
      success: false,
      statusCode: 404,
      totalLatencyMs: 90,
      error: { code: 'MODEL_NOT_FOUND', category: 'model_not_found', message: 'missing', retryable: false },
    });

    // Prune only failed models (keep untested)
    const pruneFailedRes = await app.inject({
      method: 'POST',
      url: '/api/models/prune-unavailable',
      payload: { providerId: provider.id, includeUntested: false },
    });
    expect(pruneFailedRes.statusCode).toBe(200);
    expect(pruneFailedRes.json()).toEqual({ prunedCount: 1, remainingCount: 2 });
    expect(app.repos.models.findById(dead.id)).toBeNull();
    expect(app.repos.models.findById(untestedModel.id)).not.toBeNull();

    // Prune untested as well
    const pruneUntestedRes = await app.inject({
      method: 'POST',
      url: '/api/models/prune-unavailable',
      payload: { providerId: provider.id, includeUntested: true },
    });
    expect(pruneUntestedRes.statusCode).toBe(200);
    expect(pruneUntestedRes.json()).toEqual({ prunedCount: 1, remainingCount: 1 });
    expect(app.repos.models.findById(alive.id)).not.toBeNull();
  });
});
