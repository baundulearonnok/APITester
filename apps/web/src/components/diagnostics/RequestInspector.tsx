import type { Provider, RequestLogRecord, RequestType } from '@apitester/shared';
import { Check, Copy, Eye, EyeOff, Search, ShieldAlert, Trash2 } from 'lucide-react';
import * as React from 'react';
import { Badge, Button, Input, Select, Switch } from '@/components/ui';
import { cn, formatLatencyMs, formatTokenCount } from '@/lib/utils';

export interface RequestInspectorProps {
  logs: RequestLogRecord[];
  providers: Provider[];
  selectedLogId: string | null;
  onSelectLog: (id: string) => void;
  onClearLogs: () => void;
  isLoading?: boolean;
}

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);

export function sanitizeSecretString(value: string): string {
  return value
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1************')
    .replace(/\b(sk-[A-Za-z0-9_-]{6,})\b/g, '************')
    .replace(/("(?:apiKey|api_key|secret|token|authorization)"\s*:\s*")[^"]+(")/gi, '$1************$2');
}

export function sanitizeHeadersMap(headers: Record<string, string> | undefined): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_NAMES.has(k.toLowerCase())) {
      result[k] = '************';
    } else {
      result[k] = sanitizeSecretString(String(v));
    }
  }
  return result;
}

function formatBody(raw: string | null | undefined, rawMode: boolean): string {
  if (!raw) return '(empty)';
  const safe = sanitizeSecretString(raw);
  if (rawMode) return safe;
  try {
    return JSON.stringify(JSON.parse(safe), null, 2);
  } catch {
    return safe;
  }
}

