const REDACTED_PLACEHOLDER = '[REDACTED]';

const SENSITIVE_KEY_EXACT = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'apikey',
  'api_key',
  'x-goog-api-key',
  'x-auth-token',
  'cookie',
  'set-cookie',
  'secret',
  'secret_key',
  'secretkey',
  'access_token',
  'refresh_token',
  'id_token',
  'bearer',
  'password',
  'private_key',
  'client_secret',
]);

const SENSITIVE_KEY_PATTERN = /(api[-_]?key|auth(orization)?|secret|token|password|credential|cookie)/i;

const TOKEN_PATTERNS: Array<{ regex: RegExp; replace: (match: string, ...groups: string[]) => string }> = [
  {
    regex: /\b(Bearer|Basic)\s+([A-Za-z0-9\-._~+/]+=*)/gi,
    replace: (_m, scheme) => `${scheme} ${REDACTED_PLACEHOLDER}`,
  },
  {
    regex: /\b(sk-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z\-_]{20,}|gsk_[A-Za-z0-9]{16,}|xai-[A-Za-z0-9_-]{12,})/g,
    replace: (token) => maskSecret(token),
  },
];

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '••••';
  if (trimmed.length <= 8) {
    return '••••••';
  }
  const prefixLen = trimmed.startsWith('sk-') ? 6 : 4;
  const suffixLen = 4;
  if (trimmed.length <= prefixLen + suffixLen + 2) {
    return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, prefixLen)}•••••${trimmed.slice(-suffixLen)}`;
}

export function isSensitiveKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return SENSITIVE_KEY_EXACT.has(normalized) || SENSITIVE_KEY_PATTERN.test(normalized);
}

export function redactTextSecrets(text: string): string {
  let result = text;
  for (const { regex, replace } of TOKEN_PATTERNS) {
    result = result.replace(regex, replace);
  }
  // Also redact query params like ?key=... or &api_key=...
  result = result.replace(
    /([?&](?:key|api_key|apiKey|token|access_token)=)([^&\s]+)/gi,
    `$1${REDACTED_PLACEHOLDER}`,
  );
  return result;
}

export function redactHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const strVal = Array.isArray(value) ? value.join(', ') : value;
    if (isSensitiveKey(key)) {
      redacted[key] = strVal ? maskSecret(strVal) : REDACTED_PLACEHOLDER;
    } else {
      redacted[key] = redactTextSecrets(strVal);
    }
  }
  return redacted;
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 16) return value;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        const parsed = JSON.parse(value) as unknown;
        return JSON.stringify(redactValue(parsed, depth + 1));
      } catch {
        return redactTextSecrets(value);
      }
    }
    return redactTextSecrets(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }

  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) {
        result[key] = typeof val === 'string' ? maskSecret(val) : REDACTED_PLACEHOLDER;
      } else {
        result[key] = redactValue(val, depth + 1);
      }
    }
    return result;
  }

  return value;
}
