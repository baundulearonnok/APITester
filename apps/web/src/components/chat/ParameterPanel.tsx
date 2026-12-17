import type {
  ChatParameters,
  ConfigurationProfile,
  ModelWithHealth,
  ProtocolFamily,
  Provider,
} from '@apitester/shared';
import { SlidersHorizontal } from 'lucide-react';
import * as React from 'react';
import { Badge, Button, Input, Select, Switch, Textarea } from '@/components/ui';

export interface ParameterPanelProps {
  providers: Provider[];
  models: ModelWithHealth[];
  configurations: ConfigurationProfile[];
  selectedProviderId: string;
  selectedModelKey: string;
  selectedProtocol: ProtocolFamily | '';
  systemPrompt: string;
  parameters: ChatParameters;
  extraParamsText: string;
  extraParamsError: string | null;
  onProviderChange: (providerId: string) => void;
  onModelChange: (modelKey: string) => void;
  onProtocolChange: (protocol: ProtocolFamily | '') => void;
  onSystemPromptChange: (value: string) => void;
  onParametersChange: (next: ChatParameters) => void;
  onExtraParamsChange: (text: string) => void;
  onApplyPreset: (preset: {
    name: string;
    systemPrompt?: string;
    parameters: Partial<ChatParameters>;
  }) => void;
  onApplyConfiguration: (configId: string) => void;
}

export const API_REQUEST_PRESETS: Array<{
  id: string;
  name: string;
  description: string;
  systemPrompt?: string;
  parameters: Partial<ChatParameters>;
}> = [
  {
    id: 'deterministic',
    name: 'Deterministic Debug',
    description: 'Low temperature for reproducible tool & JSON verification',
    parameters: { temperature: 0.1, topP: 0.9, maxTokens: 1024, stream: true },
  },
  {
    id: 'balanced',
    name: 'Balanced Workbench',
    description: 'General engineering Q&A and code review defaults',
    parameters: { temperature: 0.6, topP: 0.95, maxTokens: 2048, stream: true },
  },
  {
    id: 'json-strict',
    name: 'Structured JSON',
    description: 'Enforces jsonMode with concise output window',
    systemPrompt: 'Respond with valid JSON only. Do not wrap output in prose.',
    parameters: { temperature: 0.2, jsonMode: true, maxTokens: 1500, stream: true },
  },
  {
    id: 'deep-reasoning',
    name: 'Deep Reasoning',
    description: 'High reasoningEffort with expanded token budget',
    parameters: {
      temperature: 0.4,
      reasoningEffort: 'high',
      maxTokens: 4096,
      stream: true,
    },
  },
];

