import type {
  ChatMessageInput,
  ChatParameters,
  ConfigurationProfile,
  Conversation,
  MessageRecord,
  ModelWithHealth,
  NormalizedError,
  PromptTemplate,
  ProtocolFamily,
  Provider,
  TimingMetrics,
  UsageMetrics,
} from '@apitester/shared';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eraser,
  History,
  Pencil,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import * as React from 'react';
import {
  Badge,
  Button,
  Input,
  MarkdownRenderer,
  Select,
  Textarea,
} from '@/components/ui';
import {
  ApiStudioError,
  type ContextAdaptationPreview,
  type StudioNotification,
  createConversation,
  deleteConversation,
  exportConversation,
  fetchConversationDetail,
  fetchConversations,
  previewConversationAdaptation,
  streamChat,
  truncateConversationMessage,
  updateConversation,
} from '@/lib/api-studio';
import { formatLatencyMs, formatTokenCount } from '@/lib/utils';
import { isDeadHealthStatus } from '@/lib/workbench-utils';
import { ConversationSidebar } from './ConversationSidebar';
import { ParameterPanel } from './ParameterPanel';

export interface IndividualChatPanelProps {
  providers: Provider[];
  models: ModelWithHealth[];
  prompts: PromptTemplate[];
  configurations: ConfigurationProfile[];
  activeProviderId: string;
  activeModelKey: string;
  compactSplit?: boolean;
  onSelectActiveModel: (providerId: string, modelKey: string) => void;
  onNotify?: (n: StudioNotification) => void;
}

interface StreamingDraft {
  id: string;
  content: string;
  reasoningContent: string;
  usage?: UsageMetrics;
  timing?: TimingMetrics;
  status: 'streaming' | 'error' | 'aborted';
  error?: NormalizedError;
}

