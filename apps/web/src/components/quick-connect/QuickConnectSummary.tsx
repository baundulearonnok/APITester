import type {
  EndpointSupportStatus,
  ModelTestResult,
  ModelWithHealth,
  ProtocolDetectionResult,
} from '@apitester/shared';
import { CheckCircle2, Globe, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui';
import { formatLatencyMs } from '@/lib/utils';
import {
  getConfidenceBadgeVariant,
  getEndpointStatusVariant,
  PROTOCOL_LABELS,
} from '@/lib/workbench-utils';

export interface QuickConnectSummaryProps {
  providerName: string;
  baseUrl: string;
  detection: ProtocolDetectionResult;
  models: ModelWithHealth[];
  testResults: ModelTestResult[];
}

const ENDPOINT_ENTRIES: Array<{
  key: keyof ProtocolDetectionResult['endpoints'];
  label: string;
}> = [
  { key: 'models', label: 'GET /models' },
  { key: 'chatCompletions', label: 'POST /chat/completions' },
  { key: 'responses', label: 'POST /responses' },
  { key: 'anthropicMessages', label: 'POST /messages' },
];

function formatEndpointStatus(status: EndpointSupportStatus): string {
  switch (status) {
    case 'supported':
      return 'Supported';
    case 'unsupported':
      return 'Unsupported';
    default:
      return 'Unknown';
  }
}

export function QuickConnectSummary({
  providerName,
  baseUrl,
  detection,
  models,
  testResults,
}: QuickConnectSummaryProps) {
  const availableCount = models.filter((m) => m.healthStatus === 'available').length;
  const slowCount = models.filter((m) => m.healthStatus === 'slow').length;
  const unavailableCount = models.filter(
    (m) =>
      m.healthStatus === 'unavailable' ||
      m.healthStatus === 'auth_error' ||
      m.healthStatus === 'rate_limited' ||
      m.healthStatus === 'timeout',
  ).length;

  const measuredLatencies = testResults
    .map((r) => r.totalLatencyMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  const avgLatencyMs =
    measuredLatencies.length > 0
      ? measuredLatencies.reduce((sum, v) => sum + v, 0) / measuredLatencies.length
      : detection.responseTimeMs;

  return (
    <div className="rounded-xl border border-border bg-elevated/70 p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-4 w-4 text-accent shrink-0" />
            <h4 className="text-sm font-semibold text-fg truncate">
              {providerName || 'Unnamed Connection'}
            </h4>
            <Badge variant="accent">{PROTOCOL_LABELS[detection.detectedProtocol]}</Badge>
            <Badge variant={getConfidenceBadgeVariant(detection.confidence)}>
              Confidence: {detection.confidence}
            </Badge>
          </div>
          <div className="font-mono text-xs text-fg-secondary break-all">
            {detection.normalizedBaseUrl || baseUrl}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {detection.authValid === true ? (
            <Badge variant="success">
              <CheckCircle2 className="h-3 w-3" />
              Auth Verified
            </Badge>
          ) : detection.authValid === false ? (
            <Badge variant="danger">Auth Failed</Badge>
          ) : (
            <Badge variant="default">
              <ShieldCheck className="h-3 w-3" />
              Auth Unverified
            </Badge>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {ENDPOINT_ENTRIES.map((ep) => {
          const status = detection.endpoints[ep.key];
          return (
            <Badge key={ep.key} variant={getEndpointStatusVariant(status)} className="font-mono">
              {ep.label}: {formatEndpointStatus(status)}
            </Badge>
          );
        })}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
        <div className="rounded-lg border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">
            Total Models
          </div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-fg">{models.length}</div>
        </div>
        <div className="rounded-lg border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">
            Available
          </div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-success">
            {availableCount}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">Slow</div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-warning">
            {slowCount}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">
            Unavailable
          </div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-danger">
            {unavailableCount}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-surface px-3 py-2">
          <div className="text-[10px] font-medium uppercase tracking-wider text-fg-muted">
            Avg Latency
          </div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-fg">
            {formatLatencyMs(avgLatencyMs)}
          </div>
        </div>
      </div>

      {detection.evidence.length > 0 ? (
        <details className="text-xs text-fg-secondary">
          <summary className="cursor-pointer select-none text-fg-muted hover:text-fg">
            Detection evidence ({detection.evidence.length} checks)
          </summary>
          <ul className="mt-2 space-y-1 rounded-lg border border-border bg-surface p-2.5 font-mono text-[11px]">
            {detection.evidence.map((line, i) => (
              <li key={i} className="text-fg-secondary">
                • {line}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
