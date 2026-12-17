import type {
  ModelHealthStatus,
  ModelWithHealth,
  ProtocolFamily,
  Provider,
} from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Columns2,
  Cpu,
  Info,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import * as React from 'react';
import { IndividualChatPanel } from '@/components/chat/IndividualChatPanel';
import { MultiModelComparePanel } from '@/components/chat/MultiModelComparePanel';
import { CopyConnectionPopover } from '@/components/copy-connection-popover';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Select } from '@/components/ui';
import {
  type StudioPageProps,
  copyProviderCredentialSecret,
  createManualModelRecord,
  deleteModelRecord,
  discoverProviderModels,
  executeModelBatchTest,
  executeModelTest,
  fetchConfigurations,
  fetchModels,
  fetchModelTests,
  fetchPrompts,
  fetchProviderDetail,
  fetchProviders,
  fetchSettings,
  pruneUnavailableModels,
  syncAllFunctionalModels,
  syncProviderFunctionalModels,
  toggleModelFavoriteRecord,
  updateSettings,
} from '@/lib/api-studio';
import { gsap, useGSAP } from '@/lib/gsap';
import { cn, formatLatencyMs } from '@/lib/utils';
import {
  formatRelativeTime,
  getHealthBadgeMeta,
  prefersReducedMotion,
  PROTOCOL_LABELS,
} from '@/lib/workbench-utils';

type SortOption = 'favorites' | 'name_asc' | 'latency_asc' | 'status' | 'recent';

const STATUS_ORDER: Record<ModelHealthStatus, number> = {
  available: 0,
  slow: 1,
  rate_limited: 2,
  timeout: 3,
  auth_error: 4,
  unavailable: 5,
  unknown: 6,
};

