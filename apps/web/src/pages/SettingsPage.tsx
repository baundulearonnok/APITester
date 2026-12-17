import type { AppSettings, UpdateAppSettingsInput } from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Moon, Save, Shield, Sun } from 'lucide-react';
import * as React from 'react';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Switch,
  Textarea,
} from '@/components/ui';
import { type StudioPageProps, fetchSettings, updateSettings } from '@/lib/api-studio';
import { useUiStore } from '@/stores/ui-store';

export function SettingsPage({ onNotify }: StudioPageProps) {
  const queryClient = useQueryClient();
  const { setTheme } = useUiStore();

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    retry: 1,
  });

  const [draft, setDraft] = React.useState<UpdateAppSettingsInput>({
    theme: 'dark',
    slowThresholdMs: 2500,
    defaultTestPrompt: 'Reply with OK.',
    defaultTestMaxTokens: 16,
    defaultTestRepetitions: 1,
    concurrentTestLimit: 3,
    defaultTimeoutMs: 60000,
    modelCacheTtlSec: 300,
    allowPrivateNetworkDefault: false,
    redactLogsByDefault: true,
    autoSaveConversations: true,
    compactDensity: false,
  });

  const hydratedRef = React.useRef(false);

  React.useEffect(() => {
    if (!settingsQuery.data || hydratedRef.current) return;
    hydratedRef.current = true;
    const s = settingsQuery.data;
    setDraft({
      theme: s.theme,
      slowThresholdMs: s.slowThresholdMs,
      defaultTestPrompt: s.defaultTestPrompt,
      defaultTestMaxTokens: s.defaultTestMaxTokens,
      defaultTestRepetitions: s.defaultTestRepetitions,
      concurrentTestLimit: s.concurrentTestLimit,
      defaultTimeoutMs: s.defaultTimeoutMs,
      modelCacheTtlSec: s.modelCacheTtlSec,
      allowPrivateNetworkDefault: s.allowPrivateNetworkDefault,
      redactLogsByDefault: s.redactLogsByDefault,
      autoSaveConversations: s.autoSaveConversations,
      compactDensity: s.compactDensity,
    });
    if (s.theme === 'dark' || s.theme === 'light') {
      setTheme(s.theme);
    }
  }, [setTheme, settingsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: (payload: UpdateAppSettingsInput) => updateSettings(payload),
    onSuccess: (updated: AppSettings) => {
      hydratedRef.current = false;
      queryClient.setQueryData(['settings'], updated);
      if (updated.theme === 'dark' || updated.theme === 'light') {
        setTheme(updated.theme);
      }
      onNotify?.({
        type: 'success',
        title: 'Settings saved',
        message: 'Workbench preferences synced to local SQLite.',
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Failed to save settings',
        message: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    saveMutation.mutate(draft);
  };

  const toggleThemeMode = () => {
    const nextTheme = draft.theme === 'dark' ? 'light' : 'dark';
    setDraft((prev) => ({ ...prev, theme: nextTheme }));
    setTheme(nextTheme);
  };

  return (
    <form onSubmit={handleSave} className="h-full overflow-y-auto bg-canvas p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-fg">
            Workbench Settings
          </h1>
          <p className="text-xs text-fg-secondary">
            Configure model health thresholds, testing concurrency, security defaults, and workspace appearance.
          </p>
        </div>
        <Button type="submit" size="sm" disabled={saveMutation.isPending}>
          <Save className="h-3.5 w-3.5" />
          {saveMutation.isPending ? 'Saving...' : 'Save Settings'}
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Testing & Latency Thresholds */}
        <Card>
          <CardHeader>
            <CardTitle>Model Testing & Latency Thresholds</CardTitle>
            <CardDescription>
              Controls how APITester classifies slow models and executes batch health checks.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="setting-slow-threshold" className="mb-1 block font-medium text-fg-secondary">
                  Slow Threshold (ms)
                </label>
                <Input
                  id="setting-slow-threshold"
                  type="number"
                  min={100}
                  max={120000}
                  value={draft.slowThresholdMs ?? 2500}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, slowThresholdMs: Number(e.target.value) }))
                  }
                  className="font-mono tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="setting-timeout" className="mb-1 block font-medium text-fg-secondary">
                  Default Request Timeout (ms)
                </label>
                <Input
                  id="setting-timeout"
                  type="number"
                  min={1000}
                  max={600000}
                  value={draft.defaultTimeoutMs ?? 60000}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, defaultTimeoutMs: Number(e.target.value) }))
                  }
                  className="font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="setting-test-max-tokens" className="mb-1 block font-medium text-fg-secondary">
                  Test Max Tokens
                </label>
                <Input
                  id="setting-test-max-tokens"
                  type="number"
                  min={1}
                  max={8192}
                  value={draft.defaultTestMaxTokens ?? 16}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, defaultTestMaxTokens: Number(e.target.value) }))
                  }
                  className="font-mono tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="setting-test-reps" className="mb-1 block font-medium text-fg-secondary">
                  Test Repetitions
                </label>
                <Input
                  id="setting-test-reps"
                  type="number"
                  min={1}
                  max={10}
                  value={draft.defaultTestRepetitions ?? 1}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, defaultTestRepetitions: Number(e.target.value) }))
                  }
                  className="font-mono tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="setting-concurrent-limit" className="mb-1 block font-medium text-fg-secondary">
                  Concurrent Tests
                </label>
                <Input
                  id="setting-concurrent-limit"
                  type="number"
                  min={1}
                  max={16}
                  value={draft.concurrentTestLimit ?? 3}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, concurrentTestLimit: Number(e.target.value) }))
                  }
                  className="font-mono tabular-nums"
                />
              </div>
            </div>

            <div>
              <label htmlFor="setting-cache-ttl" className="mb-1 block font-medium text-fg-secondary">
                Model Cache TTL (seconds)
              </label>
              <Input
                id="setting-cache-ttl"
                type="number"
                min={0}
                max={86400}
                value={draft.modelCacheTtlSec ?? 300}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, modelCacheTtlSec: Number(e.target.value) }))
                }
                className="font-mono tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="setting-test-prompt" className="mb-1 block font-medium text-fg-secondary">
                Default Test Prompt
              </label>
              <Textarea
                id="setting-test-prompt"
                value={draft.defaultTestPrompt ?? 'Reply with OK.'}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, defaultTestPrompt: e.target.value }))
                }
                className="min-h-[68px] text-xs"
              />
            </div>
          </CardContent>
        </Card>

        {/* Security & Appearance */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-success" />
              Security, Logging & Interface
            </CardTitle>
            <CardDescription>
              SSRF guardrails, automatic credential redaction, and display density preferences.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-elevated/50 p-3">
              <div>
                <div className="font-medium text-fg">Allow Private Network Targets (SSRF Override)</div>
                <div className="text-[11px] text-fg-secondary">
                  Default OFF blocks loopback & RFC1918 IPs. Enable only for local Ollama / vLLM / LM Studio endpoints.
                </div>
              </div>
              <Switch
                aria-label="Private network SSRF default"
                checked={Boolean(draft.allowPrivateNetworkDefault)}
                onCheckedChange={(checked) =>
                  setDraft((p) => ({ ...p, allowPrivateNetworkDefault: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-elevated/50 p-3">
              <div>
                <div className="font-medium text-fg">Redact Secrets in Request Logs</div>
                <div className="text-[11px] text-fg-secondary">
                  Automatically mask Authorization, x-api-key, and bearer tokens before persisting telemetry.
                </div>
              </div>
              <Switch
                aria-label="Log redaction default"
                checked={draft.redactLogsByDefault ?? true}
                onCheckedChange={(checked) =>
                  setDraft((p) => ({ ...p, redactLogsByDefault: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-elevated/50 p-3">
              <div>
                <div className="font-medium text-fg">Auto-save Conversations</div>
                <div className="text-[11px] text-fg-secondary">
                  Persist Playground chat messages and latency metrics to local SQLite automatically.
                </div>
              </div>
              <Switch
                aria-label="Auto-save conversations"
                checked={draft.autoSaveConversations ?? true}
                onCheckedChange={(checked) =>
                  setDraft((p) => ({ ...p, autoSaveConversations: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-elevated/50 p-3">
              <div>
                <div className="font-medium text-fg">Compact Density</div>
                <div className="text-[11px] text-fg-secondary">
                  Tighter vertical padding in tables, inspector logs, and sidebars.
                </div>
              </div>
              <Switch
                aria-label="Compact density"
                checked={Boolean(draft.compactDensity)}
                onCheckedChange={(checked) =>
                  setDraft((p) => ({ ...p, compactDensity: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-elevated/50 p-3">
              <div>
                <div className="font-medium text-fg">Color Theme</div>
                <div className="text-[11px] text-fg-secondary">
                  Current theme: <span className="font-mono">{draft.theme ?? 'dark'}</span>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={toggleThemeMode}
                aria-label="Toggle theme"
              >
                {draft.theme === 'dark' ? (
                  <>
                    <Sun className="h-3.5 w-3.5" />
                    Switch to Light
                  </>
                ) : (
                  <>
                    <Moon className="h-3.5 w-3.5" />
                    Switch to Dark
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
