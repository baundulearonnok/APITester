import type {
  ConfigurationExportBundle,
  ConfigurationProfile,
  PromptTemplate,
  ProtocolFamily,
} from '@apitester/shared';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  KeyRound,
  Layers,
  Pencil,
  Play,
  Plus,
  ShieldAlert,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_REQUEST_PRESETS } from '@/components/chat/ParameterPanel';
import {
  Badge,
  Button,
  Card,
  CardContent,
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
  type StudioPageProps,
  activateConfiguration,
  createConfiguration,
  createPrompt,
  deleteConfiguration,
  deletePrompt,
  duplicateConfiguration,
  exportConfigurations,
  fetchConfigurations,
  fetchModels,
  fetchPrompts,
  fetchProviders,
  fetchSettings,
  importConfigurations,
  updateConfiguration,
  updatePrompt,
} from '@/lib/api-studio';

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

export function ConfigurationPage({
  activeConfigurationId: propActiveConfigId,
  onSelectActiveModel,
  onNavigate,
  onNotify,
}: StudioPageProps) {
  const queryClient = useQueryClient();
  const [activeSubTab, setActiveSubTab] = React.useState<'profiles' | 'prompts' | 'presets'>('profiles');
  const [protocolTab, setProtocolTab] = React.useState<
    'all' | 'openai_compatible' | 'openai_responses' | 'anthropic_messages'
  >('all');

  // Profile editor state
  const [editingProfileId, setEditingProfileId] = React.useState<string | null>(null);
  const [profileName, setProfileName] = React.useState('');
  const [profileDesc, setProfileDesc] = React.useState('');
  const [profileProviderId, setProfileProviderId] = React.useState('');
  const [profileModelKey, setProfileModelKey] = React.useState('');
  const [profileSystemPrompt, setProfileSystemPrompt] = React.useState('');
  const [profileTemp, setProfileTemp] = React.useState(0.7);
  const [profileMaxTokens, setProfileMaxTokens] = React.useState(2048);

  // Export & secret confirmation guard state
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

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    retry: 1,
  });

  const configsQuery = useQuery({
    queryKey: ['configurations'],
    queryFn: fetchConfigurations,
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

  const refreshConfigs = () => queryClient.invalidateQueries({ queryKey: ['configurations'] });
  const refreshPrompts = () => queryClient.invalidateQueries({ queryKey: ['prompts'] });

  const createProfileMutation = useMutation({
    mutationFn: createConfiguration,
    onSuccess: () => {
      void refreshConfigs();
      resetProfileForm();
      onNotify?.({ type: 'success', title: 'Configuration profile saved' });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Failed to save configuration',
        message: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateConfiguration>[1] }) =>
      updateConfiguration(id, data),
    onSuccess: () => {
      void refreshConfigs();
      resetProfileForm();
      onNotify?.({ type: 'success', title: 'Configuration profile updated' });
    },
  });

  const activateMutation = useMutation({
    mutationFn: activateConfiguration,
    onSuccess: (res) => {
      void refreshConfigs();
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      if (res.configuration.providerId && res.configuration.modelKey) {
        onSelectActiveModel?.(res.configuration.providerId, res.configuration.modelKey);
      }
      onNotify?.({
        type: 'success',
        title: `Activated: ${res.configuration.name}`,
      });
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: duplicateConfiguration,
    onSuccess: () => {
      void refreshConfigs();
      onNotify?.({ type: 'success', title: 'Configuration duplicated' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteConfiguration,
    onSuccess: () => {
      void refreshConfigs();
      onNotify?.({ type: 'info', title: 'Configuration deleted' });
    },
  });

  const importMutation = useMutation({
    mutationFn: importConfigurations,
    onSuccess: (res) => {
      void refreshConfigs();
      void queryClient.invalidateQueries({ queryKey: ['providers'] });
      setShowImportBox(false);
      setImportText('');
      onNotify?.({
        type: 'success',
        title: 'Bundle imported',
        message: `Imported ${res.importedConfigurations ?? 0} profiles and ${res.importedProviders ?? 0} providers`,
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Import validation failed',
        message: err instanceof Error ? err.message : String(err),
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
      void refreshPrompts();
      resetPromptForm();
      onNotify?.({ type: 'success', title: 'Prompt template saved' });
    },
  });

  const deletePromptMutation = useMutation({
    mutationFn: deletePrompt,
    onSuccess: () => {
      void refreshPrompts();
      onNotify?.({ type: 'info', title: 'Prompt template deleted' });
    },
  });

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

  const handleSaveProfile = (e: React.FormEvent) => {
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
      onNotify?.({
        type: 'error',
        title: 'Export failed',
        message: err instanceof Error ? err.message : String(err),
      });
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

  const configs = configsQuery.data ?? [];
  const providers = providersQuery.data ?? [];
  const models = modelsQuery.data?.models ?? [];
  const prompts = promptsQuery.data ?? [];

  const activeConfigId =
    propActiveConfigId ?? settingsQuery.data?.activeConfigurationId ?? configs.find((c) => c.isDefault)?.id;
  const activeConfig = configs.find((c) => c.id === activeConfigId) ?? null;

  const activeProviderId =
    activeConfig?.providerId ?? settingsQuery.data?.activeProviderId ?? providers[0]?.id ?? null;
  const activeProvider = providers.find((p) => p.id === activeProviderId) ?? null;
  const activeModel =
    activeConfig?.modelKey ?? settingsQuery.data?.activeModelKey ?? 'Not selected';

  const filteredConfigs = React.useMemo(() => {
    if (protocolTab === 'all') return configs;
    return configs.filter((cfg) => {
      const prov = providers.find((p) => p.id === cfg.providerId);
      return prov?.protocol === protocolTab;
    });
  }, [configs, protocolTab, providers]);

  return (
    <div className="h-full overflow-y-auto bg-canvas p-5 space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight text-fg">
            Configuration Center & Prompt Library
          </h1>
          <p className="text-xs text-fg-secondary">
            Manage reusable protocol profiles, safe import/export bundles, prompt templates, and request presets.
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
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowImportBox((v) => !v)}
          >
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
          className="rounded-lg border border-warning bg-warning-soft/30 p-4 space-y-3"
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
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSecretExportConfirmOpen(false)}
            >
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
              className="min-h-[120px] font-mono text-xs"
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

      {/* Active Configuration Readable Summary Card */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" />
            <CardTitle>
              Active Configuration Summary
              {activeConfig ? ` — ${activeConfig.name}` : ''}
            </CardTitle>
          </div>
          {onNavigate && (
            <Button variant="outline" size="sm" onClick={() => onNavigate('models')}>
              <Play className="h-3.5 w-3.5" />
              Open Models & Chat
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div className="rounded-md border border-border bg-elevated/60 p-3">
              <dt className="text-[11px] uppercase tracking-wider text-fg-muted">Protocol</dt>
              <dd className="mt-1 font-mono font-medium text-fg">
                {activeProvider?.protocol ?? 'Not configured'}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-elevated/60 p-3">
              <dt className="text-[11px] uppercase tracking-wider text-fg-muted">Base URL</dt>
              <dd className="mt-1 truncate font-mono text-fg" title={activeProvider?.baseUrl}>
                {activeProvider?.baseUrl ?? '—'}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-elevated/60 p-3">
              <dt className="text-[11px] uppercase tracking-wider text-fg-muted">Endpoint</dt>
              <dd className="mt-1 font-mono text-fg">
                {activeProvider ? resolveEndpointForProtocol(activeProvider.protocol) : '—'}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-elevated/60 p-3">
              <dt className="text-[11px] uppercase tracking-wider text-fg-muted">Model</dt>
              <dd className="mt-1 truncate font-mono text-fg">{activeModel}</dd>
            </div>
            <div className="rounded-md border border-border bg-elevated/60 p-3">
              <dt className="text-[11px] uppercase tracking-wider text-fg-muted">API Key</dt>
              <dd className="mt-1 font-mono text-fg">************</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {/* Main Center Tabs */}
      <Tabs
        value={activeSubTab}
        onValueChange={(v) => setActiveSubTab(v as 'profiles' | 'prompts' | 'presets')}
      >
        <TabsList>
          <TabsTrigger value="profiles">
            <Layers className="mr-1.5 h-3.5 w-3.5" />
            Configuration Profiles ({configs.length})
          </TabsTrigger>
          <TabsTrigger value="prompts">
            <BookOpen className="mr-1.5 h-3.5 w-3.5" />
            Prompt Library ({prompts.length})
          </TabsTrigger>
          <TabsTrigger value="presets">
            Request Templates & Presets
          </TabsTrigger>
        </TabsList>

        {/* Profiles Tab */}
        <TabsContent value="profiles" className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All Protocols'],
                ['openai_compatible', 'OpenAI Chat Completions'],
                ['openai_responses', 'OpenAI Responses'],
                ['anthropic_messages', 'Anthropic Messages'],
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

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Profile List */}
            <div className="lg:col-span-7 space-y-2.5">
              {filteredConfigs.length === 0 ? (
                <Card>
                  <CardContent className="p-6 text-center text-xs text-fg-muted">
                    No configuration profiles for this protocol filter yet. Create one on the right.
                  </CardContent>
                </Card>
              ) : (
                filteredConfigs.map((cfg) => {
                  const prov = providers.find((p) => p.id === cfg.providerId);
                  const isActive = cfg.id === activeConfigId;
                  return (
                    <Card key={cfg.id} className={isActive ? 'border-accent/60' : undefined}>
                      <CardContent className="p-3.5 flex flex-col gap-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-fg truncate">
                                {cfg.name}
                              </span>
                              {isActive && <Badge variant="accent">Active</Badge>}
                              {prov && <Badge variant="mono">{prov.protocol}</Badge>}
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
                              onClick={() => deleteMutation.mutate(cfg.id)}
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

            {/* Profile Editor Form */}
            <Card className="lg:col-span-5 h-fit">
              <CardHeader>
                <CardTitle>
                  {editingProfileId ? 'Edit Configuration Profile' : 'New Configuration Profile'}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSaveProfile} className="space-y-3 text-xs">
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
                            {p.name} ({p.protocol})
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
                      placeholder="Optional default system instructions..."
                      className="min-h-[68px] text-xs"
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
                  <div className="flex justify-end gap-2 pt-2">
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
        </TabsContent>

        {/* Prompt Library Tab */}
        <TabsContent value="prompts" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 space-y-2.5">
              {prompts.length === 0 ? (
                <Card>
                  <CardContent className="p-6 text-center text-xs text-fg-muted">
                    No prompt templates yet. Create reusable prompts with {`{{variables}}`} on the right.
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
                            <p className="text-xs text-fg-secondary mt-0.5">{tpl.description}</p>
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
                      {tpl.variables.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {tpl.variables.map((v) => (
                            <Badge key={v} variant="mono">{`{{${v}}}`}</Badge>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </div>

            <Card className="lg:col-span-5 h-fit">
              <CardHeader>
                <CardTitle>{editingPromptId ? 'Edit Prompt Template' : 'New Prompt Template'}</CardTitle>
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
                      placeholder="Short summary of what this prompt tests..."
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-fg-secondary">System Prompt</label>
                    <Textarea
                      value={promptSystem}
                      onChange={(e) => setPromptSystem(e.target.value)}
                      className="min-h-[56px] text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-fg-secondary">Prompt Text</label>
                    <Textarea
                      value={promptUser}
                      onChange={(e) => setPromptUser(e.target.value)}
                      placeholder="Review {{endpoint}} for {{issue}}..."
                      className="min-h-[88px] font-mono text-xs"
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
                    <span className="font-medium text-fg-secondary">Mark as favorite</span>
                    <Switch
                      aria-label="Favorite prompt template"
                      checked={promptFavorite}
                      onCheckedChange={setPromptFavorite}
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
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
        </TabsContent>

        {/* Presets Tab */}
        <TabsContent value="presets">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {API_REQUEST_PRESETS.map((preset) => (
              <Card key={preset.id}>
                <CardContent className="p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-fg">{preset.name}</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        createProfileMutation.mutate({
                          name: `${preset.name} Profile`,
                          description: preset.description,
                          providerId: activeProviderId,
                          modelKey: activeModel !== 'Not selected' ? activeModel : null,
                          systemPrompt: preset.systemPrompt ?? null,
                          parameters: { stream: true, ...preset.parameters },
                          customHeaders: {},
                          isDefault: false,
                        })
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Save as Profile
                    </Button>
                  </div>
                  <p className="text-xs text-fg-secondary">{preset.description}</p>
                  <pre className="rounded border border-border bg-code-bg p-2.5 font-mono text-[11px] text-fg-secondary">
                    {JSON.stringify(preset.parameters, null, 2)}
                  </pre>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
