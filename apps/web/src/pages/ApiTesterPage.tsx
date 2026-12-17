import type { ProtocolDetectionMode } from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  KeyRound,
  RefreshCw,
  Server,
  Sparkles,
  XCircle,
} from 'lucide-react';
import * as React from 'react';
import { CopyConnectionPopover } from '@/components/copy-connection-popover';
import { QuickConnectWizard, type QuickConnectSeed } from '@/components/quick-connect';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui';
import {
  getProviderDetail,
  listProviders,
  type ProviderWithCredentials,
  syncProviderFunctionalModels,
  testProviderConnection,
  updateSettings,
} from '@/lib/api-connections';
import { copyProviderCredentialSecret } from '@/lib/api-studio';
import { gsap, useGSAP } from '@/lib/gsap';
import { cn, formatLatencyMs } from '@/lib/utils';
import { prefersReducedMotion, PROTOCOL_LABELS } from '@/lib/workbench-utils';
import { useWorkbenchStore, type WorkbenchTab } from '@/stores/workbench-store';

const QUICK_PRESETS: Array<{
  label: string;
  seed: QuickConnectSeed;
}> = [
  {
    label: 'OpenAI',
    seed: {
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      detectionMode: 'openai_compatible',
      allowPrivateNetwork: false,
    },
  },
  {
    label: 'Anthropic',
    seed: {
      name: 'Anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      detectionMode: 'anthropic_messages',
      allowPrivateNetwork: false,
    },
  },
  {
    label: 'Ollama (Local)',
    seed: {
      name: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      detectionMode: 'openai_compatible',
      allowPrivateNetwork: true,
    },
  },
  {
    label: 'LM Studio',
    seed: {
      name: 'LM Studio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      detectionMode: 'openai_compatible',
      allowPrivateNetwork: true,
    },
  },
];

export interface ApiTesterPageProps {
  onNavigate?: (tab: WorkbenchTab) => void;
}

