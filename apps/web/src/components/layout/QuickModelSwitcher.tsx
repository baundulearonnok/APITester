import type { ModelWithHealth, Provider } from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Clock, Cpu, Search, Star } from 'lucide-react';
import * as React from 'react';
import { Badge, Input } from '@/components/ui';
import { listModels, listProviders, updateSettings } from '@/lib/api-connections';
import { cn, formatLatencyMs } from '@/lib/utils';
import { getHealthBadgeMeta, isDeadHealthStatus } from '@/lib/workbench-utils';
import { useWorkbenchStore } from '@/stores/workbench-store';

export interface QuickModelSwitcherProps {
  activeProviderId?: string | null;
  activeModelKey?: string | null;
  onSelect?: (providerId: string, modelKey: string) => void;
}

export function QuickModelSwitcher({
  activeProviderId: propProviderId,
  activeModelKey: propModelKey,
  onSelect,
}: QuickModelSwitcherProps) {
  const queryClient = useQueryClient();
  const storeProviderId = useWorkbenchStore((s) => s.activeProviderId);
  const storeModelKey = useWorkbenchStore((s) => s.activeModelKey);
  const setActiveSelection = useWorkbenchStore((s) => s.setActiveSelection);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const activeProviderId = propProviderId !== undefined ? propProviderId : storeProviderId;
  const activeModelKey = propModelKey !== undefined ? propModelKey : storeModelKey;

  const [open, setOpen] = React.useState(false);
  const [filter, setFilter] = React.useState('');
  const containerRef = React.useRef<HTMLDivElement>(null);

  const modelsQuery = useQuery({
    queryKey: ['models', 'switcher'],
    queryFn: () => listModels(),
    staleTime: 15_000,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: listProviders,
    staleTime: 15_000,
  });

  const persistMutation = useMutation({
    mutationFn: (vars: { providerId: string; modelKey: string }) =>
      updateSettings({
        activeProviderId: vars.providerId,
        activeModelKey: vars.modelKey,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  React.useEffect(() => {
    const onModelsChanged = () => {
      void queryClient.invalidateQueries({ queryKey: ['models'] });
    };
    window.addEventListener('apitester:models-changed', onModelsChanged);
    return () => window.removeEventListener('apitester:models-changed', onModelsChanged);
  }, [queryClient]);

  React.useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const providerMap = React.useMemo(() => {
    const map = new Map<string, Provider>();
    for (const p of providersQuery.data ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [providersQuery.data]);

  const models = modelsQuery.data?.models ?? [];

  // Hide dead models from the switcher unless one is currently active.
  const visibleModels = React.useMemo(
    () =>
      models.filter(
        (m) =>
          !isDeadHealthStatus(m.healthStatus) ||
          (m.providerId === activeProviderId && m.modelKey === activeModelKey),
      ),
    [models, activeProviderId, activeModelKey],
  );

  const filteredModels = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return visibleModels;
    return visibleModels.filter((m) => {
      const pName = providerMap.get(m.providerId)?.name.toLowerCase() ?? '';
      return (
        m.modelKey.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        pName.includes(q)
      );
    });
  }, [visibleModels, filter, providerMap]);

  const favorites = React.useMemo(
    () => filteredModels.filter((m) => m.isFavorite),
    [filteredModels],
  );

  const recents = React.useMemo(
    () =>
      filteredModels
        .filter((m) => Boolean(m.lastUsedAt) && !m.isFavorite)
        .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
        .slice(0, 6),
    [filteredModels],
  );

  const discovered = React.useMemo(() => {
    const seen = new Set<string>([...favorites.map((m) => m.id), ...recents.map((m) => m.id)]);
    return filteredModels.filter((m) => !seen.has(m.id));
  }, [filteredModels, favorites, recents]);

  const handleChoose = (model: ModelWithHealth) => {
    setActiveSelection(model.providerId, model.modelKey);
    onSelect?.(model.providerId, model.modelKey);
    persistMutation.mutate({ providerId: model.providerId, modelKey: model.modelKey });
    pushToast({
      type: 'success',
      title: 'Active model updated',
      message: `${model.modelKey} (${providerMap.get(model.providerId)?.name ?? 'Provider'})`,
    });
    setOpen(false);
  };

  const activeProviderName = activeProviderId ? providerMap.get(activeProviderId)?.name : null;

  const renderSection = (
    title: string,
    icon: React.ReactNode,
    items: ModelWithHealth[],
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="py-1">
        <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-fg-muted">
          {icon}
          <span>{title}</span>
        </div>
        {items.map((model) => {
          const isSelected =
            model.providerId === activeProviderId && model.modelKey === activeModelKey;
          const meta = getHealthBadgeMeta(model.healthStatus);
          const providerName = providerMap.get(model.providerId)?.name ?? 'Unknown';
          return (
            <button
              key={model.id}
              type="button"
              onClick={() => handleChoose(model)}
              className={cn(
                'flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer',
                isSelected ? 'bg-accent-soft text-fg' : 'hover:bg-elevated text-fg',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', meta.dotClass)} />
                  <span className="truncate font-mono text-xs font-medium">{model.modelKey}</span>
                </div>
                <div className="ml-3 truncate text-[11px] text-fg-muted">{providerName}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0 tabular-nums">
                <span className="text-[11px] text-fg-muted">
                  {formatLatencyMs(model.latestTest?.totalLatencyMs)}
                </span>
                {isSelected ? <Check className="h-3.5 w-3.5 text-accent" /> : null}
              </div>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Quick model switcher"
        className="flex h-8 max-w-full items-center gap-1.5 sm:gap-2 rounded-md border border-border bg-elevated px-2 sm:px-2.5 text-xs text-fg hover:border-border-strong hover:bg-hover-surface transition-colors cursor-pointer"
      >
        <Cpu className="h-3.5 w-3.5 text-accent shrink-0" />
        <span className="max-w-28 sm:max-w-44 truncate font-mono font-medium">
          {activeModelKey ?? 'Select model'}
        </span>
        {activeProviderName ? (
          <Badge variant="default" className="hidden sm:inline-flex px-1.5 py-0 text-[10px]">
            {activeProviderName}
          </Badge>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 text-fg-muted shrink-0" />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label="Available models"
          className="absolute left-0 top-10 z-40 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-border-strong bg-surface shadow-xl"
        >
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter models or providers..."
                className="h-8 pl-8 text-xs"
                autoFocus
              />
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-border">
            {filteredModels.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-fg-muted">
                {models.length === 0
                  ? 'No models discovered yet. Connect a provider to explore models.'
                  : 'No models match your filter.'}
              </div>
            ) : (
              <>
                {renderSection('Favorites', <Star className="h-3 w-3 text-warning" />, favorites)}
                {renderSection('Recent', <Clock className="h-3 w-3 text-cyan-signal" />, recents)}
                {renderSection('Discovered', <Cpu className="h-3 w-3 text-fg-muted" />, discovered)}
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
