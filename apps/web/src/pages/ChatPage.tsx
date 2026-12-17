import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns2, MessageSquare } from 'lucide-react';
import * as React from 'react';
import { IndividualChatPanel } from '@/components/chat/IndividualChatPanel';
import { MultiModelComparePanel } from '@/components/chat/MultiModelComparePanel';
import { Badge } from '@/components/ui';
import {
  type StudioPageProps,
  fetchConfigurations,
  fetchModels,
  fetchPrompts,
  fetchProviders,
  fetchSettings,
  updateSettings,
} from '@/lib/api-studio';
import { Flip, gsap, useGSAP } from '@/lib/gsap';
import { cn } from '@/lib/utils';

export function ChatPage({
  activeProviderId: propProviderId,
  activeModelKey: propModelKey,
  initialMode = 'chat',
  initialCompareTargets,
  onSelectActiveModel,
  onNotify,
}: StudioPageProps) {
  const queryClient = useQueryClient();
  const [mode, setMode] = React.useState<'chat' | 'compare'>(initialMode);
  const switcherRef = React.useRef<HTMLDivElement | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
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

  const promptsQuery = useQuery({
    queryKey: ['prompts'],
    queryFn: () => fetchPrompts(),
    retry: 1,
  });

  const configurationsQuery = useQuery({
    queryKey: ['configurations'],
    queryFn: fetchConfigurations,
    retry: 1,
  });

  const updateSettingsMutation = useMutation({
    mutationFn: updateSettings,
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings'], updated);
    },
  });

  const resolvedProviderId =
    propProviderId ?? settingsQuery.data?.activeProviderId ?? providersQuery.data?.[0]?.id ?? '';
  const resolvedModelKey =
    propModelKey ??
    settingsQuery.data?.activeModelKey ??
    modelsQuery.data?.models.find((m) => m.providerId === resolvedProviderId && m.enabled)
      ?.modelKey ??
    '';

  const handleSelectModel = (providerId: string, modelKey: string) => {
    onSelectActiveModel?.(providerId, modelKey);
    updateSettingsMutation.mutate({
      activeProviderId: providerId,
      activeModelKey: modelKey,
    });
  };

  useGSAP(
    () => {
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion || !stageRef.current) return;
      gsap.fromTo(
        stageRef.current,
        { opacity: 0.85, y: 4 },
        { opacity: 1, y: 0, duration: 0.2, ease: 'power2.out', clearProps: 'transform,opacity' },
      );
    },
    { dependencies: [mode], scope: stageRef },
  );

  const handleModeSwitch = (nextMode: 'chat' | 'compare') => {
    if (nextMode === mode) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!reducedMotion && switcherRef.current) {
      try {
        const pill = switcherRef.current.querySelector('.mp-mode-pill');
        const state = pill ? Flip.getState(pill) : null;
        setMode(nextMode);
        if (state) {
          requestAnimationFrame(() => {
            const nextPill = switcherRef.current?.querySelector('.mp-mode-pill');
            if (nextPill) {
              Flip.from(state, { targets: nextPill, duration: 0.22, ease: 'power2.inOut' });
            }
          });
        }
        return;
      } catch {
        // Fallback to direct state switch in non-layout test environments
      }
    }
    setMode(nextMode);
  };

  const providers = providersQuery.data ?? [];
  const models = modelsQuery.data?.models ?? [];
  const prompts = promptsQuery.data ?? [];
  const configurations = configurationsQuery.data ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-fg">
      {/* Top Workspace Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5">
        <div className="flex items-center gap-3">
          <h1 className="font-display text-sm font-semibold tracking-tight text-fg">
            Playground & Comparison
          </h1>
          <Badge variant="mono">
            {models.filter((m) => m.enabled).length} models ready
          </Badge>
        </div>

        <div
          ref={switcherRef}
          role="tablist"
          aria-label="Playground mode"
          className="relative inline-flex items-center rounded-md border border-border bg-elevated p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'chat'}
            onClick={() => handleModeSwitch('chat')}
            className={cn(
              'relative z-10 inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
              mode === 'chat' ? 'text-fg' : 'text-fg-secondary hover:text-fg',
            )}
          >
            {mode === 'chat' && (
              <span
                data-flip-id="chat-mode-pill"
                className="mp-mode-pill absolute inset-0 -z-10 rounded border border-border bg-surface shadow-xs"
              />
            )}
            <MessageSquare className="h-3.5 w-3.5 text-accent" />
            Individual Chat
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'compare'}
            onClick={() => handleModeSwitch('compare')}
            className={cn(
              'relative z-10 inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
              mode === 'compare' ? 'text-fg' : 'text-fg-secondary hover:text-fg',
            )}
          >
            {mode === 'compare' && (
              <span
                data-flip-id="chat-mode-pill"
                className="mp-mode-pill absolute inset-0 -z-10 rounded border border-border bg-surface shadow-xs"
              />
            )}
            <Columns2 className="h-3.5 w-3.5 text-cyan-signal" />
            Multi-Model Compare
          </button>
        </div>
      </div>

      {/* Mode Content Stage */}
      <div ref={stageRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {mode === 'chat' ? (
          <IndividualChatPanel
            providers={providers}
            models={models}
            prompts={prompts}
            configurations={configurations}
            activeProviderId={resolvedProviderId}
            activeModelKey={resolvedModelKey}
            onSelectActiveModel={handleSelectModel}
            onNotify={onNotify}
          />
        ) : (
          <MultiModelComparePanel
            providers={providers}
            models={models}
            initialTargets={initialCompareTargets}
            onNotify={onNotify}
          />
        )}
      </div>
    </div>
  );
}
