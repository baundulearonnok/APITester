import type { ProviderPresetId } from '@apitester/shared';

/**
 * Formats for the "Copy config" affordance on saved providers/models.
 * - `text`: human-readable block for pasting into a chat, ticket, or doc.
 * - `env`: `.env` lines for a terminal / agent tool config.
 * - `curl`: a directly runnable request against the model.
 */
export type ConnectionExportFormat = 'text' | 'env' | 'curl';

export const CONNECTION_EXPORT_FORMATS: ReadonlyArray<{
  value: ConnectionExportFormat;
  label: string;
}> = [
  { value: 'text', label: 'Plain text' },
  { value: 'env', label: '.env format' },
  { value: 'curl', label: 'cURL example' },
];

export interface ConnectionExportInput {
  providerName?: string | null;
  presetId?: ProviderPresetId | null;
  protocol?: string | null;
  baseUrl: string;
  modelKey?: string | null;
  /** Only ever populated after an explicit "include key" opt-in. */
  apiKey?: string | null;
  /** Provider-level custom headers (e.g. OpenRouter's X-Title). */
  customHeaders?: Record<string, string> | null;
}

/** Env var prefixes that give you a drop-in replacement for an OpenAI-compatible client. */
const PRESET_ENV_PREFIX: Record<ProviderPresetId, string> = {
  openai: 'OPENAI',
  anthropic: 'ANTHROPIC',
  gemini: 'GEMINI',
  openrouter: 'OPENROUTER',
  deepseek: 'DEEPSEEK',
  groq: 'GROQ',
  together: 'TOGETHER',
  ollama: 'OLLAMA',
  lmstudio: 'LMSTUDIO',
  vllm: 'VLLM',
  azure: 'AZURE_OPENAI',
  custom: 'OPENAI',
};

export function envPrefixFor(presetId: ProviderPresetId | null | undefined): string {
  if (!presetId) return 'OPENAI';
  return PRESET_ENV_PREFIX[presetId] ?? 'OPENAI';
}

function describeAuth(
  presetId: ProviderPresetId | null | undefined,
  apiKey: string | null | undefined,
): string {
  if (apiKey) return apiKey;
  if (presetId === 'ollama' || presetId === 'lmstudio' || presetId === 'vllm') {
    return '(not required for local servers)';
  }
  return '(not included — enable "Include API key")';
}

export function formatConnectionConfig(
  input: ConnectionExportInput,
  format: ConnectionExportFormat,
): string {
  const baseUrl = input.baseUrl.trim();
  const modelKey = input.modelKey?.trim() || null;
  const apiKey = input.apiKey?.trim() || null;
  const prefix = envPrefixFor(input.presetId);

  if (format === 'env') {
    const lines = [`${prefix}_BASE_URL=${baseUrl}`];
    const isLocal = input.presetId === 'ollama' || input.presetId === 'lmstudio' || input.presetId === 'vllm';
    lines.push(`${prefix}_API_KEY=${apiKey ?? (isLocal ? '' : '<your-api-key>')}`);
    if (modelKey) {
      lines.push(`${prefix}_MODEL=${modelKey}`);
    }
    return lines.join('\n');
  }

  if (format === 'curl') {
    const target = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headerArgs = [
      ...(apiKey ? [`-H "Authorization: Bearer ${apiKey}"`] : []),
      ...Object.entries(input.customHeaders ?? {})
        .filter(([key]) => key.trim().length > 0)
        .map(([key, value]) => `-H "${key}: ${value}"`),
    ];
    const body = JSON.stringify({
      model: modelKey ?? '<model-id>',
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 16,
    });
    return [
      `curl ${target} \\`,
      ...[...headerArgs, '-H "Content-Type: application/json"'].map((h) => `  ${h} \\`),
      `  -d '${body}'`,
    ].join('\n');
  }

  const rows: Array<[string, string]> = [
    ['Base URL', baseUrl],
    ['API Key', describeAuth(input.presetId, apiKey)],
    ['Model', modelKey ?? '(none selected)'],
  ];
  if (input.providerName) {
    rows.unshift(['Provider', input.providerName]);
  }
  if (input.protocol) {
    rows.push(['Protocol', input.protocol]);
  }
  for (const [key, value] of Object.entries(input.customHeaders ?? {})) {
    if (key.trim()) rows.push([`Header ${key.trim()}`, value]);
  }
  const width = rows.reduce((max, [label]) => Math.max(max, label.length), 0);
  return rows.map(([label, value]) => `${`${label}:`.padEnd(width + 1)} ${value}`).join('\n');
}

/**
 * Clipboard with a synchronous fallback for browsers/iframes that block the
 * async Clipboard API (the same failure mode handled elsewhere in the app).
 */
export async function writeToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
