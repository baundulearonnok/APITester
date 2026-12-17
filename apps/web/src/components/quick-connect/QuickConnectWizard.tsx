import type {
  ModelTestResult,
  ModelWithHealth,
  NormalizedError,
  ProtocolDetectionMode,
  ProtocolDetectionResult,
  ProtocolFamily,
  Provider,
  QuickConnectSseEvent,
  QuickConnectStep,
} from '@apitester/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
  Zap,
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
  ApiClientError,
  createConfiguration,
  createManualModel,
  createProvider,
  detectQuickConnect,
  discoverModels,
  getSettings,
  runModelTest,
  saveFunctionalModels,
  streamQuickConnect,
  syncProviderFunctionalModels,
  updateSettings,
} from '@/lib/api-connections';
import { cn } from '@/lib/utils';
import { maskApiKeyPreview, parseHeaderRows, PROTOCOL_LABELS } from '@/lib/workbench-utils';
import { useWorkbenchStore } from '@/stores/workbench-store';
import { QuickConnectModelTable } from './QuickConnectModelTable';
import { QuickConnectSummary } from './QuickConnectSummary';

type StepVisualState = 'pending' | 'started' | 'completed' | 'skipped' | 'failed';

const STEP_ORDER: Array<{ id: QuickConnectStep; label: string }> = [
  { id: 'validating', label: 'Validating' },
  { id: 'detecting_protocol', label: 'Detecting Protocol' },
  { id: 'authenticating', label: 'Authenticating' },
  { id: 'fetching_models', label: 'Fetching Models' },
  { id: 'testing_models', label: 'Testing Models' },
  { id: 'finalizing', label: 'Finalizing' },
];

const PROTOCOL_OPTIONS: Array<{ value: ProtocolDetectionMode; label: string }> = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'openai_compatible', label: 'OpenAI Compatible' },
  { value: 'openai_responses', label: 'OpenAI Responses' },
  { value: 'anthropic_messages', label: 'Anthropic' },
];

export interface QuickConnectSeed {
  name?: string;
  baseUrl?: string;
  detectionMode?: ProtocolDetectionMode;
  allowPrivateNetwork?: boolean;
}

export interface QuickConnectWizardProps {
  seed?: QuickConnectSeed | null;
  onSaved?: (provider: Provider, selectedModelKey?: string | null) => void;
  onClose?: () => void;
  compact?: boolean;
}

function deriveHostName(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname || 'Custom Connection';
  } catch {
    return 'Custom Connection';
  }
}