export function ModelsPage({
  activeProviderId: propProviderId,
  activeModelKey: propModelKey,
  initialMode = 'chat',
  initialCompareTargets,
  onSelectActiveModel,
  onNotify,
  onOpenTester,
  onNavigate,
}: StudioPageProps) {
  const queryClient = useQueryClient();
  const cardsGridRef = React.useRef<HTMLDivElement>(null);

  // Filters & sort
  const [search, setSearch] = React.useState('');
  const [providerFilter, setProviderFilter] = React.useState<string>('all');
  const [protocolFilter, setProtocolFilter] = React.useState<ProtocolFamily | 'all'>('all');
  const [statusFilter, setStatusFilter] = React.useState<ModelHealthStatus | 'all'>('all');
  const [favoritesOnly, setFavoritesOnly] = React.useState(false);
  const [functionalFilterMode, setFunctionalFilterMode] = React.useState<'auto' | 'functional' | 'all'>('auto');
  const [sortBy, setSortBy] = React.useState<SortOption>('favorites');

  // Integrated workspace state
  const [workspaceMode, setWorkspaceMode] = React.useState<'chat' | 'compare'>(initialMode);
  const [panelOpen, setPanelOpen] = React.useState<boolean>(
    Boolean((propProviderId && propModelKey) || initialMode === 'compare' || (initialCompareTargets?.length ?? 0) >= 2),
  );
  const [panelExpanded, setPanelExpanded] = React.useState(false);
  const [selectedTarget, setSelectedTarget] = React.useState<{
    providerId: string;
    modelKey: string;
  }>({
    providerId: propProviderId ?? '',
    modelKey: propModelKey ?? '',
  });
  const [compareTargetsOverride, setCompareTargetsOverride] = React.useState<
    Array<{ providerId: string; modelKey: string }> | undefined
  >(initialCompareTargets);

  // Selection, details drawer, manual add modal
  const [checkedIds, setCheckedIds] = React.useState<Set<string>>(new Set());
  const [detailModel, setDetailModel] = React.useState<ModelWithHealth | null>(null);
  const [manualModalOpen, setManualModalOpen] = React.useState(false);
  const [manualProviderId, setManualProviderId] = React.useState('');
  const [manualModelKey, setManualModelKey] = React.useState('');
  const [manualDisplayName, setManualDisplayName] = React.useState('');
  const [testingModelId, setTestingModelId] = React.useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 10_000,
    retry: 1,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: fetchProviders,
    staleTime: 15_000,
    retry: 1,
  });

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: () => fetchModels(),
    staleTime: 10_000,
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

  const testsHistoryQuery = useQuery({
    queryKey: ['model-tests', detailModel?.id],
    queryFn: () => fetchModelTests(detailModel!.id, 15),
    enabled: Boolean(detailModel?.id),
  });

  // Sync incoming active selection (e.g. Quick Connect "Chat" button)
  React.useEffect(() => {
    if (propProviderId && propModelKey) {
      setSelectedTarget({ providerId: propProviderId, modelKey: propModelKey });
      setPanelOpen(true);
      setWorkspaceMode('chat');
    }
  }, [propProviderId, propModelKey]);

  React.useEffect(() => {
    if (initialMode === 'compare') {
      setWorkspaceMode('compare');
      setPanelOpen(true);
    }
  }, [initialMode]);

  React.useEffect(() => {
    if (initialCompareTargets && initialCompareTargets.length >= 2) {
      setCompareTargetsOverride(initialCompareTargets);
      setWorkspaceMode('compare');
      setPanelOpen(true);
    }
  }, [initialCompareTargets]);

  // Fallback to settings active model if none explicitly selected yet
  React.useEffect(() => {
    if (!selectedTarget.providerId && !selectedTarget.modelKey) {
      const sProv = settingsQuery.data?.activeProviderId;
      const sModel = settingsQuery.data?.activeModelKey;
      if (sProv && sModel) {
        setSelectedTarget({ providerId: sProv, modelKey: sModel });
      }
    }
  }, [selectedTarget.modelKey, selectedTarget.providerId, settingsQuery.data]);

  const providers = providersQuery.data ?? [];
  const providerMap = React.useMemo(() => {
    const map = new Map<string, Provider>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  React.useEffect(() => {
    if (!manualProviderId && providers[0]) {
      setManualProviderId(providers[0].id);
    }
  }, [providers, manualProviderId]);

  // Refresh the inventory when a chat fallback prunes a dead model.
  React.useEffect(() => {
    const onModelsChanged = () => {
      void queryClient.invalidateQueries({ queryKey: ['models'] });
    };
    window.addEventListener('apitester:models-changed', onModelsChanged);
    return () => window.removeEventListener('apitester:models-changed', onModelsChanged);
  }, [queryClient]);

  const allModels = modelsQuery.data?.models ?? [];
  const prompts = promptsQuery.data ?? [];
  const configurations = configurationsQuery.data ?? [];

  const isFunctionalHealth = (status: ModelHealthStatus) =>
    status === 'available' || status === 'slow';

  // Dead/untested models are hidden by default; the explicit "All" toggle
  // reveals them when needed (e.g. to run tests or prune).
  const showFunctionalOnly = statusFilter === 'all' && functionalFilterMode !== 'all';

  const baseFilteredModels = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return allModels.filter((m) => {
      if (providerFilter !== 'all' && m.providerId !== providerFilter) return false;
      const provider = providerMap.get(m.providerId);
      if (protocolFilter !== 'all' && provider?.protocol !== protocolFilter) return false;
      if (statusFilter !== 'all' && m.healthStatus !== statusFilter) return false;
      if (favoritesOnly && !m.isFavorite) return false;
      if (!q) return true;
      return (
        m.modelKey.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        (provider?.name.toLowerCase().includes(q) ?? false)
      );
    });
  }, [allModels, search, providerFilter, protocolFilter, statusFilter, favoritesOnly, providerMap]);

  const functionalInViewCount = React.useMemo(
    () => baseFilteredModels.filter((m) => isFunctionalHealth(m.healthStatus)).length,
    [baseFilteredModels],
  );
  const hiddenNonFunctionalCount = showFunctionalOnly
    ? baseFilteredModels.length - functionalInViewCount
    : 0;

  const filteredModels = React.useMemo(() => {
    const list = showFunctionalOnly
      ? baseFilteredModels.filter((m) => isFunctionalHealth(m.healthStatus))
      : baseFilteredModels;

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'favorites':
          if (Boolean(a.isFavorite) !== Boolean(b.isFavorite)) {
            return a.isFavorite ? -1 : 1;
          }
          return a.modelKey.localeCompare(b.modelKey);
        case 'name_asc':
          return a.modelKey.localeCompare(b.modelKey);
        case 'latency_asc': {
          const al = a.latestTest?.totalLatencyMs ?? Number.MAX_SAFE_INTEGER;
          const bl = b.latestTest?.totalLatencyMs ?? Number.MAX_SAFE_INTEGER;
          return al - bl;
        }
        case 'status':
          return STATUS_ORDER[a.healthStatus] - STATUS_ORDER[b.healthStatus];
        case 'recent':
          return (b.lastUsedAt ?? b.updatedAt).localeCompare(a.lastUsedAt ?? a.updatedAt);
      }
    });
  }, [baseFilteredModels, showFunctionalOnly, sortBy]);

  const stats = React.useMemo(() => {
    let available = 0;
    let slow = 0;
    let unavailable = 0;
    const latencies: number[] = [];
    for (const m of filteredModels) {
      if (m.healthStatus === 'available') available += 1;
      else if (m.healthStatus === 'slow') slow += 1;
      else if (
        m.healthStatus === 'unavailable' ||
        m.healthStatus === 'auth_error' ||
        m.healthStatus === 'rate_limited' ||
        m.healthStatus === 'timeout'
      ) {
        unavailable += 1;
      }
      if (typeof m.latestTest?.totalLatencyMs === 'number') {
        latencies.push(m.latestTest.totalLatencyMs);
      }
    }
    const avgLatencyMs =
      latencies.length > 0
        ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length)
        : null;
    return { total: filteredModels.length, available, slow, unavailable, avgLatencyMs };
  }, [filteredModels]);

  useGSAP(
    () => {
      if (prefersReducedMotion() || filteredModels.length === 0) return;
      gsap.from('.mp-model-card', {
        y: 8,
        opacity: 0,
        duration: 0.22,
        stagger: 0.025,
        clearProps: 'transform,opacity',
      });
    },
    { dependencies: [filteredModels.length], scope: cardsGridRef },
  );

  const invalidateModels = async () => {
    await queryClient.invalidateQueries({ queryKey: ['models'] });
  };

  const refreshMutation = useMutation({
    mutationFn: async () => {
      const targetProviders =
        providerFilter !== 'all'
          ? providers.filter((p) => p.id === providerFilter)
          : providers.filter((p) => p.enabled);
      if (targetProviders.length === 0) {
        throw new Error('No enabled providers available to refresh.');
      }
      let totalFound = 0;
      for (const p of targetProviders) {
        const res = await discoverProviderModels(p.id);
        totalFound += res.models.length;
      }
      return totalFound;
    },
    onSuccess: async (count) => {
      await invalidateModels();
      onNotify?.({
        type: 'success',
        title: 'Models refreshed',
        message: `Synced ${count} models from connected providers.`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Refresh failed', message: (err as Error).message });
    },
  });

  const testSingleMutation = useMutation({
    mutationFn: (model: ModelWithHealth) => {
      setTestingModelId(model.id);
      return executeModelTest({
        providerId: model.providerId,
        modelId: model.id,
        modelKey: model.modelKey,
        testKind: 'chat_completion',
      });
    },
    onSuccess: async (res, model) => {
      await invalidateModels();
      if (detailModel?.id === model.id) {
        await queryClient.invalidateQueries({ queryKey: ['model-tests', model.id] });
      }
      onNotify?.({
        type: res.success ? 'success' : 'error',
        title: `${model.modelKey}: ${res.success ? 'Available' : 'Failed'}`,
        message: res.error?.message ?? `Latency ${formatLatencyMs(res.totalLatencyMs)}`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Model test failed', message: (err as Error).message });
    },
    onSettled: () => setTestingModelId(null),
  });

  const batchTestMutation = useMutation({
    mutationFn: (modelsToTest: ModelWithHealth[]) =>
      executeModelBatchTest({
        items: modelsToTest.map((m) => ({
          providerId: m.providerId,
          modelId: m.id,
          modelKey: m.modelKey,
          testKind: 'chat_completion',
        })),
      }),
    onSuccess: async (res) => {
      await invalidateModels();
      onNotify?.({
        type: res.failed === 0 ? 'success' : 'warning',
        title: 'Batch test complete',
        message: `${res.succeeded} succeeded, ${res.failed} failed out of ${res.total}.`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Batch test failed', message: (err as Error).message });
    },
  });

  const favoriteMutation = useMutation({
    mutationFn: (model: ModelWithHealth) => toggleModelFavoriteRecord(model.id, !model.isFavorite),
    onSuccess: async () => {
      await invalidateModels();
    },
  });

  const createManualMutation = useMutation({
    mutationFn: () =>
      createManualModelRecord({
        providerId: manualProviderId,
        modelKey: manualModelKey.trim(),
        displayName: manualDisplayName.trim() || manualModelKey.trim(),
      }),
    onSuccess: async (model) => {
      setManualModalOpen(false);
      setManualModelKey('');
      setManualDisplayName('');
      await invalidateModels();
      onNotify?.({ type: 'success', title: 'Model added', message: model.modelKey });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Failed to add model', message: (err as Error).message });
    },
  });

  const deleteModelMutation = useMutation({
    mutationFn: (id: string) => deleteModelRecord(id),
    onSuccess: async () => {
      setDetailModel(null);
      await invalidateModels();
      onNotify?.({ type: 'info', title: 'Model removed' });
    },
  });

  const pruneDeadMutation = useMutation({
    mutationFn: () =>
      pruneUnavailableModels({
        providerId: providerFilter !== 'all' ? providerFilter : undefined,
      }),
    onSuccess: async (res) => {
      await invalidateModels();
      onNotify?.({
        type: 'success',
        title: `Pruned ${res.prunedCount} dead model${res.prunedCount === 1 ? '' : 's'}`,
        message: `${res.remainingCount} model(s) remaining.`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Prune failed', message: (err as Error).message });
    },
  });

  const syncFunctionalMutation = useMutation({
    mutationFn: async () => {
      if (providerFilter !== 'all') {
        const res = await syncProviderFunctionalModels(providerFilter, {
          testAll: true,
          pruneDead: true,
        });
        return {
          functionalCount: res.functionalModels.length,
          testedCount: res.testedCount,
          removedCount: res.removedCount,
        };
      }
      const res = await syncAllFunctionalModels({ pruneDead: true });
      return {
        functionalCount: res.functionalCount,
        testedCount: res.testedCount,
        removedCount: res.removedCount,
      };
    },
    onSuccess: async (res) => {
      await invalidateModels();
      onNotify?.({
        type: 'success',
        title: 'Functional model sync complete',
        message: `${res.functionalCount} functional · ${res.removedCount} dead pruned (${res.testedCount} tested).`,
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Functional sync failed',
        message: (err as Error).message,
      });
    },
  });

  /**
   * Resolves the provider's default credential — only after the user opts
   * into "Include API key" in the copy panel, never on render.
   */
  const resolveApiKey = React.useCallback(
    async (providerId: string): Promise<string> => {
      const detail = await fetchProviderDetail(providerId);
      const cred = detail.credentials?.find((c) => c.isDefault) ?? detail.credentials?.[0];
      if (!cred) {
        throw new Error('This provider has no stored credential.');
      }
      return copyProviderCredentialSecret(providerId, cred.id);
    },
    [],
  );

  const persistActiveModel = (providerId: string, modelKey: string) => {
    setSelectedTarget({ providerId, modelKey });
    onSelectActiveModel?.(providerId, modelKey);
    void updateSettings({
      activeProviderId: providerId,
      activeModelKey: modelKey,
    })
      .then((updated) => queryClient.setQueryData(['settings'], updated))
      .catch(() => undefined);
  };

  const handleSelectAndChat = (model: ModelWithHealth) => {
    persistActiveModel(model.providerId, model.modelKey);
    setWorkspaceMode('chat');
    setPanelOpen(true);
  };

  const handleOpenCompare = () => {
    const selectedModels = allModels.filter((m) => checkedIds.has(m.id));
    if (selectedModels.length >= 2 && selectedModels.length <= 4) {
      setCompareTargetsOverride(
        selectedModels.map((m) => ({ providerId: m.providerId, modelKey: m.modelKey })),
      );
    } else if (filteredModels.length >= 2) {
      setCompareTargetsOverride(
        filteredModels.slice(0, 2).map((m) => ({ providerId: m.providerId, modelKey: m.modelKey })),
      );
    }
    setWorkspaceMode('compare');
    setPanelOpen(true);
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const checkedModelsList = filteredModels.filter((m) => checkedIds.has(m.id));
  const openTester = () => {
    if (onOpenTester) onOpenTester();
    else onNavigate?.('tester');
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      {/* Page Header & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-fg">
            Models & Interactive Chat
          </h1>
          <p className="text-xs text-fg-secondary">
            Pick any model card to inspect health & latency or start chatting immediately right beside the deck.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={refreshMutation.isPending || providers.length === 0}
            onClick={() => refreshMutation.mutate()}
          >
            {refreshMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </Button>
          {checkedModelsList.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              disabled={batchTestMutation.isPending}
              onClick={() => batchTestMutation.mutate(checkedModelsList)}
            >
              <Play className="h-3.5 w-3.5" />
              Test Selected ({checkedModelsList.length})
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={batchTestMutation.isPending || filteredModels.length === 0}
            onClick={() => batchTestMutation.mutate(filteredModels)}
          >
            <Zap className="h-3.5 w-3.5 text-warning" />
            Test All
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={syncFunctionalMutation.isPending || providers.length === 0}
            onClick={() => syncFunctionalMutation.mutate()}
          >
            {syncFunctionalMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-success" />
            )}
            Test & Sync Functional
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pruneDeadMutation.isPending || allModels.length === 0}
            onClick={() => pruneDeadMutation.mutate()}
          >
            <Trash2 className="h-3.5 w-3.5 text-danger" />
            Prune Dead
          </Button>
          <Button
            size="sm"
            variant={workspaceMode === 'compare' && panelOpen ? 'default' : 'outline'}
            disabled={allModels.length < 2}
            onClick={handleOpenCompare}
          >
            <Columns2 className="h-3.5 w-3.5" />
            {checkedModelsList.length >= 2 && checkedModelsList.length <= 4
              ? `Compare (${checkedModelsList.length})`
              : 'Compare (2–4)'}
          </Button>
          <Button
            size="sm"
            disabled={providers.length === 0}
            onClick={() => setManualModalOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Model ID
          </Button>
        </div>
      </div>

      {/* Stats Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        <Card>
          <CardContent className="px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">Total</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-fg">{stats.total}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">Available</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-success">
              {stats.available}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">Slow</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-warning">
              {stats.slow}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">Unavailable</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-danger">
              {stats.unavailable}
            </div>
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardContent className="px-3.5 py-2.5">
            <div className="text-[11px] uppercase tracking-wider text-fg-muted">Avg Latency</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-fg">
              {formatLatencyMs(stats.avgLatencyMs)}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Row */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-48">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
            <Input
              aria-label="Search models"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search model ID, name, or provider..."
              className="h-8 pl-8 text-xs"
            />
          </div>

          <Select
            aria-label="Filter by provider"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            className="h-8 w-36 text-xs"
          >
            <option value="all">All Providers</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>

          <Select
            aria-label="Filter by protocol"
            value={protocolFilter}
            onChange={(e) => setProtocolFilter(e.target.value as ProtocolFamily | 'all')}
            className="h-8 w-36 text-xs"
          >
            <option value="all">All Protocols</option>
            {Object.entries(PROTOCOL_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>

          <Select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ModelHealthStatus | 'all')}
            className="h-8 w-32 text-xs"
          >
            <option value="all">All Statuses</option>
            <option value="available">Available</option>
            <option value="slow">Slow</option>
            <option value="unavailable">Unavailable</option>
            <option value="auth_error">Auth Error</option>
            <option value="rate_limited">Rate Limited</option>
            <option value="timeout">Timeout</option>
            <option value="unknown">Untested</option>
          </Select>

          <Select
            aria-label="Sort models"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="h-8 w-36 text-xs"
          >
            <option value="favorites">Favorites First</option>
            <option value="name_asc">Name (A-Z)</option>
            <option value="latency_asc">Lowest Latency</option>
            <option value="status">Health Status</option>
            <option value="recent">Recently Used</option>
          </Select>

          <Button
            size="sm"
            variant={favoritesOnly ? 'default' : 'outline'}
            onClick={() => setFavoritesOnly((v) => !v)}
          >
            <Star className={cn('h-3.5 w-3.5', favoritesOnly && 'fill-current')} />
            Favorites
          </Button>
        </CardContent>
      </Card>

      {/* Empty State vs Card Deck + Split Chat */}
      {!modelsQuery.isLoading && allModels.length === 0 ? (
        <Card className="border-dashed border-border-strong">
          <CardContent className="p-8 text-center space-y-3">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-border-strong bg-elevated text-accent">
              <Cpu className="h-5 w-5" />
            </div>
            <h2 className="font-display text-base font-semibold text-fg">
              No Models Discovered Yet
            </h2>
            <p className="mx-auto max-w-md text-xs text-fg-secondary leading-relaxed">
              Run Quick Connect in the API Tester to automatically detect your provider protocol, fetch models, and measure latency — or add a manual model ID.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button onClick={openTester}>
                <Zap className="h-3.5 w-3.5" />
                Open API Tester
              </Button>
              {providers.length > 0 && (
                <Button variant="outline" onClick={() => setManualModalOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Add Model ID
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Model Cards Deck */}
          {(!panelOpen || !panelExpanded) && (
            <div
              ref={cardsGridRef}
              className={cn(
                panelOpen ? 'hidden lg:block lg:col-span-5' : 'lg:col-span-12',
              )}
            >
              {/* Functional Only | All Sidebar Pill */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2">
                <div
                  role="group"
                  aria-label="Model availability view"
                  className="inline-flex items-center rounded-lg border border-border bg-elevated p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={showFunctionalOnly}
                    onClick={() => {
                      setStatusFilter('all');
                      setFunctionalFilterMode('functional');
                    }}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                      showFunctionalOnly
                        ? 'bg-accent text-accent-fg shadow-2xs'
                        : 'text-fg-secondary hover:text-fg',
                    )}
                  >
                    Functional Only ({functionalInViewCount})
                  </button>
                  <button
                    type="button"
                    aria-pressed={!showFunctionalOnly}
                    onClick={() => setFunctionalFilterMode('all')}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                      !showFunctionalOnly
                        ? 'bg-surface text-fg shadow-2xs border border-border'
                        : 'text-fg-secondary hover:text-fg',
                    )}
                  >
                    All ({baseFilteredModels.length})
                  </button>
                </div>

                {hiddenNonFunctionalCount > 0 ? (
                  <span className="text-[11px] text-fg-muted tabular-nums">
                    {functionalInViewCount} functional · {hiddenNonFunctionalCount} dead/untested hidden
                  </span>
                ) : (
                  <span className="text-[11px] text-fg-muted tabular-nums">
                    Showing {filteredModels.length} model{filteredModels.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>

              {filteredModels.length === 0 ? (
                <Card>
                  <CardContent className="p-8 text-center text-xs text-fg-muted">
                    No models match the active filters.
                  </CardContent>
                </Card>
              ) : (
                <div
                  className={cn(
                    'grid gap-3',
                    panelOpen
                      ? 'grid-cols-1 max-h-[720px] overflow-y-auto pr-1'
                      : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3',
                  )}
                >
                  {filteredModels.map((model) => {
                    const provider = providerMap.get(model.providerId);
                    const meta = getHealthBadgeMeta(model.healthStatus);
                    const isTesting = testingModelId === model.id;
                    const isSelected =
                      selectedTarget.providerId === model.providerId &&
                      selectedTarget.modelKey === model.modelKey;

                    return (
                      <div
                        key={model.id}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        aria-label={`Model card ${model.modelKey}`}
                        onClick={() => handleSelectAndChat(model)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectAndChat(model);
                          }
                        }}
                        className={cn(
                          'mp-model-card group rounded-xl border bg-surface p-4 text-left transition-all cursor-pointer shadow-[var(--mp-shadow-card)]',
                          isSelected
                            ? 'ring-2 ring-accent border-accent bg-accent-soft/30'
                            : 'border-border hover:border-border-strong hover:bg-elevated/40',
                        )}
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                aria-label={`Select ${model.modelKey}`}
                                checked={checkedIds.has(model.id)}
                                onClick={(e) => e.stopPropagation()}
                                onChange={() => toggleChecked(model.id)}
                                className="mt-1 accent-accent cursor-pointer"
                              />
                              <div className="min-w-0">
                                <div className="font-mono text-sm font-semibold text-fg break-all">
                                  {model.modelKey}
                                </div>
                                {model.displayName !== model.modelKey && (
                                  <div className="text-[11px] text-fg-muted truncate">
                                    {model.displayName}
                                  </div>
                                )}
                                <div className="mt-0.5 text-xs text-fg-secondary truncate">
                                  {provider?.name ?? 'Unknown Provider'}
                                </div>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                favoriteMutation.mutate(model);
                              }}
                              aria-label={`Favorite ${model.modelKey}`}
                              className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-warning cursor-pointer"
                            >
                              <Star
                                className={cn(
                                  'h-4 w-4',
                                  model.isFavorite && 'fill-warning text-warning',
                                )}
                              />
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={meta.variant}>
                              <span className={cn('h-1.5 w-1.5 rounded-full', meta.dotClass)} />
                              {meta.label}
                            </Badge>
                            {provider && (
                              <Badge variant="mono">{PROTOCOL_LABELS[provider.protocol]}</Badge>
                            )}
                            {isSelected && (
                              <Badge variant="accent">
                                <Check className="h-3 w-3" />
                                Active
                              </Badge>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-elevated/60 px-3 py-2 text-[11px] tabular-nums">
                            <div>
                              <span className="text-fg-muted">Latency: </span>
                              <span className="font-mono font-medium text-fg">
                                {formatLatencyMs(model.latestTest?.totalLatencyMs)}
                              </span>
                            </div>
                            <div>
                              <span className="text-fg-muted">TTFT: </span>
                              <span className="font-mono font-medium text-fg">
                                {formatLatencyMs(model.latestTest?.ttftMs)}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border pt-2.5">
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectAndChat(model);
                              }}
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                              Select & Chat
                            </Button>
                            <div className="flex items-center gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isTesting}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  testSingleMutation.mutate(model);
                                }}
                              >
                                <RefreshCw
                                  className={cn('h-3 w-3', isTesting && 'animate-spin')}
                                />
                                Test
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDetailModel(model);
                                }}
                              >
                                <Info className="h-3 w-3" />
                                Details
                              </Button>
                              <div onClick={(e) => e.stopPropagation()}>
                                <CopyConnectionPopover
                                  input={{
                                    providerName: provider?.name ?? null,
                                    presetId: provider?.presetId ?? null,
                                    protocol: provider ? PROTOCOL_LABELS[provider.protocol] : null,
                                    baseUrl: provider?.baseUrl ?? '',
                                    modelKey: model.modelKey,
                                    customHeaders: provider?.customHeaders,
                                  }}
                                  resolveApiKey={() => resolveApiKey(model.providerId)}
                                  disabled={!provider}
                                  onNotify={onNotify}
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Integrated Live Chat / Compare Split Workspace */}
          {panelOpen && (
            <section
              aria-label="Integrated model chat workspace"
              className={cn(
                'flex h-[680px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-[var(--mp-shadow-card)]',
                panelExpanded ? 'lg:col-span-12' : 'lg:col-span-7',
              )}
            >
              {/* Workspace Split Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/60 px-3.5 py-2">
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPanelOpen(false)}
                    className="lg:hidden"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to Model Cards
                  </Button>
                  <div
                    role="tablist"
                    aria-label="Chat or Compare mode"
                    className="inline-flex items-center rounded-md border border-border bg-surface p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={workspaceMode === 'chat'}
                      onClick={() => setWorkspaceMode('chat')}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors',
                        workspaceMode === 'chat'
                          ? 'bg-accent text-accent-fg'
                          : 'text-fg-secondary hover:text-fg',
                      )}
                    >
                      <MessageSquare className="h-3 w-3" />
                      Chat
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={workspaceMode === 'compare'}
                      onClick={() => setWorkspaceMode('compare')}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors',
                        workspaceMode === 'compare'
                          ? 'bg-accent text-accent-fg'
                          : 'text-fg-secondary hover:text-fg',
                      )}
                    >
                      <Columns2 className="h-3 w-3" />
                      Compare (2–4)
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setPanelExpanded((v) => !v)}
                    aria-label={panelExpanded ? 'Show model cards' : 'Expand chat workspace'}
                    className="hidden lg:inline-flex"
                  >
                    {panelExpanded ? (
                      <>
                        <Minimize2 className="h-3.5 w-3.5" />
                        Show Model Cards
                      </>
                    ) : (
                      <>
                        <Maximize2 className="h-3.5 w-3.5" />
                        Expand
                      </>
                    )}
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setPanelOpen(false);
                      setPanelExpanded(false);
                    }}
                    aria-label="Close chat panel"
                    className="rounded p-1 text-fg-muted hover:bg-surface hover:text-fg cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {workspaceMode === 'chat' ? (
                  <IndividualChatPanel
                    providers={providers}
                    models={allModels}
                    prompts={prompts}
                    configurations={configurations}
                    activeProviderId={selectedTarget.providerId}
                    activeModelKey={selectedTarget.modelKey}
                    compactSplit={!panelExpanded}
                    onSelectActiveModel={persistActiveModel}
                    onNotify={onNotify}
                  />
                ) : (
                  <MultiModelComparePanel
                    providers={providers}
                    models={allModels}
                    initialTargets={compareTargetsOverride}
                    onNotify={onNotify}
                  />
                )}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Model Details Modal/Drawer */}
      {detailModel && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Model Details Drawer"
          className="fixed inset-0 z-50 flex items-center justify-end bg-black/40"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailModel(null);
          }}
        >
          <aside className="flex h-full w-full max-w-md flex-col border-l border-border-strong bg-surface p-5 space-y-4 overflow-y-auto shadow-xl">
            <div className="flex items-start justify-between gap-2 border-b border-border pb-3">
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-fg-muted">
                  Model Details
                </div>
                <h3 className="mt-1 font-mono text-sm font-semibold text-fg break-all">
                  {detailModel.modelKey}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailModel(null)}
                aria-label="Close details drawer"
                className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {(() => {
              const provider = providerMap.get(detailModel.providerId);
              const meta = getHealthBadgeMeta(detailModel.healthStatus);
              return (
                <div className="space-y-4 text-xs flex-1">
                  <div className="rounded-lg border border-border bg-elevated/60 p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-fg-muted">Health</span>
                      <Badge variant={meta.variant}>{meta.label}</Badge>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-fg-muted">Provider</span>
                      <span className="font-medium text-fg">{provider?.name ?? 'Unknown'}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-fg-muted">Protocol</span>
                      <span className="font-mono text-fg">
                        {provider ? PROTOCOL_LABELS[provider.protocol] : '—'}
                      </span>
                    </div>
                    <div className="space-y-0.5 pt-1">
                      <div className="text-fg-muted">Base URL</div>
                      <div className="font-mono text-[11px] text-fg-secondary break-all">
                        {provider?.baseUrl ?? '—'}
                      </div>
                    </div>
                  </div>

                  {detailModel.latestTest?.error && (
                    <div className="rounded-lg border border-danger/40 bg-danger-soft p-3 space-y-1">
                      <div className="font-semibold text-danger">
                        Last Error ({detailModel.latestTest.error.category})
                      </div>
                      <div className="text-fg">{detailModel.latestTest.error.message}</div>
                      {detailModel.latestTest.error.remediationHint && (
                        <div className="text-fg-secondary">
                          Hint: {detailModel.latestTest.error.remediationHint}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                      Test History
                    </div>
                    {testsHistoryQuery.isLoading ? (
                      <div className="text-fg-muted">Loading test history...</div>
                    ) : (testsHistoryQuery.data?.length ?? 0) === 0 ? (
                      <div className="text-fg-muted">No tests recorded for this model yet.</div>
                    ) : (
                      <div className="max-h-60 overflow-y-auto divide-y divide-border rounded-lg border border-border">
                        {testsHistoryQuery.data!.map((t) => (
                          <div key={t.id} className="p-2.5 space-y-1">
                            <div className="flex items-center justify-between">
                              <Badge variant={t.success ? 'success' : 'danger'}>
                                {t.success ? 'Pass' : t.error?.category ?? 'Fail'}
                              </Badge>
                              <span className="tabular-nums text-fg-muted">
                                {formatRelativeTime(t.createdAt)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-fg-secondary tabular-nums">
                              <span>Latency: {formatLatencyMs(t.totalLatencyMs)}</span>
                              <span>TTFT: {formatLatencyMs(t.ttftMs)}</span>
                            </div>
                            {t.error && (
                              <div className="text-[11px] text-danger">{t.error.message}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <Button
                      size="sm"
                      className="flex-1"
                      onClick={() => {
                        handleSelectAndChat(detailModel);
                        setDetailModel(null);
                      }}
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Select & Chat
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => testSingleMutation.mutate(detailModel)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Test
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="Delete model"
                      onClick={() => deleteModelMutation.mutate(detailModel.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-danger" />
                    </Button>
                  </div>
                </div>
              );
            })()}
          </aside>
        </div>
      )}

      {/* Add Manual Model Modal */}
      {manualModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add Manual Model"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setManualModalOpen(false);
          }}
        >
          <Card className="w-full max-w-md border-border-strong bg-surface">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Add Model ID Manually</CardTitle>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                aria-label="Close manual model modal"
                className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="space-y-1">
                <label htmlFor="manual-provider" className="font-medium text-fg-secondary">
                  Provider
                </label>
                <Select
                  id="manual-provider"
                  value={manualProviderId}
                  onChange={(e) => setManualProviderId(e.target.value)}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <label htmlFor="manual-model-key" className="font-medium text-fg-secondary">
                  Model ID
                </label>
                <Input
                  id="manual-model-key"
                  value={manualModelKey}
                  onChange={(e) => setManualModelKey(e.target.value)}
                  placeholder="e.g. gpt-4o or claude-3-7-sonnet-latest"
                  className="font-mono text-xs"
                  autoFocus
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="manual-display-name" className="font-medium text-fg-secondary">
                  Display Name <span className="text-fg-muted">(optional)</span>
                </label>
                <Input
                  id="manual-display-name"
                  value={manualDisplayName}
                  onChange={(e) => setManualDisplayName(e.target.value)}
                  placeholder="Optional friendly label"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="ghost" size="sm" onClick={() => setManualModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={
                    !manualProviderId || !manualModelKey.trim() || createManualMutation.isPending
                  }
                  onClick={() => createManualMutation.mutate()}
                >
                  Save Model
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