export function ParameterPanel({
  providers,
  models,
  configurations,
  selectedProviderId,
  selectedModelKey,
  selectedProtocol,
  systemPrompt,
  parameters,
  extraParamsText,
  extraParamsError,
  onProviderChange,
  onModelChange,
  onProtocolChange,
  onSystemPromptChange,
  onParametersChange,
  onExtraParamsChange,
  onApplyPreset,
  onApplyConfiguration,
}: ParameterPanelProps) {
  const providerModels = React.useMemo(
    () => models.filter((m) => !selectedProviderId || m.providerId === selectedProviderId),
    [models, selectedProviderId],
  );

  const selectedProvider = providers.find((p) => p.id === selectedProviderId);

  return (
    <aside
      aria-label="Model and request parameters"
      className="flex h-full w-80 shrink-0 flex-col border-l border-border bg-surface overflow-y-auto"
    >
      <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
          <span className="text-xs font-semibold uppercase tracking-wider text-fg-secondary">
            Parameters
          </span>
        </div>
        {selectedProvider && (
          <Badge variant="mono">{selectedProtocol || selectedProvider.protocol}</Badge>
        )}
      </div>

      <div className="space-y-4 p-3.5 text-xs">
        {/* Provider & Model */}
        <div className="space-y-2.5">
          <div>
            <label htmlFor="chat-provider-select" className="mb-1 block font-medium text-fg-secondary">
              Provider
            </label>
            <Select
              id="chat-provider-select"
              value={selectedProviderId}
              onChange={(e) => onProviderChange(e.target.value)}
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
            <label htmlFor="chat-model-select" className="mb-1 block font-medium text-fg-secondary">
              Model
            </label>
            <Select
              id="chat-model-select"
              value={selectedModelKey}
              onChange={(e) => onModelChange(e.target.value)}
            >
              <option value="">Select model...</option>
              {providerModels.map((m) => (
                <option key={m.id} value={m.modelKey}>
                  {m.modelKey} ({m.healthStatus})
                </option>
              ))}
              {selectedModelKey &&
                !providerModels.some((m) => m.modelKey === selectedModelKey) && (
                  <option value={selectedModelKey}>{selectedModelKey} (custom)</option>
                )}
            </Select>
          </div>

          <div>
            <label htmlFor="chat-protocol-select" className="mb-1 block font-medium text-fg-secondary">
              Protocol Override
            </label>
            <Select
              id="chat-protocol-select"
              value={selectedProtocol}
              onChange={(e) => onProtocolChange(e.target.value as ProtocolFamily | '')}
            >
              <option value="">Provider default ({selectedProvider?.protocol ?? 'auto'})</option>
              <option value="openai_compatible">OpenAI Chat Completions</option>
              <option value="openai_responses">OpenAI Responses API</option>
              <option value="anthropic_messages">Anthropic Messages API</option>
            </Select>
          </div>
        </div>

        {/* Presets & Saved Profiles */}
        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between">
            <span className="font-medium text-fg-secondary">API Presets</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {API_REQUEST_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                size="sm"
                title={preset.description}
                onClick={() => onApplyPreset(preset)}
                className="justify-start truncate text-[11px] h-7"
              >
                {preset.name}
              </Button>
            ))}
          </div>

          {configurations.length > 0 && (
            <div className="pt-1">
              <label htmlFor="chat-profile-select" className="mb-1 block font-medium text-fg-secondary">
                Load Configuration Profile
              </label>
              <Select
                id="chat-profile-select"
                value=""
                onChange={(e) => {
                  if (e.target.value) onApplyConfiguration(e.target.value);
                }}
              >
                <option value="">Apply saved profile...</option>
                {configurations.map((cfg) => (
                  <option key={cfg.id} value={cfg.id}>
                    {cfg.name} {cfg.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>

        {/* System Prompt */}
        <div className="space-y-1.5 border-t border-border pt-3">
          <label htmlFor="chat-system-prompt" className="block font-medium text-fg-secondary">
            System Prompt
          </label>
          <Textarea
            id="chat-system-prompt"
            value={systemPrompt}
            onChange={(e) => onSystemPromptChange(e.target.value)}
            placeholder="Optional system instructions..."
            className="min-h-[88px] text-xs"
          />
        </div>

        {/* Sampling Controls */}
        <div className="space-y-3 border-t border-border pt-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="param-temperature" className="font-medium text-fg-secondary">
                Temperature
              </label>
              <span className="font-mono text-fg tabular-nums">
                {parameters.temperature ?? 0.7}
              </span>
            </div>
            <input
              id="param-temperature"
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={parameters.temperature ?? 0.7}
              onChange={(e) =>
                onParametersChange({ ...parameters, temperature: Number(e.target.value) })
              }
              className="w-full accent-accent cursor-pointer"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="param-top-p" className="font-medium text-fg-secondary">
                Top P
              </label>
              <span className="font-mono text-fg tabular-nums">
                {parameters.topP ?? 1}
              </span>
            </div>
            <input
              id="param-top-p"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={parameters.topP ?? 1}
              onChange={(e) =>
                onParametersChange({ ...parameters, topP: Number(e.target.value) })
              }
              className="w-full accent-accent cursor-pointer"
            />
          </div>

          <div>
            <label htmlFor="param-max-tokens" className="mb-1 block font-medium text-fg-secondary">
              Max Output Tokens
            </label>
            <Input
              id="param-max-tokens"
              type="number"
              min={1}
              max={1_000_000}
              value={parameters.maxTokens ?? 2048}
              onChange={(e) =>
                onParametersChange({
                  ...parameters,
                  maxTokens: e.target.value ? Number(e.target.value) : undefined,
                })
              }
              className="h-8 font-mono text-xs tabular-nums"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="font-medium text-fg-secondary">Stream SSE</span>
            <Switch
              aria-label="Stream SSE responses"
              checked={parameters.stream ?? true}
              onCheckedChange={(checked) =>
                onParametersChange({ ...parameters, stream: checked })
              }
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="font-medium text-fg-secondary">JSON Mode</span>
            <Switch
              aria-label="Enable JSON mode"
              checked={Boolean(parameters.jsonMode)}
              onCheckedChange={(checked) =>
                onParametersChange({ ...parameters, jsonMode: checked })
              }
            />
          </div>
        </div>

        {/* Custom JSON Params */}
        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="flex items-center justify-between">
            <label htmlFor="param-extra-json" className="font-medium text-fg-secondary">
              Custom JSON Params
            </label>
            {extraParamsError ? (
              <span className="text-[11px] text-danger">Invalid JSON</span>
            ) : (
              <span className="text-[11px] text-fg-muted">Optional</span>
            )}
          </div>
          <Textarea
            id="param-extra-json"
            value={extraParamsText}
            onChange={(e) => onExtraParamsChange(e.target.value)}
            placeholder='{"presence_penalty": 0.2}'
            className="min-h-[72px] font-mono text-[11px]"
          />
          {extraParamsError && (
            <p className="text-[11px] text-danger">{extraParamsError}</p>
          )}
        </div>
      </div>
    </aside>
  );
}
