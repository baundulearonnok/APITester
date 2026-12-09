import { describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '../client.js';
import { createSqliteRepositories } from '../repositories/sqlite/index.js';
import { runMigrations } from './runner.js';

const EXPECTED_TABLES = [
  '_migrations',
  'api_credentials',
  'app_settings',
  'configurations',
  'conversations',
  'messages',
  'model_test_results',
  'models',
  'prompt_library',
  'provider_capabilities',
  'providers',
  'request_logs',
];

describe('SQLite migrations & normalized repositories', () => {
  it('creates all required normalized tables and runs idempotently', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      const firstRun = runMigrations(db);
      expect(firstRun.applied).toEqual(['001_initial_schema']);
      expect(firstRun.alreadyApplied).toEqual([]);

      const secondRun = runMigrations(db);
      expect(secondRun.applied).toEqual([]);
      expect(secondRun.alreadyApplied).toEqual(['001_initial_schema']);

      const tables = db
        .prepare<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
        )
        .all()
        .map((r) => r.name);

      expect(tables).toEqual(EXPECTED_TABLES);

      const repos = createSqliteRepositories(db);
      const settings = repos.appSettings.get();
      expect(settings.theme).toBe('dark');
      expect(settings.redactLogsByDefault).toBe(true);
    } finally {
      db.close();
    }
  });

  it('preserves conversation history, messages, logs, configs, and test results when deleting a provider (ON DELETE SET NULL)', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createSqliteRepositories(db);

      const provider = repos.providers.create({
        name: 'OpenAI',
        protocol: 'openai_compatible',
        baseUrl: 'https://api.openai.com/v1',
        authScheme: 'bearer',
      });

      repos.credentials.create({
        providerId: provider.id,
        label: 'Primary',
        encryptedSecret: 'v1:iv:tag:cipher',
        maskedValue: 'sk-pro•••••1234',
        isDefault: true,
      });

      const [model] = repos.models.upsertDiscovered(provider.id, [
        { modelKey: 'gpt-4o-mini', displayName: 'GPT-4o Mini' },
      ]);
      expect(model).toBeDefined();

      const config = repos.configurations.create({
        name: 'Strict JSON',
        providerId: provider.id,
        modelKey: 'gpt-4o-mini',
        parameters: { temperature: 0, stream: false, jsonMode: true },
      });

      const conversation = repos.conversations.create({
        title: 'API Smoke Check',
        providerId: provider.id,
        modelKey: 'gpt-4o-mini',
        configurationId: config.id,
      });

      const userMsg = repos.messages.append({
        conversationId: conversation.id,
        role: 'user',
        content: 'Hello',
        providerId: provider.id,
        modelKey: 'gpt-4o-mini',
      });

      const assistantMsg = repos.messages.append({
        conversationId: conversation.id,
        role: 'assistant',
        content: 'Hi there!',
        providerId: provider.id,
        modelKey: 'gpt-4o-mini',
        usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
        timing: { startedAt: new Date().toISOString(), totalLatencyMs: 240, ttftMs: 90 },
      });

      const testResult = repos.modelTests.create({
        modelId: model!.id,
        providerId: provider.id,
        modelKey: 'gpt-4o-mini',
        testKind: 'ping',
        success: true,
        statusCode: 200,
        totalLatencyMs: 120,
      });

      const logEntry = repos.requestLogs.create({
        providerId: provider.id,
        modelId: model!.id,
        modelKey: 'gpt-4o-mini',
        conversationId: conversation.id,
        requestType: 'chat',
        method: 'POST',
        targetUrl: 'https://api.openai.com/v1/chat/completions',
        requestHeadersRedacted: { authorization: 'Bearer [REDACTED]' },
        responseStatus: 200,
        success: true,
      });

      // Delete provider
      const deleted = repos.providers.delete(provider.id);
      expect(deleted).toBe(true);

      // Provider-owned secrets and models cascade-delete
      expect(repos.credentials.listByProvider(provider.id)).toEqual([]);
      expect(repos.models.list({ providerId: provider.id })).toEqual([]);

      // Historical data survives with providerId = null
      const preservedConversation = repos.conversations.findById(conversation.id);
      expect(preservedConversation).not.toBeNull();
      expect(preservedConversation!.providerId).toBeNull();
      expect(preservedConversation!.modelKey).toBe('gpt-4o-mini');
      expect(preservedConversation!.messageCount).toBe(2);

      const preservedMessages = repos.messages.listByConversation(conversation.id);
      expect(preservedMessages).toHaveLength(2);
      expect(preservedMessages.map((m) => m.id)).toEqual([userMsg.id, assistantMsg.id]);
      expect(preservedMessages[1]!.providerId).toBeNull();

      const preservedConfig = repos.configurations.findById(config.id);
      expect(preservedConfig).not.toBeNull();
      expect(preservedConfig!.providerId).toBeNull();

      const preservedTest = repos.modelTests.listRecent(10).find((t) => t.id === testResult.id);
      expect(preservedTest).toBeDefined();
      expect(preservedTest!.providerId).toBeNull();
      expect(preservedTest!.modelId).toBeNull();

      const preservedLog = repos.requestLogs.findById(logEntry.id);
      expect(preservedLog).not.toBeNull();
      expect(preservedLog!.providerId).toBeNull();
      expect(preservedLog!.modelId).toBeNull();
    } finally {
      db.close();
    }
  });
});
