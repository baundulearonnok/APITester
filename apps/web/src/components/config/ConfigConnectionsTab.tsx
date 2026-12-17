import type {
  AuthScheme,
  ProtocolDetectionResult,
  ProtocolFamily,
  ProviderDiagnosticResult,
  ProviderPresetId,
} from '@apitester/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCw,
  Sparkles,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react';
import * as React from 'react';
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
} from '@/components/ui';
import {
  type ProviderWithCreds,
  type StudioNotification,
  ApiStudioError,
  addProviderCred,
  copyProviderCredentialSecret,
  createProviderRecord,
  deleteProviderCred,
  deleteProviderRecord,
  detectProviderProto,
  duplicateProviderRecord,
  fetchProviderDetail,
  fetchProviders,
  rotateProviderCred,
  setDefaultProviderCred,
  testProviderConn,
  updateProviderRecord,
} from '@/lib/api-studio';
import { cn, formatLatencyMs } from '@/lib/utils';
import {
  AUTH_SCHEME_LABELS,
  getConfidenceBadgeVariant,
  PRESET_LABELS,
  PROTOCOL_LABELS,
  parseHeaderRows,
} from '@/lib/workbench-utils';

interface ProviderFormState {
  name: string;
  presetId: ProviderPresetId;
  protocol: ProtocolFamily;
  baseUrl: string;
  authScheme: AuthScheme;
  authHeaderName: string;
  apiVersion: string;
  organizationId: string;
  timeoutMs: number;
  allowPrivateNetwork: boolean;
  tlsVerify: boolean;
  enabled: boolean;
  initialApiKey: string;
  headerRows: Array<{ key: string; value: string }>;
}

const EMPTY_FORM: ProviderFormState = {
  name: '',
  presetId: 'custom',
  protocol: 'openai_compatible',
  baseUrl: '',
  authScheme: 'bearer',
  authHeaderName: '',
  apiVersion: '',
  organizationId: '',
  timeoutMs: 60_000,
  allowPrivateNetwork: false,
  tlsVerify: true,
  enabled: true,
  initialApiKey: '',
  headerRows: [],
};

function toFormState(p: ProviderWithCreds): ProviderFormState {
  return {
    name: p.name,
    presetId: p.presetId ?? 'custom',
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    authScheme: p.authScheme,
    authHeaderName: p.authHeaderName ?? '',
    apiVersion: p.apiVersion ?? '',
    organizationId: p.organizationId ?? '',
    timeoutMs: p.timeoutMs ?? 60_000,
    allowPrivateNetwork: p.allowPrivateNetwork ?? false,
    tlsVerify: p.tlsVerify ?? true,
    enabled: p.enabled ?? true,
    initialApiKey: '',
    headerRows: Object.entries(p.customHeaders ?? {}).map(([key, value]) => ({ key, value })),
  };
}

