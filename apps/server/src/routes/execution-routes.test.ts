import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadServerConfig } from '../config/env.js';
import { startModelSyncScheduler } from '../services/model-sync-scheduler.js';

interface Harness {
  app: FastifyInstance;
  tempDir: string;
  mockServers: http.Server[];
}

const harnesses: Harness[] = [];

function parseSseFrames<T = Record<string, unknown>>(raw: string): T[] {
  const frames: T[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') continue;
    frames.push(JSON.parse(payload) as T);
  }
  return frames;
}

async function startUpstreamServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
  };
}

async function createExecutionHarness(): Promise<Harness> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apitester-exec-test-'));
  const config = loadServerConfig({
    HOST: '127.0.0.1',
    PORT: '3141',
    LOG_LEVEL: 'silent',
    DATABASE_PATH: path.join(tempDir, 'exec.db'),
    KEYSTORE_PATH: path.join(tempDir, 'keystore.json'),
  });

  const app = await buildApp({ config, useDpapi: false });
  const harness: Harness = { app, tempDir, mockServers: [] };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    for (const s of h.mockServers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    await h.app.close();
    fs.rmSync(h.tempDir, { recursive: true, force: true });
  }
});

describe('Adapter-Backed Execution Routes', () => {
  it('streams Quick Connect SSE workflow and saves provider, encrypted key, models, and tests when saveProvider=true', async () => {
    const h = await createExecutionHarness();
    const apiKey = 'sk-qc-test-secret-123456';

    const upstream = await startUpstreamServer((req, res) => {
      const auth = req.headers['authorization'];
      if (auth !== `Bearer ${apiKey}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'gpt-4o-mini', owned_by: 'openai' },
              { id: 'gpt-4o', owned_by: 'openai' },
            ],
          }),
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
          }),
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
    });
    h.mockServers.push(upstream.server);

    // 1. /api/quick-connect/detect
    const detectRes = await h.app.inject({
      method: 'POST',
      url: '/api/quick-connect/detect',
      payload: {
        baseUrl: upstream.baseUrl,
        apiKey,
        allowPrivateNetwork: true,
      },
    });
    expect(detectRes.statusCode).toBe(200);
    const detectBody = detectRes.json();
    expect(detectBody.detectedProtocol).toBe('openai_compatible');
    expect(detectBody.authValid).toBe(true);
    expect(detectBody.confidence).toBe('high');

    // 2. /api/quick-connect/stream with saveProvider: false
    const dryRunRes = await h.app.inject({
      method: 'POST',
      url: '/api/quick-connect/stream',
      payload: {
        name: 'Dry Run Upstream',
        baseUrl: upstream.baseUrl,
        apiKey,
        allowPrivateNetwork: true,
        testModels: true,
        maxModelsToTest: 1,
        saveProvider: false,
      },
    });
    expect(dryRunRes.statusCode).toBe(200);
    const dryEvents = parseSseFrames<{ type: string; provider?: unknown; models?: unknown[] }>(
      dryRunRes.body,
    );
    const dryComplete = dryEvents.find((e) => e.type === 'complete');
    expect(dryComplete).toBeDefined();
    expect(dryComplete?.provider).toBeNull();
    expect(h.app.repos.providers.list()).toHaveLength(0);

    // 3. /api/quick-connect/stream with saveProvider: true
    const saveRes = await h.app.inject({
      method: 'POST',
      url: '/api/quick-connect/stream',
      payload: {
        name: 'Saved Upstream',
        baseUrl: upstream.baseUrl,
        apiKey,
        allowPrivateNetwork: true,
        testModels: true,
        maxModelsToTest: 2,
        saveProvider: true,
      },
    });
    expect(saveRes.statusCode).toBe(200);
    const saveEvents = parseSseFrames<{
      type: string;
      step?: string;
      status?: string;
      provider?: { id: string; name: string } | null;
      models?: Array<{ id: string; healthStatus: string }>;
      testResults?: Array<{ success: boolean }>;
    }>(saveRes.body);

    expect(saveEvents.some((e) => e.type === 'detection')).toBe(true);
    expect(saveEvents.some((e) => e.type === 'models_discovered')).toBe(true);
    expect(saveEvents.some((e) => e.type === 'model_test_progress' && e.status === 'completed')).toBe(
      true,
    );
    const completeEvt = saveEvents.find((e) => e.type === 'complete');
    expect(completeEvt?.provider?.name).toBe('Saved Upstream');
    expect(completeEvt?.models).toHaveLength(2);
    expect(completeEvt?.models?.every((m) => m.healthStatus === 'available')).toBe(true);
    expect(completeEvt?.testResults).toHaveLength(2);
    expect(h.app.repos.providers.list()).toHaveLength(1);
    expect(JSON.stringify(saveEvents)).not.toContain(apiKey);
  });

  it('runs provider detect/test/discover and single & batch model tests', async () => {
    const h = await createExecutionHarness();
    const apiKey = 'sk-provider-actions-key-999';

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-alpha' }, { id: 'model-beta' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw) as { model?: string };
        if (body.model === 'model-beta') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Model overloaded' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chat-ok',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const createProvRes = await h.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Action Provider',
        protocol: 'openai_compatible',
        baseUrl: upstream.baseUrl,
        authScheme: 'bearer',
        allowPrivateNetwork: true,
        apiKey,
      },
    });
    const providerId = createProvRes.json().provider.id as string;

    const detectRes = await h.app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/detect`,
      payload: {},
    });
    expect(detectRes.statusCode).toBe(200);
    expect(detectRes.json().confidence).toBe('high');

    const testProvRes = await h.app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/test`,
      payload: {},
    });
    expect(testProvRes.statusCode).toBe(200);
    expect(testProvRes.json().status).toBe('ok');
    expect(testProvRes.json().discoveredModelsCount).toBe(2);

    const discoverRes = await h.app.inject({
      method: 'POST',
      url: `/api/providers/${providerId}/models/discover`,
    });
    expect(discoverRes.statusCode).toBe(200);
    expect(discoverRes.json().models).toHaveLength(2);

    // Single model test with repetitions=2
    const singleTestRes = await h.app.inject({
      method: 'POST',
      url: '/api/models/test',
      payload: {
        providerId,
        modelKey: 'model-alpha',
        repetitions: 2,
      },
    });
    expect(singleTestRes.statusCode).toBe(200);
    expect(singleTestRes.json().results).toHaveLength(2);
    expect(singleTestRes.json().result.success).toBe(true);
    expect(singleTestRes.json().model.healthStatus).toBe('available');

    // Batch test across provider models (alpha passes, beta returns 503)
    const batchRes = await h.app.inject({
      method: 'POST',
      url: '/api/models/test-batch',
      payload: { providerId },
    });
    expect(batchRes.statusCode).toBe(200);
    expect(batchRes.json().total).toBe(2);
    expect(batchRes.json().succeeded).toBe(1);
    expect(batchRes.json().failed).toBe(1);

    // Streaming batch test
    const batchStreamRes = await h.app.inject({
      method: 'POST',
      url: '/api/models/test-batch/stream',
      payload: { providerId },
    });
    expect(batchStreamRes.statusCode).toBe(200);
    const batchEvents = parseSseFrames<{ type: string; total?: number; succeeded?: number }>(
      batchStreamRes.body,
    );
    const batchComplete = batchEvents.find((e) => e.type === 'complete');
    expect(batchComplete?.total).toBe(2);
    expect(batchComplete?.succeeded).toBe(1);
  });

  it('streams /api/chat/stream SSE events and persists conversation and redacted request logs', async () => {
    const h = await createExecutionHarness();
    const apiKey = 'sk-chat-secret-777777';

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chunk-1',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello ' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chunk-2',
            choices: [{ index: 0, delta: { content: 'APITester!' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const provRes = await h.app.inject({
      method: 'POST',
      url: '/api/providers',
      payload: {
        name: 'Chat Upstream',
        protocol: 'openai_compatible',
        baseUrl: upstream.baseUrl,
        authScheme: 'bearer',
        allowPrivateNetwork: true,
        apiKey,
      },
    });
    const providerId = provRes.json().provider.id as string;

    const modelRes = await h.app.inject({
      method: 'POST',
      url: '/api/models',
      payload: { providerId, modelKey: 'gpt-4o' },
    });
    const modelId = modelRes.json().model.id as string;

    const chatRes = await h.app.inject({
      method: 'POST',
      url: '/api/chat/stream',
      payload: {
        providerId,
        modelKey: 'gpt-4o',
        systemPrompt: 'You are helpful.',
        messages: [{ role: 'user', content: 'Say hi' }],
      },
    });
    expect(chatRes.statusCode).toBe(200);

    const events = parseSseFrames<{
      type: string;
      text?: string;
      conversationId?: string;
      messageId?: string;
      response?: { content: string; conversationId?: string };
    }>(chatRes.body);

    const startEvt = events.find((e) => e.type === 'start');
    const deltas = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    const doneEvt = events.find((e) => e.type === 'done');

    expect(startEvt?.conversationId).toBeTruthy();
    expect(startEvt?.messageId).toBeTruthy();
    expect(deltas).toBe('Hello APITester!');
    expect(doneEvt?.response?.content).toBe('Hello APITester!');

    const conversationId = startEvt!.conversationId!;
    const messages = h.app.repos.messages.listByConversation(conversationId);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('user');
    expect(messages[0]?.content).toBe('Say hi');
    expect(messages[1]?.role).toBe('assistant');
    expect(messages[1]?.content).toBe('Hello APITester!');
    expect(messages[1]?.status).toBe('completed');

    // Touching lastUsedAt updated the model record
    const updatedModel = h.app.repos.models.findById(modelId)!;
    expect(updatedModel.lastUsedAt).toBeTruthy();

    // Request log was captured and secret was redacted
    const logs = h.app.repos.requestLogs.list({ conversationId });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs[0])).not.toContain(apiKey);
  });

  it('streams /api/compare/stream with independent partial failure and per-target cancellation', async () => {
    const h = await createExecutionHarness();

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw) as { model?: string };

        if (body.model === 'fast-ok') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: 'Fast answer' }, finish_reason: 'stop' }],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (body.model === 'fail-500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Upstream exploded' } }));
          return;
        }

        if (body.model === 'slow-cancel') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: 'Partial...' } }],
            })}\n\n`,
          );
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write('data: [DONE]\n\n');
              res.end();
            }
          }, 5000);
          req.on('close', () => clearTimeout(timer));
          return;
        }
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const provider = h.app.repos.providers.create({
      name: 'Compare Upstream',
      protocol: 'openai_compatible',
      baseUrl: upstream.baseUrl,
      authScheme: 'none',
      allowPrivateNetwork: true,
    });

    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const appAddr = h.app.server.address() as AddressInfo;
    const serverOrigin = `http://127.0.0.1:${appAddr.port}`;

    const response = await fetch(`${serverOrigin}/api/compare/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Compare these three models',
        targets: [
          { targetId: 'col-0', providerId: provider.id, modelKey: 'fast-ok' },
          { targetId: 'col-1', providerId: provider.id, modelKey: 'fail-500' },
          { targetId: 'col-2', providerId: provider.id, modelKey: 'slow-cancel' },
        ],
      }),
    });

    expect(response.status).toBe(200);
    const runId = response.headers.get('x-compare-run-id');
    expect(runId).toBeTruthy();

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    let cancelSent = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });

      // Once slow-cancel emits a delta, cancel ONLY targetIndex 2
      if (!cancelSent && collected.includes('Partial...')) {
        cancelSent = true;
        const cancelRes = await fetch(`${serverOrigin}/api/compare/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId, targetIndex: 2 }),
        });
        expect(cancelRes.status).toBe(200);
        const cancelBody = (await cancelRes.json()) as { cancelled: boolean };
        expect(cancelBody.cancelled).toBe(true);
      }
    }

    const events = parseSseFrames<{
      type: string;
      targetIndex?: number;
      targetId?: string;
      content?: string;
      error?: { category: string; message: string };
    }>(collected);

    expect(
      events.some(
        (e) => e.type === 'target_done' && e.targetIndex === 0 && e.content === 'Fast answer',
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === 'target_error' &&
          e.targetIndex === 1 &&
          e.error?.category === 'server_error',
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === 'target_aborted' && e.targetIndex === 2)).toBe(true);
    expect(events.some((e) => e.type === 'compare_done')).toBe(true);
  });

  it('syncs functional models per provider and globally, and supports periodic scheduler pruning', async () => {
    const h = await createExecutionHarness();
    let failSecondModel = true;

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'healthy-model' }, { id: 'dead-model' }],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw) as { model?: string };
        if (body.model === 'dead-model' || (body.model === 'flaky-saved' && failSecondModel)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Model not found', code: 'model_not_found' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chat-sync-ok',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const provider = h.app.repos.providers.create({
      name: 'Sync Provider',
      protocol: 'openai_compatible',
      baseUrl: upstream.baseUrl,
      authScheme: 'none',
      allowPrivateNetwork: true,
    });

    // Seed an existing dead model that should be pruned on sync
    h.app.repos.models.createManual({
      providerId: provider.id,
      modelKey: 'dead-model',
    });

    // 1. Per-provider sync-functional discovers both, saves only healthy-model, prunes dead-model
    const provSyncRes = await h.app.inject({
      method: 'POST',
      url: `/api/providers/${provider.id}/models/sync-functional`,
      payload: { testAll: true, pruneDead: true },
    });
    expect(provSyncRes.statusCode).toBe(200);
    const provSyncBody = provSyncRes.json();
    expect(provSyncBody.testedCount).toBe(2);
    expect(provSyncBody.removedCount).toBe(1);
    expect(provSyncBody.functionalModels).toHaveLength(1);
    expect(provSyncBody.functionalModels[0].modelKey).toBe('healthy-model');
    expect(h.app.repos.models.list({ providerId: provider.id }).map((m) => m.modelKey)).toEqual([
      'healthy-model',
    ]);

    // 2. Global /api/models/sync-functional tests saved models across enabled providers
    h.app.repos.models.createManual({
      providerId: provider.id,
      modelKey: 'flaky-saved',
    });

    const globalSyncRes = await h.app.inject({
      method: 'POST',
      url: '/api/models/sync-functional',
      payload: { pruneDead: false },
    });
    expect(globalSyncRes.statusCode).toBe(200);
    expect(globalSyncRes.json()).toEqual({
      providersSynced: 1,
      testedCount: 2,
      functionalCount: 1,
      removedCount: 0,
    });

    // 3. Scheduler triggers when interval has elapsed and prunes dead models if pruneDeadModelsOnTest=true
    h.app.repos.appSettings.update({
      healthCheckIntervalMinutes: 15,
      pruneDeadModelsOnTest: true,
    });
    const scheduler = startModelSyncScheduler(
      { repos: h.app.repos, vault: h.app.vault },
      { initialLastRunAtMs: Date.now() - 20 * 60_000, checkIntervalMs: 60_000 },
    );
    try {
      const schedResult = await scheduler.triggerIfDue(Date.now());
      expect(schedResult).toEqual({
        providersSynced: 1,
        testedCount: 2,
        functionalCount: 1,
        removedCount: 1,
      });
      expect(h.app.repos.models.list({ providerId: provider.id }).map((m) => m.modelKey)).toEqual([
        'healthy-model',
      ]);
    } finally {
      scheduler.stop();
    }
  });

  it('auto-fails over from a dead (403 top-up) model to a working model, prunes it, and emits no blocking error', async () => {
    const h = await createExecutionHarness();
    const apiKey = 'sk-chat-failover-key-123456';

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw) as { model?: string };

        if (body.model === 'dead-astra') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message:
                  "Model 'dead-astra' requires at least one API balance top-up of any amount (top up in @HexGateway_bot Mini App or hexide.fun).",
              },
            }),
          );
          return;
        }

        if (body.model === 'good-model') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
          });
          res.write(
            `data: ${JSON.stringify({
              id: 'chunk-1',
              choices: [{ index: 0, delta: { role: 'assistant', content: 'Fallback ' } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: 'chunk-2',
              choices: [{ index: 0, delta: { content: 'works!' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const provider = h.app.repos.providers.create({
      name: 'Failover Upstream',
      protocol: 'openai_compatible',
      baseUrl: upstream.baseUrl,
      authScheme: 'bearer',
      allowPrivateNetwork: true,
    });
    h.app.repos.credentials.create({
      providerId: provider.id,
      label: 'Default',
      encryptedSecret: h.app.vault.encrypt(apiKey, provider.id),
      maskedValue: 'sk-****',
      isDefault: true,
    });
    const deadModel = h.app.repos.models.createManual({
      providerId: provider.id,
      modelKey: 'dead-astra',
    });
    h.app.repos.models.createManual({
      providerId: provider.id,
      modelKey: 'good-model',
    });

    const chatRes = await h.app.inject({
      method: 'POST',
      url: '/api/chat/stream',
      payload: {
        providerId: provider.id,
        modelKey: 'dead-astra',
        messages: [{ role: 'user', content: 'Hello there' }],
      },
    });
    expect(chatRes.statusCode).toBe(200);

    const events = parseSseFrames<{
      type: string;
      text?: string;
      fromModelKey?: string;
      toModelKey?: string;
      attempt?: number;
      pruned?: boolean;
      reason?: { category: string };
      error?: { category: string };
      conversationId?: string;
      messageId?: string;
      response?: { content: string; modelKey: string };
    }>(chatRes.body);

    const fallbackEvt = events.find((e) => e.type === 'fallback');
    expect(fallbackEvt).toBeDefined();
    expect(fallbackEvt?.fromModelKey).toBe('dead-astra');
    expect(fallbackEvt?.toModelKey).toBe('good-model');
    expect(fallbackEvt?.reason?.category).toBe('quota');
    expect(fallbackEvt?.pruned).toBe(true);
    expect(fallbackEvt?.attempt).toBe(1);

    // No blocking error was emitted because the fallback succeeded.
    expect(events.some((e) => e.type === 'error')).toBe(false);
    const deltas = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    expect(deltas).toBe('Fallback works!');
    const doneEvt = events.find((e) => e.type === 'done');
    expect(doneEvt?.response?.content).toBe('Fallback works!');
    expect(doneEvt?.response?.modelKey).toBe('good-model');

    // Dead model was removed from the inventory; working model remains.
    expect(h.app.repos.models.findById(deadModel.id)).toBeNull();
    const remaining = h.app.repos.models.list({ providerId: provider.id });
    expect(remaining.map((m) => m.modelKey)).toEqual(['good-model']);

    // A failed test result was recorded for the dead model.
    const deadTests = h.app.repos.modelTests
      .listRecent(20)
      .filter((t) => t.modelKey === 'dead-astra');
    expect(deadTests).toHaveLength(1);
    expect(deadTests[0]?.success).toBe(false);
    expect(deadTests[0]?.error?.category).toBe('quota');

    // Conversation and assistant message now point at the fallback model.
    const startEvt = events.find((e) => e.type === 'start');
    const conversationId = startEvt?.conversationId;
    expect(conversationId).toBeTruthy();
    const conversation = h.app.repos.conversations.findById(conversationId!);
    expect(conversation?.modelKey).toBe('good-model');
    const messages = h.app.repos.messages.listByConversation(conversationId!);
    const assistant = messages.find((m) => m.role === 'assistant');
    expect(assistant?.content).toBe('Fallback works!');
    expect(assistant?.modelKey).toBe('good-model');
    expect(assistant?.status).toBe('completed');
  });

  it('Quick Connect saves only functional tested models and never persists dead 403 top-up models', async () => {
    const h = await createExecutionHarness();
    const apiKey = 'sk-qc-filter-key-123456';

    const upstream = await startUpstreamServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'dead-topup-model' }, { id: 'healthy-model' }],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk.toString();
        const body = JSON.parse(raw) as { model?: string; stream?: boolean };

        if (body.model === 'dead-topup-model') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message:
                  "Model 'dead-topup-model' requires at least one API balance top-up of any amount.",
              },
            }),
          );
          return;
        }

        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: 'stop' }],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chat-qc-ok',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    h.mockServers.push(upstream.server);

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/quick-connect/stream',
      payload: {
        name: 'Filtered Upstream',
        baseUrl: upstream.baseUrl,
        apiKey,
        allowPrivateNetwork: true,
        testModels: true,
        maxModelsToTest: 2,
        saveProvider: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const events = parseSseFrames<{
      type: string;
      provider?: { id: string } | null;
      models?: Array<{ modelKey: string }>;
      testResults?: Array<{ modelKey: string; success: boolean }>;
    }>(res.body);

    const completeEvt = events.find((e) => e.type === 'complete');
    expect(completeEvt?.provider).toBeTruthy();
    expect(completeEvt?.models?.map((m) => m.modelKey)).toEqual(['healthy-model']);
    expect(completeEvt?.testResults).toHaveLength(2);

    const savedModels = h.app.repos.models.list({ providerId: completeEvt!.provider!.id });
    expect(savedModels.map((m) => m.modelKey)).toEqual(['healthy-model']);
  });
});
