import type { DiagnosticsSummary } from '@apitester/shared';
import * as React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { gsap, useGSAP } from '@/lib/gsap';
import { formatLatencyMs } from '@/lib/utils';

export interface LatencyChartProps {
  series: DiagnosticsSummary['recentLatencySeries'];
  slowThresholdMs: number;
}

export function LatencyChart({ series, slowThresholdMs }: LatencyChartProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);

  const visibleSeries = React.useMemo(() => series.slice(-30), [series]);
  const maxLatency = React.useMemo(() => {
    const values = visibleSeries.map((p) => p.latencyMs ?? 0);
    return Math.max(slowThresholdMs, ...values, 100);
  }, [slowThresholdMs, visibleSeries]);

  useGSAP(
    () => {
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion || visibleSeries.length === 0) return;
      gsap.from('.mp-latency-bar', {
        scaleY: 0,
        transformOrigin: 'bottom center',
        duration: 0.25,
        stagger: 0.015,
        clearProps: 'transform',
      });
    },
    { dependencies: [visibleSeries.length], scope: containerRef },
  );

  const thresholdPct = Math.min(100, Math.max(0, (slowThresholdMs / maxLatency) * 100));
  const hoveredPoint = hoveredIdx !== null ? visibleSeries[hoveredIdx] : null;

  return (
    <div ref={containerRef}>
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>Latency History (Recent Requests)</CardTitle>
          <p className="text-xs text-fg-secondary">
            Real measured request duration and TTFT across recent calls (slow threshold:{' '}
            <span className="font-mono tabular-nums">{formatLatencyMs(slowThresholdMs)}</span>)
          </p>
        </div>
        {hoveredPoint && (
          <div className="rounded border border-border bg-elevated px-2.5 py-1 text-[11px] font-mono tabular-nums text-fg">
            {hoveredPoint.modelKey ?? 'Request'} · {formatLatencyMs(hoveredPoint.latencyMs)}
            {hoveredPoint.ttftMs != null && ` (TTFT ${formatLatencyMs(hoveredPoint.ttftMs)})`} ·{' '}
            {hoveredPoint.success ? 'OK' : 'ERR'}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {visibleSeries.length === 0 ? (
          <div className="flex h-36 items-center justify-center rounded border border-dashed border-border text-xs text-fg-muted">
            No request latency telemetry recorded yet.
          </div>
        ) : (
          <div className="relative h-40 pt-3">
            {/* Slow threshold line */}
            <div
              className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-warning/60"
              style={{ bottom: `${thresholdPct}%` }}
            >
              <span className="absolute right-0 -top-4 rounded bg-canvas px-1 text-[10px] font-mono text-warning">
                {formatLatencyMs(slowThresholdMs)}
              </span>
            </div>

            <div
              role="img"
              aria-label="Recent request latency bar chart"
              className="flex h-full items-end gap-1.5 border-b border-border pb-1"
            >
              {visibleSeries.map((pt, idx) => {
                const lat = pt.latencyMs ?? 0;
                const heightPct = Math.max(6, Math.min(100, (lat / maxLatency) * 100));
                const isSlow = lat >= slowThresholdMs;
                const barColor = !pt.success
                  ? 'bg-danger'
                  : isSlow
                    ? 'bg-warning'
                    : 'bg-accent';

                return (
                  <div
                    key={`${pt.timestamp}-${idx}`}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="group relative flex h-full flex-1 flex-col justify-end items-center"
                    title={`${pt.modelKey ?? 'Request'}: ${formatLatencyMs(pt.latencyMs)} (${pt.success ? 'Success' : 'Failed'})`}
                  >
                    <div
                      className={`mp-latency-bar w-full max-w-[20px] rounded-t transition-opacity group-hover:opacity-80 ${barColor}`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-fg-muted font-mono tabular-nums">
              <span>Oldest ({visibleSeries.length} shown)</span>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-accent" /> Normal
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-warning" /> Slow
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-xs bg-danger" /> Error
                </span>
              </div>
              <span>Latest</span>
            </div>
          </div>
        )}
      </CardContent>
      </Card>
    </div>
  );
}
