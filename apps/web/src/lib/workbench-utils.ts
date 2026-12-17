import type {
  AuthScheme,
  EndpointSupportStatus,
  ModelHealthStatus,
  ProtocolDetectionConfidence,
  ProtocolFamily,
  ProviderPresetId,
} from '@apitester/shared';
import type { BadgeProps } from '@/components/ui';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const PROTOCOL_LABELS: Record<ProtocolFamily, string> = {
  openai_compatible: 'OpenAI Chat',
  openai_responses: 'OpenAI Responses',
  anthropic_messages: 'Anthropic Messages',
  google_gemini: 'Google Gemini',
  ollama: 'Ollama',
  azure_openai: 'Azure OpenAI',
  custom_http: 'Custom HTTP',
};

export const AUTH_SCHEME_LABELS: Record<AuthScheme, string> = {
  bearer: 'Bearer Token',
  x_api_key: 'x-api-key Header',
  api_key_header: 'api-key Header',
  query_param: 'Query Parameter',
  custom_header: 'Custom Header',
  none: 'No Auth',
};

export const PRESET_LABELS: Record<ProviderPresetId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  groq: 'Groq',
  together: 'Together AI',
  ollama: 'Ollama (Local)',
  lmstudio: 'LM Studio (Local)',
  vllm: 'vLLM',
  azure: 'Azure OpenAI',
  custom: 'Custom',
};

/**
 * Health statuses that represent a dead/inaccessible model. These models are
 * excluded from chat pickers and recovery menus.
 */
export function isDeadHealthStatus(status: ModelHealthStatus): boolean {
  return (
    status === 'unavailable' ||
    status === 'auth_error' ||
    status === 'rate_limited' ||
    status === 'timeout'
  );
}

export function getHealthBadgeMeta(status: ModelHealthStatus): {
  label: string;
  variant: NonNullable<BadgeProps['variant']>;
  dotClass: string;
} {
  switch (status) {
    case 'available':
      return { label: 'Optimum', variant: 'success', dotClass: 'bg-success' };
    case 'slow':
      return { label: 'High Latency', variant: 'warning', dotClass: 'bg-warning' };
    case 'auth_error':
      return { label: "Doesn't Work", variant: 'danger', dotClass: 'bg-danger' };
    case 'rate_limited':
      return { label: 'Rate Limited', variant: 'danger', dotClass: 'bg-danger' };
    case 'timeout':
      return { label: "Doesn't Work", variant: 'danger', dotClass: 'bg-danger' };
    case 'unavailable':
      return { label: "Doesn't Work", variant: 'danger', dotClass: 'bg-danger' };
    default:
      return { label: 'Testing…', variant: 'default', dotClass: 'bg-fg-muted' };
  }
}

/**
 * Row accent color for the three-tier reliability scale:
 * green = optimum, yellow = high latency / unreliable, red = does not work.
 */
export function getHealthRowAccentClass(status: ModelHealthStatus): string {
  switch (status) {
    case 'available':
      return 'border-l-success/70';
    case 'slow':
      return 'border-l-warning/70';
    case 'unknown':
      return 'border-l-border-strong';
    default:
      return 'border-l-danger/70';
  }
}

export function getConfidenceBadgeVariant(
  confidence: ProtocolDetectionConfidence,
): NonNullable<BadgeProps['variant']> {
  switch (confidence) {
    case 'high':
      return 'success';
    case 'medium':
      return 'accent';
    case 'low':
      return 'warning';
    default:
      return 'danger';
  }
}

export function getEndpointStatusVariant(
  status: EndpointSupportStatus,
): NonNullable<BadgeProps['variant']> {
  switch (status) {
    case 'supported':
      return 'success';
    case 'unsupported':
      return 'danger';
    default:
      return 'default';
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return date.toLocaleDateString();
}

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function maskApiKeyPreview(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return 'None';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function parseHeaderRows(
  rows: Array<{ key: string; value: string }>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    headers[k] = row.value;
  }
  return headers;
}