export function ConfigConnectionsTab({
  onNotify,
}: {
  onNotify?: (n: StudioNotification) => void;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [creatingNew, setCreatingNew] = React.useState(false);
  const [form, setForm] = React.useState<ProviderFormState>(EMPTY_FORM);
  const [detectResult, setDetectResult] = React.useState<ProtocolDetectionResult | null>(null);
  const [testResult, setTestResult] = React.useState<ProviderDiagnosticResult | null>(null);

  const [newCredLabel, setNewCredLabel] = React.useState('Default');
  const [newCredSecret, setNewCredSecret] = React.useState('');
  const [rotatingCredId, setRotatingCredId] = React.useState<string | null>(null);
  const [rotateSecret, setRotateSecret] = React.useState('');
  const [copiedCredId, setCopiedCredId] = React.useState<string | null>(null);
  const [copyingCredId, setCopyingCredId] = React.useState<string | null>(null);

  const handleCopyCred = async (credId: string) => {
    if (!selectedId || copyingCredId) return;
    setCopyingCredId(credId);
    try {
      const secret = await copyProviderCredentialSecret(selectedId, credId);
      await navigator.clipboard.writeText(secret);
      setCopiedCredId(credId);
      setTimeout(() => setCopiedCredId((prev) => (prev === credId ? null : prev)), 2000);
      onNotify?.({ type: 'success', title: 'API key copied to clipboard' });
    } catch (err) {
      onNotify?.({
        type: 'error',
        title: 'Failed to copy API key',
        message: (err as Error).message,
      });
    } finally {
      setCopyingCredId(null);
    }
  };

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: fetchProviders,
    retry: 1,
  });

  const detailQuery = useQuery({
    queryKey: ['provider-detail', selectedId],
    queryFn: () => fetchProviderDetail(selectedId!),
    enabled: Boolean(selectedId) && !creatingNew,
    retry: 1,
  });

  const providers = (providersQuery.data ?? []) as ProviderWithCreds[];

  React.useEffect(() => {
    if (!creatingNew && !selectedId && providers[0]) {
      setSelectedId(providers[0].id);
    }
  }, [creatingNew, providers, selectedId]);

  React.useEffect(() => {
    if (creatingNew) return;
    if (detailQuery.data?.provider) {
      setForm(toFormState(detailQuery.data.provider));
    } else if (selectedId) {
      const found = providers.find((p) => p.id === selectedId);
      if (found) setForm(toFormState(found));
    }
  }, [creatingNew, detailQuery.data, providers, selectedId]);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['providers'] });
    if (selectedId) {
      await queryClient.invalidateQueries({ queryKey: ['provider-detail', selectedId] });
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const customHeaders = parseHeaderRows(form.headerRows);
      if (creatingNew || !selectedId) {
        return createProviderRecord({
          name: form.name.trim(),
          presetId: form.presetId,
          protocol: form.protocol,
          baseUrl: form.baseUrl.trim(),
          authScheme: form.authScheme,
          authHeaderName: form.authHeaderName.trim() || null,
          apiVersion: form.apiVersion.trim() || null,
          organizationId: form.organizationId.trim() || null,
          timeoutMs: Number(form.timeoutMs) || 60_000,
          allowPrivateNetwork: form.allowPrivateNetwork,
          tlsVerify: form.tlsVerify,
          enabled: form.enabled,
          customHeaders,
          apiKey: form.initialApiKey.trim() || undefined,
        });
      }
      const updated = await updateProviderRecord(selectedId, {
        name: form.name.trim(),
        presetId: form.presetId,
        protocol: form.protocol,
        baseUrl: form.baseUrl.trim(),
        authScheme: form.authScheme,
        authHeaderName: form.authHeaderName.trim() || null,
        apiVersion: form.apiVersion.trim() || null,
        organizationId: form.organizationId.trim() || null,
        timeoutMs: Number(form.timeoutMs) || 60_000,
        allowPrivateNetwork: form.allowPrivateNetwork,
        tlsVerify: form.tlsVerify,
        enabled: form.enabled,
        customHeaders,
      });
      return { provider: updated, credentials: detailQuery.data?.credentials ?? [] };
    },
    onSuccess: async (res) => {
      setCreatingNew(false);
      setSelectedId(res.provider.id);
      await invalidate();
      onNotify?.({
        type: 'success',
        title: creatingNew ? 'Provider created' : 'Provider updated',
        message: res.provider.name,
      });
    },
    onError: (err) => {
      onNotify?.({
        type: 'error',
        title: 'Save failed',
        message: (err as Error).message,
      });
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => duplicateProviderRecord(id),
    onSuccess: async (res) => {
      setCreatingNew(false);
      setSelectedId(res.provider.id);
      await invalidate();
      onNotify?.({ type: 'success', title: 'Provider duplicated', message: res.provider.name });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteProviderRecord(id),
    onSuccess: async () => {
      setSelectedId(null);
      await invalidate();
      onNotify?.({ type: 'info', title: 'Provider deleted' });
    },
  });

  const detectMutation = useMutation({
    mutationFn: (id: string) => detectProviderProto(id),
    onSuccess: (res) => {
      setDetectResult(res);
      onNotify?.({
        type: res.error ? 'warning' : 'success',
        title: `Protocol: ${PROTOCOL_LABELS[res.detectedProtocol]}`,
        message: `Confidence ${res.confidence} (${formatLatencyMs(res.responseTimeMs)})`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Detection failed', message: (err as Error).message });
    },
  });

  const testMutation = useMutation({
    mutationFn: (id: string) => testProviderConn(id),
    onSuccess: (res) => {
      setTestResult(res);
      onNotify?.({
        type: res.status === 'ok' ? 'success' : 'warning',
        title: `Health: ${res.status}`,
        message: res.error?.message ?? `Latency ${formatLatencyMs(res.latencyMs)}`,
      });
    },
    onError: (err) => {
      onNotify?.({ type: 'error', title: 'Connection test failed', message: (err as Error).message });
    },
  });

  const addCredMutation = useMutation({
    mutationFn: () =>
      addProviderCred(selectedId!, {
        label: newCredLabel.trim() || 'Default',
        secret: newCredSecret.trim(),
        isDefault: true,
      }),
    onSuccess: async () => {
      setNewCredSecret('');
      await invalidate();
      onNotify?.({ type: 'success', title: 'API key stored securely' });
    },
    onError: (err) => {
      // Duplicate keys are a user-fixable mistake, not a failure: explain it.
      if (err instanceof ApiStudioError && err.normalizedError?.code === 'DUPLICATE_CREDENTIAL') {
        onNotify?.({
          type: 'warning',
          title: 'Duplicate API key',
          message:
            err.normalizedError.message +
            (err.normalizedError.remediationHint ? ` ${err.normalizedError.remediationHint}` : ''),
        });
        return;
      }
      onNotify?.({ type: 'error', title: 'Credential error', message: (err as Error).message });
    },
  });

  const rotateCredMutation = useMutation({
    mutationFn: ({ credId, secret }: { credId: string; secret: string }) =>
      rotateProviderCred(selectedId!, credId, secret),
    onSuccess: async () => {
      setRotatingCredId(null);
      setRotateSecret('');
      await invalidate();
      onNotify?.({ type: 'success', title: 'API key rotated' });
    },
  });

  const setDefaultCredMutation = useMutation({
    mutationFn: (credId: string) => setDefaultProviderCred(selectedId!, credId),
    onSuccess: () => void invalidate(),
  });

  const deleteCredMutation = useMutation({
    mutationFn: (credId: string) => deleteProviderCred(selectedId!, credId),
    onSuccess: () => void invalidate(),
  });

  const credentials = detailQuery.data?.credentials ?? [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Provider List */}
      <div className="lg:col-span-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-fg-secondary">
            Saved Providers ({providers.length})
          </span>
          <Button
            size="sm"
            onClick={() => {
              setCreatingNew(true);
              setSelectedId(null);
              setForm(EMPTY_FORM);
              setDetectResult(null);
              setTestResult(null);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            New Provider
          </Button>
        </div>

        {providers.length === 0 ? (
          <Card>
            <CardContent className="p-5 text-center text-xs text-fg-muted">
              No providers saved yet.
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-2">
            {providers.map((p) => {
              const active = !creatingNew && p.id === selectedId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setCreatingNew(false);
                    setSelectedId(p.id);
                    setDetectResult(null);
                    setTestResult(null);
                  }}
                  className={cn(
                    'w-full rounded-xl border p-3 text-left transition-all cursor-pointer',
                    active
                      ? 'border-accent ring-1 ring-accent bg-accent-soft/25'
                      : 'border-border bg-surface hover:border-border-strong',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-fg truncate">{p.name}</span>
                    <Badge variant="mono">{PROTOCOL_LABELS[p.protocol]}</Badge>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-fg-secondary">
                    {p.baseUrl}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Editor & Credentials */}
      <div className="lg:col-span-8 space-y-4">
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle>
              {creatingNew ? 'Add Provider Connection' : `Edit Connection: ${form.name || 'Provider'}`}
            </CardTitle>
            {!creatingNew && selectedId && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={detectMutation.isPending}
                  onClick={() => detectMutation.mutate(selectedId)}
                >
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  Detect Protocol
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={testMutation.isPending}
                  onClick={() => testMutation.mutate(selectedId)}
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', testMutation.isPending && 'animate-spin')} />
                  Test Connection
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => duplicateMutation.mutate(selectedId)}
                  aria-label="Duplicate provider"
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => deleteMutation.mutate(selectedId)}
                  aria-label="Delete provider"
                >
                  <Trash2 className="h-3.5 w-3.5 text-danger" />
                </Button>
              </div>
            )}
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Connection Name</label>
                <Input
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="OpenAI Production"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Protocol</label>
                <Select
                  value={form.protocol}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, protocol: e.target.value as ProtocolFamily }))
                  }
                >
                  {Object.entries(PROTOCOL_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Base URL</label>
                <Input
                  value={form.baseUrl}
                  onChange={(e) => setForm((p) => ({ ...p, baseUrl: e.target.value }))}
                  placeholder="https://api.openai.com/v1"
                  className="font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Auth Scheme</label>
                <Select
                  value={form.authScheme}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, authScheme: e.target.value as AuthScheme }))
                  }
                >
                  {Object.entries(AUTH_SCHEME_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">
                  API Version (OpenAI / Anthropic)
                </label>
                <Input
                  value={form.apiVersion}
                  onChange={(e) => setForm((p) => ({ ...p, apiVersion: e.target.value }))}
                  placeholder="e.g. 2023-06-01"
                  className="font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Organization ID</label>
                <Input
                  value={form.organizationId}
                  onChange={(e) => setForm((p) => ({ ...p, organizationId: e.target.value }))}
                  placeholder="Optional org ID"
                  className="font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Preset</label>
                <Select
                  value={form.presetId}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, presetId: e.target.value as ProviderPresetId }))
                  }
                >
                  {Object.entries(PRESET_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            {creatingNew && (
              <div>
                <label className="mb-1 block font-medium text-fg-secondary">Initial API Key</label>
                <Input
                  type="password"
                  value={form.initialApiKey}
                  onChange={(e) => setForm((p) => ({ ...p, initialApiKey: e.target.value }))}
                  placeholder="Encrypted in local DPAPI/AES-256-GCM vault"
                  className="font-mono text-xs"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <label className="flex items-center justify-between rounded-md border border-border bg-elevated/50 px-3 py-2">
                <span className="text-fg-secondary">Private Network (SSRF)</span>
                <Switch
                  checked={form.allowPrivateNetwork}
                  onCheckedChange={(v) => setForm((p) => ({ ...p, allowPrivateNetwork: v }))}
                />
              </label>
              <label className="flex items-center justify-between rounded-md border border-border bg-elevated/50 px-3 py-2">
                <span className="text-fg-secondary">Verify TLS</span>
                <Switch
                  checked={form.tlsVerify}
                  onCheckedChange={(v) => setForm((p) => ({ ...p, tlsVerify: v }))}
                />
              </label>
              <label className="flex items-center justify-between rounded-md border border-border bg-elevated/50 px-3 py-2">
                <span className="text-fg-secondary">Enabled</span>
                <Switch
                  checked={form.enabled}
                  onCheckedChange={(v) => setForm((p) => ({ ...p, enabled: v }))}
                />
              </label>
            </div>

            {(detectResult || testResult) && (
              <div className="rounded-lg border border-border bg-elevated/60 p-3 space-y-2">
                {detectResult && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">Detection:</span>
                    <Badge variant={getConfidenceBadgeVariant(detectResult.confidence)}>
                      {PROTOCOL_LABELS[detectResult.detectedProtocol]} ({detectResult.confidence})
                    </Badge>
                    <span className="font-mono text-[11px] text-fg-muted">
                      {formatLatencyMs(detectResult.responseTimeMs)}
                    </span>
                  </div>
                )}
                {testResult && (
                  <div className="flex flex-wrap items-center gap-2">
                    {testResult.status === 'ok' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-danger" />
                    )}
                    <span className="font-medium text-fg">Status: {testResult.status}</span>
                    <span className="font-mono text-[11px] text-fg-muted">
                      {formatLatencyMs(testResult.latencyMs)}
                    </span>
                    {testResult.error && (
                      <span className="text-danger">{testResult.error.message}</span>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                size="sm"
                disabled={!form.name.trim() || !form.baseUrl.trim() || saveMutation.isPending}
                onClick={() => saveMutation.mutate()}
              >
                {saveMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {creatingNew ? 'Create Provider' : 'Save Connection'}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Masked Credentials Section */}
        {!creatingNew && selectedId && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-accent" />
                Stored Credentials (Masked)
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {credentials.length === 0 ? (
                <p className="text-fg-muted">No API keys stored for this provider yet.</p>
              ) : (
                <div className="space-y-2">
                  {credentials.map((cred) => (
                    <div
                      key={cred.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-elevated/40 p-2.5"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-fg">{cred.label}</span>
                          {cred.isDefault && <Badge variant="accent">Default</Badge>}
                        </div>
                        <div className="font-mono text-[11px] text-fg-secondary">
                          {cred.maskedValue}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {!cred.isDefault && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDefaultCredMutation.mutate(cred.id)}
                          >
                            <Star className="h-3 w-3" />
                            Set Default
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={copyingCredId === cred.id}
                          aria-label={`Copy API key ${cred.label}`}
                          onClick={() => void handleCopyCred(cred.id)}
                        >
                          {copiedCredId === cred.id ? (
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
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setRotatingCredId(rotatingCredId === cred.id ? null : cred.id);
                            setRotateSecret('');
                          }}
                        >
                          <RotateCw className="h-3 w-3" />
                          Rotate
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete credential ${cred.label}`}
                          onClick={() => deleteCredMutation.mutate(cred.id)}
                        >
                          <Trash2 className="h-3 w-3 text-danger" />
                        </Button>
                      </div>

                      {rotatingCredId === cred.id && (
                        <div className="flex w-full items-center gap-2 border-t border-border pt-2 mt-1">
                          <Input
                            type="password"
                            value={rotateSecret}
                            onChange={(e) => setRotateSecret(e.target.value)}
                            placeholder="New API key secret..."
                            className="h-8 flex-1 font-mono text-xs"
                          />
                          <Button
                            size="sm"
                            disabled={!rotateSecret.trim()}
                            onClick={() =>
                              rotateCredMutation.mutate({
                                credId: cred.id,
                                secret: rotateSecret.trim(),
                              })
                            }
                          >
                            Save Key
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
                <div className="w-32">
                  <label className="mb-1 block text-[11px] text-fg-secondary">Label</label>
                  <Input
                    value={newCredLabel}
                    onChange={(e) => setNewCredLabel(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="flex-1 min-w-48">
                  <label className="mb-1 block text-[11px] text-fg-secondary">New API Key</label>
                  <Input
                    type="password"
                    value={newCredSecret}
                    onChange={(e) => setNewCredSecret(e.target.value)}
                    placeholder="sk-..."
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <Button
                  size="sm"
                  disabled={!newCredSecret.trim() || addCredMutation.isPending}
                  onClick={() => addCredMutation.mutate()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Key
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
