import type {
  ModelWithHealth,
  ProtocolDetectionResult,
  Provider,
  QuickConnectSseEvent,
} from '@apitester/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { AppShell } from '@/components/layout';
import { QuickConnectWizard } from '@/components/quick-connect';
import { ApiTesterPage } from '@/pages/ApiTesterPage';
import { useUiStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

function renderWithQuery(ui: React.ReactElement) {
  const client = makeQueryClient();
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function createSseResponse(events: QuickConnectSseEvent[]): Response {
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

const SAMPLE_PROVIDERS: Provider[] = [
  {
    id: 'prov_openai',
    name: 'OpenAI Prod',
    slug: 'openai-prod',
    presetId: 'openai',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    authScheme: 'bearer',
    authHeaderName: null,
    customHeaders: {},
    allowPrivateNetwork: false,
    tlsVerify: true,
    apiVersion: null,
    organizationId: null,
    timeoutMs: 60000,
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

const SAMPLE_MODELS: ModelWithHealth[] = [
  {
    id: 'mod_gpt4o',
    providerId: 'prov_openai',
    modelKey: 'gpt-4o',
    displayName: 'GPT-4o',
    source: 'discovered',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    capabilities: { chat: true, streaming: true, tools: true },
    tags: [],
    enabled: true,
    isFavorite: true,
    lastUsedAt: '2026-12-09T12:00:00.000Z',
    discoveredAt: '2026-12-09T10:00:00.000Z',
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
    healthStatus: 'available',
    latestTest: {
      id: 'tst_1',
      modelId: 'mod_gpt4o',
      providerId: 'prov_openai',
      modelKey: 'gpt-4o',
      testKind: 'chat_completion',
      success: true,
      statusCode: 200,
      ttftMs: 140,
      totalLatencyMs: 320,
      tokensPerSec: 64,
      inputTokens: 8,
      outputTokens: 2,
      outputPreview: 'OK',
      error: null,
      createdAt: '2026-12-09T12:00:00.000Z',
    },
  },
];

describe('Streamlined 3-Page Warm Light Workbench', () => {
  beforeEach(() => {
    useUiStore.setState({ theme: 'light' });
    useWorkbenchStore.setState({
      activeTab: 'tester',
      activeProviderId: null,
      activeModelKey: null,
      activeConfigurationId: null,
      quickConnectOpen: false,
      searchModalOpen: false,
      openChatOnModels: false,
      compareLaunchModels: [],
      toasts: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to warm light theme and renders 3-tab TopBar navigation + GlobalSearch', async () => {
    const user = userEvent.setup();
    expect(useUiStore.getState().theme).toBe('light');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/health')) {
        return jsonResponse({
          status: 'ok',
          service: 'apitester-server',
          version: '0.1.0',
          uptimeSec: 10,
          dbReady: true,
          dbDriver: 'node:sqlite',
          timestamp: '2026-12-10T00:00:00.000Z',
        });
      }
      if (url.endsWith('/api/settings')) {
        return jsonResponse({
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
          activeProviderId: 'prov_openai',
          activeModelKey: 'gpt-4o',
          updatedAt: '2026-12-10T00:00:00.000Z',
        });
      }
      if (url.endsWith('/api/providers')) {
        return jsonResponse({ providers: SAMPLE_PROVIDERS });
      }
      if (url.endsWith('/api/models')) {
        return jsonResponse({ models: SAMPLE_MODELS });
      }
      if (url.includes('/api/search')) {
        return jsonResponse({
          query: 'gpt',
          models: SAMPLE_MODELS,
          providers: [],
          conversations: [],
          prompts: [],
          configurations: [],
        });
      }
      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);

    renderWithQuery(
      <AppShell>
        <ApiTesterPage />
      </AppShell>,
    );

    // 3 tabs in TopBar
    expect(screen.getByRole('button', { name: 'API Tester' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Models' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Config' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Diagnostics' })).not.toBeInTheDocument();

    // Switch to Models tab via TopBar
    await user.click(screen.getByRole('button', { name: 'Models' }));
    expect(useWorkbenchStore.getState().activeTab).toBe('models');

    // Switch to Config tab via TopBar
    await user.click(screen.getByRole('button', { name: 'Config' }));
    expect(useWorkbenchStore.getState().activeTab).toBe('config');

    // Saved provider appears on ApiTesterPage (and QuickModelSwitcher badge)
    expect((await screen.findAllByText('OpenAI Prod')).length).toBeGreaterThanOrEqual(1);

    // Ctrl+K Global Search modal
    await user.click(screen.getByRole('button', { name: /Open global search/i }));
    expect(await screen.findByRole('dialog', { name: 'Global Command Search' })).toBeInTheDocument();
  });

  it('Quick Connect prompts Save & Open Chat on unsaved model, never silently saves keys, and navigates to Models with Chat open', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let streamCalls = 0;
    let createProviderCalls = 0;
    const captured: {
      lastStreamPayload?: Record<string, unknown>;
      savedProviderBody?: Record<string, unknown>;
      savedFunctionalBody?: { models?: Array<{ modelKey: string }> };
      discoverCalled?: boolean;
      settingsPatch?: Record<string, unknown>;
    } = {};

    const detection: ProtocolDetectionResult = {
      normalizedBaseUrl: 'https://api.example.com/v1',
      detectedProtocol: 'anthropic_messages',
      detectedAuthScheme: 'x_api_key',
      confidence: 'high',
      endpoints: {
        models: 'supported',
        chatCompletions: 'unsupported',
        responses: 'unsupported',
        anthropicMessages: 'supported',
      },
      authValid: true,
      httpStatus: 200,
      responseTimeMs: 142,
      evidence: ['POST /v1/messages returned HTTP 200'],
      error: null,
      detectedAt: '2026-12-10T00:00:00.000Z',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.endsWith('/api/quick-connect/stream')) {
        streamCalls += 1;
        captured.lastStreamPayload = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;

        if (streamCalls === 1) {
          return createSseResponse([
            {
              type: 'step',
              step: 'authenticating',
              status: 'failed',
              message: 'Auth failed',
              timestamp: '2026-12-10T00:00:01.000Z',
            },
            {
              type: 'error',
              step: 'authenticating',
              error: {
                code: 'auth_invalid',
                category: 'auth',
                message: 'Invalid API key provided',
                statusCode: 401,
                retryable: false,
                remediationHint: 'Verify your API key or switch protocol.',
              },
            },
          ]);
        }

        return createSseResponse([
          {
            type: 'step',
            step: 'validating',
            status: 'completed',
            message: 'Validated URL',
            timestamp: '2026-12-10T00:00:02.000Z',
          },
          {
            type: 'detection',
            result: detection,
          },
          {
            type: 'complete',
            provider: null,
            detection,
            models: [
              {
                id: 'tmp_1',
                providerId: 'unsaved',
                modelKey: 'claude-3-5-sonnet-latest',
                displayName: 'Claude 3.5 Sonnet',
                source: 'discovered',
                capabilities: { chat: true, streaming: true },
                tags: [],
                enabled: true,
                isFavorite: false,
                createdAt: '2026-12-10T00:00:02.000Z',
                updatedAt: '2026-12-10T00:00:02.000Z',
                healthStatus: 'available',
                latestTest: {
                  id: 'tst_qc',
                  modelId: 'tmp_1',
                  providerId: 'unsaved',
                  modelKey: 'claude-3-5-sonnet-latest',
                  testKind: 'chat_completion',
                  success: true,
                  statusCode: 200,
                  ttftMs: 110,
                  totalLatencyMs: 245,
                  createdAt: '2026-12-10T00:00:03.000Z',
                },
              },
              {
                id: 'tmp_2',
                providerId: 'unsaved',
                modelKey: 'dead-deprecated-model',
                displayName: 'Dead Deprecated Model',
                source: 'discovered',
                capabilities: { chat: true, streaming: true },
                tags: [],
                enabled: true,
                isFavorite: false,
                createdAt: '2026-12-10T00:00:02.000Z',
                updatedAt: '2026-12-10T00:00:02.000Z',
                healthStatus: 'unavailable',
                latestTest: {
                  id: 'tst_qc_dead',
                  modelId: 'tmp_2',
                  providerId: 'unsaved',
                  modelKey: 'dead-deprecated-model',
                  testKind: 'chat_completion',
                  success: false,
                  statusCode: 404,
                  error: {
                    code: 'model_not_found',
                    category: 'model_not_found',
                    message: 'Model not found',
                    statusCode: 404,
                    retryable: false,
                  },
                  createdAt: '2026-12-10T00:00:03.000Z',
                },
              },
            ],
            testResults: [
              {
                id: 'tst_qc',
                modelId: 'tmp_1',
                providerId: 'unsaved',
                modelKey: 'claude-3-5-sonnet-latest',
                testKind: 'chat_completion',
                success: true,
                statusCode: 200,
                ttftMs: 110,
                totalLatencyMs: 245,
                createdAt: '2026-12-10T00:00:03.000Z',
              },
            ],
            warnings: [],
            completedAt: '2026-12-10T00:00:03.000Z',
          },
        ]);
      }

      if (url.endsWith('/api/providers') && init?.method === 'POST') {
        createProviderCalls += 1;
        captured.savedProviderBody = JSON.parse(String(init.body ?? '{}')) as Record<
          string,
          unknown
        >;
        return jsonResponse({
          provider: {
            ...SAMPLE_PROVIDERS[0],
            id: 'prov_saved_qc',
            name: String(captured.savedProviderBody.name ?? 'Example AI'),
            protocol: 'anthropic_messages',
            baseUrl: 'https://api.example.com/v1',
          },
          credentials: [],
        });
      }

      if (url.endsWith('/models/save-functional') && init?.method === 'POST') {
        captured.savedFunctionalBody = JSON.parse(String(init.body ?? '{}')) as {
          models?: Array<{ modelKey: string }>;
        };
        return jsonResponse({
          models: (captured.savedFunctionalBody.models ?? []).map((m, idx) => ({
            id: `mod_func_${idx}`,
            providerId: 'prov_saved_qc',
            modelKey: m.modelKey,
            displayName: m.modelKey,
            source: 'discovered',
            capabilities: { chat: true, streaming: true },
            tags: [],
            enabled: true,
            isFavorite: false,
            createdAt: '2026-12-10T00:00:04.000Z',
            updatedAt: '2026-12-10T00:00:04.000Z',
          })),
        });
      }

      if (url.endsWith('/models/discover')) {
        captured.discoverCalled = true;
        return jsonResponse({
          providerId: 'prov_saved_qc',
          protocol: 'anthropic_messages',
          endpoint: 'https://api.example.com/v1/models',
          models: [],
          latencyMs: 90,
          rawCount: 0,
        });
      }

      if (url.endsWith('/api/models') && init?.method === 'POST') {
        return jsonResponse({
          model: {
            id: 'mod_saved_1',
            providerId: 'prov_saved_qc',
            modelKey: 'claude-3-5-sonnet-latest',
            displayName: 'Claude 3.5 Sonnet',
            source: 'discovered',
            capabilities: { chat: true, streaming: true },
            tags: [],
            enabled: true,
            isFavorite: false,
            createdAt: '2026-12-10T00:00:04.000Z',
            updatedAt: '2026-12-10T00:00:04.000Z',
          },
        });
      }

      if (url.endsWith('/api/settings') && init?.method === 'PATCH') {
        captured.settingsPatch = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({ updatedAt: '2026-12-10T00:00:05.000Z' });
      }

      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);

    renderWithQuery(<QuickConnectWizard onClose={onClose} />);

    await user.type(screen.getByLabelText('Base URL'), 'https://api.example.com/v1');
    await user.type(screen.getByLabelText('API Key'), 'sk-secret-1234');
    await user.type(screen.getByLabelText('Connection Name'), 'Example AI');

    await user.click(screen.getByRole('button', { name: /Test All Models/i }));
    // Every discovered model is sent for testing — never silently capped at 3.
    expect(captured.lastStreamPayload?.maxModelsToTest).toBe(100);

    // Error recovery UI appears and key was NOT silently saved
    expect(await screen.findByText(/Invalid API key provided/i)).toBeInTheDocument();
    expect(captured.lastStreamPayload?.saveProvider).toBe(false);
    expect(createProviderCalls).toBe(0);

    // Override protocol and retry
    fireEvent.change(screen.getByLabelText('Manual Protocol Override'), {
      target: { value: 'anthropic_messages' },
    });
    await user.click(screen.getByRole('button', { name: /Apply & Retry/i }));

    expect(await screen.findByText('claude-3-5-sonnet-latest')).toBeInTheDocument();
    expect(screen.getByText('dead-deprecated-model')).toBeInTheDocument();
    expect(screen.getByLabelText(/Save only functional models/i)).toBeChecked();
    expect(createProviderCalls).toBe(0);

    // Click Chat on the first (functional) unsaved Quick Connect model row
    const chatButtons = screen.getAllByRole('button', { name: /^Chat$/i });
    await user.click(chatButtons[0]!);

    // Crisp overlay confirmation dialog appears in view
    const dialog = await screen.findByRole('dialog', { name: 'Save connection confirmation' });
    expect(dialog).toHaveTextContent('Save connection to chat with claude-3-5-sonnet-latest?');
    expect(dialog).toHaveTextContent('sk-s••••1234');
    expect(createProviderCalls).toBe(0);

    // Confirm Save & Open Chat
    await user.click(screen.getByRole('button', { name: /Save & Open Chat/i }));

    await waitFor(() => {
      expect(createProviderCalls).toBe(1);
    });

    // Only functional models are saved, dead-deprecated-model is excluded!
    expect(captured.discoverCalled).toBeUndefined();
    expect(captured.savedFunctionalBody?.models?.map((m) => m.modelKey)).toEqual([
      'claude-3-5-sonnet-latest',
    ]);
    expect(captured.savedProviderBody?.apiKey).toBe('sk-secret-1234');
    expect(captured.settingsPatch?.activeProviderId).toBe('prov_saved_qc');
    expect(captured.settingsPatch?.activeModelKey).toBe('claude-3-5-sonnet-latest');
    expect(onClose).toHaveBeenCalled();
    expect(useWorkbenchStore.getState().activeProviderId).toBe('prov_saved_qc');
    expect(useWorkbenchStore.getState().activeModelKey).toBe('claude-3-5-sonnet-latest');
    expect(useWorkbenchStore.getState().openChatOnModels).toBe(true);
    expect(useWorkbenchStore.getState().activeTab).toBe('models');
  });

  it('ApiTesterPage prefill presets populate Quick Connect fields and reconnect button checks saved provider', async () => {
    const user = userEvent.setup();
    let reconnectCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/providers')) {
        return jsonResponse({ providers: SAMPLE_PROVIDERS });
      }
      if (url.endsWith('/api/providers/prov_openai/test') && init?.method === 'POST') {
        reconnectCalled = true;
        return jsonResponse({
          providerId: 'prov_openai',
          status: 'ok',
          reachable: true,
          authValid: true,
          latencyMs: 112,
          httpStatus: 200,
          endpointTested: 'https://api.openai.com/v1/models',
          checkedAt: '2026-12-10T00:00:00.000Z',
        });
      }
      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);

    renderWithQuery(<ApiTesterPage />);

    // Click Ollama preset pill
    await user.click(screen.getByRole('button', { name: 'Ollama (Local)' }));
    expect(screen.getByLabelText('Base URL')).toHaveValue('http://127.0.0.1:11434/v1');
    expect(screen.getByLabelText('Connection Name')).toHaveValue('Local Ollama');

    // Click Reconnect on saved provider
    expect(await screen.findByText('OpenAI Prod')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Reconnect/i }));
    await waitFor(() => {
      expect(reconnectCalled).toBe(true);
    });
    expect(await screen.findByText(/Optimum · 112 ms/)).toBeInTheDocument();
  });

  it('copies base URL + model without the key by default, and only fetches the secret on opt-in', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const secretCalls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/providers')) {
        return jsonResponse({
          providers: [
            { ...SAMPLE_PROVIDERS[0], defaultCredentialMasked: 'sk-p••••4321', hasCredential: true },
          ],
        });
      }
      if (url.endsWith('/api/providers/prov_openai') && !init?.method) {
        return jsonResponse({
          provider: SAMPLE_PROVIDERS[0],
          credentials: [{ id: 'cred_1', isDefault: true }],
        });
      }
      if (url.endsWith('/api/providers/prov_openai/credentials/cred_1/secret')) {
        secretCalls.push(url);
        return jsonResponse({ secret: 'sk-real-secret-4321' });
      }
      return jsonResponse({});
    });

    try {
      vi.stubGlobal('fetch', fetchMock);
      renderWithQuery(<ApiTesterPage />);

      expect(await screen.findByText('OpenAI Prod')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Copy config/i }));

      const preview = await screen.findByTestId('copy-connection-preview');
      expect(preview).toHaveTextContent('https://api.openai.com/v1');
      // Key is never fetched merely by opening the panel.
      expect(secretCalls).toHaveLength(0);
      expect(writeTextSpy).not.toHaveBeenCalledWith(expect.stringContaining('sk-real-secret-4321'));

      await user.click(screen.getByRole('radio', { name: /^\.env format$/i }));
      await user.click(screen.getByRole('button', { name: /^Copy$/i }));
      await waitFor(() => expect(writeTextSpy).toHaveBeenCalled());
      const copied = writeTextSpy.mock.calls.at(-1)?.[0] as string;
      expect(copied).toContain('OPENAI_BASE_URL=https://api.openai.com/v1');
      expect(copied).not.toContain('sk-real-secret-4321');
      expect(secretCalls).toHaveLength(0);

      // Explicit opt-in is the only path that reads the vault...
      await user.click(screen.getByLabelText(/Include API key/i));
      await waitFor(() => expect(secretCalls).toHaveLength(1));
      // ...and even then the secret goes to the clipboard, never the DOM.
      expect(screen.queryByText(/sk-real-secret-4321/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^(Copy|Copied)$/i }));
      await waitFor(() =>
        expect(writeTextSpy).toHaveBeenCalledWith(expect.stringContaining('sk-real-secret-4321')),
      );
      // Clipboard manager warning is surfaced on the keyed copy.
      await waitFor(() =>
        expect(
          useWorkbenchStore
            .getState()
            .toasts.some((t) => /clear your clipboard/i.test(t.message ?? '')),
        ).toBe(true),
      );
    } finally {
      writeTextSpy.mockRestore();
    }
  });

  it('App lazy-loads API Tester, Models, and Config tabs and hydrates warm light settings', async () => {
    const user = userEvent.setup();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/health')) {
        return jsonResponse({
          status: 'ok',
          service: 'apitester-server',
          version: '0.1.0',
          uptimeSec: 15,
          dbReady: true,
          dbDriver: 'node:sqlite',
          timestamp: '2026-12-10T00:00:00.000Z',
        });
      }
      if (url.endsWith('/api/settings')) {
        return jsonResponse({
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
          activeProviderId: 'prov_openai',
          activeModelKey: 'gpt-4o',
          activeConfigurationId: 'cfg_1',
          updatedAt: '2026-12-10T00:00:00.000Z',
        });
      }
      if (url.endsWith('/api/providers')) {
        return jsonResponse({ providers: SAMPLE_PROVIDERS });
      }
      if (url.endsWith('/api/models')) {
        return jsonResponse({ models: SAMPLE_MODELS });
      }
      if (url.endsWith('/api/configurations')) {
        return jsonResponse({ configurations: [] });
      }
      if (url.endsWith('/api/conversations')) {
        return jsonResponse({ conversations: [] });
      }
      if (url.endsWith('/api/prompts')) {
        return jsonResponse({ prompts: [] });
      }
      if (url.endsWith('/api/diagnostics/summary')) {
        return jsonResponse({
          totals: {
            totalRequests: 0,
            successfulRequests: 0,
            failedRequests: 0,
            totalInputTokens: 0,
            totalOutputTokens: 0,
          },
          successRate: 0,
          avgLatencyMs: null,
          p95LatencyMs: null,
          errorCountsByCategory: {},
          recentLatencySeries: [],
          providerHealth: [],
          endpointHealth: [],
        });
      }
      if (url.includes('/api/diagnostics/logs')) {
        return jsonResponse({ logs: [] });
      }
      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);

    renderWithQuery(<App />);

    expect(await screen.findByText('Test any AI endpoint in seconds')).toBeInTheDocument();
    await waitFor(() => {
      expect(useWorkbenchStore.getState().activeProviderId).toBe('prov_openai');
      expect(useWorkbenchStore.getState().activeModelKey).toBe('gpt-4o');
      expect(useWorkbenchStore.getState().activeConfigurationId).toBe('cfg_1');
    });

    // Switch to Models tab via primary navigation
    const primaryNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(primaryNav).getByRole('button', { name: 'Models' }));
    expect(await screen.findByText('Models & Interactive Chat')).toBeInTheDocument();

    // Switch to Config tab via primary navigation
    await user.click(within(primaryNav).getByRole('button', { name: 'Config' }));
    expect(await screen.findByText(/Active & Last Tested Configuration/i)).toBeInTheDocument();
  });
});
