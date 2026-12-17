import { ErrorCategorySchema, type DiagnosticsSummary, type ErrorCategory } from '@apitester/shared';
import type {
  AppSettingsRepository,
  ProviderRepository,
  RequestLogRepository,
} from '../db/repositories/interfaces.js';

export interface DiagnosticsDependencies {
  requestLogs: RequestLogRepository;
  providers: ProviderRepository;
  appSettings?: AppSettingsRepository;
}

export interface ComputeDiagnosticsOptions {
  providerId?: string;
  seriesLimit?: number;
  logLimit?: number;
}

function computeAverage(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / values.length) * 100) / 100;
}

function computeP95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

function extractEndpointLabel(method: string, targetUrl: string): string {
  try {
    const parsed = new URL(targetUrl);
    return `${method.toUpperCase()} ${parsed.pathname || '/'}`;
  } catch {
    return `${method.toUpperCase()} ${targetUrl.split('?')[0] ?? targetUrl}`;
  }
}

/**
 * Computes real operational diagnostics (`DiagnosticsSummary`) from stored
 * `RequestLogRepository` records and `ProviderRepository` entries.
 */
export function computeDiagnosticsSummary(
  deps: DiagnosticsDependencies,
  options: ComputeDiagnosticsOptions = {},
): DiagnosticsSummary {
  const logLimit = options.logLimit ?? 10_000;
  const seriesLimit = options.seriesLimit ?? 50;
  const slowThresholdMs = deps.appSettings?.get().slowThresholdMs ?? 2500;

  const logs = deps.requestLogs.list({
    providerId: options.providerId,
    limit: logLimit,
    offset: 0,
  });

  const allProviders = deps.providers.list();
  const providers = options.providerId
    ? allProviders.filter((p) => p.id === options.providerId)
    : allProviders;

  const errorCountsByCategory = Object.fromEntries(
    ErrorCategorySchema.options.map((cat) => [cat, 0]),
  ) as Record<ErrorCategory, number>;

  let successfulRequests = 0;
  let failedRequests = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const latencies: number[] = [];

  for (const log of logs) {
    if (log.success) {
      successfulRequests += 1;
    } else {
      failedRequests += 1;
      const category = log.errorCategory ?? 'unknown';
      errorCountsByCategory[category] = (errorCountsByCategory[category] ?? 0) + 1;
    }
    if (typeof log.inputTokens === 'number' && Number.isFinite(log.inputTokens)) {
      totalInputTokens += Math.max(0, log.inputTokens);
    }
    if (typeof log.outputTokens === 'number' && Number.isFinite(log.outputTokens)) {
      totalOutputTokens += Math.max(0, log.outputTokens);
    }
    if (
      typeof log.totalLatencyMs === 'number' &&
      Number.isFinite(log.totalLatencyMs) &&
      log.totalLatencyMs >= 0
    ) {
      latencies.push(log.totalLatencyMs);
    }
  }

  const totalRequests = logs.length;
  const successRate =
    totalRequests > 0 ? Math.round((successfulRequests / totalRequests) * 10_000) / 10_000 : 0;

  // `logs` is ordered newest-first (`created_at DESC`); reverse slice for chronological series.
  const recentLatencySeries = logs
    .slice(0, seriesLimit)
    .reverse()
    .map((log) => ({
      timestamp: log.createdAt,
      latencyMs: log.totalLatencyMs ?? null,
      ttftMs: log.ttftMs ?? null,
      success: log.success,
      providerId: log.providerId ?? null,
      modelKey: log.modelKey ?? null,
    }));

  const logsByProvider = new Map<string, typeof logs>();
  const logsByEndpoint = new Map<string, typeof logs>();

  for (const log of logs) {
    if (log.providerId) {
      const list = logsByProvider.get(log.providerId);
      if (list) list.push(log);
      else logsByProvider.set(log.providerId, [log]);
    }
    const endpoint = extractEndpointLabel(log.method, log.targetUrl);
    const epList = logsByEndpoint.get(endpoint);
    if (epList) epList.push(log);
    else logsByEndpoint.set(endpoint, [log]);
  }

  const providerHealth: DiagnosticsSummary['providerHealth'] = providers.map((provider) => {
    const pLogs = logsByProvider.get(provider.id) ?? [];
    const pTotal = pLogs.length;
    const pSuccess = pLogs.filter((l) => l.success).length;
    const pRate = pTotal > 0 ? Math.round((pSuccess / pTotal) * 10_000) / 10_000 : 0;
    const pLatencies = pLogs
      .map((l) => l.totalLatencyMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    const pAvg = computeAverage(pLatencies);
    const latest = pLogs[0];

    let lastStatus: 'ok' | 'degraded' | 'error' | 'unknown' = 'unknown';
    if (latest) {
      if (!latest.success) {
        lastStatus = 'error';
      } else if (
        pRate < 1 ||
        (typeof latest.totalLatencyMs === 'number' && latest.totalLatencyMs > slowThresholdMs)
      ) {
        lastStatus = 'degraded';
      } else {
        lastStatus = 'ok';
      }
    }

    return {
      providerId: provider.id,
      providerName: provider.name,
      protocol: provider.protocol,
      enabled: provider.enabled,
      totalRequests: pTotal,
      successRate: pRate,
      avgLatencyMs: pAvg,
      lastStatus,
      lastCheckedAt: latest?.createdAt ?? null,
    };
  });

  const endpointHealth: DiagnosticsSummary['endpointHealth'] = Array.from(
    logsByEndpoint.entries(),
  ).map(([endpoint, epLogs]) => {
    const epTotal = epLogs.length;
    const epSuccess = epLogs.filter((l) => l.success).length;
    const epRate = epTotal > 0 ? Math.round((epSuccess / epTotal) * 10_000) / 10_000 : 0;
    const epLatencies = epLogs
      .map((l) => l.totalLatencyMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    const latest = epLogs[0];

    return {
      endpoint,
      totalRequests: epTotal,
      successRate: epRate,
      avgLatencyMs: computeAverage(epLatencies),
      lastStatusCode: latest?.responseStatus ?? null,
    };
  });

  return {
    totals: {
      totalRequests,
      successfulRequests,
      failedRequests,
      totalInputTokens,
      totalOutputTokens,
    },
    successRate,
    avgLatencyMs: computeAverage(latencies),
    p95LatencyMs: computeP95(latencies),
    errorCountsByCategory,
    recentLatencySeries,
    providerHealth,
    endpointHealth,
  };
}
