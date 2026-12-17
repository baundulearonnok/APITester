import type {
  ModelWithHealth,
  NormalizedError,
  Provider,
  TimingMetrics,
  UsageMetrics,
} from '@apitester/shared';
import {
  AlertTriangle,
  Check,
  Copy,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from 'lucide-react';
import * as React from 'react';
import {
  Badge,
  Button,
  Input,
  MarkdownRenderer,
  Select,
  Textarea,
} from '@/components/ui';
import {
  ApiStudioError,
  type StudioNotification,
  cancelCompareTarget,
  streamChat,
  streamCompare,
} from '@/lib/api-studio';
import { cn, formatLatencyMs, formatTokenCount } from '@/lib/utils';

export interface CompareTargetConfig {
  targetId: string;
  providerId: string;
  modelKey: string;
}

export interface CompareColumnState extends CompareTargetConfig {
  status: 'idle' | 'streaming' | 'completed' | 'error' | 'aborted';
  content: string;
  reasoningContent: string;
  usage?: UsageMetrics;
  timing?: TimingMetrics;
  error?: NormalizedError;
}

export interface MultiModelComparePanelProps {
  providers: Provider[];
  models: ModelWithHealth[];
  initialTargets?: Array<{ providerId: string; modelKey: string }>;
  onNotify?: (n: StudioNotification) => void;
}

function createInitialTargets(
  providers: Provider[],
  models: ModelWithHealth[],
  initialTargets?: Array<{ providerId: string; modelKey: string }>,
): CompareColumnState[] {
  if (initialTargets && initialTargets.length >= 2) {
    return initialTargets.slice(0, 4).map((t, i) => ({
      targetId: `target-${i + 1}`,
      providerId: t.providerId,
      modelKey: t.modelKey,
      status: 'idle',
      content: '',
      reasoningContent: '',
    }));
  }

  const seeded: CompareColumnState[] = [];
  for (const m of models.filter((x) => x.enabled).slice(0, 2)) {
    seeded.push({
      targetId: `target-${seeded.length + 1}`,
      providerId: m.providerId,
      modelKey: m.modelKey,
      status: 'idle',
      content: '',
      reasoningContent: '',
    });
  }

  while (seeded.length < 2) {
    const fallbackProv = providers[0]?.id ?? '';
    seeded.push({
      targetId: `target-${seeded.length + 1}`,
      providerId: fallbackProv,
      modelKey: '',
      status: 'idle',
      content: '',
      reasoningContent: '',
    });
  }

  return seeded;
}

export function MultiModelComparePanel({
  providers,
  models,
  initialTargets,
  onNotify,
}: MultiModelComparePanelProps) {
  const [columns, setColumns] = React.useState<CompareColumnState[]>(() =>
    createInitialTargets(providers, models, initialTargets),
  );
  const [prompt, setPrompt] = React.useState('');
  const [systemPrompt, setSystemPrompt] = React.useState('');
  const [temperature, setTemperature] = React.useState(0.7);
  const [maxTokens, setMaxTokens] = React.useState(1024);
  const [isRunning, setIsRunning] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);

  const compareIdRef = React.useRef<string | null>(null);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  const addTarget = () => {
    if (columns.length >= 4) return;
    const nextModel = models.find(
      (m) =>
        m.enabled &&
        !columns.some((c) => c.providerId === m.providerId && c.modelKey === m.modelKey),
    );
    setColumns((prev) => [
      ...prev,
      {
        targetId: `target-${Date.now()}`,
        providerId: nextModel?.providerId ?? providers[0]?.id ?? '',
        modelKey: nextModel?.modelKey ?? '',
        status: 'idle',
        content: '',
        reasoningContent: '',
      },
    ]);
  };

  const removeTarget = (targetId: string) => {
    if (columns.length <= 2) return;
    setColumns((prev) => prev.filter((c) => c.targetId !== targetId));
  };

  const updateTarget = (
    targetId: string,
    patch: Partial<Pick<CompareColumnState, 'providerId' | 'modelKey'>>,
  ) => {
    setColumns((prev) =>
      prev.map((c) => (c.targetId === targetId ? { ...c, ...patch } : c)),
    );
  };

  const runCompare = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || isRunning) return;

    const validTargets = columns.filter((c) => c.providerId && c.modelKey);
    if (validTargets.length < 2) {
      onNotify?.({
        type: 'warning',
        title: 'Select at least 2 models',
        message: 'Multi-Model Compare requires 2 to 4 configured models.',
      });
      return;
    }

    const compareId = `cmp-${Date.now()}`;
    compareIdRef.current = compareId;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsRunning(true);
    setColumns((prev) =>
      prev.map((c) => ({
        ...c,
        status: 'streaming',
        content: '',
        reasoningContent: '',
        usage: undefined,
        timing: undefined,
        error: undefined,
      })),
    );

    try {
      await streamCompare(
        {
          compareId,
          prompt: trimmed,
          systemPrompt: systemPrompt.trim() || undefined,
          targets: columns.map((c) => ({
            targetId: c.targetId,
            providerId: c.providerId,
            modelKey: c.modelKey,
          })),
          parameters: {
            temperature,
            maxTokens,
            stream: true,
          },
        },
        {
          signal: controller.signal,
          onRunId: (runId) => {
            compareIdRef.current = runId;
          },
          onEvent: (ev) => {
            if (ev.type === 'target_delta') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId
                    ? { ...c, content: c.content + ev.text }
                    : c,
                ),
              );
            } else if (ev.type === 'target_reasoning_delta') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId
                    ? { ...c, reasoningContent: c.reasoningContent + ev.text }
                    : c,
                ),
              );
            } else if (ev.type === 'target_usage') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId ? { ...c, usage: ev.usage } : c,
                ),
              );
            } else if (ev.type === 'target_done') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId
                    ? {
                        ...c,
                        status: 'completed',
                        content: ev.content || c.content,
                        reasoningContent: ev.reasoningContent ?? c.reasoningContent,
                        usage: ev.usage ?? c.usage,
                        timing: ev.timing,
                      }
                    : c,
                ),
              );
            } else if (ev.type === 'target_error') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId
                    ? {
                        ...c,
                        status: 'error',
                        error: ev.error,
                        timing: ev.timing ?? c.timing,
                      }
                    : c,
                ),
              );
            } else if (ev.type === 'target_aborted') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === ev.targetId
                    ? {
                        ...c,
                        status: 'aborted',
                        timing: ev.timing ?? c.timing,
                      }
                    : c,
                ),
              );
            } else if (ev.type === 'compare_done') {
              setIsRunning(false);
            }
          },
        },
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        onNotify?.({
          type: 'error',
          title: 'Comparison stream error',
          message: msg,
        });
      }
    } finally {
      setIsRunning(false);
      abortControllerRef.current = null;
    }
  };

  const handleCancelColumn = async (targetId: string, targetIndex: number) => {
    setColumns((prev) =>
      prev.map((c) => (c.targetId === targetId ? { ...c, status: 'aborted' } : c)),
    );
    await cancelCompareTarget({
      runId: compareIdRef.current ?? undefined,
      compareId: compareIdRef.current ?? undefined,
      targetIndex,
      targetId,
    }).catch(() => {});
  };

  const handleRetryColumn = async (col: CompareColumnState) => {
    const trimmed = prompt.trim();
    if (!trimmed || !col.providerId || !col.modelKey) return;

    setColumns((prev) =>
      prev.map((c) =>
        c.targetId === col.targetId
          ? { ...c, status: 'streaming', content: '', reasoningContent: '', error: undefined }
          : c,
      ),
    );

    try {
      await streamChat(
        {
          providerId: col.providerId,
          modelKey: col.modelKey,
          messages: [{ role: 'user', content: trimmed }],
          systemPrompt: systemPrompt.trim() || undefined,
          parameters: { temperature, maxTokens, stream: true },
          saveToHistory: false,
        },
        {
          onEvent: (ev) => {
            if (ev.type === 'delta') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === col.targetId
                    ? { ...c, content: c.content + ev.text }
                    : c,
                ),
              );
            } else if (ev.type === 'done') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === col.targetId
                    ? {
                        ...c,
                        status: 'completed',
                        content: ev.response?.content ?? c.content,
                        usage: ev.usage ?? ev.response?.usage,
                        timing: ev.timing,
                      }
                    : c,
                ),
              );
            } else if (ev.type === 'error') {
              setColumns((prev) =>
                prev.map((c) =>
                  c.targetId === col.targetId
                    ? { ...c, status: 'error', error: ev.error, timing: ev.timing }
                    : c,
                ),
              );
            }
          },
        },
      );
    } catch (err) {
      const normalized: NormalizedError =
        err instanceof ApiStudioError && err.normalizedError
          ? err.normalizedError
          : {
              code: 'RETRY_FAILED',
              category: 'network',
              message: err instanceof Error ? err.message : String(err),
              retryable: true,
            };
      setColumns((prev) =>
        prev.map((c) =>
          c.targetId === col.targetId ? { ...c, status: 'error', error: normalized } : c,
        ),
      );
    }
  };

  const handleCopyColumn = async (col: CompareColumnState) => {
    await navigator.clipboard?.writeText(col.content).catch(() => {});
    setCopiedId(col.targetId);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const hasResults = columns.some((c) => c.status !== 'idle');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-canvas p-4 gap-4">
      {/* Shared Prompt Bar */}
      <div className="rounded-lg border border-border bg-surface p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-fg">
              Multi-Model Side-by-Side Comparison ({columns.length}/4 models)
            </h2>
            <p className="text-xs text-fg-secondary">
              Streams the identical prompt concurrently across 2–4 models and records real measured latency & token usage.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs text-fg-secondary">
              <span>Temp</span>
              <Input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                aria-label="Compare temperature"
                className="h-7 w-16 font-mono text-xs tabular-nums"
              />
            </div>
            <div className="flex items-center gap-1.5 text-xs text-fg-secondary">
              <span>Max Tokens</span>
              <Input
                type="number"
                min={1}
                max={128000}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                aria-label="Compare max tokens"
                className="h-7 w-20 font-mono text-xs tabular-nums"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={addTarget}
              disabled={columns.length >= 4 || isRunning}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Model
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          <Input
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Optional shared system prompt..."
            aria-label="Shared system prompt"
            className="text-xs md:col-span-1"
          />
          <div className="flex gap-2 md:col-span-2">
            <Textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void runCompare();
                }
              }}
              placeholder="Enter prompt to run across all selected models (Enter to send · Shift+Enter for new line)..."
              aria-label="Comparison prompt"
              className="min-h-[56px] flex-1 resize-none text-sm"
            />
            {isRunning ? (
              <Button
                variant="destructive"
                onClick={() => abortControllerRef.current?.abort()}
                className="self-end"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop All
              </Button>
            ) : (
              <Button
                onClick={() => void runCompare()}
                disabled={!prompt.trim()}
                className="self-end"
              >
                <Send className="h-3.5 w-3.5" />
                Compare
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Side-by-Side Columns */}
      <div
        className={cn(
          'grid gap-3',
          columns.length === 2
            ? 'grid-cols-1 lg:grid-cols-2'
            : columns.length === 3
              ? 'grid-cols-1 lg:grid-cols-3'
              : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-4',
        )}
      >
        {columns.map((col, idx) => {
          const provider = providers.find((p) => p.id === col.providerId);
          const provModels = models.filter(
            (m) => !col.providerId || m.providerId === col.providerId,
          );

          return (
            <section
              key={col.targetId}
              aria-label={`Compare column ${idx + 1}`}
              className="flex min-h-[340px] flex-col rounded-lg border border-border bg-surface"
            >
              {/* Column Header / Selectors */}
              <div className="border-b border-border p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                      Target {idx + 1}
                    </span>
                    <Badge
                      variant={
                        col.status === 'completed'
                          ? 'success'
                          : col.status === 'error'
                            ? 'danger'
                            : col.status === 'streaming'
                              ? 'accent'
                              : col.status === 'aborted'
                                ? 'warning'
                                : 'default'
                      }
                    >
                      {col.status}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1">
                    {col.status === 'streaming' && (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => void handleCancelColumn(col.targetId, idx)}
                        aria-label={`Cancel ${col.modelKey || `target ${idx + 1}`}`}
                        className="h-6 px-2 text-[11px]"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                        Cancel
                      </Button>
                    )}
                    {(col.status === 'error' || col.status === 'aborted') && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleRetryColumn(col)}
                        aria-label={`Retry ${col.modelKey || `target ${idx + 1}`}`}
                        className="h-6 px-2 text-[11px]"
                      >
                        <RefreshCw className="h-2.5 w-2.5" />
                        Retry
                      </Button>
                    )}
                    {col.content && (
                      <button
                        type="button"
                        onClick={() => void handleCopyColumn(col)}
                        aria-label={`Copy ${col.modelKey} response`}
                        className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg"
                      >
                        {copiedId === col.targetId ? (
                          <Check className="h-3.5 w-3.5 text-success" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    {columns.length > 2 && (
                      <button
                        type="button"
                        onClick={() => removeTarget(col.targetId)}
                        aria-label={`Remove target ${idx + 1}`}
                        className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <Select
                    aria-label={`Target ${idx + 1} provider`}
                    value={col.providerId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const first = models.find((m) => m.providerId === pid && m.enabled);
                      updateTarget(col.targetId, {
                        providerId: pid,
                        modelKey: first?.modelKey ?? '',
                      });
                    }}
                    className="h-8 text-xs"
                  >
                    <option value="">Provider...</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>

                  <Select
                    aria-label={`Target ${idx + 1} model`}
                    value={col.modelKey}
                    onChange={(e) => updateTarget(col.targetId, { modelKey: e.target.value })}
                    className="h-8 text-xs font-mono"
                  >
                    <option value="">Model...</option>
                    {provModels.map((m) => (
                      <option key={m.id} value={m.modelKey}>
                        {m.modelKey}
                      </option>
                    ))}
                  </Select>
                </div>

                {/* Metrics Strip */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-fg-muted tabular-nums">
                  <span>Provider: {provider?.name ?? '—'}</span>
                  <span>TTFT: {formatLatencyMs(col.timing?.ttftMs)}</span>
                  <span>Total: {formatLatencyMs(col.timing?.totalLatencyMs)}</span>
                  <span>
                    Tokens:{' '}
                    {col.usage?.totalTokens != null
                      ? formatTokenCount(col.usage.totalTokens)
                      : '—'}
                  </span>
                </div>
              </div>

              {/* Column Body */}
              <div className="flex-1 overflow-y-auto p-3.5">
                {col.status === 'error' && col.error && (
                  <div className="mb-3 rounded-md border border-danger/40 bg-danger-soft/50 p-3 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold text-danger">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>
                        {col.error.category} ({col.error.code})
                      </span>
                    </div>
                    <p className="font-mono text-fg">{col.error.message}</p>
                    {col.error.remediationHint && (
                      <p className="text-fg-secondary">{col.error.remediationHint}</p>
                    )}
                  </div>
                )}

                {col.content ? (
                  <MarkdownRenderer content={col.content} />
                ) : col.status === 'streaming' ? (
                  <p className="text-xs text-fg-muted">Streaming response...</p>
                ) : col.status === 'aborted' ? (
                  <p className="text-xs text-warning">Request cancelled.</p>
                ) : col.status === 'idle' ? (
                  <p className="text-xs text-fg-muted">Ready to compare.</p>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      {/* Honest Measured-Metrics Comparison Summary Table */}
      {hasResults && (
        <div className="rounded-lg border border-border bg-surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-secondary">
              Measured Metrics Comparison
            </h3>
            <span className="text-[11px] text-fg-muted">
              Measured execution telemetry only — no automated quality ranking
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-border bg-elevated text-[11px] uppercase tracking-wider text-fg-muted">
                <tr>
                  <th className="px-4 py-2">Provider</th>
                  <th className="px-4 py-2">Model</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">TTFT</th>
                  <th className="px-4 py-2 text-right">Total Latency</th>
                  <th className="px-4 py-2 text-right">Tokens/s</th>
                  <th className="px-4 py-2 text-right">Input</th>
                  <th className="px-4 py-2 text-right">Output</th>
                  <th className="px-4 py-2 text-right">Total Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {columns.map((col) => {
                  const provider = providers.find((p) => p.id === col.providerId);
                  return (
                    <tr key={col.targetId} className="hover:bg-elevated/40">
                      <td className="px-4 py-2 font-medium text-fg">
                        {provider?.name ?? col.providerId ?? '—'}
                      </td>
                      <td className="px-4 py-2 font-mono text-fg">{col.modelKey || '—'}</td>
                      <td className="px-4 py-2">
                        <Badge
                          variant={
                            col.status === 'completed'
                              ? 'success'
                              : col.status === 'error'
                                ? 'danger'
                                : col.status === 'aborted'
                                  ? 'warning'
                                  : 'default'
                          }
                        >
                          {col.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {formatLatencyMs(col.timing?.ttftMs)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {formatLatencyMs(col.timing?.totalLatencyMs)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {col.timing?.tokensPerSec != null
                          ? col.timing.tokensPerSec.toFixed(1)
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {formatTokenCount(col.usage?.inputTokens)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {formatTokenCount(col.usage?.outputTokens)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono">
                        {formatTokenCount(col.usage?.totalTokens)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
