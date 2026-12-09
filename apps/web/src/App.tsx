import { useQuery } from '@tanstack/react-query';
import { Activity, Moon, Server, ShieldCheck, Sun, Terminal } from 'lucide-react';
import * as React from 'react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Separator } from '@/components/ui';
import { fetchHealth } from '@/lib/api';
import { gsap, useGSAP } from '@/lib/gsap';
import { useUiStore } from '@/stores/ui-store';

export function App() {
  const { theme, toggleTheme } = useUiStore();
  const containerRef = React.useRef<HTMLDivElement>(null);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    refetchInterval: 15_000,
    retry: 1,
  });

  useGSAP(
    () => {
      gsap.from('.mp-entrance', {
        y: 8,
        opacity: 0,
        duration: 0.28,
        stagger: 0.05,
        clearProps: 'transform,opacity',
      });
    },
    { scope: containerRef },
  );

  return (
    <div ref={containerRef} className="min-h-screen bg-canvas text-fg flex flex-col">
      <header className="h-12 border-b border-border bg-surface px-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="h-6 w-6 rounded border border-border-strong bg-elevated flex items-center justify-center">
            <Terminal className="h-3.5 w-3.5 text-accent" />
          </div>
          <span className="font-display text-sm font-semibold tracking-tight">ModelPilot</span>
          <Badge variant="mono">v0.1.0</Badge>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant={healthQuery.data?.dbReady ? 'success' : 'warning'}>
            <Activity className="h-3 w-3" />
            {healthQuery.isLoading
              ? 'Connecting…'
              : healthQuery.data?.dbReady
                ? 'API + SQLite Ready'
                : 'Backend Offline'}
          </Badge>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            title="Toggle color theme"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>
      </header>

      <main className="flex-1 p-6 max-w-4xl w-full mx-auto flex flex-col gap-4">
        <div className="mp-entrance">
          <h1 className="font-display text-xl font-semibold tracking-tight">
            Personal AI API Workbench
          </h1>
          <p className="text-sm text-fg-secondary mt-1">
            Foundation initialized — local Fastify + node:sqlite backend, AES-256-GCM credential vault, SSRF guardrails, and design system primitives are ready.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mp-entrance">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Server className="h-3.5 w-3.5 text-accent" />
                Local Runtime
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-fg-secondary space-y-1 tabular-nums">
              <div>Host: 127.0.0.1</div>
              <div>DB Driver: {healthQuery.data?.dbDriver ?? 'node:sqlite'}</div>
              <div>Uptime: {healthQuery.data ? `${healthQuery.data.uptimeSec}s` : '—'}</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-success" />
                Security Layer
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-fg-secondary space-y-1">
              <div>Vault: DPAPI / AES-256-GCM</div>
              <div>SSRF Guard: Private/Metadata blocked</div>
              <div>Log Redaction: Recursive key masking</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5 text-cyan-signal" />
                Design System
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-fg-secondary space-y-1">
              <div>Palette: #0B0D11 / #1E2430</div>
              <div>Fonts: Inter + JetBrains Mono</div>
              <div>Motion: GSAP plugins registered</div>
            </CardContent>
          </Card>
        </div>

        <Separator className="my-1" />

        <div className="mp-entrance text-xs text-fg-muted">
          Feature workspaces (Providers, Model Discovery, Playground, Prompt Library, Diagnostics & Logs) connect on top of this foundation.
        </div>
      </main>
    </div>
  );
}
