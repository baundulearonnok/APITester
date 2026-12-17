import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Clock,
  Cpu,
  Globe,
  RefreshCw,
  Server,
} from 'lucide-react';
import * as React from 'react';
import { LatencyChart } from '@/components/diagnostics/LatencyChart';
import { RequestInspector } from '@/components/diagnostics/RequestInspector';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import {
  type StudioPageProps,
  clearDiagnosticsLogs,
  fetchDiagnosticsLogs,
  fetchDiagnosticsSummary,
  fetchModels,
  fetchProviders,
  fetchSettings,
} from '@/lib/api-studio';
import { gsap, useGSAP } from '@/lib/gsap';
import { formatLatencyMs, formatTokenCount } from '@/lib/utils';

export function DiagnosticsPage({ onNotify }: StudioPageProps) {
  const queryClient = useQueryClient();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [selectedLogId, setSelectedLogId] = React.useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    retry: 1,
  });

  const summaryQuery = useQuery({
    queryKey: ['diagnostics', 'summary'],
    queryFn: fetchDiagnosticsSummary,
    retry: 1,
  });

  const logsQuery = useQuery({
    queryKey: ['diagnostics', 'logs'],
    queryFn: () => fetchDiagnosticsLogs({ limit: 100 }),
    retry: 1,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: fetchProviders,
    retry: 1,
  });

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: () => fetchModels(),
    retry: 1,
  });

  const clearLogsMutation = useMutation({
    mutationFn: () => clearDiagnosticsLogs(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] });
      setSelectedLogId(null);
      onNotify?.({
        type: 'success',
        title: 'Request logs cleared',
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Failed to clear logs',
        message: err instanceof Error ? err.message : String(err),
      });
    },
  });

  useGSAP(
    () => {
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion) return;
      gsap.from('.mp-diag-card', {
        y: 6,
        opacity: 0,
        duration: 0.22,
        stagger: 0.04,
        clearProps: 'transform,opacity',
      });
    },
    { scope: containerRef },
  );

  const summary = summaryQuery.data;
  const logs = logsQuery.data?.logs ?? [];
  const providers = providersQuery.data ?? [];
  const models = modelsQuery.data?.models ?? [];
  const slowThresholdMs = settingsQuery.data?.slowThresholdMs ?? 2500;

  const errorCategories = Object.entries(summary?.errorCountsByCategory ?? {}).filter(
    ([, count]) => count > 0,
  );

  const handleRefresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['diagnostics'] });
    void queryClient.invalidateQueries({ queryKey: ['models'] });
    void queryClient.invalidateQueries({ queryKey: ['providers'] });
  };

  return (
    <div ref={containerRef} className="h-full overflow-y-auto bg-canvas p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-fg">
            API Diagnostics & Request Inspector
          </h1>
          <p className="text-xs text-fg-secondary">
            Live connection health, endpoint status, latency telemetry, and sanitized HTTP payload inspection.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={handleRefresh}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh Telemetry
        </Button>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="mp-diag-card">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs text-fg-secondary">
              <span>Success Rate</span>
              <CheckCircle2 className="h-3.5 w-3.5 text-success" />
            </div>
            <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
              {summary ? `${Math.round(summary.successRate * 100)}%` : '—'}
            </div>
            <div className="text-[11px] text-fg-muted tabular-nums">
              {summary
                ? `${summary.totals.successfulRequests} ok / ${summary.totals.failedRequests} failed (${summary.totals.totalRequests} total)`
                : 'No requests yet'}
            </div>
          </CardContent>
        </Card>

        <Card className="mp-diag-card">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs text-fg-secondary">
              <span>Average Latency</span>
              <Clock className="h-3.5 w-3.5 text-accent" />
            </div>
            <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
              {formatLatencyMs(summary?.avgLatencyMs)}
            </div>
            <div className="text-[11px] text-fg-muted tabular-nums">
              P95: {formatLatencyMs(summary?.p95LatencyMs)}
            </div>
          </CardContent>
        </Card>

        <Card className="mp-diag-card">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs text-fg-secondary">
              <span>Token Throughput</span>
              <Cpu className="h-3.5 w-3.5 text-cyan-signal" />
            </div>
            <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
              {summary
                ? formatTokenCount(
                    summary.totals.totalInputTokens + summary.totals.totalOutputTokens,
                  )
                : '—'}
            </div>
            <div className="text-[11px] text-fg-muted tabular-nums">
              {summary
                ? `${formatTokenCount(summary.totals.totalInputTokens)} in · ${formatTokenCount(summary.totals.totalOutputTokens)} out`
                : '—'}
            </div>
          </CardContent>
        </Card>

        <Card className="mp-diag-card">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs text-fg-secondary">
              <span>Tracked Errors</span>
              <AlertOctagon className="h-3.5 w-3.5 text-danger" />
            </div>
            <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
              {summary ? formatTokenCount(summary.totals.failedRequests) : '—'}
            </div>
            <div className="text-[11px] text-fg-muted">
              {errorCategories.length > 0
                ? `${errorCategories.length} active error categories`
                : 'No errors recorded'}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Latency Chart */}
      <LatencyChart
        series={summary?.recentLatencySeries ?? []}
        slowThresholdMs={slowThresholdMs}
      />

      {/* Health Breakdown: Providers, Endpoints, Models, Errors */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Connection / Provider Health */}
        <Card className="mp-diag-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Server className="h-3.5 w-3.5 text-accent" />
              Connection Health
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(summary?.providerHealth ?? []).length === 0 ? (
              <p className="text-fg-muted">No provider diagnostics recorded yet.</p>
            ) : (
              summary?.providerHealth.map((ph) => (
                <div
                  key={ph.providerId}
                  className="flex items-center justify-between rounded border border-border bg-elevated/50 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-fg truncate">{ph.providerName}</div>
                    <div className="font-mono text-[11px] text-fg-muted">{ph.protocol}</div>
                  </div>
                  <div className="text-right tabular-nums">
                    <Badge
                      variant={
                        ph.lastStatus === 'ok'
                          ? 'success'
                          : ph.lastStatus === 'degraded'
                            ? 'warning'
                            : ph.lastStatus === 'error'
                              ? 'danger'
                              : 'default'
                      }
                    >
                      {ph.lastStatus}
                    </Badge>
                    <div className="mt-1 font-mono text-[11px] text-fg-muted">
                      {Math.round(ph.successRate * 100)}% · {formatLatencyMs(ph.avgLatencyMs)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Endpoint Health */}
        <Card className="mp-diag-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Globe className="h-3.5 w-3.5 text-cyan-signal" />
              Endpoint Health
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(summary?.endpointHealth ?? []).length === 0 ? (
              <p className="text-fg-muted">No endpoint metrics recorded yet.</p>
            ) : (
              summary?.endpointHealth.map((ep) => (
                <div
                  key={ep.endpoint}
                  className="flex items-center justify-between gap-2 rounded border border-border bg-elevated/50 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] text-fg">{ep.endpoint}</div>
                    <div className="text-[11px] text-fg-muted tabular-nums">
                      {ep.totalRequests} reqs · {Math.round(ep.successRate * 100)}% ok
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono tabular-nums">
                    {ep.lastStatusCode != null && (
                      <Badge variant={ep.lastStatusCode < 400 ? 'success' : 'danger'}>
                        {ep.lastStatusCode}
                      </Badge>
                    )}
                    <div className="mt-1 text-[11px] text-fg-muted">
                      {formatLatencyMs(ep.avgLatencyMs)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Model Health & Error Categories */}
        <Card className="mp-diag-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-success" />
              Model Health & Error History
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {models.length > 0 ? (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {models.slice(0, 8).map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded border border-border bg-elevated/40 px-2.5 py-1.5"
                  >
                    <span className="truncate font-mono text-[11px] text-fg">{m.modelKey}</span>
                    <Badge
                      variant={
                        m.healthStatus === 'available'
                          ? 'success'
                          : m.healthStatus === 'slow'
                            ? 'warning'
                            : m.healthStatus === 'unknown'
                              ? 'default'
                              : 'danger'
                      }
                    >
                      {m.healthStatus}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-fg-muted">No models registered yet.</p>
            )}

            <div className="border-t border-border pt-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-secondary">
                Errors by Category
              </div>
              {errorCategories.length === 0 ? (
                <p className="text-fg-muted">Zero error categories observed.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {errorCategories.map(([cat, count]) => (
                    <Badge key={cat} variant="danger" className="font-mono">
                      {cat}: {count}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Request Inspector */}
      <RequestInspector
        logs={logs}
        providers={providers}
        selectedLogId={selectedLogId}
        onSelectLog={setSelectedLogId}
        onClearLogs={() => clearLogsMutation.mutate()}
        isLoading={logsQuery.isLoading}
      />
    </div>
  );
}