function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function IndividualChatPanel({
  providers,
  models,
  prompts,
  configurations,
  activeProviderId,
  activeModelKey,
  compactSplit = false,
  onSelectActiveModel,
  onNotify,
}: IndividualChatPanelProps) {
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [conversationsLoading, setConversationsLoading] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<MessageRecord[]>([]);

  const [selectedProviderId, setSelectedProviderId] = React.useState(activeProviderId);
  const [selectedModelKey, setSelectedModelKey] = React.useState(activeModelKey);
  const [selectedProtocol, setSelectedProtocol] = React.useState<ProtocolFamily | ''>('');
  const [systemPrompt, setSystemPrompt] = React.useState('');
  const [parameters, setParameters] = React.useState<ChatParameters>({
    temperature: 0.7,
    topP: 1,
    maxTokens: 2048,
    stream: true,
  });
  const [extraParamsText, setExtraParamsText] = React.useState('');
  const [extraParamsError, setExtraParamsError] = React.useState<string | null>(null);

  const [composerText, setComposerText] = React.useState('');
  const [showSessions, setShowSessions] = React.useState(!compactSplit);
  const [showParameters, setShowParameters] = React.useState(!compactSplit);
  const [showPromptPicker, setShowPromptPicker] = React.useState(false);
  const [promptVariables, setPromptVariables] = React.useState<Record<string, string>>({});
  const [selectedPrompt, setSelectedPrompt] = React.useState<PromptTemplate | null>(null);

  const [streamingDraft, setStreamingDraft] = React.useState<StreamingDraft | null>(null);
  const [isStreaming, setIsStreaming] = React.useState(false);
  const [fallbackNotice, setFallbackNotice] = React.useState<{
    fromModelKey: string;
    toModelKey: string;
    category: string;
    pruned: boolean;
  } | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = React.useState<string | null>(null);
  const [editingMsgText, setEditingMsgText] = React.useState('');
  const [expandedReasoningIds, setExpandedReasoningIds] = React.useState<Record<string, boolean>>({});

  // Failure recovery & protocol adaptation state
  const [failedTurn, setFailedTurn] = React.useState<{
    userText: string;
    error: NormalizedError;
    failedProviderId: string;
    failedModelKey: string;
  } | null>(null);
  const [recoveryTargetKey, setRecoveryTargetKey] = React.useState<string>('');
  const [adaptationPreview, setAdaptationPreview] = React.useState<ContextAdaptationPreview | null>(
    null,
  );
  const [adaptationLoading, setAdaptationLoading] = React.useState(false);

  const abortControllerRef = React.useRef<AbortController | null>(null);
  const messagesEndRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (activeProviderId) {
      setSelectedProviderId(activeProviderId);
    }
  }, [activeProviderId]);

  React.useEffect(() => {
    if (activeModelKey) {
      setSelectedModelKey(activeModelKey);
    }
  }, [activeModelKey]);

  const loadConversations = React.useCallback(async (search?: string) => {
    setConversationsLoading(true);
    try {
      const list = await fetchConversations(search ? { search } : undefined);
      setConversations(list);
    } catch {
      // Handled gracefully when backend is unreachable in standalone render
    } finally {
      setConversationsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadConversations(searchQuery);
  }, [loadConversations, searchQuery]);

  const loadConversation = React.useCallback(async (id: string) => {
    try {
      const detail = await fetchConversationDetail(id);
      setActiveConversationId(id);
      setMessages(detail.messages);
      if (detail.conversation.systemPrompt !== undefined && detail.conversation.systemPrompt !== null) {
        setSystemPrompt(detail.conversation.systemPrompt);
      }
      if (detail.conversation.providerId) {
        setSelectedProviderId(detail.conversation.providerId);
      }
      if (detail.conversation.modelKey) {
        setSelectedModelKey(detail.conversation.modelKey);
      }
      setFailedTurn(null);
      setAdaptationPreview(null);
    } catch (err) {
      onNotify?.({
        type: 'error',
        title: 'Failed to load conversation',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [onNotify]);

  const handleCreateConversation = React.useCallback(async () => {
    try {
      const created = await createConversation({
        title: 'New Session',
        providerId: selectedProviderId || null,
        modelKey: selectedModelKey || null,
        systemPrompt: systemPrompt || null,
      });
      setConversations((prev) => [created, ...prev]);
      setActiveConversationId(created.id);
      setMessages([]);
      setFailedTurn(null);
      setAdaptationPreview(null);
      setStreamingDraft(null);
    } catch (err) {
      onNotify?.({
        type: 'error',
        title: 'Could not create session',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [onNotify, selectedModelKey, selectedProviderId, systemPrompt]);

  const handleStopGeneration = React.useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setStreamingDraft((prev) => (prev ? { ...prev, status: 'aborted' } : null));
  }, []);

  // Keyboard shortcuts: Escape to stop generation, Ctrl+Shift+N for new conversation
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isStreaming) {
        e.preventDefault();
        handleStopGeneration();
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void handleCreateConversation();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCreateConversation, handleStopGeneration, isStreaming]);

  const handleExtraParamsChange = (text: string) => {
    setExtraParamsText(text);
    if (!text.trim()) {
      setExtraParamsError(null);
      return;
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setExtraParamsError('Must be a JSON object');
      } else {
        setExtraParamsError(null);
      }
    } catch (err) {
      setExtraParamsError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const checkProtocolAdaptation = React.useCallback(
    async (
      targetProviderId: string,
      targetModelKey: string,
      protocolOverride?: ProtocolFamily,
      overrideConvId?: string | null,
      overrideMsgCount?: number,
    ) => {
      const convId = overrideConvId ?? activeConversationId;
      const msgCount = overrideMsgCount ?? messages.length;
      if (!convId || msgCount === 0) {
        setAdaptationPreview(null);
        return;
      }
      setAdaptationLoading(true);
      try {
        const preview = await previewConversationAdaptation(convId, {
          providerId: targetProviderId,
          modelKey: targetModelKey,
          protocol: protocolOverride,
        });
        setAdaptationPreview(preview);
      } catch {
        setAdaptationPreview(null);
      } finally {
        setAdaptationLoading(false);
      }
    },
    [activeConversationId, messages.length],
  );

  const handleSwitchProviderOrModel = async (
    nextProviderId: string,
    nextModelKey: string,
    protocolOverride?: ProtocolFamily | '',
  ) => {
    setSelectedProviderId(nextProviderId);
    setSelectedModelKey(nextModelKey);
    if (protocolOverride !== undefined) {
      setSelectedProtocol(protocolOverride);
    }
    if (nextProviderId && nextModelKey) {
      onSelectActiveModel(nextProviderId, nextModelKey);
    }
    if (nextProviderId) {
      await checkProtocolAdaptation(
        nextProviderId,
        nextModelKey,
        protocolOverride || undefined,
      );
    }
  };

  const sendMessage = async (
    textToSend: string,
    overrideTarget?: { providerId: string; modelKey: string; baseHistory?: MessageRecord[] },
  ) => {
    const trimmed = textToSend.trim();
    if (!trimmed || isStreaming) return;

    const targetProviderId = overrideTarget?.providerId ?? selectedProviderId;
    const targetModelKey = overrideTarget?.modelKey ?? selectedModelKey;

    if (!targetProviderId || !targetModelKey) {
      onNotify?.({
        type: 'warning',
        title: 'Select a provider and model',
        message: 'Choose an active provider and model before sending a prompt.',
      });
      return;
    }

    if (extraParamsError) {
      onNotify?.({
        type: 'error',
        title: 'Invalid Custom JSON Params',
        message: extraParamsError,
      });
      return;
    }

    let extraParams: Record<string, unknown> | undefined;
    if (extraParamsText.trim()) {
      extraParams = JSON.parse(extraParamsText) as Record<string, unknown>;
    }

    let convId = activeConversationId;
    if (!convId) {
      try {
        const created = await createConversation({
          title: trimmed.slice(0, 48) || 'New Session',
          providerId: targetProviderId,
          modelKey: targetModelKey,
          systemPrompt: systemPrompt || null,
        });
        convId = created.id;
        setActiveConversationId(convId);
        setConversations((prev) => [created, ...prev]);
      } catch {
        // Allow stateless stream if conversation creation isn't available
      }
    }

    const baseMessages = overrideTarget?.baseHistory ?? messages;
    const optimisticUserMsg: MessageRecord = {
      id: `local-user-${Date.now()}`,
      conversationId: convId ?? 'local',
      role: 'user',
      content: trimmed,
      toolCalls: [],
      providerId: targetProviderId,
      modelKey: targetModelKey,
      status: 'completed',
      createdAt: new Date().toISOString(),
    };

    const nextHistory = [...baseMessages, optimisticUserMsg];
    setMessages(nextHistory);
    setComposerText('');
    setFailedTurn(null);
    setFallbackNotice(null);
    setIsStreaming(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const draftId = `draft-${Date.now()}`;
    setStreamingDraft({
      id: draftId,
      content: '',
      reasoningContent: '',
      status: 'streaming',
    });

    const apiMessages: ChatMessageInput[] = nextHistory
      .filter((m) => m.status !== 'error')
      .map((m) => ({
        role: m.role,
        content: m.content,
        toolCalls: m.toolCalls,
      }));

    let accumulatedContent = '';
    let accumulatedReasoning = '';
    let streamError: NormalizedError | null = null;
    let streamCompleted = false;
    // Tracks the model actually answering; updated when the server silently
    // falls back from a dead/inaccessible model to a working one.
    let activeProviderId = targetProviderId;
    let activeModelKey = targetModelKey;

    try {
      await streamChat(
        {
          providerId: targetProviderId,
          modelKey: targetModelKey,
          conversationId: convId ?? undefined,
          messages: apiMessages,
          systemPrompt: systemPrompt.trim() ? systemPrompt : undefined,
          parameters: {
            ...parameters,
            ...(selectedProtocol ? { extraParams: { ...extraParams, protocolOverride: selectedProtocol } } : extraParams ? { extraParams } : {}),
          },
          saveToHistory: Boolean(convId),
        },
        {
          signal: controller.signal,
          onEvent: (ev) => {
            if (ev.type === 'delta') {
              accumulatedContent += ev.text;
              setStreamingDraft((prev) =>
                prev ? { ...prev, content: accumulatedContent } : null,
              );
            } else if (ev.type === 'reasoning_delta') {
              accumulatedReasoning += ev.text;
              setStreamingDraft((prev) =>
                prev ? { ...prev, reasoningContent: accumulatedReasoning } : null,
              );
            } else if (ev.type === 'usage') {
              setStreamingDraft((prev) =>
                prev ? { ...prev, usage: ev.usage } : null,
              );
            } else if (ev.type === 'fallback') {
              activeProviderId = ev.toProviderId;
              activeModelKey = ev.toModelKey;
              accumulatedContent = '';
              accumulatedReasoning = '';
              setSelectedProviderId(ev.toProviderId);
              setSelectedModelKey(ev.toModelKey);
              onSelectActiveModel(ev.toProviderId, ev.toModelKey);
              setStreamingDraft((prev) =>
                prev ? { ...prev, content: '', reasoningContent: '', usage: undefined } : null,
              );
              setFallbackNotice({
                fromModelKey: ev.fromModelKey,
                toModelKey: ev.toModelKey,
                category: ev.reason.category,
                pruned: Boolean(ev.pruned),
              });
              onNotify?.({
                type: 'info',
                title: 'Moved to a working model',
                message: `${ev.fromModelKey} could not be used (${ev.reason.category}) — continuing with ${ev.toModelKey}${ev.pruned ? ' · removed dead model from inventory' : ''}.`,
              });
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('apitester:models-changed'));
              }
            } else if (ev.type === 'done') {
              streamCompleted = true;
              const assistantMsg: MessageRecord = {
                id: ev.response?.messageId ?? `assistant-${Date.now()}`,
                conversationId: convId ?? 'local',
                role: 'assistant',
                content: ev.response?.content ?? accumulatedContent,
                reasoningContent: ev.response?.reasoningContent ?? (accumulatedReasoning || null),
                toolCalls: ev.response?.toolCalls ?? [],
                providerId: activeProviderId,
                modelKey: activeModelKey,
                status: 'completed',
                usage: ev.usage ?? ev.response?.usage ?? null,
                timing: ev.timing ?? ev.response?.timing ?? null,
                createdAt: new Date().toISOString(),
              };
              setMessages((prev) => [...prev, assistantMsg]);
              setStreamingDraft(null);
            } else if (ev.type === 'error') {
              streamError = ev.error;
            }
          },
        },
      );

      if (streamError) {
        const errObj = streamError as NormalizedError;
        setStreamingDraft(null);
        setFailedTurn({
          userText: trimmed,
          error: errObj,
          failedProviderId: activeProviderId,
          failedModelKey: activeModelKey,
        });
        const alt = models.find(
          (m) =>
            m.enabled &&
            !isDeadHealthStatus(m.healthStatus) &&
            !(m.providerId === activeProviderId && m.modelKey === activeModelKey),
        );
        if (alt) {
          setRecoveryTargetKey(`${alt.providerId}::${alt.modelKey}`);
          void checkProtocolAdaptation(alt.providerId, alt.modelKey, undefined, convId, nextHistory.length);
        }
      } else if (!streamCompleted && accumulatedContent && !controller.signal.aborted) {
        setMessages((prev) => [
          ...prev,
          {
            id: `assistant-${Date.now()}`,
            conversationId: convId ?? 'local',
            role: 'assistant',
            content: accumulatedContent,
            reasoningContent: accumulatedReasoning || null,
            toolCalls: [],
            providerId: activeProviderId,
            modelKey: activeModelKey,
            status: 'completed',
            createdAt: new Date().toISOString(),
          },
        ]);
        setStreamingDraft(null);
      }

      if (convId && !streamError) {
        void fetchConversationDetail(convId)
          .then((detail) => {
            if (detail.messages.length > 0) {
              setMessages(detail.messages);
            }
          })
          .catch(() => {});
        void loadConversations(searchQuery);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (accumulatedContent) {
          setMessages((prev) => [
            ...prev,
            {
              id: `assistant-aborted-${Date.now()}`,
              conversationId: convId ?? 'local',
              role: 'assistant',
              content: accumulatedContent,
              reasoningContent: accumulatedReasoning || null,
              toolCalls: [],
              providerId: activeProviderId,
              modelKey: activeModelKey,
              status: 'aborted',
              createdAt: new Date().toISOString(),
            },
          ]);
        }
        setStreamingDraft(null);
      } else {
        const normalized: NormalizedError =
          err instanceof ApiStudioError && err.normalizedError
            ? err.normalizedError
            : {
                code: 'STREAM_FAILED',
                category: 'network',
                message: err instanceof Error ? err.message : String(err),
                retryable: true,
              };
        setStreamingDraft(null);
        setFailedTurn({
          userText: trimmed,
          error: normalized,
          failedProviderId: activeProviderId,
          failedModelKey: activeModelKey,
        });
        const alt = models.find(
          (m) =>
            m.enabled &&
            !isDeadHealthStatus(m.healthStatus) &&
            !(m.providerId === activeProviderId && m.modelKey === activeModelKey),
        );
        if (alt) {
          setRecoveryTargetKey(`${alt.providerId}::${alt.modelKey}`);
          void checkProtocolAdaptation(alt.providerId, alt.modelKey, undefined, convId, nextHistory.length);
        }
      }
    } finally {
      setIsStreaming(false);
      abortControllerRef.current = null;
    }
  };

  const handleRecoveryTargetChange = async (value: string) => {
    setRecoveryTargetKey(value);
    const [provId, ...modelParts] = value.split('::');
    const modelKey = modelParts.join('::');
    if (provId && modelKey) {
      await checkProtocolAdaptation(provId, modelKey);
    }
  };

  const handleResendFailedToSelected = async () => {
    if (!failedTurn) return;
    const [provId, ...modelParts] = recoveryTargetKey.split('::');
    const modelKey = modelParts.join('::');
    const targetProv = provId || selectedProviderId;
    const targetMod = modelKey || selectedModelKey;

    if (!targetProv || !targetMod) return;

    // Update active model selection to the recovery model
    setSelectedProviderId(targetProv);
    setSelectedModelKey(targetMod);
    onSelectActiveModel(targetProv, targetMod);

    // Strip the last failed user message locally so sendMessage appends cleanly without duplicate
    const lastMsg = messages[messages.length - 1];
    const baseHistory =
      lastMsg && lastMsg.role === 'user' && lastMsg.content === failedTurn.userText
        ? messages.slice(0, -1)
        : messages;

    if (activeConversationId && lastMsg && lastMsg.role === 'user' && !lastMsg.id.startsWith('local-')) {
      await truncateConversationMessage(activeConversationId, lastMsg.id).catch(() => {});
    }

    await sendMessage(failedTurn.userText, {
      providerId: targetProv,
      modelKey: targetMod,
      baseHistory,
    });
  };

  const handleRegenerate = async (assistantIndex: number) => {
    const assistantMsg = messages[assistantIndex];
    if (!assistantMsg || isStreaming) return;

    // Find preceding user message
    let userIdx = assistantIndex - 1;
    while (userIdx >= 0 && messages[userIdx]?.role !== 'user') {
      userIdx--;
    }
    const userMsg = userIdx >= 0 ? messages[userIdx] : undefined;
    if (!userMsg) return;

    if (activeConversationId && !assistantMsg.id.startsWith('local-')) {
      await truncateConversationMessage(activeConversationId, assistantMsg.id).catch(() => {});
    }
    const baseHistory = messages.slice(0, userIdx);
    await sendMessage(userMsg.content, {
      providerId: selectedProviderId,
      modelKey: selectedModelKey,
      baseHistory,
    });
  };

  const handleEditAndResend = async (msgIndex: number) => {
    const msg = messages[msgIndex];
    if (!msg || !editingMsgText.trim() || isStreaming) return;

    if (activeConversationId && !msg.id.startsWith('local-')) {
      await truncateConversationMessage(activeConversationId, msg.id).catch(() => {});
    }
    const baseHistory = messages.slice(0, msgIndex);
    const nextText = editingMsgText.trim();
    setEditingMsgId(null);
    setEditingMsgText('');
    await sendMessage(nextText, {
      providerId: selectedProviderId,
      modelKey: selectedModelKey,
      baseHistory,
    });
  };

  const handleClearConversation = async () => {
    if (isStreaming) handleStopGeneration();
    const firstId = messages[0]?.id;
    if (activeConversationId && firstId) {
      if (!firstId.startsWith('local-')) {
        await truncateConversationMessage(activeConversationId, firstId).catch(() => {});
      }
    }
    setMessages([]);
    setFailedTurn(null);
    setFallbackNotice(null);
    setAdaptationPreview(null);
  };

  const handleCopyText = async (id: string, text: string) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleApplyPromptTemplate = (tpl: PromptTemplate) => {
    if (tpl.variables.length > 0) {
      setSelectedPrompt(tpl);
      const initialVars: Record<string, string> = {};
      for (const v of tpl.variables) {
        initialVars[v] = '';
      }
      setPromptVariables(initialVars);
      return;
    }
    if (tpl.systemPrompt) setSystemPrompt(tpl.systemPrompt);
    setComposerText(tpl.userPrompt);
    setShowPromptPicker(false);
  };

  const handleInsertPromptWithVars = () => {
    if (!selectedPrompt) return;
    let renderedUser = selectedPrompt.userPrompt;
    let renderedSystem = selectedPrompt.systemPrompt ?? '';
    for (const [k, v] of Object.entries(promptVariables)) {
      const pattern = new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g');
      renderedUser = renderedUser.replace(pattern, v);
      renderedSystem = renderedSystem.replace(pattern, v);
    }
    if (renderedSystem) setSystemPrompt(renderedSystem);
    setComposerText(renderedUser);
    setSelectedPrompt(null);
    setShowPromptPicker(false);
  };

  const availableSwitchModels = React.useMemo(() => {
    return models.filter(
      (m) =>
        m.enabled &&
        (!isDeadHealthStatus(m.healthStatus) ||
          (m.providerId === selectedProviderId && m.modelKey === selectedModelKey)),
    );
  }, [models, selectedProviderId, selectedModelKey]);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {showSessions && (
        <ConversationSidebar
          conversations={conversations}
          activeConversationId={activeConversationId}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelectConversation={loadConversation}
          onCreateConversation={handleCreateConversation}
          onRenameConversation={async (id, title) => {
            const updated = await updateConversation(id, { title });
            setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
          }}
          onDeleteConversation={async (id) => {
            await deleteConversation(id);
            setConversations((prev) => prev.filter((c) => c.id !== id));
            if (activeConversationId === id) {
              setActiveConversationId(null);
              setMessages([]);
            }
          }}
          onExportConversation={async (id, format) => {
            const exported = await exportConversation(id, format);
            triggerTextDownload(exported.content, exported.filename, exported.mimeType);
          }}
          isLoading={conversationsLoading}
        />
      )}

      {/* Center Chat Stage */}
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        {/* Sub-toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/60 px-4 py-2">
          <div className="flex items-center gap-2 text-xs">
            <Button
              variant={showSessions ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setShowSessions((v) => !v)}
              aria-label="Toggle sessions sidebar"
            >
              <History className="h-3.5 w-3.5" />
              Sessions
            </Button>
            <span className="font-mono text-fg">
              {selectedModelKey || 'No model selected'}
            </span>
            {selectedProviderId && (
              <Badge variant="default">
                {providers.find((p) => p.id === selectedProviderId)?.name ?? selectedProviderId}
              </Badge>
            )}
            {adaptationLoading && (
              <span className="text-[11px] text-fg-muted">Checking protocol compatibility...</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowPromptPicker((v) => !v)}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Prompts
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleClearConversation}
              disabled={messages.length === 0 && !failedTurn}
            >
              <Eraser className="h-3.5 w-3.5" />
              Clear
            </Button>
            <Button
              variant={showParameters ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setShowParameters((v) => !v)}
              aria-label="Toggle parameter panel"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Params
            </Button>
          </div>
        </div>

        {/* Prompt Library Picker Popover */}
        {showPromptPicker && (
          <div className="border-b border-border bg-elevated p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-fg">Prompt Library Picker</span>
              <button
                type="button"
                onClick={() => {
                  setShowPromptPicker(false);
                  setSelectedPrompt(null);
                }}
                aria-label="Close prompt picker"
                className="rounded p-1 text-fg-muted hover:text-fg"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {selectedPrompt ? (
              <div className="space-y-2 rounded-md border border-border bg-surface p-3">
                <div className="text-xs font-medium text-fg">
                  Fill variables for: {selectedPrompt.title}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {selectedPrompt.variables.map((v) => (
                    <div key={v}>
                      <label className="mb-1 block font-mono text-[11px] text-fg-secondary">
                        {`{{${v}}}`}
                      </label>
                      <Input
                        value={promptVariables[v] ?? ''}
                        onChange={(e) =>
                          setPromptVariables((prev) => ({ ...prev, [v]: e.target.value }))
                        }
                        className="h-8 text-xs"
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setSelectedPrompt(null)}>
                    Back
                  </Button>
                  <Button size="sm" onClick={handleInsertPromptWithVars}>
                    Insert Prompt
                  </Button>
                </div>
              </div>
            ) : prompts.length === 0 ? (
              <p className="text-xs text-fg-muted">
                No prompt templates saved yet. Create templates in the Configuration Center.
              </p>
            ) : (
              <div className="grid max-h-44 grid-cols-1 sm:grid-cols-2 gap-2 overflow-y-auto">
                {prompts.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handleApplyPromptTemplate(tpl)}
                    className="flex flex-col gap-1 rounded-md border border-border bg-surface p-2.5 text-left hover:border-accent/50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-fg truncate">{tpl.title}</span>
                      <Badge variant="default">{tpl.category}</Badge>
                    </div>
                    <span className="line-clamp-2 text-[11px] text-fg-secondary">
                      {tpl.description || tpl.userPrompt}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Protocol Adaptation Warning Banner */}
        {adaptationPreview && adaptationPreview.warnings.length > 0 && (
          <div
            role="alert"
            aria-label="Protocol adaptation warnings"
            className="mx-4 mt-3 rounded-md border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <div className="space-y-1">
                <div className="font-semibold text-fg">
                  Protocol Adaptation Warning ({adaptationPreview.sourceProtocol ?? 'previous'} →{' '}
                  {adaptationPreview.targetProtocol})
                </div>
                <ul className="list-disc pl-4 space-y-0.5 text-fg-secondary">
                  {adaptationPreview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
                <div className="text-[11px] text-fg-muted tabular-nums">
                  Adapted items: {adaptationPreview.adaptedCount} · Unsupported/dropped:{' '}
                  {adaptationPreview.droppedCount}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Automatic Model Fallback Notice */}
        {fallbackNotice && (
          <div
            role="status"
            aria-label="Automatic model fallback"
            className="mp-fade-up mx-4 mt-3 flex items-start gap-2 rounded-lg border border-accent/30 bg-accent-soft/60 px-3.5 py-2.5 text-xs"
          >
            <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-semibold text-fg">
                Switched automatically from{' '}
                <span className="font-mono">{fallbackNotice.fromModelKey}</span> to{' '}
                <span className="font-mono">{fallbackNotice.toModelKey}</span>
              </div>
              <div className="text-[11px] text-fg-secondary">
                The previous model was unavailable ({fallbackNotice.category}). The request continued
                without stopping
                {fallbackNotice.pruned ? ' and the dead model was removed from your inventory.' : '.'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFallbackNotice(null)}
              aria-label="Dismiss fallback notice"
              className="rounded p-0.5 text-fg-muted hover:bg-elevated hover:text-fg cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Message List */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.length === 0 && !streamingDraft && (
            <div className="mx-auto mt-12 max-w-md rounded-lg border border-border bg-surface p-6 text-center">
              <h2 className="font-display text-sm font-semibold text-fg">
                API Chat Playground
              </h2>
              <p className="mt-1.5 text-xs text-fg-secondary leading-relaxed">
                Test live provider endpoints with streaming SSE, inspect real TTFT & token throughput, and switch models mid-session with explicit protocol compatibility checks.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2 text-[11px] text-fg-muted">
                <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono">
                  Enter
                </kbd>
                <span>Send</span>
                <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono">
                  Shift+Enter
                </kbd>
                <span>New line</span>
                <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono">
                  Esc
                </kbd>
                <span>Stop</span>
                <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono">
                  Ctrl+Shift+N
                </kbd>
                <span>New Session</span>
              </div>
            </div>
          )}

          {messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const isEditing = editingMsgId === msg.id;
            const showReasoning = Boolean(expandedReasoningIds[msg.id]);

            return (
              <div
                key={msg.id}
                className={isUser ? 'flex justify-end' : 'flex justify-start'}
              >
                <div
                  className={
                    isUser
                      ? 'max-w-[85%] rounded-lg border border-accent/30 bg-accent-soft/30 px-4 py-3'
                      : 'w-full max-w-[92%] rounded-lg border border-border bg-surface px-4 py-3'
                  }
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-muted">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold uppercase tracking-wide text-fg-secondary">
                        {msg.role}
                      </span>
                      {msg.modelKey && <Badge variant="mono">{msg.modelKey}</Badge>}
                      {msg.status === 'aborted' && <Badge variant="warning">Aborted</Badge>}
                    </div>

                    <div className="flex items-center gap-1">
                      {msg.timing && (
                        <span className="font-mono tabular-nums text-[11px] text-fg-muted">
                          {msg.timing.ttftMs != null &&
                            `TTFT ${formatLatencyMs(msg.timing.ttftMs)} · `}
                          {formatLatencyMs(msg.timing.totalLatencyMs)}
                          {msg.timing.tokensPerSec != null &&
                            ` · ${msg.timing.tokensPerSec.toFixed(1)} tok/s`}
                        </span>
                      )}
                      {msg.usage && (
                        <Badge variant="default" className="font-mono">
                          {formatTokenCount(msg.usage.inputTokens)} in /{' '}
                          {formatTokenCount(msg.usage.outputTokens)} out
                        </Badge>
                      )}
                      {isUser && !isEditing && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingMsgId(msg.id);
                            setEditingMsgText(msg.content);
                          }}
                          title="Edit and resend"
                          aria-label="Edit and resend message"
                          className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      {!isUser && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleCopyText(msg.id, msg.content)}
                            title="Copy response"
                            aria-label="Copy response"
                            className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg"
                          >
                            {copiedId === msg.id ? (
                              <Check className="h-3 w-3 text-success" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRegenerate(idx)}
                            disabled={isStreaming}
                            title="Regenerate response"
                            aria-label="Regenerate response"
                            className="rounded p-1 text-fg-muted hover:bg-elevated hover:text-fg disabled:opacity-40"
                          >
                            <RefreshCw className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {msg.reasoningContent && (
                    <div className="mb-2 rounded border border-border bg-elevated/60">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedReasoningIds((prev) => ({
                            ...prev,
                            [msg.id]: !prev[msg.id],
                          }))
                        }
                        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-fg-secondary hover:text-fg"
                      >
                        {showReasoning ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        Reasoning trace
                      </button>
                      {showReasoning && (
                        <div className="border-t border-border px-3 py-2 text-xs text-fg-secondary whitespace-pre-wrap font-mono">
                          {msg.reasoningContent}
                        </div>
                      )}
                    </div>
                  )}

                  {isEditing ? (
                    <div className="space-y-2">
                      <Textarea
                        value={editingMsgText}
                        onChange={(e) => setEditingMsgText(e.target.value)}
                        aria-label="Edit message content"
                        className="min-h-[72px] text-sm"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingMsgId(null)}
                        >
                          Cancel
                        </Button>
                        <Button size="sm" onClick={() => handleEditAndResend(idx)}>
                          Save & Resend
                        </Button>
                      </div>
                    </div>
                  ) : isUser ? (
                    <div className="whitespace-pre-wrap text-sm text-fg">{msg.content}</div>
                  ) : (
                    <MarkdownRenderer content={msg.content || ''} />
                  )}
                </div>
              </div>
            );
          })}

          {/* Live Streaming Draft */}
          {streamingDraft && (
            <div className="mp-fade-up flex justify-start">
              <div className="w-full max-w-[92%] rounded-xl border border-accent/40 bg-surface px-4 py-3 shadow-[var(--mp-shadow-card)]">
                <div className="mb-2 flex items-center justify-between text-[11px] text-fg-muted">
                  <div className="flex items-center gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-accent mp-pulse-soft" />
                    <span className="font-semibold uppercase tracking-wide text-accent">
                      Assistant (Streaming)
                    </span>
                    <Badge variant="mono">{selectedModelKey}</Badge>
                  </div>
                </div>
                {streamingDraft.reasoningContent && (
                  <div className="mb-2 rounded-md border border-border bg-elevated/60 p-2 text-xs font-mono text-fg-secondary whitespace-pre-wrap">
                    {streamingDraft.reasoningContent}
                  </div>
                )}
                <MarkdownRenderer content={streamingDraft.content || 'Waiting for first token...'} />
              </div>
            </div>
          )}

          {/* Failure Recovery Banner */}
          {failedTurn && (
            <div
              role="alert"
              aria-label="Request failure recovery"
              className="rounded-lg border border-danger/40 bg-danger-soft/50 p-4 text-xs"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-danger">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        Request failed on {failedTurn.failedModelKey} ({failedTurn.error.category})
                      </span>
                      {failedTurn.error.statusCode && (
                        <Badge variant="danger">HTTP {failedTurn.error.statusCode}</Badge>
                      )}
                    </div>
                    <p className="text-fg font-mono">{failedTurn.error.message}</p>
                    {failedTurn.error.remediationHint && (
                      <p className="text-fg-secondary">{failedTurn.error.remediationHint}</p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-2 border-t border-danger/20 pt-3">
                  <div className="min-w-[240px] flex-1">
                    <label
                      htmlFor="recovery-model-select"
                      className="mb-1 block text-[11px] font-medium text-fg-secondary"
                    >
                      Switch to another available model (preserves conversation)
                    </label>
                    <Select
                      id="recovery-model-select"
                      value={recoveryTargetKey}
                      onChange={(e) => void handleRecoveryTargetChange(e.target.value)}
                    >
                      <option value="">Select recovery model...</option>
                      {availableSwitchModels.map((m) => (
                        <option
                          key={m.id}
                          value={`${m.providerId}::${m.modelKey}`}
                        >
                          {m.modelKey} ({providers.find((p) => p.id === m.providerId)?.name ?? m.providerId} · {m.healthStatus})
                        </option>
                      ))}
                    </Select>
                  </div>

                  <Button
                    size="sm"
                    onClick={() => void handleResendFailedToSelected()}
                    disabled={!recoveryTargetKey}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Resend failed message to selected model
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-border bg-surface/95 p-3 shadow-[0_-6px_18px_rgba(31,26,23,0.04)]">
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-canvas/60 p-2 focus-within:border-accent/50 transition-colors">
            <Textarea
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void sendMessage(composerText);
                }
              }}
              placeholder="Write a prompt... (Enter to send · Shift+Enter for new line)"
              aria-label="Chat prompt input"
              className="min-h-[72px] resize-none border-0 bg-transparent text-sm shadow-none focus-visible:ring-0"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-fg-muted">
                {activeConversationId
                  ? `Session: ${activeConversationId.slice(0, 8)} · Enter to send · Shift+Enter for new line`
                  : 'Enter to send · Shift+Enter for new line'}
              </span>
              <div className="flex items-center gap-2">
                {isStreaming ? (
                  <Button variant="destructive" size="sm" onClick={handleStopGeneration}>
                    <Square className="h-3 w-3 fill-current" />
                    Stop Generation
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    onClick={() => void sendMessage(composerText)}
                    disabled={!composerText.trim()}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send Prompt
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {showParameters && (
        <ParameterPanel
          providers={providers}
          models={models}
          configurations={configurations}
          selectedProviderId={selectedProviderId}
          selectedModelKey={selectedModelKey}
          selectedProtocol={selectedProtocol}
          systemPrompt={systemPrompt}
          parameters={parameters}
          extraParamsText={extraParamsText}
          extraParamsError={extraParamsError}
          onProviderChange={(pid) => {
            const firstModel = models.find((m) => m.providerId === pid && m.enabled);
            void handleSwitchProviderOrModel(pid, firstModel?.modelKey ?? '');
          }}
          onModelChange={(mk) => void handleSwitchProviderOrModel(selectedProviderId, mk)}
          onProtocolChange={(proto) =>
            void handleSwitchProviderOrModel(selectedProviderId, selectedModelKey, proto)
          }
          onSystemPromptChange={setSystemPrompt}
          onParametersChange={setParameters}
          onExtraParamsChange={handleExtraParamsChange}
          onApplyPreset={(preset) => {
            if (preset.systemPrompt !== undefined) setSystemPrompt(preset.systemPrompt);
            setParameters((prev) => ({ ...prev, ...preset.parameters }));
            onNotify?.({
              type: 'info',
              title: `Applied preset: ${preset.name}`,
            });
          }}
          onApplyConfiguration={(configId) => {
            const cfg = configurations.find((c) => c.id === configId);
            if (!cfg) return;
            if (cfg.systemPrompt !== undefined && cfg.systemPrompt !== null) {
              setSystemPrompt(cfg.systemPrompt);
            }
            setParameters({ ...cfg.parameters });
            if (cfg.providerId && cfg.modelKey) {
              void handleSwitchProviderOrModel(cfg.providerId, cfg.modelKey);
            }
            onNotify?.({
              type: 'info',
              title: `Loaded profile: ${cfg.name}`,
            });
          }}
        />
      )}
    </div>
  );
}