export function QuickConnectWizard({
  seed,
  onSaved,
  onClose,
  compact = false,
}: QuickConnectWizardProps) {
  const queryClient = useQueryClient();
  const setActiveSelection = useWorkbenchStore((s) => s.setActiveSelection);
  const setActiveConfigurationId = useWorkbenchStore((s) => s.setActiveConfigurationId);
  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab);
  const setOpenChatOnModels = useWorkbenchStore((s) => s.setOpenChatOnModels);
  const setQuickConnectOpen = useWorkbenchStore((s) => s.setQuickConnectOpen);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  // Form fields
  const [detectionMode, setDetectionMode] = React.useState<ProtocolDetectionMode>('auto');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [connectionName, setConnectionName] = React.useState('');
  const [headerRows, setHeaderRows] = React.useState<Array<{ key: string; value: string }>>([]);
  const [allowPrivateNetwork, setAllowPrivateNetwork] = React.useState(false);

  React.useEffect(() => {
    if (!seed) return;
    if (seed.baseUrl !== undefined) setBaseUrl(seed.baseUrl);
    if (seed.name !== undefined) setConnectionName(seed.name);
    if (seed.detectionMode !== undefined) setDetectionMode(seed.detectionMode);
    if (seed.allowPrivateNetwork !== undefined) {
      setAllowPrivateNetwork(seed.allowPrivateNetwork);
    }
  }, [seed]);

  // Live workflow state
  const [running, setRunning] = React.useState(false);
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: getSettings,
    staleTime: 60_000,
  });
  const [activeAction, setActiveAction] = React.useState<'detect' | 'fetch' | 'test' | null>(null);
  const [steps, setSteps] = React.useState<Record<QuickConnectStep, StepVisualState>>({
    validating: 'pending',
    detecting_protocol: 'pending',
    authenticating: 'pending',
    fetching_models: 'pending',
    testing_models: 'pending',
    finalizing: 'pending',
  });
  const [stepMessages, setStepMessages] = React.useState<Partial<Record<QuickConnectStep, string>>>(
    {},
  );
  const [modelTestCounter, setModelTestCounter] = React.useState<{
    done: number;
    total: number;
    currentKey?: string;
  } | null>(null);

  const [detectionResult, setDetectionResult] = React.useState<ProtocolDetectionResult | null>(null);
  const [models, setModels] = React.useState<ModelWithHealth[]>([]);
  const [testResults, setTestResults] = React.useState<ModelTestResult[]>([]);
  const [warnings, setWarnings] = React.useState<NormalizedError[]>([]);
  const [workflowError, setWorkflowError] = React.useState<NormalizedError | null>(null);
  const [retestingModelKey, setRetestingModelKey] = React.useState<string | null>(null);

  // Failure recovery & manual model input
  const [manualModelInput, setManualModelInput] = React.useState('');

  // Explicit save confirmation state (NEVER silently save API keys!)
  const [savedProvider, setSavedProvider] = React.useState<Provider | null>(null);
  const [saveFunctionalOnly, setSaveFunctionalOnly] = React.useState(false);
  const [functionalToggleTouched, setFunctionalToggleTouched] = React.useState(false);
  const [syncingFunctional, setSyncingFunctional] = React.useState(false);
  const [saveAsConfig, setSaveAsConfig] = React.useState(false);
  const [configName, setConfigName] = React.useState('');
  const [setAsActive, setSetAsActive] = React.useState(true);
  const [selectedActiveModelKey, setSelectedActiveModelKey] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [pendingActionAfterSave, setPendingActionAfterSave] = React.useState<{
    type: 'chat' | 'use';
    modelKey: string;
  } | null>(null);

  const abortRef = React.useRef<AbortController | null>(null);

  const hasTestedFunctionalModels = React.useMemo(
    () => models.some((m) => m.healthStatus === 'available' || m.healthStatus === 'slow'),
    [models],
  );

  React.useEffect(() => {
    if (!functionalToggleTouched && hasTestedFunctionalModels) {
      setSaveFunctionalOnly(true);
    }
  }, [functionalToggleTouched, hasTestedFunctionalModels]);

  React.useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const resetProgress = () => {
    setSteps({
      validating: 'pending',
      detecting_protocol: 'pending',
      authenticating: 'pending',
      fetching_models: 'pending',
      testing_models: 'pending',
      finalizing: 'pending',
    });
    setStepMessages({});
    setModelTestCounter(null);
    setWorkflowError(null);
    setWarnings([]);
    setFunctionalToggleTouched(false);
    setSaveFunctionalOnly(false);
  };

  const buildPayload = (
    testModels: boolean,
    overrideMode?: ProtocolDetectionMode,
    maxModelsToTest = 100,
  ) => {
    const trimmedUrl = baseUrl.trim();
    const customHeaders = parseHeaderRows(headerRows);
    const mode = overrideMode ?? detectionMode;
    return {
      name: connectionName.trim() || undefined,
      baseUrl: trimmedUrl,
      apiKey: apiKey.trim() || undefined,
      detectionMode: mode,
      allowPrivateNetwork,
      tlsVerify: true,
      timeoutMs: 30_000,
      customHeaders,
      testModels,
      maxModelsToTest,
      saveProvider: false, // Critical: NEVER silently save API keys during probe/test
    };
  };

  const validateBaseUrl = (): string | null => {
    const trimmed = baseUrl.trim();
    if (!trimmed) {
      return 'Base URL is required.';
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return 'Base URL must use http:// or https://.';
      }
      return null;
    } catch {
      return 'Enter a valid URL including http:// or https://.';
    }
  };

  const handleDetectProtocol = async () => {
    const urlError = validateBaseUrl();
    if (urlError) {
      setWorkflowError({
        code: 'validation_error',
        category: 'validation_error',
        message: urlError,
        retryable: false,
      });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    resetProgress();
    setSavedProvider(null);
    setRunning(true);
    setActiveAction('detect');
    setSteps((prev) => ({ ...prev, validating: 'completed', detecting_protocol: 'started' }));

    try {
      const result = await detectQuickConnect(
        {
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || undefined,
          detectionMode,
          allowPrivateNetwork,
          customHeaders: parseHeaderRows(headerRows),
        },
        controller.signal,
      );
      setDetectionResult(result);
      setSteps((prev) => ({
        ...prev,
        detecting_protocol: 'completed',
        authenticating: result.authValid === false ? 'failed' : 'completed',
      }));
      if (result.error) {
        setWorkflowError(result.error);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      const apiErr = err instanceof ApiClientError ? err.normalized : undefined;
      setSteps((prev) => ({ ...prev, detecting_protocol: 'failed' }));
      setWorkflowError(
        apiErr ?? {
          code: 'detect_failed',
          category: 'network',
          message: (err as Error).message,
          retryable: true,
        },
      );
    } finally {
      setRunning(false);
      setActiveAction(null);
    }
  };

  const runStreamWorkflow = async (
    testModels: boolean,
    overrideMode?: ProtocolDetectionMode,
    maxModelsToTest = 100,
  ) => {
    const urlError = validateBaseUrl();
    if (urlError) {
      setWorkflowError({
        code: 'validation_error',
        category: 'validation_error',
        message: urlError,
        retryable: false,
      });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    resetProgress();
    setSavedProvider(null);
    setModels([]);
    setTestResults([]);
    setRunning(true);
    setActiveAction(testModels ? 'test' : 'fetch');

    const handleEvent = (ev: QuickConnectSseEvent) => {
      switch (ev.type) {
        case 'step':
          setSteps((prev) => ({ ...prev, [ev.step]: ev.status }));
          setStepMessages((prev) => ({ ...prev, [ev.step]: ev.message }));
          break;
        case 'detection':
          setDetectionResult(ev.result);
          break;
        case 'models_discovered': {
          const initialModels: ModelWithHealth[] = ev.models.map((m) => ({
            ...m,
            healthStatus: 'unknown',
            latestTest: null,
          }));
          setModels(initialModels);
          const firstModel = initialModels[0];
          if (firstModel) {
            setSelectedActiveModelKey((prev) => prev || firstModel.modelKey);
          }
          break;
        }
        case 'model_test_progress':
          setModelTestCounter({
            done: ev.status === 'completed' ? ev.index + 1 : ev.index,
            total: ev.total,
            currentKey: ev.modelKey,
          });
          if (ev.status === 'completed' && ev.result) {
            const testRes = ev.result;
            setTestResults((prev) => [
              ...prev.filter((r) => r.modelKey !== testRes.modelKey),
              testRes,
            ]);
            setModels((prev) =>
              prev.map((m) =>
                m.modelKey === testRes.modelKey
                  ? {
                      ...m,
                      latestTest: testRes,
                      healthStatus: testRes.success
                        ? (testRes.totalLatencyMs ?? testRes.ttftMs ?? 0) >
                          (settingsQuery.data?.slowThresholdMs ?? 2500)
                          ? 'slow'
                          : 'available'
                        : testRes.error?.category === 'auth'
                          ? 'auth_error'
                          : testRes.error?.category === 'rate_limit'
                            ? 'rate_limited'
                            : testRes.error?.category === 'timeout'
                              ? 'timeout'
                              : 'unavailable',
                    }
                  : m,
              ),
            );
          }
          break;
        case 'partial_error':
          setWarnings((prev) => [...prev, ev.error]);
          break;
        case 'complete':
          setDetectionResult(ev.detection);
          setModels(ev.models);
          setTestResults(ev.testResults);
          setWarnings(ev.warnings ?? []);
          {
            const firstHealthy =
              ev.models.find((m) => m.healthStatus === 'available') ?? ev.models[0];
            if (firstHealthy) {
              setSelectedActiveModelKey((prev) => prev || firstHealthy.modelKey);
            }
          }
          break;
        case 'error':
          if (ev.step) {
            setSteps((prev) => ({ ...prev, [ev.step!]: 'failed' }));
          }
          setWorkflowError(ev.error);
          break;
      }
    };

    try {
      await streamQuickConnect(buildPayload(testModels, overrideMode, maxModelsToTest), {
        signal: controller.signal,
        onEvent: handleEvent,
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        pushToast({ type: 'info', title: 'Quick Connect cancelled' });
        return;
      }
      const apiErr = err instanceof ApiClientError ? err.normalized : undefined;
      setWorkflowError(
        apiErr ?? {
          code: 'quick_connect_failed',
          category: 'network',
          message: (err as Error).message,
          retryable: true,
        },
      );
    } finally {
      setRunning(false);
      setActiveAction(null);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setRunning(false);
    setActiveAction(null);
  };

  const handleAddManualModel = () => {
    const key = manualModelInput.trim();
    if (!key) return;
    const exists = models.some((m) => m.modelKey === key);
    if (!exists) {
      const now = new Date().toISOString();
      const manual: ModelWithHealth = {
        id: `manual_${key}`,
        providerId: savedProvider?.id ?? 'unsaved',
        modelKey: key,
        displayName: key,
        source: 'manual',
        capabilities: { chat: true, streaming: true },
        tags: ['manual'],
        enabled: true,
        isFavorite: false,
        createdAt: now,
        updatedAt: now,
        healthStatus: 'unknown',
        latestTest: null,
      };
      setModels((prev) => [manual, ...prev]);
      setSelectedActiveModelKey((prev) => prev || key);
    }
    setManualModelInput('');
  };

  const resolvedProtocol: ProtocolFamily =
    detectionMode !== 'auto'
      ? detectionMode
      : detectionResult?.detectedProtocol ?? 'openai_compatible';

  const resolvedName = connectionName.trim() || deriveHostName(baseUrl.trim());

  const handleConfirmSave = async (overrideUseModel?: { type: 'chat' | 'use'; modelKey: string }) => {
    const urlError = validateBaseUrl();
    if (urlError) {
      setWorkflowError({
        code: 'validation_error',
        category: 'validation_error',
        message: urlError,
        retryable: false,
      });
      return;
    }

    setSaving(true);
    try {
      const targetModelKey =
        overrideUseModel?.modelKey || selectedActiveModelKey || models[0]?.modelKey;
      const effectiveAuthScheme =
        detectionResult?.detectedAuthScheme ??
        (resolvedProtocol === 'anthropic_messages' ? 'x_api_key' : 'bearer');

      const { provider } = await createProvider({
        name: resolvedName,
        protocol: resolvedProtocol,
        baseUrl: detectionResult?.normalizedBaseUrl || baseUrl.trim(),
        authScheme: apiKey.trim() ? effectiveAuthScheme : 'none',
        customHeaders: parseHeaderRows(headerRows),
        allowPrivateNetwork,
        tlsVerify: true,
        timeoutMs: 30_000,
        enabled: true,
        apiKey: apiKey.trim() || undefined,
      });

      // Persist discovered/functional and manual models
      if (models.length > 0) {
        if (hasTestedFunctionalModels && saveFunctionalOnly) {
          const seenKeys = new Set<string>();
          const functionalSubset = models.filter((m) => {
            const isFunctional =
              m.healthStatus === 'available' || m.healthStatus === 'slow';
            const isManual = m.source === 'manual';
            const isClickedTarget =
              Boolean(overrideUseModel?.modelKey) && m.modelKey === overrideUseModel?.modelKey;
            if (!isFunctional && !isManual && !isClickedTarget) return false;
            if (seenKeys.has(m.modelKey)) return false;
            seenKeys.add(m.modelKey);
            return true;
          });

          if (functionalSubset.length > 0) {
            await saveFunctionalModels(
              provider.id,
              functionalSubset.map((m) => ({
                modelKey: m.modelKey,
                displayName: m.displayName,
                contextWindow: m.contextWindow ?? null,
                maxOutputTokens: m.maxOutputTokens ?? null,
                capabilities: m.capabilities ?? {},
                pricingInputPer1M: m.pricingInputPer1M ?? null,
                pricingOutputPer1M: m.pricingOutputPer1M ?? null,
                tags: m.tags ?? [],
                enabled: true,
              })),
            );
          }
        } else {
          let discoveredSaved = false;
          if (models.some((m) => m.source === 'discovered')) {
            const disc = await discoverModels(provider.id).catch(() => null);
            discoveredSaved = Boolean(disc && disc.models.length > 0);
          }
          const toCreateManually = discoveredSaved
            ? models.filter((m) => m.source === 'manual')
            : models;
          for (const m of toCreateManually) {
            await createManualModel({
              providerId: provider.id,
              modelKey: m.modelKey,
              displayName: m.displayName,
              capabilities: m.capabilities,
            }).catch(() => undefined);
          }
        }
      }

      let createdConfigId: string | null = null;
      if (saveAsConfig) {
        const config = await createConfiguration({
          name: configName.trim() || `${provider.name} Profile`,
          providerId: provider.id,
          modelKey: targetModelKey || undefined,
          parameters: { stream: true },
          customHeaders: parseHeaderRows(headerRows),
          isDefault: setAsActive,
        });
        createdConfigId = config.id;
        if (setAsActive) {
          setActiveConfigurationId(config.id);
        }
      }

      if (setAsActive || overrideUseModel) {
        setActiveSelection(provider.id, targetModelKey || null);
        await updateSettings({
          activeProviderId: provider.id,
          activeModelKey: targetModelKey || null,
          ...(createdConfigId ? { activeConfigurationId: createdConfigId } : {}),
        }).catch(() => undefined);
      }

      setSavedProvider(provider);
      setPendingActionAfterSave(null);

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['providers'] }),
        queryClient.invalidateQueries({ queryKey: ['models'] }),
        queryClient.invalidateQueries({ queryKey: ['configurations'] }),
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
      ]);

      pushToast({
        type: 'success',
        title: 'Connection saved',
        message: `${provider.name} (${PROTOCOL_LABELS[provider.protocol]}) saved securely.`,
      });

      onSaved?.(provider, targetModelKey);

      if (overrideUseModel?.type === 'chat') {
        setOpenChatOnModels(true);
        setQuickConnectOpen(false);
        onClose?.();
        setActiveTab('models');
      } else if (overrideUseModel?.type === 'use') {
        setQuickConnectOpen(false);
        onClose?.();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save provider connection.';
      pushToast({ type: 'error', title: 'Save failed', message });
    } finally {
      setSaving(false);
    }
  };

  const handleModelAction = async (type: 'chat' | 'use', model: ModelWithHealth) => {
    if (!savedProvider) {
      setSelectedActiveModelKey(model.modelKey);
      setPendingActionAfterSave({ type, modelKey: model.modelKey });
      return;
    }
    setActiveSelection(savedProvider.id, model.modelKey);
    await updateSettings({
      activeProviderId: savedProvider.id,
      activeModelKey: model.modelKey,
    }).catch(() => undefined);

    if (type === 'chat') {
      setOpenChatOnModels(true);
      setQuickConnectOpen(false);
      onClose?.();
      setActiveTab('models');
    } else {
      pushToast({
        type: 'success',
        title: 'Active model updated',
        message: model.modelKey,
      });
    }
  };

  const handleRetestModel = async (model: ModelWithHealth) => {
    if (!savedProvider) {
      await runStreamWorkflow(true);
      return;
    }
    setRetestingModelKey(model.modelKey);
    try {
      const result = await runModelTest({
        providerId: savedProvider.id,
        modelKey: model.modelKey,
        testKind: 'chat_completion',
      });
      setTestResults((prev) => [...prev.filter((r) => r.modelKey !== model.modelKey), result]);
      setModels((prev) =>
        prev.map((m) =>
          m.modelKey === model.modelKey
            ? {
                ...m,
                latestTest: result,
                healthStatus: result.success ? 'available' : 'unavailable',
              }
            : m,
        ),
      );
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Model retest failed',
        message: (err as Error).message,
      });
    } finally {
      setRetestingModelKey(null);
    }
  };

  const handleTestAndKeepFunctional = async () => {
    if (savedProvider) {
      setSyncingFunctional(true);
      try {
        const res = await syncProviderFunctionalModels(savedProvider.id, {
          testAll: true,
          pruneDead: true,
        });
        setModels(res.functionalModels);

        // Pruned dead models are no longer returned by the sync; re-test the
        // surviving ones so the table colors reflect live latency.
        const toRetest = res.functionalModels;
        const refreshed: ModelTestResult[] = [];
        for (let i = 0; i < toRetest.length; i += 1) {
          const model = toRetest[i];
          if (!model) continue;
          setRetestingModelKey(model.modelKey);
          setModelTestCounter({
            done: i,
            total: toRetest.length,
            currentKey: model.modelKey,
          });
          try {
            const result = await runModelTest({
              providerId: savedProvider.id,
              modelKey: model.modelKey,
              testKind: 'chat_completion',
            });
            refreshed.push(result);
            setTestResults((prev) => [
              ...prev.filter((r) => r.modelKey !== result.modelKey),
              result,
            ]);
            setModels((prev) =>
              prev.map((m) =>
                m.modelKey === result.modelKey
                  ? {
                      ...m,
                      latestTest: result,
                      healthStatus: result.success ? 'available' : 'unavailable',
                    }
                  : m,
              ),
            );
          } catch (err) {
            pushToast({
              type: 'error',
              title: 'Model retest failed',
              message: `${model.modelKey}: ${(err as Error).message}`,
            });
          }
        }
        setModelTestCounter(null);
        setRetestingModelKey(null);
        await queryClient.invalidateQueries({ queryKey: ['models'] });
        pushToast({
          type: 'success',
          title: 'Functional models synced',
          message: `Kept ${res.functionalModels.length} functional models (${res.removedCount} unavailable removed), retested ${refreshed.length}.`,
        });
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Sync failed',
          message: (err as Error).message,
        });
      } finally {
        setSyncingFunctional(false);
        setRetestingModelKey(null);
        setModelTestCounter(null);
      }
      return;
    }

    // Test every discovered model — no silent 3-model cap.
    setFunctionalToggleTouched(true);
    setSaveFunctionalOnly(true);
    await runStreamWorkflow(true, undefined, 100);
    setSaveFunctionalOnly(true);
  };

  const showTimeline =
    running ||
    Object.values(steps).some((s) => s !== 'pending') ||
    detectionResult !== null ||
    workflowError !== null;

  const canOfferSave =
    !savedProvider && (detectionResult !== null || models.length > 0 || Boolean(baseUrl.trim()));

  return (
    <>
      <Card className={cn('border-border bg-surface', compact && 'shadow-none')}>
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-accent/25 bg-accent-soft text-accent">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <CardTitle>Quick Connect & Endpoint Tester</CardTitle>
              <p className="text-xs text-fg-secondary">
                Auto-detect protocol, verify credentials, fetch models, and test latency before saving.
              </p>
            </div>
          </div>
          {onClose ? (
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
          ) : null}
        </CardHeader>

        <CardContent className="space-y-5">
          {/* Form Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label htmlFor="qc-protocol" className="block text-xs font-medium text-fg-secondary">
                Protocol
              </label>
              <Select
                id="qc-protocol"
                aria-label="Protocol"
                value={detectionMode}
                onChange={(e) => setDetectionMode(e.target.value as ProtocolDetectionMode)}
                disabled={running}
              >
                {PROTOCOL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="qc-name" className="block text-xs font-medium text-fg-secondary">
                Connection Name <span className="text-fg-muted">(optional)</span>
              </label>
              <Input
                id="qc-name"
                aria-label="Connection Name"
                value={connectionName}
                onChange={(e) => setConnectionName(e.target.value)}
                placeholder="e.g. OpenAI Production, Local Ollama"
                disabled={running}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="qc-base-url" className="block text-xs font-medium text-fg-secondary">
                Base URL
              </label>
              <Input
                id="qc-base-url"
                aria-label="Base URL"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1 or http://127.0.0.1:11434/v1"
                className="font-mono text-xs"
                disabled={running}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="qc-api-key" className="block text-xs font-medium text-fg-secondary">
                API Key <span className="text-fg-muted">(masked & encrypted on save)</span>
              </label>
              <div className="relative">
                <Input
                  id="qc-api-key"
                  aria-label="API Key"
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                  className="pr-9 font-mono text-xs"
                  autoComplete="off"
                  disabled={running}
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? 'Hide API Key' : 'Show API Key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg cursor-pointer"
                >
                  {showApiKey ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Custom Headers + Private Network Toggle */}
          <div className="space-y-3 rounded-xl border border-border bg-elevated/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Switch
                  id="qc-private-net"
                  checked={allowPrivateNetwork}
                  onCheckedChange={setAllowPrivateNetwork}
                  aria-label="Allow Private Network"
                  disabled={running}
                />
                <label htmlFor="qc-private-net" className="text-xs text-fg">
                  Allow Private / Localhost Network
                  <span className="ml-1.5 text-fg-muted">
                    (Enable for Ollama, LM Studio, vLLM on 127.0.0.1 or LAN)
                  </span>
                </label>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={running}
                onClick={() => setHeaderRows((prev) => [...prev, { key: '', value: '' }])}
              >
                <Plus className="h-3 w-3" />
                Add Custom Header
              </Button>
            </div>

            {headerRows.length > 0 ? (
              <div className="space-y-2 pt-1">
                {headerRows.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      value={row.key}
                      onChange={(e) =>
                        setHeaderRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, key: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Header Name (e.g. HTTP-Referer)"
                      className="h-8 font-mono text-xs"
                      disabled={running}
                    />
                    <Input
                      value={row.value}
                      onChange={(e) =>
                        setHeaderRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Header Value"
                      className="h-8 font-mono text-xs"
                      disabled={running}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      aria-label="Remove header"
                      onClick={() => setHeaderRows((prev) => prev.filter((_, i) => i !== idx))}
                      disabled={running}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-fg-muted" />
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={running}
              onClick={handleDetectProtocol}
            >
              {activeAction === 'detect' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-accent" />
              )}
              Detect Protocol
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={running}
              onClick={() => runStreamWorkflow(false)}
            >
              {activeAction === 'fetch' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-accent" />
              )}
              Fetch Models
            </Button>
            <Button
              type="button"
              disabled={running}
              onClick={() => runStreamWorkflow(true)}
              title="Fetch every model this endpoint exposes and test each one for latency/errors"
            >
              {activeAction === 'test' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              Test All Models
            </Button>

            {running ? (
              <Button type="button" variant="destructive" onClick={handleCancel}>
                Cancel
              </Button>
            ) : null}
          </div>

          {/* Live Step Timeline (NO fake percentages) */}
          {showTimeline ? (
            <div
              aria-label="Quick Connect timeline"
              className="rounded-xl border border-border bg-elevated/70 p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-fg">Connection Workflow</span>
                {modelTestCounter ? (
                  <span className="font-mono text-fg-secondary tabular-nums">
                    Testing models: {modelTestCounter.done} / {modelTestCounter.total}
                    {modelTestCounter.currentKey ? ` (${modelTestCounter.currentKey})` : ''}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {STEP_ORDER.map((step) => {
                  const state = steps[step.id];
                  return (
                    <div
                      key={step.id}
                      className={cn(
                        'rounded-lg border px-2.5 py-2 text-xs transition-colors',
                        state === 'started' && 'border-accent bg-accent-soft text-fg',
                        state === 'completed' && 'border-success/35 bg-success-soft text-fg',
                        state === 'failed' && 'border-danger/35 bg-danger-soft text-fg',
                        (state === 'pending' || state === 'skipped') &&
                          'border-border bg-surface text-fg-muted',
                      )}
                    >
                      <div className="flex items-center gap-1.5 font-medium">
                        {state === 'started' ? (
                          <Loader2 className="h-3 w-3 animate-spin text-accent shrink-0" />
                        ) : state === 'completed' ? (
                          <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
                        ) : state === 'failed' ? (
                          <XCircle className="h-3 w-3 text-danger shrink-0" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-border-strong shrink-0" />
                        )}
                        <span className="truncate">{step.label}</span>
                      </div>
                      {stepMessages[step.id] ? (
                        <div className="mt-1 truncate text-[10px] text-fg-secondary">
                          {stepMessages[step.id]}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Warnings */}
          {warnings.length > 0 ? (
            <div className="space-y-1.5">
              {warnings.map((w, idx) => (
                <div
                  key={idx}
                  className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-xs text-fg"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 text-warning shrink-0" />
                  <div>
                    <span className="font-semibold">{w.category}:</span> {w.message}
                    {w.remediationHint ? (
                      <span className="ml-1 text-fg-secondary">({w.remediationHint})</span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* Failure Recovery Panel */}
          {workflowError ? (
            <div
              role="alert"
              className="rounded-xl border border-danger/35 bg-danger-soft p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-danger">
                    <XCircle className="h-4 w-4 shrink-0" />
                    <span>Connection Error ({workflowError.category})</span>
                    {workflowError.statusCode ? (
                      <Badge variant="danger" className="tabular-nums">
                        HTTP {workflowError.statusCode}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-fg">{workflowError.message}</p>
                  {workflowError.remediationHint ? (
                    <p className="text-xs text-fg-secondary">
                      Suggestion: {workflowError.remediationHint}
                    </p>
                  ) : null}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={running}
                  onClick={() => runStreamWorkflow(true)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </Button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border-t border-danger/20 pt-3">
                <div className="space-y-1">
                  <label
                    htmlFor="qc-override-protocol"
                    className="block text-[11px] font-medium text-fg-secondary"
                  >
                    Manual Protocol Override
                  </label>
                  <div className="flex items-center gap-2">
                    <Select
                      id="qc-override-protocol"
                      aria-label="Manual Protocol Override"
                      value={detectionMode}
                      onChange={(e) => setDetectionMode(e.target.value as ProtocolDetectionMode)}
                      className="h-8 text-xs"
                    >
                      {PROTOCOL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={running}
                      onClick={() => runStreamWorkflow(true, detectionMode)}
                    >
                      Apply & Retry
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="qc-manual-model"
                    className="block text-[11px] font-medium text-fg-secondary"
                  >
                    Add Manual Model ID
                  </label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="qc-manual-model"
                      aria-label="Manual Model ID"
                      value={manualModelInput}
                      onChange={(e) => setManualModelInput(e.target.value)}
                      placeholder="e.g. gpt-4o-mini or claude-3-5-sonnet"
                      className="h-8 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleAddManualModel}
                    >
                      Add Model
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* Detection Summary */}
          {detectionResult ? (
            <QuickConnectSummary
              providerName={resolvedName}
              baseUrl={baseUrl}
              detection={detectionResult}
              models={models}
              testResults={testResults}
            />
          ) : null}

          {/* Explicit Save Confirmation Panel (Right above model table!) */}
          {canOfferSave ? (
            <div
              aria-label="Save Connection Confirmation"
              className="rounded-xl border border-accent/30 bg-elevated/80 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                    <ShieldCheck className="h-4 w-4 text-success" />
                    <span>Confirm Connection Details Before Saving</span>
                  </div>
                  <p className="text-xs text-fg-secondary">
                    API keys are never saved automatically. Review and confirm to encrypt and store
                    this connection.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {models.length > 0 && !hasTestedFunctionalModels ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={running || saving}
                      onClick={() => void handleTestAndKeepFunctional()}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-accent" />
                      Test & Keep Functional
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    disabled={saving || running}
                    onClick={() => void handleConfirmSave()}
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Confirm & Save Connection
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-border bg-surface p-2.5 text-xs">
                <div>
                  <div className="text-[10px] uppercase text-fg-muted">Provider</div>
                  <div className="font-medium text-fg truncate">{resolvedName}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-fg-muted">Protocol</div>
                  <div className="font-medium text-fg">{PROTOCOL_LABELS[resolvedProtocol]}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-fg-muted">API Key</div>
                  <div className="font-mono text-fg">{maskApiKeyPreview(apiKey)}</div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-4 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveFunctionalOnly}
                    onChange={(e) => {
                      setFunctionalToggleTouched(true);
                      setSaveFunctionalOnly(e.target.checked);
                    }}
                    className="rounded border-border-strong accent-accent"
                  />
                  <span>
                    Save only functional models
                    {hasTestedFunctionalModels ? (
                      <span className="ml-1 text-fg-muted">
                        (
                        {
                          models.filter(
                            (m) => m.healthStatus === 'available' || m.healthStatus === 'slow',
                          ).length
                        }{' '}
                        verified)
                      </span>
                    ) : null}
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={setAsActive}
                    onChange={(e) => setSetAsActive(e.target.checked)}
                    className="rounded border-border-strong accent-accent"
                  />
                  <span>Set as Active Provider</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveAsConfig}
                    onChange={(e) => setSaveAsConfig(e.target.checked)}
                    className="rounded border-border-strong accent-accent"
                  />
                  <span>Also save reusable Configuration Profile</span>
                </label>
              </div>

              {saveAsConfig ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    aria-label="Configuration Profile Name"
                    value={configName}
                    onChange={(e) => setConfigName(e.target.value)}
                    placeholder={`${resolvedName} Profile`}
                    className="h-8 text-xs"
                  />
                  {models.length > 0 ? (
                    <Select
                      aria-label="Default Model for Configuration"
                      value={selectedActiveModelKey}
                      onChange={(e) => setSelectedActiveModelKey(e.target.value)}
                      className="h-8 text-xs"
                    >
                      {models.map((m) => (
                        <option key={m.modelKey} value={m.modelKey}>
                          {m.modelKey}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {savedProvider ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/35 bg-success-soft px-4 py-3 text-xs">
              <div className="flex items-center gap-2 text-fg">
                <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                <span>
                  Saved <strong>{savedProvider.name}</strong> (
                  {PROTOCOL_LABELS[savedProvider.protocol]}) to local encrypted vault.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={syncingFunctional}
                  onClick={() => void handleTestAndKeepFunctional()}
                >
                  {syncingFunctional ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-accent" />
                  )}
                  Test & Keep Functional
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setOpenChatOnModels(false);
                    setActiveTab('models');
                  }}
                >
                  Open Models
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setOpenChatOnModels(true);
                    setActiveTab('models');
                  }}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Chat Now
                </Button>
              </div>
            </div>
          ) : null}

          {/* Manual Model Input bar */}
          {(detectionResult || models.length > 0) && !workflowError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-elevated/60 px-3.5 py-2.5">
              <span className="text-xs text-fg-secondary">
                Missing a model from <code className="font-mono">/models</code>? Add it manually:
              </span>
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Manual Model ID"
                  value={manualModelInput}
                  onChange={(e) => setManualModelInput(e.target.value)}
                  placeholder="Manual model ID..."
                  className="h-8 w-52 font-mono text-xs"
                />
                <Button type="button" size="sm" variant="secondary" onClick={handleAddManualModel}>
                  Add Model
                </Button>
              </div>
            </div>
          ) : null}

          {/* Discovered & Tested Models Table */}
          {detectionResult || models.length > 0 ? (
            <QuickConnectModelTable
              models={models}
              retestingModelKey={retestingModelKey}
              onChat={(m) => void handleModelAction('chat', m)}
              onUse={(m) => void handleModelAction('use', m)}
              onRetest={(m) => void handleRetestModel(m)}
            />
          ) : null}
        </CardContent>
      </Card>

      {/* Overlay Confirmation Dialog when clicking Chat / Use on an unsaved Quick Connect model */}
      {pendingActionAfterSave && !savedProvider ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save connection confirmation"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[1px] p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingActionAfterSave(null);
          }}
        >
          <Card className="w-full max-w-md border-border-strong bg-surface shadow-2xl">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-accent" />
                {pendingActionAfterSave.type === 'chat'
                  ? `Save connection to chat with ${pendingActionAfterSave.modelKey}?`
                  : `Save connection to use ${pendingActionAfterSave.modelKey}?`}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              <p className="text-fg-secondary leading-relaxed">
                Quick Connect never saves API keys automatically. Confirm to encrypt and store{' '}
                <strong className="text-fg">{resolvedName}</strong> in your local vault and{' '}
                {pendingActionAfterSave.type === 'chat'
                  ? 'open Chat right away.'
                  : 'set it as your active model.'}
              </p>

              <div className="rounded-lg border border-border bg-elevated p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-fg-muted">Provider</span>
                  <span className="font-medium text-fg">{resolvedName}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-fg-muted">Protocol</span>
                  <span className="font-mono text-fg">{PROTOCOL_LABELS[resolvedProtocol]}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-fg-muted">API Key</span>
                  <span className="font-mono text-fg">{maskApiKeyPreview(apiKey)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-fg-muted">Model</span>
                  <span className="font-mono font-semibold text-accent">
                    {pendingActionAfterSave.modelKey}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setPendingActionAfterSave(null)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleConfirmSave(pendingActionAfterSave)}
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <MessageSquare className="h-3.5 w-3.5" />
                  )}
                  {pendingActionAfterSave.type === 'chat'
                    ? 'Save & Open Chat'
                    : 'Save & Use Model'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </>
  );
}
