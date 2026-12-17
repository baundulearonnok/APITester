import type {
  AppSettings,
  ConfigurationExportBundle,
  ConfigurationProfile,
  ModelWithHealth,
  PromptTemplate,
  ProtocolFamily,
  UpdateAppSettingsInput,
} from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertOctagon,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Download,
  Globe,
  KeyRound,
  Layers,
  Moon,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Server,
  Settings2,
  Shield,
  ShieldAlert,
  Star,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import * as React from 'react';
import { API_REQUEST_PRESETS } from '@/components/chat/ParameterPanel';
import { ConfigConnectionsTab } from '@/components/config/ConfigConnectionsTab';
import { LatencyChart } from '@/components/diagnostics/LatencyChart';
import { RequestInspector } from '@/components/diagnostics/RequestInspector';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Select,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@/components/ui';
import {
  type ProviderWithCreds,
  type StudioPageProps,
  activateConfiguration,
  addProviderCred,
  clearDiagnosticsLogs,
  copyProviderCredentialSecret,
  createConfiguration,
  createPrompt,
  deleteConfiguration,
  deletePrompt,
  duplicateConfiguration,
  exportConfigurations,
  fetchConfigurations,
  fetchDiagnosticsLogs,
  fetchDiagnosticsSummary,
  fetchModels,
  fetchPrompts,
  fetchProviderDetail,
  fetchProviders,
  fetchSettings,
  importConfigurations,
  rotateProviderCred,
  syncAllFunctionalModels,
  updateConfiguration,
  updatePrompt,
  updateProviderRecord,
  updateSettings,
} from '@/lib/api-studio';
import { formatLatencyMs, formatTokenCount } from '@/lib/utils';
import {
  formatRelativeTime,
  getHealthBadgeMeta,
  PROTOCOL_LABELS,
} from '@/lib/workbench-utils';
import { useUiStore } from '@/stores/ui-store';

function resolveEndpointForProtocol(protocol?: ProtocolFamily | null): string {
  switch (protocol) {
    case 'openai_compatible':
      return '/chat/completions';
    case 'openai_responses':
      return '/responses';
    case 'anthropic_messages':
      return '/messages';
    case 'google_gemini':
      return '/models';
    case 'ollama':
      return '/api/chat';
    case 'azure_openai':
      return '/chat/completions';
    default:
      return '/chat/completions';
  }
}

