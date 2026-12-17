import type { ModelWithHealth } from '@apitester/shared';
import { Check, Info, MessageSquare, RefreshCw, X } from 'lucide-react';
import * as React from 'react';
import { Badge, Button } from '@/components/ui';
import { cn, formatLatencyMs } from '@/lib/utils';
import {
  formatRelativeTime,
  getHealthBadgeMeta,
  getHealthRowAccentClass,
} from '@/lib/workbench-utils';

export interface QuickConnectModelTableProps {
  models: ModelWithHealth[];
  retestingModelKey?: string | null;
  onChat: (model: ModelWithHealth) => void;
  onUse: (model: ModelWithHealth) => void;
  onRetest: (model: ModelWithHealth) => void;
}

export function QuickConnectModelTable({
  models,
  retestingModelKey,
  onChat,
  onUse,
  onRetest,
}: QuickConnectModelTableProps) {
  const [detailModel, setDetailModel] = React.useState<ModelWithHealth | null>(null);

  if (models.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-surface p-6 text-center text-xs text-fg-muted">
        No models discovered yet. Add a manual model ID above or run Test Connection.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-elevated/80 text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
              <th className="px-3.5 py-2.5">Model ID</th>
              <th className="px-3.5 py-2.5">Status</th>
              <th className="px-3.5 py-2.5">Latency</th>
              <th className="px-3.5 py-2.5">TTFT</th>
              <th className="px-3.5 py-2.5">Last Tested</th>
              <th className="px-3.5 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {models.map((model) => {
              const meta = getHealthBadgeMeta(model.healthStatus);
              const accentClass = getHealthRowAccentClass(model.healthStatus);
              const isRetesting = retestingModelKey === model.modelKey;
              return (
                <tr
                  key={model.id || model.modelKey}
                  className={cn(
                    'border-l-2 hover:bg-elevated/45 transition-colors',
                    accentClass,
                  )}
                >
                  <td className="px-3.5 py-2.5 font-mono font-medium text-fg">
                    <div className="flex items-center gap-2">
                      <span className="truncate max-w-60">{model.modelKey}</span>
                      {model.source === 'manual' ? (
                        <Badge variant="default" className="text-[10px]">
                          Manual
                        </Badge>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <Badge variant={meta.variant}>
                      <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                      {meta.label}
                    </Badge>
                  </td>
                  <td className="px-3.5 py-2.5 tabular-nums text-fg-secondary">
                    {formatLatencyMs(model.latestTest?.totalLatencyMs)}
                  </td>
                  <td className="px-3.5 py-2.5 tabular-nums text-fg-secondary">
                    {formatLatencyMs(model.latestTest?.ttftMs)}
                  </td>
                  <td className="px-3.5 py-2.5 tabular-nums text-fg-muted">
                    {formatRelativeTime(model.latestTest?.createdAt)}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="default"
                        onClick={() => onChat(model)}
                        title="Open in Chat"
                        className="h-7 px-2.5"
                      >
                        <MessageSquare className="h-3 w-3" />
                        Chat
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onUse(model)}
                        title="Set as Active Model"
                        className="h-7 px-2.5"
                      >
                        <Check className="h-3 w-3" />
                        Use
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isRetesting}
                        onClick={() => onRetest(model)}
                        title="Retest model"
                        className="h-7 px-2"
                      >
                        <RefreshCw className={cn('h-3 w-3', isRetesting && 'animate-spin')} />
                        Retest
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setDetailModel((prev) =>
                            prev?.modelKey === model.modelKey ? null : model,
                          )
                        }
                        title="Inspect model details"
                        className="h-7 px-2"
                      >
                        <Info className="h-3 w-3" />
                        Details
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {detailModel ? (
        <div className="rounded-xl border border-border-strong bg-elevated p-3.5 text-xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="font-mono font-semibold text-fg">{detailModel.modelKey}</div>
            <button
              type="button"
              onClick={() => setDetailModel(null)}
              aria-label="Close model details"
              className="rounded p-1 text-fg-muted hover:bg-surface hover:text-fg cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-fg-secondary tabular-nums">
            <div>Source: {detailModel.source}</div>
            <div>Context: {detailModel.contextWindow?.toLocaleString() ?? 'Unknown'}</div>
            <div>Max Output: {detailModel.maxOutputTokens?.toLocaleString() ?? 'Unknown'}</div>
            <div>HTTP Status: {detailModel.latestTest?.statusCode ?? '—'}</div>
          </div>
          {detailModel.latestTest?.outputPreview ? (
            <div className="rounded-lg border border-border bg-code-bg p-2 font-mono text-[11px] text-fg-secondary">
              Preview: {detailModel.latestTest.outputPreview}
            </div>
          ) : null}
          {detailModel.latestTest?.error ? (
            <div className="rounded-lg border border-danger/30 bg-danger-soft p-2.5 text-danger space-y-1">
              <div className="font-semibold">
                {detailModel.latestTest.error.category}: {detailModel.latestTest.error.message}
              </div>
              {detailModel.latestTest.error.remediationHint ? (
                <div className="text-fg-secondary">
                  Hint: {detailModel.latestTest.error.remediationHint}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