export function RequestInspector({
  logs,
  providers,
  selectedLogId,
  onSelectLog,
  onClearLogs,
  isLoading,
}: RequestInspectorProps) {
  const [searchQuery, setSearchQuery] = React.useState('');
  const [typeFilter, setTypeFilter] = React.useState<RequestType | 'all'>('all');
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'success' | 'error'>('all');
  const [viewRawResponse, setViewRawResponse] = React.useState(false);
  const [copiedSanitized, setCopiedSanitized] = React.useState(false);

  const filteredLogs = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((log) => {
      if (typeFilter !== 'all' && log.requestType !== typeFilter) return false;
      if (statusFilter === 'success' && !log.success) return false;
      if (statusFilter === 'error' && log.success) return false;
      if (q) {
        const hay = [
          log.targetUrl,
          log.modelKey ?? '',
          log.errorMessage ?? '',
          log.errorCategory ?? '',
          log.method,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, searchQuery, statusFilter, typeFilter]);

  const activeLog = React.useMemo(
    () => filteredLogs.find((l) => l.id === selectedLogId) ?? filteredLogs[0] ?? null,
    [filteredLogs, selectedLogId],
  );

  const sanitizedReqHeaders = React.useMemo(
    () => sanitizeHeadersMap(activeLog?.requestHeadersRedacted),
    [activeLog],
  );

  const sanitizedResHeaders = React.useMemo(
    () => sanitizeHeadersMap(activeLog?.responseHeadersRedacted),
    [activeLog],
  );

  const handleCopySanitizedRequest = async () => {
    if (!activeLog) return;
    const sanitizedPayload = {
      method: activeLog.method,
      endpoint: sanitizeSecretString(activeLog.targetUrl),
      headers: sanitizedReqHeaders,
      body: activeLog.requestBodyRedacted
        ? (() => {
            const safe = sanitizeSecretString(activeLog.requestBodyRedacted);
            try {
              return JSON.parse(safe);
            } catch {
              return safe;
            }
          })()
        : null,
    };
    await navigator.clipboard
      ?.writeText(JSON.stringify(sanitizedPayload, null, 2))
      .catch(() => {});
    setCopiedSanitized(true);
    setTimeout(() => setCopiedSanitized(false), 1500);
  };

  return (
    <div className="rounded-lg border border-border bg-surface overflow-hidden">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-fg">Request Inspector</h2>
          <p className="text-xs text-fg-secondary">
            Redacted HTTP request & response telemetry. API keys and authorization secrets are masked.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onClearLogs}
            disabled={logs.length === 0}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Logs
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-elevated/50 px-4 py-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by endpoint, model, or error..."
            aria-label="Filter request logs"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Select
          aria-label="Filter by request type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as RequestType | 'all')}
          className="h-8 w-40 text-xs"
        >
          <option value="all">All types</option>
          <option value="chat">chat</option>
          <option value="stream">stream</option>
          <option value="discover_models">discover_models</option>
          <option value="test_model">test_model</option>
          <option value="health_check">health_check</option>
        </Select>
        <Select
          aria-label="Filter by outcome"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'success' | 'error')}
          className="h-8 w-32 text-xs"
        >
          <option value="all">All status</option>
          <option value="success">Success only</option>
          <option value="error">Errors only</option>
        </Select>
      </div>

      {/* Split Pane */}
      <div className="grid min-h-[420px] grid-cols-1 lg:grid-cols-12">
        {/* Left List */}
        <div className="border-b lg:border-b-0 lg:border-r border-border lg:col-span-5 max-h-[540px] overflow-y-auto divide-y divide-border">
          {isLoading ? (
            <div className="p-4 text-xs text-fg-muted">Loading request logs...</div>
          ) : filteredLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-fg-muted">
              No request logs match the current filter.
            </div>
          ) : (
            filteredLogs.map((log) => {
              const selected = activeLog?.id === log.id;
              const providerName =
                providers.find((p) => p.id === log.providerId)?.name ?? log.providerId ?? '—';

              return (
                <button
                  key={log.id}
                  type="button"
                  onClick={() => onSelectLog(log.id)}
                  className={cn(
                    'flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition-colors cursor-pointer',
                    selected ? 'bg-accent-soft/30' : 'hover:bg-elevated/60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Badge variant="mono">{log.method}</Badge>
                      <Badge variant={log.success ? 'success' : 'danger'}>
                        {log.responseStatus ?? (log.success ? 'OK' : 'ERR')}
                      </Badge>
                      <span className="truncate font-mono text-xs text-fg">
                        {log.modelKey || log.requestType}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-fg-muted tabular-nums">
                      {formatLatencyMs(log.totalLatencyMs)}
                    </span>
                  </div>

                  <div className="truncate font-mono text-[11px] text-fg-secondary">
                    {sanitizeSecretString(log.targetUrl)}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-fg-muted">
                    <span>{providerName}</span>
                    <span className="tabular-nums">
                      {new Date(log.createdAt).toLocaleTimeString()}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Detail Inspector */}
        <div className="lg:col-span-7 max-h-[540px] overflow-y-auto p-4 space-y-4">
          {!activeLog ? (
            <div className="flex h-full items-center justify-center text-xs text-fg-muted">
              Select a logged request to inspect headers, payload, and timing.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="mono">{activeLog.method}</Badge>
                    <Badge variant={activeLog.success ? 'success' : 'danger'}>
                      HTTP {activeLog.responseStatus ?? '—'}
                    </Badge>
                    <Badge variant="default">{activeLog.requestType}</Badge>
                    {activeLog.errorCategory && (
                      <Badge variant="danger">{activeLog.errorCategory}</Badge>
                    )}
                  </div>
                  <div className="break-all font-mono text-xs text-fg">
                    {sanitizeSecretString(activeLog.targetUrl)}
                  </div>
                  <div className="flex flex-wrap gap-3 text-[11px] font-mono text-fg-muted tabular-nums">
                    <span>Total: {formatLatencyMs(activeLog.totalLatencyMs)}</span>
                    <span>TTFT: {formatLatencyMs(activeLog.ttftMs)}</span>
                    <span>
                      Tokens: {formatTokenCount(activeLog.inputTokens)} in /{' '}
                      {formatTokenCount(activeLog.outputTokens)} out
                    </span>
                  </div>
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCopySanitizedRequest()}
                >
                  {copiedSanitized ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy sanitized request
                </Button>
              </div>

              {activeLog.errorMessage && (
                <div className="rounded-md border border-danger/40 bg-danger-soft/40 p-2.5 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-danger">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Provider / Transport Error
                  </div>
                  <p className="mt-1 font-mono text-fg">
                    {sanitizeSecretString(activeLog.errorMessage)}
                  </p>
                </div>
              )}

              {/* Masked Request Headers */}
              <div className="space-y-1.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fg-secondary">
                  Request Headers (Masked)
                </h3>
                <pre className="overflow-x-auto rounded-md border border-border bg-code-bg p-2.5 font-mono text-[11px] text-fg-secondary">
                  {Object.keys(sanitizedReqHeaders).length > 0
                    ? JSON.stringify(sanitizedReqHeaders, null, 2)
                    : '(none recorded)'}
                </pre>
              </div>

              {/* Request Body */}
              <div className="space-y-1.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fg-secondary">
                  Request Body (Redacted)
                </h3>
                <pre className="max-h-48 overflow-auto rounded-md border border-border bg-code-bg p-2.5 font-mono text-[11px] text-fg">
                  {formatBody(activeLog.requestBodyRedacted, false)}
                </pre>
              </div>

              {/* Response Headers */}
              <div className="space-y-1.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fg-secondary">
                  Response Headers (Masked)
                </h3>
                <pre className="overflow-x-auto rounded-md border border-border bg-code-bg p-2.5 font-mono text-[11px] text-fg-secondary">
                  {Object.keys(sanitizedResHeaders).length > 0
                    ? JSON.stringify(sanitizedResHeaders, null, 2)
                    : '(none recorded)'}
                </pre>
              </div>

              {/* Response Body with Raw Toggle */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fg-secondary">
                    Response Body
                  </h3>
                  <div className="flex items-center gap-2 text-xs text-fg-secondary">
                    {viewRawResponse ? (
                      <Eye className="h-3.5 w-3.5 text-accent" />
                    ) : (
                      <EyeOff className="h-3.5 w-3.5" />
                    )}
                    <span>View raw response</span>
                    <Switch
                      aria-label="View raw response"
                      checked={viewRawResponse}
                      onCheckedChange={setViewRawResponse}
                    />
                  </div>
                </div>
                <pre className="max-h-64 overflow-auto rounded-md border border-border bg-code-bg p-2.5 font-mono text-[11px] text-fg">
                  {formatBody(activeLog.responseBodyRedacted, viewRawResponse)}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