function downloadJsonFile(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ConfigPage({
  activeProviderId: propProviderId,
  activeModelKey: propModelKey,
  activeConfigurationId: propActiveConfigId,
  onSelectActiveModel,
  onNavigate,
  onNotify,
}: StudioPageProps) {
  const queryClient = useQueryClient();
  const { setTheme } = useUiStore();

  const [subTab, setSubTab] = React.useState<
    'overview' | 'connections' | 'diagnostics' | 'preferences'
  >('overview');
  const [protocolTab, setProtocolTab] = React.useState<
    'all' | 'openai_compatible' | 'openai_responses' | 'anthropic_messages'
  >('all');

  // Hero quick-edit states
  const [baseUrlDraft, setBaseUrlDraft] = React.useState('');
  const [editingBaseUrl, setEditingBaseUrl] = React.useState(false);
  const [keyModalOpen, setKeyModalOpen] = React.useState(false);
  const [newKeySecret, setNewKeySecret] = React.useState('');
  const [copiedActiveKey, setCopiedActiveKey] = React.useState(false);
  const [copyingActiveKey, setCopyingActiveKey] = React.useState(false);
  const [openAiProtocolDraft, setOpenAiProtocolDraft] = React.useState<ProtocolFamily>('openai_compatible');
  const [openAiVersionDraft, setOpenAiVersionDraft] = React.useState('');
  const [openAiOrgDraft, setOpenAiOrgDraft] = React.useState('');
  const [anthropicVersionDraft, setAnthropicVersionDraft] = React.useState('2023-06-01');

  // Profile editor state
  const [editingProfileId, setEditingProfileId] = React.useState<string | null>(null);
  const [profileName, setProfileName] = React.useState('');
  const [profileDesc, setProfileDesc] = React.useState('');
  const [profileProviderId, setProfileProviderId] = React.useState('');
  const [profileModelKey, setProfileModelKey] = React.useState('');
  const [profileSystemPrompt, setProfileSystemPrompt] = React.useState('');
  const [profileTemp, setProfileTemp] = React.useState(0.7);
  const [profileMaxTokens, setProfileMaxTokens] = React.useState(2048);

  // Export & Secret guard
  const [includeSecretsOnExport, setIncludeSecretsOnExport] = React.useState(false);
  const [secretExportConfirmOpen, setSecretExportConfirmOpen] = React.useState(false);
  const [importText, setImportText] = React.useState('');
  const [showImportBox, setShowImportBox] = React.useState(false);

  // Prompt Library editor state
  const [editingPromptId, setEditingPromptId] = React.useState<string | null>(null);
  const [promptTitle, setPromptTitle] = React.useState('');
  const [promptCategory, setPromptCategory] = React.useState('general');
  const [promptDesc, setPromptDesc] = React.useState('');
  const [promptSystem, setPromptSystem] = React.useState('');
  const [promptUser, setPromptUser] = React.useState('');
  const [promptVars, setPromptVars] = React.useState('');
  const [promptFavorite, setPromptFavorite] = React.useState(false);

  // Diagnostics log selection
  const [selectedLogId, setSelectedLogId] = React.useState<string | null>(null);

  // Preferences state
  const hydratedPrefsRef = React.useRef(false);
  const [prefsDraft, setPrefsDraft] = React.useState<UpdateAppSettingsInput>({
    theme: 'light',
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
    healthCheckIntervalMinutes: 0,
    pruneDeadModelsOnTest: false,
  });

  // Queries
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

  const configsQuery = useQuery({
    queryKey: ['configurations'],
    queryFn: fetchConfigurations,
    retry: 1,
  });

  const promptsQuery = useQuery({
    queryKey: ['prompts'],
    queryFn: () => fetchPrompts(),
    retry: 1,
  });

  const summaryQuery = useQuery({
    queryKey: ['diagnostics', 'summary'],
    queryFn: fetchDiagnosticsSummary,
    retry: 1,
  });

  const logsQuery = useQuery({
    queryKey: ['diagnostics', 'logs'],
    queryFn: () => fetchDiagnosticsLogs({ limit: 100 }),
    retry: 1,
  });

  const configs = configsQuery.data ?? [];
  const providers = (providersQuery.data ?? []) as ProviderWithCreds[];
  const models = modelsQuery.data?.models ?? [];
  const prompts = promptsQuery.data ?? [];
  const summary = summaryQuery.data;
  const logs = logsQuery.data?.logs ?? [];

  const activeConfigId =
    propActiveConfigId ??
    settingsQuery.data?.activeConfigurationId ??
    configs.find((c) => c.isDefault)?.id;
  const activeConfig = configs.find((c) => c.id === activeConfigId) ?? null;

  const activeProviderId =
    propProviderId ??
    activeConfig?.providerId ??
    settingsQuery.data?.activeProviderId ??
    providers[0]?.id ??
    null;
  const activeProvider = providers.find((p) => p.id === activeProviderId) ?? null;

  const activeProviderDetailQuery = useQuery({
    queryKey: ['provider-detail', activeProvider?.id],
    queryFn: () => fetchProviderDetail(activeProvider!.id),
    enabled: Boolean(activeProvider?.id),
    retry: 1,
  });

  // OpenAI & Anthropic providers for version rows
  const openAiProvider = React.useMemo(() => {
    if (
      activeProvider &&
      (activeProvider.protocol === 'openai_compatible' ||
        activeProvider.protocol === 'openai_responses' ||
        activeProvider.protocol === 'azure_openai')
    ) {
      return activeProvider;
    }
    return (
      providers.find(
        (p) =>
          p.protocol === 'openai_compatible' ||
          p.protocol === 'openai_responses' ||
          p.protocol === 'azure_openai',
      ) ?? null
    );
  }, [activeProvider, providers]);

  const anthropicProvider = React.useMemo(() => {
    if (activeProvider && activeProvider.protocol === 'anthropic_messages') {
      return activeProvider;
    }
    return providers.find((p) => p.protocol === 'anthropic_messages') ?? null;
  }, [activeProvider, providers]);

  // Last tested model computed from real model test results
  const lastTestedModel: ModelWithHealth | null = React.useMemo(() => {
    const tested = models.filter((m) => Boolean(m.latestTest?.createdAt));
    if (tested.length > 0) {
      return [...tested].sort((a, b) =>
        (b.latestTest?.createdAt ?? '').localeCompare(a.latestTest?.createdAt ?? ''),
      )[0]!;
    }
    const activeKey = propModelKey ?? activeConfig?.modelKey ?? settingsQuery.data?.activeModelKey;
    if (activeKey) {
      return models.find((m) => m.modelKey === activeKey) ?? null;
    }
    return null;
  }, [activeConfig?.modelKey, models, propModelKey, settingsQuery.data?.activeModelKey]);

  const lastTestedProvider = lastTestedModel
    ? providers.find((p) => p.id === lastTestedModel.providerId) ?? null
    : activeProvider;

  // Sync hero drafts
  React.useEffect(() => {
    if (activeProvider) {
      setBaseUrlDraft(activeProvider.baseUrl);
    }
  }, [activeProvider]);

  React.useEffect(() => {
    if (openAiProvider) {
      setOpenAiProtocolDraft(openAiProvider.protocol);
      setOpenAiVersionDraft(openAiProvider.apiVersion ?? '');
      setOpenAiOrgDraft(openAiProvider.organizationId ?? '');
    }
  }, [openAiProvider]);

  React.useEffect(() => {
    if (anthropicProvider) {
      setAnthropicVersionDraft(anthropicProvider.apiVersion ?? '2023-06-01');
    }
  }, [anthropicProvider]);

  // Sync Preferences draft from /api/settings
  React.useEffect(() => {
    if (!settingsQuery.data || hydratedPrefsRef.current) return;
    hydratedPrefsRef.current = true;
    const s = settingsQuery.data;
    setPrefsDraft({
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
      healthCheckIntervalMinutes: s.healthCheckIntervalMinutes ?? 0,
      pruneDeadModelsOnTest: s.pruneDeadModelsOnTest ?? false,
    });
    if (s.theme === 'dark' || s.theme === 'light') {
      setTheme(s.theme);
    }
  }, [setTheme, settingsQuery.data]);

  // Mutations
  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['providers'] }),
      queryClient.invalidateQueries({ queryKey: ['configurations'] }),
      queryClient.invalidateQueries({ queryKey: ['models'] }),
      queryClient.invalidateQueries({ queryKey: ['settings'] }),
    ]);
  };

  const updateProviderMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateProviderRecord>[1] }) =>
      updateProviderRecord(id, data),
    onSuccess: async () => {
      setEditingBaseUrl(false);
      await refreshAll();
      onNotify?.({ type: 'success', title: 'Provider settings updated' });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Update failed', message: (err as Error).message });
    },
  });

  const rotateActiveKeyMutation = useMutation({
    mutationFn: async () => {
      if (!activeProvider || !newKeySecret.trim()) return;
      const creds = activeProviderDetailQuery.data?.credentials ?? [];
      const defaultCred = creds.find((c) => c.isDefault) ?? creds[0];
      if (defaultCred) {
        return rotateProviderCred(activeProvider.id, defaultCred.id, newKeySecret.trim());
      }
      return addProviderCred(activeProvider.id, {
        label: 'Default',
        secret: newKeySecret.trim(),
        isDefault: true,
      });
    },
    onSuccess: async () => {
      setKeyModalOpen(false);
      setNewKeySecret('');
      await queryClient.invalidateQueries({ queryKey: ['providers'] });
      if (activeProvider?.id) {
        await queryClient.invalidateQueries({ queryKey: ['provider-detail', activeProvider.id] });
      }
      onNotify?.({ type: 'success', title: 'API key updated securely' });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Key update failed', message: (err as Error).message });
    },
  });

  const createProfileMutation = useMutation({
    mutationFn: createConfiguration,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['configurations'] });
      resetProfileForm();
      onNotify?.({ type: 'success', title: 'Configuration profile saved' });
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateConfiguration>[1] }) =>
      updateConfiguration(id, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['configurations'] });
      resetProfileForm();
      onNotify?.({ type: 'success', title: 'Configuration profile updated' });
    },
  });

  const activateMutation = useMutation({
    mutationFn: activateConfiguration,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['configurations'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      if (res.configuration.providerId && res.configuration.modelKey) {
        onSelectActiveModel?.(res.configuration.providerId, res.configuration.modelKey);
      }
      onNotify?.({ type: 'success', title: `Activated: ${res.configuration.name}` });
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: duplicateConfiguration,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['configurations'] });
      onNotify?.({ type: 'success', title: 'Configuration duplicated' });
    },
  });

  const deleteConfigMutation = useMutation({
    mutationFn: deleteConfiguration,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['configurations'] });
      onNotify?.({ type: 'info', title: 'Configuration deleted' });
    },
  });

  const importMutation = useMutation({
    mutationFn: importConfigurations,
    onSuccess: (res) => {
      void refreshAll();
      setShowImportBox(false);
      setImportText('');
      onNotify?.({
        type: 'success',
        title: 'Bundle imported',
        message: `Imported ${res.importedConfigurations ?? 0} profiles and ${res.importedProviders ?? 0} providers.`,
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Import validation failed',
        message: (err as Error).message,
      });
    },
  });

  const savePromptMutation = useMutation({
    mutationFn: async () => {
      const variables = promptVars
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      const payload = {
        title: promptTitle.trim(),
        category: promptCategory.trim() || 'general',
        description: promptDesc.trim() || null,
        systemPrompt: promptSystem.trim() || null,
        userPrompt: promptUser,
        variables,
        tags: [],
        isFavorite: promptFavorite,
      };
      if (editingPromptId) {
        return updatePrompt(editingPromptId, payload);
      }
      return createPrompt(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['prompts'] });
      resetPromptForm();
      onNotify?.({ type: 'success', title: 'Prompt template saved' });
    },
  });

  const deletePromptMutation = useMutation({
    mutationFn: deletePrompt,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['prompts'] });
      onNotify?.({ type: 'info', title: 'Prompt template deleted' });
    },
  });

  const clearLogsMutation = useMutation({
    mutationFn: () => clearDiagnosticsLogs(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['diagnostics'] });
      setSelectedLogId(null);
      onNotify?.({ type: 'success', title: 'Request logs cleared' });
    },
  });

  const savePrefsMutation = useMutation({
    mutationFn: (payload: UpdateAppSettingsInput) => updateSettings(payload),
    onSuccess: (updated: AppSettings) => {
      hydratedPrefsRef.current = false;
      queryClient.setQueryData(['settings'], updated);
      if (updated.theme === 'dark' || updated.theme === 'light') {
        setTheme(updated.theme);
      }
      onNotify?.({
        type: 'success',
        title: 'Preferences saved',
        message: 'Workbench settings synced to local SQLite.',
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Failed to save preferences', message: (err as Error).message });
    },
  });

  const syncAllFunctionalMutation = useMutation({
    mutationFn: () =>
      syncAllFunctionalModels({
        pruneDead: Boolean(prefsDraft.pruneDeadModelsOnTest),
      }),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ['models'] });
      onNotify?.({
        type: 'success',
        title: 'Functional model sync complete',
        message: `${res.functionalCount} functional across ${res.providersSynced} provider(s) · ${res.removedCount} dead removed.`,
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

  const defaultActiveCred =
    activeProviderDetailQuery.data?.credentials?.find((c) => c.isDefault) ??
    activeProviderDetailQuery.data?.credentials?.[0] ??
    null;

  const handleCopyActiveKey = async () => {
    if (!activeProvider || !defaultActiveCred || copyingActiveKey) return;
    setCopyingActiveKey(true);
    try {
      const secret = await copyProviderCredentialSecret(activeProvider.id, defaultActiveCred.id);
      await navigator.clipboard.writeText(secret);
      setCopiedActiveKey(true);
      setTimeout(() => setCopiedActiveKey(false), 2000);
      onNotify?.({ type: 'success', title: 'API key copied to clipboard' });
    } catch (err) {
      onNotify?.({
        type: 'error',
        title: 'Failed to copy API key',
        message: (err as Error).message,
      });
    } finally {
      setCopyingActiveKey(false);
    }
  };

  function resetProfileForm() {
    setEditingProfileId(null);
    setProfileName('');
    setProfileDesc('');
    setProfileProviderId('');
    setProfileModelKey('');
    setProfileSystemPrompt('');
    setProfileTemp(0.7);
    setProfileMaxTokens(2048);
  }

  function resetPromptForm() {
    setEditingPromptId(null);
    setPromptTitle('');
    setPromptCategory('general');
    setPromptDesc('');
    setPromptSystem('');
    setPromptUser('');
    setPromptVars('');
    setPromptFavorite(false);
  }

  const startEditProfile = (cfg: ConfigurationProfile) => {
    setEditingProfileId(cfg.id);
    setProfileName(cfg.name);
    setProfileDesc(cfg.description ?? '');
    setProfileProviderId(cfg.providerId ?? '');
    setProfileModelKey(cfg.modelKey ?? '');
    setProfileSystemPrompt(cfg.systemPrompt ?? '');
    setProfileTemp(cfg.parameters?.temperature ?? 0.7);
    setProfileMaxTokens(cfg.parameters?.maxTokens ?? 2048);
  };

  const startEditPrompt = (tpl: PromptTemplate) => {
    setEditingPromptId(tpl.id);
    setPromptTitle(tpl.title);
    setPromptCategory(tpl.category);
    setPromptDesc(tpl.description ?? '');
    setPromptSystem(tpl.systemPrompt ?? '');
    setPromptUser(tpl.userPrompt);
    setPromptVars(tpl.variables.join(', '));
    setPromptFavorite(tpl.isFavorite);
  };

  const performExport = async (withSecretsConfirmed: boolean) => {
    try {
      const bundle: ConfigurationExportBundle = await exportConfigurations(
        withSecretsConfirmed
          ? { includeSecrets: true, confirmSecretExport: true }
          : { includeSecrets: false, confirmSecretExport: false },
      );
      downloadJsonFile(
        bundle,
        `apitester-config-${withSecretsConfirmed ? 'with-secrets' : 'redacted'}.json`,
      );
      setSecretExportConfirmOpen(false);
      onNotify?.({
        type: withSecretsConfirmed ? 'warning' : 'success',
        title: withSecretsConfirmed
          ? 'Exported configuration bundle WITH secrets'
          : 'Exported redacted configuration bundle',
      });
    } catch (err) {
      onNotify?.({ type: 'error', title: 'Export failed', message: (err as Error).message });
    }
  };

  const handleExportClick = () => {
    if (includeSecretsOnExport) {
      setSecretExportConfirmOpen(true);
      return;
    }
    void performExport(false);
  };

  const handleImportSubmit = () => {
    try {
      const parsed = JSON.parse(importText);
      importMutation.mutate(parsed);
    } catch {
      onNotify?.({
        type: 'error',
        title: 'Invalid JSON',
        message: 'Paste a valid APITester configuration export JSON bundle.',
      });
    }
  };

  const maskedKeyDisplay =
    activeProviderDetailQuery.data?.credentials?.find((c) => c.isDefault)?.maskedValue ??
    activeProvider?.defaultCredentialMasked ??
    '************';

  const filteredConfigs = React.useMemo(() => {
    if (protocolTab === 'all') return configs;
    return configs.filter((cfg) => {
      const prov = providers.find((p) => p.id === cfg.providerId);
      return prov?.protocol === protocolTab;
    });
  }, [configs, protocolTab, providers]);

  const errorCategories = Object.entries(summary?.errorCountsByCategory ?? {}).filter(
    ([, count]) => count > 0,
  );
  const slowThresholdMs = settingsQuery.data?.slowThresholdMs ?? 2500;
  const lastTestedMeta = lastTestedModel
    ? getHealthBadgeMeta(lastTestedModel.healthStatus)
    : null;

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-fg">
            Configuration, Diagnostics & Preferences
          </h1>
          <p className="text-xs text-fg-secondary">
            Inspect active endpoint settings, OpenAI & Anthropic protocol versions, API telemetry, and workspace preferences.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-fg-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={includeSecretsOnExport}
              onChange={(e) => setIncludeSecretsOnExport(e.target.checked)}
              aria-label="Include API secrets in export"
              className="accent-warning"
            />
            <span>Include secrets</span>
          </label>
          <Button variant="secondary" size="sm" onClick={handleExportClick}>
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </Button>
          <Button variant="outline" size="sm" onClick={() => setShowImportBox((v) => !v)}>
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </Button>
        </div>
      </div>

      {/* Explicit Secret Export Confirmation Dialog */}
      {secretExportConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm secret export"
          className="rounded-xl border border-warning bg-warning-soft/50 p-4 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
            <div className="space-y-1 text-xs">
              <h2 className="text-sm font-semibold text-fg">
                Warning: Exporting Unmasked API Secrets
              </h2>
              <p className="text-fg-secondary leading-relaxed">
                You enabled <strong>Include secrets</strong>. Continuing will write plaintext API keys into the downloaded JSON file. Store this file securely and never commit it to version control.
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSecretExportConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void performExport(true)}
            >
              Confirm Export With Secrets
            </Button>
          </div>
        </div>
      )}

      {/* Import Box */}
      {showImportBox && (
        <Card>
          <CardHeader>
            <CardTitle>Import Configuration Bundle (Validated & Sanitized JSON)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='Paste exported APITester JSON bundle {"version":"1.0", ...}'
              aria-label="Import configuration JSON"
              className="min-h-[110px] font-mono text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setShowImportBox(false)}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleImportSubmit} disabled={!importText.trim()}>
                Validate & Import
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Hero: Active & Last Tested Configuration Summary */}
      <Card className="rounded-xl shadow-[var(--mp-shadow-card)]">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" />
            <CardTitle>
              Active & Last Tested Configuration
              {activeConfig ? ` — ${activeConfig.name}` : ''}
            </CardTitle>
          </div>
          {onNavigate && (
            <Button variant="outline" size="sm" onClick={() => onNavigate('models')}>
              Open Models & Chat
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Primary 3 Hero Blocks: Base URL, Masked API Key, Last Tested Model */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Base URL */}
            <div className="rounded-xl border border-border bg-elevated/50 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  Base URL
                </span>
                {activeProvider && (
                  <button
                    type="button"
                    onClick={() => setEditingBaseUrl((v) => !v)}
                    className="text-[11px] font-medium text-accent hover:underline cursor-pointer"
                  >
                    {editingBaseUrl ? 'Cancel' : 'Edit'}
                  </button>
                )}
              </div>
              {editingBaseUrl && activeProvider ? (
                <div className="flex items-center gap-1.5">
                  <Input
                    value={baseUrlDraft}
                    onChange={(e) => setBaseUrlDraft(e.target.value)}
                    aria-label="Active provider base URL"
                    className="h-8 font-mono text-xs"
                  />
                  <Button
                    size="sm"
                    onClick={() =>
                      updateProviderMutation.mutate({
                        id: activeProvider.id,
                        data: { baseUrl: baseUrlDraft.trim() },
                      })
                    }
                  >
                    Save
                  </Button>
                </div>
              ) : (
                <>
                  <div
                    className="truncate font-mono text-xs font-medium text-fg"
                    title={activeProvider?.baseUrl}
                  >
                    {activeProvider?.baseUrl ?? 'Not configured'}
                  </div>
                  <div className="text-[11px] text-fg-secondary font-mono">
                    Endpoint: {activeProvider ? resolveEndpointForProtocol(activeProvider.protocol) : '—'}
                  </div>
                </>
              )}
            </div>

            {/* Masked API Key */}
            <div className="rounded-xl border border-border bg-elevated/50 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  API Key (Masked)
                </span>
                {activeProvider && (
                  <div className="flex items-center gap-1">
                    {defaultActiveCred && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={copyingActiveKey}
                        aria-label="Copy active API key"
                        onClick={() => void handleCopyActiveKey()}
                        className="h-6 px-2 text-[11px]"
                      >
                        {copiedActiveKey ? (
                          <>
                            <Check className="h-3 w-3 text-success" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            Copy
                          </>
                        )}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setKeyModalOpen(true)}
                      className="h-6 px-2 text-[11px]"
                    >
                      <RotateCw className="h-3 w-3" />
                      Rotate / Update Key
                    </Button>
                  </div>
                )}
              </div>
              <div className="font-mono text-sm font-semibold text-fg" data-testid="masked-api-key">
                {maskedKeyDisplay}
              </div>
              <div className="text-[11px] text-fg-secondary">
                Encrypted in local vault · Never exported without confirmation
              </div>
            </div>

            {/* Last Tested Model */}
            <div className="rounded-xl border border-border bg-elevated/50 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  Last Tested Model
                </span>
                {lastTestedMeta && (
                  <Badge variant={lastTestedMeta.variant}>
                    <span className={`h-1.5 w-1.5 rounded-full ${lastTestedMeta.dotClass}`} />
                    {lastTestedMeta.label}
                  </Badge>
                )}
              </div>
              <div className="truncate font-mono text-xs font-semibold text-fg">
                {lastTestedModel?.modelKey ?? 'No model tested yet'}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-secondary tabular-nums">
                <span>{lastTestedProvider?.name ?? '—'}</span>
                {lastTestedModel?.latestTest && (
                  <>
                    <span>· {formatLatencyMs(lastTestedModel.latestTest.totalLatencyMs)}</span>
                    {lastTestedModel.latestTest.ttftMs != null && (
                      <span>· TTFT {formatLatencyMs(lastTestedModel.latestTest.ttftMs)}</span>
                    )}
                    <span>· {formatRelativeTime(lastTestedModel.latestTest.createdAt)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* OpenAI & Anthropic Versions / Protocol Rows */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* OpenAI Card */}
            <div className="rounded-xl border border-border bg-surface p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge variant="accent">OpenAI</Badge>
                  <span className="text-xs font-semibold text-fg">
                    OpenAI Protocol & Version
                  </span>
                </div>
                {openAiProvider && (
                  <span className="text-[11px] text-fg-muted">{openAiProvider.name}</span>
                )}
              </div>

              {openAiProvider ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <div>
                    <label htmlFor="hero-openai-protocol" className="mb-1 block text-[11px] text-fg-muted">
                      Protocol Endpoint
                    </label>
                    <Select
                      id="hero-openai-protocol"
                      value={openAiProtocolDraft}
                      onChange={(e) => setOpenAiProtocolDraft(e.target.value as ProtocolFamily)}
                      className="h-8 text-xs"
                    >
                      <option value="openai_compatible">/chat/completions</option>
                      <option value="openai_responses">/responses</option>
                      <option value="azure_openai">Azure OpenAI</option>
                    </Select>
                  </div>
                  <div>
                    <label htmlFor="hero-openai-version" className="mb-1 block text-[11px] text-fg-muted">
                      OpenAI API Version
                    </label>
                    <Input
                      id="hero-openai-version"
                      value={openAiVersionDraft}
                      onChange={(e) => setOpenAiVersionDraft(e.target.value)}
                      placeholder="v1 (default)"
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="hero-openai-org" className="mb-1 block text-[11px] text-fg-muted">
                      Org ID & Save
                    </label>
                    <div className="flex gap-1.5">
                      <Input
                        id="hero-openai-org"
                        value={openAiOrgDraft}
                        onChange={(e) => setOpenAiOrgDraft(e.target.value)}
                        placeholder="org-..."
                        className="h-8 font-mono text-xs"
                      />
                      <Button
                        size="sm"
                        onClick={() =>
                          updateProviderMutation.mutate({
                            id: openAiProvider.id,
                            data: {
                              protocol: openAiProtocolDraft,
                              apiVersion: openAiVersionDraft.trim() || null,
                              organizationId: openAiOrgDraft.trim() || null,
                            },
                          })
                        }
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-fg-secondary">
                  Supports <span className="font-mono">/chat/completions</span> and{' '}
                  <span className="font-mono">/responses</span> (<span className="font-mono">v1</span>). Add an OpenAI provider in Connections or API Tester to customize.
                </div>
              )}
            </div>

            {/* Anthropic Card */}
            <div className="rounded-xl border border-border bg-surface p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge variant="warning">Anthropic</Badge>
                  <span className="text-xs font-semibold text-fg">
                    Anthropic Messages Version
                  </span>
                </div>
                {anthropicProvider && (
                  <span className="text-[11px] text-fg-muted">{anthropicProvider.name}</span>
                )}
              </div>

              {anthropicProvider ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="mb-1 text-[11px] text-fg-muted">Endpoint</div>
                    <div className="flex h-8 items-center rounded-md border border-border bg-elevated/50 px-2.5 font-mono text-xs text-fg">
                      /messages
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="hero-anthropic-version" className="mb-1 block text-[11px] text-fg-muted">
                      anthropic-version Header
                    </label>
                    <div className="flex gap-1.5">
                      <Input
                        id="hero-anthropic-version"
                        value={anthropicVersionDraft}
                        onChange={(e) => setAnthropicVersionDraft(e.target.value)}
                        placeholder="2023-06-01"
                        className="h-8 font-mono text-xs"
                      />
                      <Button
                        size="sm"
                        onClick={() =>
                          updateProviderMutation.mutate({
                            id: anthropicProvider.id,
                            data: {
                              apiVersion: anthropicVersionDraft.trim() || '2023-06-01',
                            },
                          })
                        }
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-fg-secondary">
                  Endpoint <span className="font-mono">/messages</span> · Default{' '}
                  <span className="font-mono">anthropic-version: 2023-06-01</span>. Add an Anthropic provider in Connections or API Tester to override.
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Rotate / Update API Key Modal */}
      {keyModalOpen && activeProvider && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Update API key"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setKeyModalOpen(false);
          }}
        >
          <Card className="w-full max-w-md bg-surface">
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle>Update API Key — {activeProvider.name}</CardTitle>
              <button
                type="button"
                onClick={() => setKeyModalOpen(false)}
                aria-label="Close key modal"
                className="rounded p-1 text-fg-muted hover:text-fg cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <p className="text-fg-secondary">
                Enter the new API key. It will be encrypted immediately using the local DPAPI / AES-256-GCM vault.
              </p>
              <Input
                type="password"
                value={newKeySecret}
                onChange={(e) => setNewKeySecret(e.target.value)}
                placeholder="sk-..."
                aria-label="New API key secret"
                className="font-mono text-xs"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setKeyModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={!newKeySecret.trim() || rotateActiveKeyMutation.isPending}
                  onClick={() => rotateActiveKeyMutation.mutate()}
                >
                  Save Encrypted Key
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Segmented Sub-tabs */}
      <Tabs
        value={subTab}
        onValueChange={(v) =>
          setSubTab(v as 'overview' | 'connections' | 'diagnostics' | 'preferences')
        }
      >
        <TabsList className="flex-wrap">
          <TabsTrigger value="overview">
            <Layers className="mr-1.5 h-3.5 w-3.5" />
            Overview & Profiles
          </TabsTrigger>
          <TabsTrigger value="connections">
            <Plug className="mr-1.5 h-3.5 w-3.5" />
            Connections ({providers.length})
          </TabsTrigger>
          <TabsTrigger value="diagnostics">
            <Activity className="mr-1.5 h-3.5 w-3.5" />
            Diagnostics
          </TabsTrigger>
          <TabsTrigger value="preferences">
            <Settings2 className="mr-1.5 h-3.5 w-3.5" />
            Preferences
          </TabsTrigger>
        </TabsList>

        {/* Sub-tab 1: Overview, Profiles, Prompt Library & Presets */}
        <TabsContent value="overview" className="space-y-6">
          {/* Configuration Profiles */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-fg">
                Configuration Profiles ({configs.length})
              </h2>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    ['all', 'All'],
                    ['openai_compatible', 'OpenAI Chat'],
                    ['openai_responses', 'OpenAI Responses'],
                    ['anthropic_messages', 'Anthropic'],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    variant={protocolTab === key ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => setProtocolTab(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-2.5">
                {filteredConfigs.length === 0 ? (
                  <Card>
                    <CardContent className="p-6 text-center text-xs text-fg-muted">
                      No configuration profiles for this filter yet. Create one on the right.
                    </CardContent>
                  </Card>
                ) : (
                  filteredConfigs.map((cfg) => {
                    const prov = providers.find((p) => p.id === cfg.providerId);
                    const isActive = cfg.id === activeConfigId;
                    return (
                      <Card key={cfg.id} className={isActive ? 'border-accent ring-1 ring-accent' : undefined}>
                        <CardContent className="p-3.5 flex flex-col gap-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-fg truncate">
                                  {cfg.name}
                                </span>
                                {isActive && <Badge variant="accent">Active</Badge>}
                                {prov && <Badge variant="mono">{PROTOCOL_LABELS[prov.protocol]}</Badge>}
                              </div>
                              {cfg.description && (
                                <p className="mt-0.5 text-xs text-fg-secondary">{cfg.description}</p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {!isActive && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => activateMutation.mutate(cfg.id)}
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  Activate
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => startEditProfile(cfg)}
                                aria-label={`Edit ${cfg.name}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => duplicateMutation.mutate(cfg.id)}
                                aria-label={`Duplicate ${cfg.name}`}
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => deleteConfigMutation.mutate(cfg.id)}
                                aria-label={`Delete ${cfg.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-danger" />
                              </Button>
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-3 text-[11px] font-mono text-fg-muted tabular-nums">
                            <span>Provider: {prov?.name ?? 'Unassigned'}</span>
                            <span>Model: {cfg.modelKey ?? '—'}</span>
                            <span>Temp: {cfg.parameters?.temperature ?? 0.7}</span>
                            <span>Max: {cfg.parameters?.maxTokens ?? '—'}</span>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })
                )}
              </div>

              <Card className="lg:col-span-5 h-fit">
                <CardHeader>
                  <CardTitle>
                    {editingProfileId ? 'Edit Configuration Profile' : 'New Configuration Profile'}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!profileName.trim()) return;
                      const payload = {
                        name: profileName.trim(),
                        description: profileDesc.trim() || null,
                        providerId: profileProviderId || null,
                        modelKey: profileModelKey.trim() || null,
                        systemPrompt: profileSystemPrompt.trim() || null,
                        parameters: {
                          temperature: profileTemp,
                          maxTokens: profileMaxTokens,
                          stream: true,
                        },
                        customHeaders: {},
                        isDefault: false,
                      };
                      if (editingProfileId) {
                        updateProfileMutation.mutate({ id: editingProfileId, data: payload });
                      } else {
                        createProfileMutation.mutate(payload);
                      }
                    }}
                    className="space-y-3 text-xs"
                  >
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">Profile Name</label>
                      <Input
                        value={profileName}
                        onChange={(e) => setProfileName(e.target.value)}
                        placeholder="e.g. OpenAI Responses Production"
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">Description</label>
                      <Input
                        value={profileDesc}
                        onChange={(e) => setProfileDesc(e.target.value)}
                        placeholder="Optional notes..."
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Provider</label>
                        <Select
                          value={profileProviderId}
                          onChange={(e) => setProfileProviderId(e.target.value)}
                        >
                          <option value="">Select provider...</option>
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Model Key</label>
                        <Select
                          value={profileModelKey}
                          onChange={(e) => setProfileModelKey(e.target.value)}
                        >
                          <option value="">Select model...</option>
                          {models
                            .filter((m) => !profileProviderId || m.providerId === profileProviderId)
                            .map((m) => (
                              <option key={m.id} value={m.modelKey}>
                                {m.modelKey}
                              </option>
                            ))}
                        </Select>
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">System Prompt</label>
                      <Textarea
                        value={profileSystemPrompt}
                        onChange={(e) => setProfileSystemPrompt(e.target.value)}
                        className="min-h-[64px] text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Temperature</label>
                        <Input
                          type="number"
                          min={0}
                          max={2}
                          step={0.1}
                          value={profileTemp}
                          onChange={(e) => setProfileTemp(Number(e.target.value))}
                          className="font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Max Tokens</label>
                        <Input
                          type="number"
                          min={1}
                          max={128000}
                          value={profileMaxTokens}
                          onChange={(e) => setProfileMaxTokens(Number(e.target.value))}
                          className="font-mono tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      {editingProfileId && (
                        <Button type="button" variant="ghost" size="sm" onClick={resetProfileForm}>
                          Cancel
                        </Button>
                      )}
                      <Button type="submit" size="sm" disabled={!profileName.trim()}>
                        <Plus className="h-3.5 w-3.5" />
                        {editingProfileId ? 'Save Changes' : 'Create Profile'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            </div>
          </div>

          {/* Prompt Library & Request Presets */}
          <div className="space-y-3 border-t border-border pt-5">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-fg">
                Prompt Library ({prompts.length}) & Request Presets
              </h2>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-2.5">
                {prompts.length === 0 ? (
                  <Card>
                    <CardContent className="p-5 text-center text-xs text-fg-muted">
                      No prompt templates saved yet.
                    </CardContent>
                  </Card>
                ) : (
                  prompts.map((tpl) => (
                    <Card key={tpl.id}>
                      <CardContent className="p-3.5 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-fg">{tpl.title}</span>
                              <Badge variant="default">{tpl.category}</Badge>
                              {tpl.isFavorite && (
                                <Star className="h-3.5 w-3.5 fill-warning text-warning" />
                              )}
                            </div>
                            {tpl.description && (
                              <p className="mt-0.5 text-xs text-fg-secondary">{tpl.description}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => startEditPrompt(tpl)}
                              aria-label={`Edit prompt ${tpl.title}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => deletePromptMutation.mutate(tpl.id)}
                              aria-label={`Delete prompt ${tpl.title}`}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-danger" />
                            </Button>
                          </div>
                        </div>
                        <pre className="rounded border border-border bg-code-bg p-2 text-[11px] font-mono text-fg-secondary whitespace-pre-wrap">
                          {tpl.userPrompt}
                        </pre>
                      </CardContent>
                    </Card>
                  ))
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
                  {API_REQUEST_PRESETS.map((preset) => (
                    <Card key={preset.id}>
                      <CardContent className="p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-fg">{preset.name}</span>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              createProfileMutation.mutate({
                                name: `${preset.name} Profile`,
                                description: preset.description,
                                providerId: activeProviderId,
                                modelKey: lastTestedModel?.modelKey ?? null,
                                systemPrompt: preset.systemPrompt ?? null,
                                parameters: { stream: true, ...preset.parameters },
                                customHeaders: {},
                                isDefault: false,
                              })
                            }
                            className="h-6 px-2 text-[11px]"
                          >
                            Save Profile
                          </Button>
                        </div>
                        <p className="text-[11px] text-fg-secondary">{preset.description}</p>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>

              <Card className="lg:col-span-5 h-fit">
                <CardHeader>
                  <CardTitle>
                    {editingPromptId ? 'Edit Prompt Template' : 'New Prompt Template'}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!promptTitle.trim() || !promptUser.trim()) return;
                      savePromptMutation.mutate();
                    }}
                    className="space-y-3 text-xs"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Title</label>
                        <Input
                          value={promptTitle}
                          onChange={(e) => setPromptTitle(e.target.value)}
                          placeholder="e.g. API Schema Audit"
                          required
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-secondary">Category</label>
                        <Input
                          value={promptCategory}
                          onChange={(e) => setPromptCategory(e.target.value)}
                          placeholder="general"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">Description</label>
                      <Input
                        value={promptDesc}
                        onChange={(e) => setPromptDesc(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">System Prompt</label>
                      <Textarea
                        value={promptSystem}
                        onChange={(e) => setPromptSystem(e.target.value)}
                        className="min-h-[52px] text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">Prompt Text</label>
                      <Textarea
                        value={promptUser}
                        onChange={(e) => setPromptUser(e.target.value)}
                        placeholder="Review {{endpoint}} for {{issue}}..."
                        className="min-h-[80px] font-mono text-xs"
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-secondary">
                        Variables (comma-separated)
                      </label>
                      <Input
                        value={promptVars}
                        onChange={(e) => setPromptVars(e.target.value)}
                        placeholder="endpoint, issue"
                        className="font-mono text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-fg-secondary">Favorite</span>
                      <Switch
                        aria-label="Favorite prompt template"
                        checked={promptFavorite}
                        onCheckedChange={setPromptFavorite}
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      {editingPromptId && (
                        <Button type="button" variant="ghost" size="sm" onClick={resetPromptForm}>
                          Cancel
                        </Button>
                      )}
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!promptTitle.trim() || !promptUser.trim()}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {editingPromptId ? 'Update Template' : 'Save Template'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* Sub-tab 2: Connections */}
        <TabsContent value="connections">
          <ConfigConnectionsTab onNotify={onNotify} />
        </TabsContent>

        {/* Sub-tab 3: Diagnostics */}
        <TabsContent value="diagnostics" className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-fg-secondary">
              Live request telemetry, latency percentiles, and redacted payload inspection.
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void queryClient.invalidateQueries({ queryKey: ['diagnostics'] });
                void queryClient.invalidateQueries({ queryKey: ['models'] });
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Telemetry
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Card>
              <CardContent className="p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-fg-secondary">
                  <span>Success Rate</span>
                  <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                </div>
                <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
                  {summary ? `${Math.round(summary.successRate * 100)}%` : '—'}
                </div>
                <div className="text-[11px] text-fg-muted tabular-nums">
                  {summary
                    ? `${summary.totals.successfulRequests} ok / ${summary.totals.failedRequests} failed`
                    : 'No requests yet'}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-fg-secondary">
                  <span>Average Latency</span>
                  <Clock className="h-3.5 w-3.5 text-accent" />
                </div>
                <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
                  {formatLatencyMs(summary?.avgLatencyMs)}
                </div>
                <div className="text-[11px] text-fg-muted tabular-nums">
                  P95: {formatLatencyMs(summary?.p95LatencyMs)}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-fg-secondary">
                  <span>Token Usage</span>
                  <Cpu className="h-3.5 w-3.5 text-cyan-signal" />
                </div>
                <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
                  {summary
                    ? formatTokenCount(
                        summary.totals.totalInputTokens + summary.totals.totalOutputTokens,
                      )
                    : '—'}
                </div>
                <div className="text-[11px] text-fg-muted tabular-nums">
                  {summary
                    ? `${formatTokenCount(summary.totals.totalInputTokens)} in · ${formatTokenCount(summary.totals.totalOutputTokens)} out`
                    : '—'}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4 space-y-1">
                <div className="flex items-center justify-between text-xs text-fg-secondary">
                  <span>Tracked Errors</span>
                  <AlertOctagon className="h-3.5 w-3.5 text-danger" />
                </div>
                <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
                  {summary ? formatTokenCount(summary.totals.failedRequests) : '—'}
                </div>
                <div className="text-[11px] text-fg-muted">
                  {errorCategories.length > 0
                    ? `${errorCategories.length} categories`
                    : 'Zero errors'}
                </div>
              </CardContent>
            </Card>
          </div>

          <LatencyChart
            series={summary?.recentLatencySeries ?? []}
            slowThresholdMs={slowThresholdMs}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Server className="h-3.5 w-3.5 text-accent" />
                  Provider Health
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(summary?.providerHealth ?? []).length === 0 ? (
                  <p className="text-fg-muted">No provider diagnostics recorded yet.</p>
                ) : (
                  summary?.providerHealth.map((ph) => (
                    <div
                      key={ph.providerId}
                      className="flex items-center justify-between rounded border border-border bg-elevated/40 px-3 py-2"
                    >
                      <div>
                        <div className="font-medium text-fg">{ph.providerName}</div>
                        <div className="font-mono text-[11px] text-fg-muted">{ph.protocol}</div>
                      </div>
                      <div className="text-right tabular-nums">
                        <Badge
                          variant={
                            ph.lastStatus === 'ok'
                              ? 'success'
                              : ph.lastStatus === 'degraded'
                                ? 'warning'
                                : ph.lastStatus === 'error'
                                  ? 'danger'
                                  : 'default'
                          }
                        >
                          {ph.lastStatus}
                        </Badge>
                        <div className="mt-1 font-mono text-[11px] text-fg-muted">
                          {Math.round(ph.successRate * 100)}% · {formatLatencyMs(ph.avgLatencyMs)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-3.5 w-3.5 text-cyan-signal" />
                  Endpoint Health
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {(summary?.endpointHealth ?? []).length === 0 ? (
                  <p className="text-fg-muted">No endpoint metrics recorded yet.</p>
                ) : (
                  summary?.endpointHealth.map((ep) => (
                    <div
                      key={ep.endpoint}
                      className="flex items-center justify-between gap-2 rounded border border-border bg-elevated/40 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-[11px] text-fg">{ep.endpoint}</div>
                        <div className="text-[11px] text-fg-muted tabular-nums">
                          {ep.totalRequests} reqs · {Math.round(ep.successRate * 100)}% ok
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        {ep.lastStatusCode != null && (
                          <Badge variant={ep.lastStatusCode < 400 ? 'success' : 'danger'}>
                            {ep.lastStatusCode}
                          </Badge>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          <RequestInspector
            logs={logs}
            providers={providers}
            selectedLogId={selectedLogId}
            onSelectLog={setSelectedLogId}
            onClearLogs={() => clearLogsMutation.mutate()}
            isLoading={logsQuery.isLoading}
          />
        </TabsContent>

        {/* Sub-tab 4: Preferences */}
        <TabsContent value="preferences">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              savePrefsMutation.mutate(prefsDraft);
            }}
            className="space-y-4"
          >
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={savePrefsMutation.isPending}>
                <Save className="h-3.5 w-3.5" />
                {savePrefsMutation.isPending ? 'Saving...' : 'Save Settings'}
              </Button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card>
                <CardHeader>
                  <CardTitle>Model Testing & Latency Thresholds</CardTitle>
                  <CardDescription>
                    Controls slow status classification, default test prompt, and batch concurrency.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3.5 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="pref-slow-threshold" className="mb-1 block font-medium text-fg-secondary">
                        Slow Threshold (ms)
                      </label>
                      <Input
                        id="pref-slow-threshold"
                        type="number"
                        min={100}
                        max={120000}
                        value={prefsDraft.slowThresholdMs ?? 2500}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({ ...p, slowThresholdMs: Number(e.target.value) }))
                        }
                        className="font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label htmlFor="pref-timeout" className="mb-1 block font-medium text-fg-secondary">
                        Default Request Timeout (ms)
                      </label>
                      <Input
                        id="pref-timeout"
                        type="number"
                        min={1000}
                        max={600000}
                        value={prefsDraft.defaultTimeoutMs ?? 60000}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({ ...p, defaultTimeoutMs: Number(e.target.value) }))
                        }
                        className="font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="pref-max-tokens" className="mb-1 block font-medium text-fg-secondary">
                        Test Max Tokens
                      </label>
                      <Input
                        id="pref-max-tokens"
                        type="number"
                        min={1}
                        max={8192}
                        value={prefsDraft.defaultTestMaxTokens ?? 16}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({
                            ...p,
                            defaultTestMaxTokens: Number(e.target.value),
                          }))
                        }
                        className="font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label htmlFor="pref-reps" className="mb-1 block font-medium text-fg-secondary">
                        Test Repetitions
                      </label>
                      <Input
                        id="pref-reps"
                        type="number"
                        min={1}
                        max={10}
                        value={prefsDraft.defaultTestRepetitions ?? 1}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({
                            ...p,
                            defaultTestRepetitions: Number(e.target.value),
                          }))
                        }
                        className="font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label htmlFor="pref-concurrent" className="mb-1 block font-medium text-fg-secondary">
                        Concurrent Tests
                      </label>
                      <Input
                        id="pref-concurrent"
                        type="number"
                        min={1}
                        max={16}
                        value={prefsDraft.concurrentTestLimit ?? 3}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({
                            ...p,
                            concurrentTestLimit: Number(e.target.value),
                          }))
                        }
                        className="font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="pref-cache-ttl" className="mb-1 block font-medium text-fg-secondary">
                      Model Cache TTL (seconds)
                    </label>
                    <Input
                      id="pref-cache-ttl"
                      type="number"
                      min={0}
                      max={86400}
                      value={prefsDraft.modelCacheTtlSec ?? 300}
                      onChange={(e) =>
                        setPrefsDraft((p) => ({ ...p, modelCacheTtlSec: Number(e.target.value) }))
                      }
                      className="font-mono tabular-nums"
                    />
                  </div>

                  <div>
                    <label htmlFor="pref-test-prompt" className="mb-1 block font-medium text-fg-secondary">
                      Default Test Prompt
                    </label>
                    <Textarea
                      id="pref-test-prompt"
                      value={prefsDraft.defaultTestPrompt ?? 'Reply with OK.'}
                      onChange={(e) =>
                        setPrefsDraft((p) => ({ ...p, defaultTestPrompt: e.target.value }))
                      }
                      className="min-h-[68px] text-xs"
                    />
                  </div>

                  <div className="space-y-3 border-t border-border pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-fg">Periodic Model Health Sync</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={syncAllFunctionalMutation.isPending}
                        onClick={() => syncAllFunctionalMutation.mutate()}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${syncAllFunctionalMutation.isPending ? 'animate-spin' : ''}`}
                        />
                        Sync Functional Models Now
                      </Button>
                    </div>

                    <div>
                      <label htmlFor="pref-sync-interval" className="mb-1 block font-medium text-fg-secondary">
                        Health Check Interval
                      </label>
                      <Select
                        id="pref-sync-interval"
                        value={String(prefsDraft.healthCheckIntervalMinutes ?? 0)}
                        onChange={(e) =>
                          setPrefsDraft((p) => ({
                            ...p,
                            healthCheckIntervalMinutes: Number(e.target.value),
                          }))
                        }
                        className="text-xs"
                      >
                        <option value="0">Manual only (Disabled)</option>
                        <option value="15">Every 15 minutes</option>
                        <option value="60">Every 1 hour</option>
                        <option value="360">Every 6 hours</option>
                      </Select>
                    </div>

                    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                      <div>
                        <div className="font-medium text-fg">
                          Auto-remove dead models on health check
                        </div>
                        <div className="text-[11px] text-fg-secondary">
                          Prunes models that fail health checks during periodic or manual sync.
                        </div>
                      </div>
                      <Switch
                        aria-label="Auto-remove dead models on health check"
                        checked={Boolean(prefsDraft.pruneDeadModelsOnTest)}
                        onCheckedChange={(checked) =>
                          setPrefsDraft((p) => ({ ...p, pruneDeadModelsOnTest: checked }))
                        }
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-success" />
                    Security, Logging & Theme
                  </CardTitle>
                  <CardDescription>
                    SSRF guardrails, log secret redaction, and warm light / dark mode.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3.5 text-xs">
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                    <div>
                      <div className="font-medium text-fg">Allow Private Network Targets (SSRF)</div>
                      <div className="text-[11px] text-fg-secondary">
                        Enable only for local Ollama / vLLM / LM Studio endpoints.
                      </div>
                    </div>
                    <Switch
                      aria-label="Private network SSRF default"
                      checked={Boolean(prefsDraft.allowPrivateNetworkDefault)}
                      onCheckedChange={(checked) =>
                        setPrefsDraft((p) => ({ ...p, allowPrivateNetworkDefault: checked }))
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                    <div>
                      <div className="font-medium text-fg">Redact Secrets in Request Logs</div>
                      <div className="text-[11px] text-fg-secondary">
                        Mask Authorization, x-api-key, and bearer tokens before persisting.
                      </div>
                    </div>
                    <Switch
                      aria-label="Log redaction default"
                      checked={prefsDraft.redactLogsByDefault ?? true}
                      onCheckedChange={(checked) =>
                        setPrefsDraft((p) => ({ ...p, redactLogsByDefault: checked }))
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                    <div>
                      <div className="font-medium text-fg">Auto-save Conversations</div>
                      <div className="text-[11px] text-fg-secondary">
                        Persist chat sessions and latency telemetry to SQLite.
                      </div>
                    </div>
                    <Switch
                      aria-label="Auto-save conversations"
                      checked={prefsDraft.autoSaveConversations ?? true}
                      onCheckedChange={(checked) =>
                        setPrefsDraft((p) => ({ ...p, autoSaveConversations: checked }))
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                    <div>
                      <div className="font-medium text-fg">Compact Density</div>
                      <div className="text-[11px] text-fg-secondary">
                        Tighter spacing in model cards and inspector logs.
                      </div>
                    </div>
                    <Switch
                      aria-label="Compact density"
                      checked={Boolean(prefsDraft.compactDensity)}
                      onCheckedChange={(checked) =>
                        setPrefsDraft((p) => ({ ...p, compactDensity: checked }))
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-elevated/50 p-3">
                    <div>
                      <div className="font-medium text-fg">Color Theme</div>
                      <div className="text-[11px] text-fg-secondary">
                        Current: <span className="font-mono">{prefsDraft.theme ?? 'light'}</span>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const nextTheme = prefsDraft.theme === 'dark' ? 'light' : 'dark';
                        setPrefsDraft((p) => ({ ...p, theme: nextTheme }));
                        setTheme(nextTheme);
                      }}
                      aria-label="Toggle theme"
                    >
                      {prefsDraft.theme === 'dark' ? (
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
        </TabsContent>
      </Tabs>
    </div>
  );
}
