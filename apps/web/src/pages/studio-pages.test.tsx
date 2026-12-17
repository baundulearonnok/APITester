import type {
  AppSettings,
  CompareSseEvent,
  ConfigurationProfile,
  DiagnosticsSummary,
  ModelWithHealth,
  NormalizedStreamEvent,
  Provider,
  RequestLogRecord,
} from '@apitester/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigPage } from './ConfigPage';
import { ModelsPage } from './ModelsPage';

function createSseResponse(events: Array<NormalizedStreamEvent | CompareSseEvent>): Response {
  const encoder = new TextEncoder();
  const payload = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const mockSettings: AppSettings = {
  theme: 'light',
  defaultTimeoutMs: 60000,
  allowPrivateNetworkDefault: false,
  redactLogsByDefault: true,
  autoSaveConversations: true,
  compactDensity: false,
  slowThresholdMs: 2500,
  defaultTestPrompt: 'Reply with OK.',
  defaultTestMaxTokens: 16,
  defaultTestRepetitions: 1,
  concurrentTestLimit: 3,
  modelCacheTtlSec: 300,
  healthCheckIntervalMinutes: 0,
  pruneDeadModelsOnTest: false,
  activeConfigurationId: 'cfg-1',
  activeProviderId: 'prov-openai',
  activeModelKey: 'gpt-4o',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

const mockProviders: Provider[] = [
  {
    id: 'prov-openai',
    name: 'OpenAI Primary',
    slug: 'openai-primary',
    presetId: 'openai',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    authScheme: 'bearer',
    apiVersion: '2024-10-21',
    organizationId: 'org-apitester',
    customHeaders: {},
    allowPrivateNetwork: false,
    tlsVerify: true,
    timeoutMs: 60000,
    enabled: true,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'prov-anthropic',
    name: 'Anthropic Claude',
    slug: 'anthropic-claude',
    presetId: 'anthropic',
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com/v1',
    authScheme: 'x_api_key',
    apiVersion: '2023-06-01',
    customHeaders: {},
    allowPrivateNetwork: false,
    tlsVerify: true,
    timeoutMs: 60000,
    enabled: true,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

const mockModels: ModelWithHealth[] = [
  {
    id: 'mod-1',
    providerId: 'prov-openai',
    modelKey: 'gpt-4o',
    displayName: 'gpt-4o',
    source: 'discovered',
    capabilities: { chat: true, streaming: true },
    tags: [],
    enabled: true,
    isFavorite: false,
    healthStatus: 'available',
    latestTest: {
      id: 'test-1',
      modelId: 'mod-1',
      providerId: 'prov-openai',
      modelKey: 'gpt-4o',
      testKind: 'chat_completion',
      success: true,
      statusCode: 200,
      ttftMs: 85,
      totalLatencyMs: 210,
      createdAt: '2026-12-10T09:00:00.000Z',
    },
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'mod-2',
    providerId: 'prov-anthropic',
    modelKey: 'claude-3-7-sonnet',
    displayName: 'claude-3-7-sonnet',
    source: 'discovered',
    capabilities: { chat: true, streaming: true },
    tags: [],
    enabled: true,
    isFavorite: true,
    healthStatus: 'available',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'mod-3',
    providerId: 'prov-openai',
    modelKey: 'dead-model-404',
    displayName: 'dead-model-404',
    source: 'discovered',
    capabilities: { chat: true },
    tags: [],
    enabled: true,
    isFavorite: false,
    healthStatus: 'unavailable',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

const mockConfigs: ConfigurationProfile[] = [
  {
    id: 'cfg-1',
    name: 'Default OpenAI Profile',
    description: 'Primary OpenAI setup',
    providerId: 'prov-openai',
    modelKey: 'gpt-4o',
    systemPrompt: 'Be concise.',
    parameters: { temperature: 0.7, maxTokens: 2048, stream: true },
    customHeaders: {},
    isDefault: true,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

describe('APITester 3-Page Studio Flows', () => {
  beforeEach(() => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('selects a model card on ModelsPage, chats inline, handles failure recovery & protocol adaptation warning', async () => {
    const user = userEvent.setup();
    const chatStreamPayloads: Array<{ providerId: string; modelKey: string }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (url.endsWith('/api/settings')) return jsonResponse({ settings: mockSettings });
        if (url.endsWith('/api/providers')) return jsonResponse({ providers: mockProviders });
        if (url.includes('/api/models')) return jsonResponse({ models: mockModels });
        if (url.endsWith('/api/prompts')) return jsonResponse({ prompts: [] });
        if (url.endsWith('/api/configurations')) return jsonResponse({ configurations: mockConfigs });

        if (url.includes('/api/conversations') && method === 'GET') {
          if (url.endsWith('/conv-1')) {
            return jsonResponse({
              conversation: {
                id: 'conv-1',
                title: 'Explain SSE framing',
                providerId: 'prov-openai',
                modelKey: 'gpt-4o',
                pinned: false,
                archived: false,
                messageCount: 2,
                createdAt: '2026-12-10T00:00:00.000Z',
                updatedAt: '2026-12-10T00:00:00.000Z',
              },
              messages: [
                {
                  id: 'msg-u1',
                  conversationId: 'conv-1',
                  role: 'user',
                  content: 'Explain SSE framing',
                  toolCalls: [],
                  status: 'completed',
                  createdAt: '2026-12-10T00:00:00.000Z',
                },
                {
                  id: 'msg-a2',
                  conversationId: 'conv-1',
                  role: 'assistant',
                  content: 'Recovered via Claude',
                  toolCalls: [],
                  providerId: 'prov-anthropic',
                  modelKey: 'claude-3-7-sonnet',
                  status: 'completed',
                  createdAt: '2026-12-10T00:00:01.000Z',
                },
              ],
            });
          }
          return jsonResponse({ conversations: [] });
        }

        if (url.endsWith('/api/conversations') && method === 'POST') {
          return jsonResponse({
            conversation: {
              id: 'conv-1',
              title: 'Explain SSE framing',
              providerId: 'prov-openai',
              modelKey: 'gpt-4o',
              pinned: false,
              archived: false,
              messageCount: 0,
              createdAt: '2026-12-10T00:00:00.000Z',
              updatedAt: '2026-12-10T00:00:00.000Z',
            },
          });
        }

        if (url.endsWith('/api/conversations/conv-1/adapt-preview') && method === 'POST') {
          return jsonResponse({
            transferable: true,
            sourceProtocol: 'openai_compatible',
            targetProtocol: 'anthropic_messages',
            warnings: ['Tool call history will be normalized to Anthropic tool_use blocks.'],
            adaptedCount: 1,
            droppedCount: 0,
          });
        }

        if (url.includes('/truncate') && method === 'POST') {
          return jsonResponse({ deletedCount: 1 });
        }

        if (url.endsWith('/api/chat/stream') && method === 'POST') {
          const body = JSON.parse(String(init?.body)) as { providerId: string; modelKey: string };
          chatStreamPayloads.push(body);
          if (body.modelKey === 'gpt-4o') {
            return createSseResponse([
              {
                type: 'error',
                error: {
                  code: 'RATE_LIMIT',
                  category: 'rate_limit',
                  message: 'Rate limit exceeded on gpt-4o',
                  statusCode: 429,
                  retryable: true,
                  remediationHint: 'Switch to an alternate provider or retry shortly.',
                },
              },
            ]);
          }
          return createSseResponse([
            { type: 'delta', text: 'Recovered via Claude' },
            {
              type: 'done',
              finishReason: 'stop',
              usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 },
              timing: {
                startedAt: '2026-12-10T00:00:00.000Z',
                ttftMs: 110,
                totalLatencyMs: 320,
                tokensPerSec: 15.6,
              },
            },
          ]);
        }

        return jsonResponse({});
      }),
    );

    renderWithQuery(<ModelsPage />);

    // Click the gpt-4o model card to select it and open integrated chat right there
    const card = await screen.findByRole('button', { name: /Model card gpt-4o/i });
    await user.click(card);

    expect(
      await screen.findByRole('region', { name: /Integrated model chat workspace/i }),
    ).toBeInTheDocument();

    const input = await screen.findByLabelText('Chat prompt input');
    // Shift+Enter inserts newline without sending
    await user.type(input, 'Explain SSE{Shift>}{Enter}{/Shift}framing');
    expect(chatStreamPayloads).toHaveLength(0);
    // Enter (without Shift) sends immediately
    await user.keyboard('{Enter}');

    // Verify failure recovery banner & protocol adaptation warning
    expect(await screen.findByText(/Request failed on gpt-4o \(rate_limit\)/i)).toBeInTheDocument();
    expect(
      await screen.findByText(/Tool call history will be normalized to Anthropic tool_use blocks\./i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /resend failed message to selected model/i }),
    );

    await waitFor(() => expect(chatStreamPayloads).toHaveLength(2));
    expect(chatStreamPayloads[1]).toMatchObject({
      providerId: 'prov-anthropic',
      modelKey: 'claude-3-7-sonnet',
    });
    expect(await screen.findByText('Recovered via Claude')).toBeInTheDocument();
  });

  it('handles Multi-Model Compare on ModelsPage with independent failure isolation and no fake winner scores', async () => {
    const user = userEvent.setup();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/settings')) return jsonResponse({ settings: mockSettings });
        if (url.endsWith('/api/providers')) return jsonResponse({ providers: mockProviders });
        if (url.includes('/api/models')) return jsonResponse({ models: mockModels });
        if (url.endsWith('/api/prompts')) return jsonResponse({ prompts: [] });
        if (url.endsWith('/api/configurations')) return jsonResponse({ configurations: mockConfigs });

        if (url.endsWith('/api/compare/stream') && init?.method === 'POST') {
          return createSseResponse([
            {
              type: 'target_start',
              targetIndex: 0,
              targetId: 'target-1',
              providerId: 'prov-openai',
              modelKey: 'gpt-4o',
              startedAt: '2026-12-10T00:00:00.000Z',
            },
            {
              type: 'target_start',
              targetIndex: 1,
              targetId: 'target-2',
              providerId: 'prov-anthropic',
              modelKey: 'claude-3-7-sonnet',
              startedAt: '2026-12-10T00:00:00.000Z',
            },
            {
              type: 'target_delta',
              targetIndex: 0,
              targetId: 'target-1',
              text: 'OpenAI stream succeeded cleanly.',
            },
            {
              type: 'target_done',
              targetIndex: 0,
              targetId: 'target-1',
              finishReason: 'stop',
              content: 'OpenAI stream succeeded cleanly.',
              usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
              timing: {
                startedAt: '2026-12-10T00:00:00.000Z',
                ttftMs: 95,
                totalLatencyMs: 410,
                tokensPerSec: 48.8,
              },
            },
            {
              type: 'target_error',
              targetIndex: 1,
              targetId: 'target-2',
              error: {
                code: 'UPSTREAM_TIMEOUT',
                category: 'timeout',
                message: 'Upstream request timed out after 30000ms',
                retryable: true,
              },
            },
            { type: 'compare_done', completedAt: '2026-12-10T00:00:01.000Z' },
          ]);
        }

        return jsonResponse({});
      }),
    );

    renderWithQuery(
      <ModelsPage
        initialMode="compare"
        initialCompareTargets={[
          { providerId: 'prov-openai', modelKey: 'gpt-4o' },
          { providerId: 'prov-anthropic', modelKey: 'claude-3-7-sonnet' },
        ]}
      />,
    );

    const compareInput = await screen.findByLabelText('Comparison prompt');
    await user.type(compareInput, 'Compare JSON reliability');
    await user.click(screen.getByRole('button', { name: /^compare$/i }));

    expect(await screen.findByText('OpenAI stream succeeded cleanly.')).toBeInTheDocument();
    expect(
      await screen.findByText('Upstream request timed out after 30000ms'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /retry claude-3-7-sonnet/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Measured execution telemetry only — no automated quality ranking/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/winner/i)).not.toBeInTheDocument();
  });

  it('defaults ModelsPage to Functional Only filter, reveals all on toggle, and prunes dead models', async () => {
    const user = userEvent.setup();
    let pruneCalledWith: Record<string, unknown> | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/settings')) return jsonResponse({ settings: mockSettings });
        if (url.endsWith('/api/providers')) return jsonResponse({ providers: mockProviders });
        if (url.includes('/api/models') && !url.includes('prune')) {
          return jsonResponse({ models: mockModels });
        }
        if (url.endsWith('/api/models/prune-unavailable') && init?.method === 'POST') {
          pruneCalledWith = JSON.parse(String(init.body)) as Record<string, unknown>;
          return jsonResponse({ prunedCount: 1, remainingCount: 2 });
        }
        if (url.endsWith('/api/prompts')) return jsonResponse({ prompts: [] });
        if (url.endsWith('/api/configurations')) return jsonResponse({ configurations: mockConfigs });
        return jsonResponse({});
      }),
    );

    renderWithQuery(<ModelsPage />);

    expect(await screen.findByRole('button', { name: /Model card gpt-4o/i })).toBeInTheDocument();
    expect(screen.getByText(/2 functional · 1 dead\/untested hidden/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Model card dead-model-404/i })).not.toBeInTheDocument();

    // Toggle to All
    await user.click(screen.getByRole('button', { name: /^All \(3\)$/i }));
    expect(await screen.findByRole('button', { name: /Model card dead-model-404/i })).toBeInTheDocument();

    // Prune dead models
    await user.click(screen.getByRole('button', { name: /prune dead/i }));
    await waitFor(() => expect(pruneCalledWith).not.toBeNull());
  });

  it('displays Base URL, masked API key with Copy button (no DOM reveal), Last Tested Model, OpenAI & Anthropic versions, and secret-export guard', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const exportCalls: Array<{ includeSecrets: boolean; confirmSecretExport: boolean }> = [];
    const copyCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/settings')) return jsonResponse({ settings: mockSettings });
        if (url.endsWith('/api/configurations')) return jsonResponse({ configurations: mockConfigs });
        if (url.endsWith('/api/providers')) return jsonResponse({ providers: mockProviders });
        if (url.endsWith('/api/providers/prov-openai')) {
          return jsonResponse({
            provider: mockProviders[0],
            credentials: [
              {
                id: 'cred-1',
                providerId: 'prov-openai',
                label: 'Primary',
                maskedValue: 'sk-o••••5678',
                isDefault: true,
                createdAt: '2026-12-10T00:00:00.000Z',
                updatedAt: '2026-12-10T00:00:00.000Z',
              },
            ],
          });
        }
        if (url.endsWith('/api/providers/prov-openai/credentials/cred-1/secret') && init?.method === 'POST') {
          const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
          copyCalls.push({ url, body: parsed });
          return jsonResponse({ secret: 'sk-openai-real-secret-5678' });
        }
        if (url.includes('/api/models')) return jsonResponse({ models: mockModels });
        if (url.endsWith('/api/prompts')) return jsonResponse({ prompts: [] });
        if (url.endsWith('/api/diagnostics/summary')) {
          return jsonResponse({
            totals: {
              totalRequests: 0,
              successfulRequests: 0,
              failedRequests: 0,
              totalInputTokens: 0,
              totalOutputTokens: 0,
            },
            successRate: 1,
            avgLatencyMs: null,
            p95LatencyMs: null,
            errorCountsByCategory: {},
            recentLatencySeries: [],
            providerHealth: [],
            endpointHealth: [],
          });
        }
        if (url.includes('/api/diagnostics/logs')) return jsonResponse({ logs: [] });
        if (url.endsWith('/api/configurations/export') && init?.method === 'POST') {
          const parsed = JSON.parse(String(init.body)) as {
            includeSecrets: boolean;
            confirmSecretExport: boolean;
          };
          exportCalls.push(parsed);
          return jsonResponse({
            version: '1.0',
            exportedAt: '2026-12-10T00:00:00.000Z',
            includesSecrets: parsed.includeSecrets,
            configurations: mockConfigs,
            providers: [],
          });
        }
        return jsonResponse({});
      }),
    );

    renderWithQuery(<ConfigPage />);

    // Verify Hero Summary: Base URL, Masked API Key, Last Tested Model, OpenAI & Anthropic versions
    expect(await screen.findByText('https://api.openai.com/v1')).toBeInTheDocument();
    expect(await screen.findByText('sk-o••••5678')).toBeInTheDocument();
    expect(screen.getAllByText('gpt-4o').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/210 ms/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('2024-10-21')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2023-06-01')).toBeInTheDocument();

    // Copy API Key in Hero card -> copies to clipboard without ever revealing secret in DOM
    const heroCopyBtn = await screen.findByRole('button', { name: /copy active api key/i });
    await user.click(heroCopyBtn);
    await waitFor(() => expect(copyCalls).toHaveLength(1));
    expect(copyCalls[0]?.body).toEqual({ confirmCopy: true });
    expect(writeTextSpy).toHaveBeenCalledWith('sk-openai-real-secret-5678');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(screen.queryByText(/sk-openai-real-secret-5678/)).not.toBeInTheDocument();

    // Default export omits secrets
    await user.click(screen.getByRole('button', { name: /export json/i }));
    await waitFor(() => expect(exportCalls).toHaveLength(1));
    expect(exportCalls[0]).toEqual({
      includeSecrets: false,
      confirmSecretExport: false,
    });

    // Secret-export confirmation guard
    await user.click(screen.getByLabelText(/include api secrets in export/i));
    await user.click(screen.getByRole('button', { name: /export json/i }));

    expect(exportCalls).toHaveLength(1);
    expect(
      await screen.findByRole('dialog', { name: /confirm secret export/i }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /confirm export with secrets/i }),
    );
    await waitFor(() => expect(exportCalls).toHaveLength(2));
    expect(exportCalls[1]).toEqual({
      includeSecrets: true,
      confirmSecretExport: true,
    });

    // Connections tab credential row also has Copy button without revealing plaintext
    await user.click(screen.getByRole('tab', { name: /connections/i }));
    const rowCopyBtn = await screen.findByRole('button', { name: /copy api key primary/i });
    await user.click(rowCopyBtn);
    await waitFor(() => expect(copyCalls).toHaveLength(2));
    expect(screen.queryByText(/sk-openai-real-secret-5678/)).not.toBeInTheDocument();
  });

  it('masks secrets in ConfigPage Diagnostics Request Inspector and persists Preferences', async () => {
    const user = userEvent.setup();
    const syncCapture: { called: boolean } = { called: false };
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const patchCapture: { payload: Record<string, unknown> | null } = { payload: null };

    const mockSummary: DiagnosticsSummary = {
      totals: {
        totalRequests: 1,
        successfulRequests: 1,
        failedRequests: 0,
        totalInputTokens: 50,
        totalOutputTokens: 25,
      },
      successRate: 1,
      avgLatencyMs: 320,
      p95LatencyMs: 320,
      errorCountsByCategory: {
        auth: 0,
        network: 0,
        timeout: 0,
        rate_limit: 0,
        quota: 0,
        model_not_found: 0,
        invalid_request: 0,
        server_error: 0,
        ssrf_blocked: 0,
        parse_error: 0,
        encryption_error: 0,
        validation_error: 0,
        unsupported: 0,
        aborted: 0,
        unknown: 0,
      },
      recentLatencySeries: [
        {
          timestamp: '2026-12-10T00:00:00.000Z',
          latencyMs: 320,
          ttftMs: 110,
          success: true,
          providerId: 'prov-openai',
          modelKey: 'gpt-4o',
        },
      ],
      providerHealth: [],
      endpointHealth: [],
    };

    const mockLogs: RequestLogRecord[] = [
      {
        id: 'log-1',
        providerId: 'prov-openai',
        modelKey: 'gpt-4o',
        requestType: 'chat',
        method: 'POST',
        targetUrl: 'https://api.openai.com/v1/chat/completions',
        requestHeadersRedacted: {
          authorization: 'Bearer sk-should-never-leak-123456',
          'x-api-key': 'sk-ant-never-leak',
          'content-type': 'application/json',
        },
        requestBodyRedacted: JSON.stringify({
          model: 'gpt-4o',
          apiKey: 'sk-inline-secret-999',
        }),
        responseStatus: 200,
        responseHeadersRedacted: { 'content-type': 'application/json' },
        responseBodyRedacted: JSON.stringify({ id: 'resp-1', choices: [{ text: 'ok' }] }),
        ttftMs: 110,
        totalLatencyMs: 320,
        inputTokens: 50,
        outputTokens: 25,
        success: true,
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/settings') && init?.method === 'PATCH') {
          patchCapture.payload = JSON.parse(String(init.body)) as Record<string, unknown>;
          return jsonResponse({ settings: { ...mockSettings, ...patchCapture.payload } });
        }
        if (url.endsWith('/api/settings')) return jsonResponse({ settings: mockSettings });
        if (url.endsWith('/api/diagnostics/summary')) return jsonResponse(mockSummary);
        if (url.includes('/api/diagnostics/logs')) return jsonResponse({ logs: mockLogs });
        if (url.endsWith('/api/providers/prov-openai')) {
          return jsonResponse({ provider: mockProviders[0], credentials: [] });
        }
        if (url.endsWith('/api/providers')) return jsonResponse({ providers: mockProviders });
        if (url.endsWith('/api/models/sync-functional') && init?.method === 'POST') {
          syncCapture.called = true;
          return jsonResponse({
            providersSynced: 2,
            testedCount: 2,
            functionalCount: 2,
            removedCount: 0,
          });
        }
        if (url.includes('/api/models')) return jsonResponse({ models: mockModels });
        if (url.endsWith('/api/configurations')) return jsonResponse({ configurations: mockConfigs });
        if (url.endsWith('/api/prompts')) return jsonResponse({ prompts: [] });
        return jsonResponse({});
      }),
    );

    renderWithQuery(<ConfigPage />);

    // Open Diagnostics tab -> verify Request Inspector masks secrets
    await user.click(await screen.findByRole('tab', { name: /diagnostics/i }));
    const copyBtn = await screen.findByRole('button', { name: /copy sanitized request/i });

    expect(screen.queryByText(/sk-should-never-leak-123456/)).not.toBeInTheDocument();
    expect(screen.queryByText(/sk-ant-never-leak/)).not.toBeInTheDocument();
    expect(screen.queryByText(/sk-inline-secret-999/)).not.toBeInTheDocument();

    await user.click(copyBtn);
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    const copiedText = String(writeTextSpy.mock.calls[0]?.[0] ?? '');
    expect(copiedText).not.toContain('sk-should-never-leak-123456');
    expect(copiedText).not.toContain('sk-ant-never-leak');
    expect(copiedText).not.toContain('sk-inline-secret-999');
    expect(copiedText).toContain('************');

    // Open Preferences tab -> update slow threshold & periodic health sync
    await user.click(screen.getByRole('tab', { name: /preferences/i }));
    const thresholdInput = (await screen.findByLabelText(/slow threshold/i)) as HTMLInputElement;
    await waitFor(() => expect(thresholdInput.value).toBe('2500'));
    await user.clear(thresholdInput);
    await user.type(thresholdInput, '3200');

    await user.selectOptions(screen.getByLabelText(/health check interval/i), '15');
    await user.click(screen.getByRole('switch', { name: /auto-remove dead models on health check/i }));
    await user.click(screen.getByRole('button', { name: /sync functional models now/i }));
    await waitFor(() => expect(syncCapture.called).toBe(true));

    await user.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => expect(patchCapture.payload).not.toBeNull());
    expect(patchCapture.payload?.slowThresholdMs).toBe(3200);
    expect(patchCapture.payload?.healthCheckIntervalMinutes).toBe(15);
    expect(patchCapture.payload?.pruneDeadModelsOnTest).toBe(true);
  });
});