export function ApiTesterPage({ onNavigate }: ApiTesterPageProps) {
  const queryClient = useQueryClient();
  const containerRef = React.useRef<HTMLDivElement>(null);

  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab);
  const setActiveProviderId = useWorkbenchStore((s) => s.setActiveProviderId);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const [seed, setSeed] = React.useState<QuickConnectSeed | null>(null);
  const [testingProviderId, setTestingProviderId] = React.useState<string | null>(null);
  const [syncingProviderId, setSyncingProviderId] = React.useState<string | null>(null);
  const [providerChecks, setProviderChecks] = React.useState<
    Record<
      string,
      {
        ok: boolean;
        status?: 'ok' | 'degraded' | 'error';
        latencyMs?: number;
        message?: string;
      }
    >
  >({});

  /**
   * Lazily resolves the provider's default credential so "Include API key"
   * works without ever holding a secret in component state until asked.
   */
  const resolveProviderApiKey = React.useCallback(
    async (providerId: string): Promise<string> => {
      const detail = await getProviderDetail(providerId);
      const cred = detail.credentials?.find((c) => c.isDefault) ?? detail.credentials?.[0];
      if (!cred) {
        throw new Error('This provider has no stored credential.');
      }
      return copyProviderCredentialSecret(providerId, cred.id);
    },
    [],
  );

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: listProviders,
    staleTime: 15_000,
  });

  useGSAP(
    () => {
      if (prefersReducedMotion()) return;
      gsap.from('.mp-tester-block', {
        y: 8,
        opacity: 0,
        duration: 0.25,
        stagger: 0.05,
        clearProps: 'transform,opacity',
      });
    },
    { scope: containerRef },
  );

  const navigate = (tab: WorkbenchTab) => {
    setActiveTab(tab);
    onNavigate?.(tab);
  };

  const reconnectMutation = useMutation({
    mutationFn: (providerId: string) => testProviderConnection(providerId),
    onMutate: (providerId) => setTestingProviderId(providerId),
    onSuccess: (res, providerId) => {
      const ok = res.status === 'ok';
      setProviderChecks((prev) => ({
        ...prev,
        [providerId]: {
          ok,
          status: res.status,
          latencyMs: res.latencyMs,
          message: res.error?.message,
        },
      }));
      pushToast({
        type: ok ? 'success' : res.status === 'degraded' ? 'warning' : 'error',
        title: `Connection ${res.status.toUpperCase()}`,
        message: res.error?.message ?? `Latency ${formatLatencyMs(res.latencyMs)}`,
      });
    },
    onError: (err, providerId) => {
      setProviderChecks((prev) => ({
        ...prev,
        [providerId]: { ok: false, status: 'error', message: (err as Error).message },
      }));
      pushToast({
        type: 'error',
        title: 'Reconnect failed',
        message: (err as Error).message,
      });
    },
    onSettled: () => setTestingProviderId(null),
  });

  const syncModelsMutation = useMutation({
    mutationFn: (providerId: string) =>
      syncProviderFunctionalModels(providerId, { pruneDead: true }),
    onMutate: (providerId) => setSyncingProviderId(providerId),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ['models'] });
      pushToast({
        type: 'success',
        title: 'Functional models synced',
        message: `${res.functionalModels.length} functional kept (${res.removedCount} unavailable pruned).`,
      });
    },
    onError: (err) => {
      pushToast({ type: 'error', title: 'Model sync failed', message: (err as Error).message });
    },
    onSettled: () => setSyncingProviderId(null),
  });

  const handleOpenInModels = (provider: ProviderWithCredentials) => {
    setActiveProviderId(provider.id);
    void updateSettings({ activeProviderId: provider.id }).catch(() => undefined);
    navigate('models');
  };

  const providers = providersQuery.data ?? [];

  return (
    <div ref={containerRef} className="space-y-6">
      {/* Page Header + Warm Quick Preset Pills */}
      <div className="mp-tester-block flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Badge variant="accent">
              <Sparkles className="h-3 w-3" />
              Step 1 · API Tester
            </Badge>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-fg">
            Test any AI endpoint in seconds
          </h1>
          <p className="text-xs sm:text-sm text-fg-secondary max-w-2xl">
            Enter a base URL and API key to auto-detect protocol support, fetch models, measure
            live latency & TTFT, and jump straight to chat.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-fg-muted mr-1">Prefill:</span>
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => setSeed({ ...preset.seed })}
              className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-fg-secondary hover:border-accent/40 hover:bg-accent-soft hover:text-accent transition-colors cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Quick Connect & Endpoint Tester */}
      <div className="mp-tester-block">
        <QuickConnectWizard seed={seed} />
      </div>

      {/* Recent Saved Providers Quick-Reconnect Strip */}
      <Card className="mp-tester-block">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-4 w-4 text-accent" />
              Saved Connections ({providers.length})
            </CardTitle>
            <CardDescription>
              Quickly re-test connectivity, refresh models, or load a saved endpoint into the tester.
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => navigate('config')}>
            Manage in Config
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardHeader>

        <CardContent>
          {providersQuery.isLoading ? (
            <div className="py-6 text-center text-xs text-fg-muted">Loading saved connections...</div>
          ) : providers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border-strong bg-elevated/40 p-6 text-center text-xs text-fg-secondary">
              No saved connections yet. Run <strong>Test Connection</strong> above and confirm to
              store an endpoint securely in your local vault.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {providers.map((provider) => {
                const check = providerChecks[provider.id];
                const isTesting = testingProviderId === provider.id;
                const isSyncing = syncingProviderId === provider.id;
                return (
                  <div
                    key={provider.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-elevated/50 p-3.5"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-xs text-fg truncate">
                          {provider.name}
                        </span>
                        <Badge variant="mono" className="shrink-0">
                          {PROTOCOL_LABELS[provider.protocol]}
                        </Badge>
                      </div>
                      <div className="truncate font-mono text-[11px] text-fg-secondary">
                        {provider.baseUrl}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <KeyRound className="h-3 w-3" />
                          {provider.defaultCredentialMasked ?? 'No key'}
                        </span>
                        {check ? (
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 font-medium tabular-nums',
                              check.status === 'error' || !check.ok
                                ? 'text-danger'
                                : check.status === 'degraded' || check.ok
                                  ? 'text-warning'
                                  : 'text-success',
                            )}
                          >
                            {check.status === 'error' || !check.ok ? (
                              <XCircle className="h-3 w-3" />
                            ) : (
                              <CheckCircle2 className="h-3 w-3" />
                            )}
                            {check.status === 'error' || !check.ok
                              ? (check.message ?? "Doesn't work")
                              : check.status === 'degraded'
                                ? `High latency/unreliable · ${formatLatencyMs(check.latencyMs)}`
                                : `Optimum · ${formatLatencyMs(check.latencyMs)}`}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isTesting}
                        onClick={() => reconnectMutation.mutate(provider.id)}
                        className="h-7 px-2.5"
                      >
                        <RefreshCw className={cn('h-3 w-3', isTesting && 'animate-spin')} />
                        Reconnect
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isSyncing}
                        onClick={() => syncModelsMutation.mutate(provider.id)}
                        className="h-7 px-2.5"
                      >
                        <Cpu className={cn('h-3 w-3', isSyncing && 'animate-spin')} />
                        Sync
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setSeed({
                            name: provider.name,
                            baseUrl: provider.baseUrl,
                            detectionMode: (provider.protocol === 'openai_responses' ||
                            provider.protocol === 'anthropic_messages' ||
                            provider.protocol === 'openai_compatible'
                              ? provider.protocol
                              : 'auto') as ProtocolDetectionMode,
                            allowPrivateNetwork: provider.allowPrivateNetwork,
                          })
                        }
                        className="h-7 px-2.5"
                      >
                        Load
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleOpenInModels(provider)}
                        className="h-7 px-2.5 ml-auto text-accent"
                      >
                        Models
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                      <CopyConnectionPopover
                        input={{
                          providerName: provider.name,
                          presetId: provider.presetId,
                          protocol: PROTOCOL_LABELS[provider.protocol],
                          baseUrl: provider.baseUrl,
                          customHeaders: provider.customHeaders,
                        }}
                        resolveApiKey={() => resolveProviderApiKey(provider.id)}
                        disabled={!provider.defaultCredentialMasked}
                        onNotify={pushToast}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
