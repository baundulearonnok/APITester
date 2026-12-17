import { describe, expect, it } from 'vitest';
import {
  envPrefixFor,
  formatConnectionConfig,
  writeToClipboard,
} from '@/lib/connection-export';

const base = {
  providerName: 'OpenAI Prod',
  presetId: 'openai' as const,
  protocol: 'openai_compatible',
  baseUrl: 'https://api.openai.com/v1',
  modelKey: 'gpt-4o',
};

describe('formatConnectionConfig', () => {
  it('omits the key from plain text unless explicitly provided', () => {
    const out = formatConnectionConfig(base, 'text');
    expect(out).toContain('Base URL:');
    expect(out).toContain('https://api.openai.com/v1');
    expect(out).toContain('gpt-4o');
    expect(out).toContain('not included');
    expect(out).not.toContain('sk-');
  });

  it('includes the key when opted in', () => {
    const out = formatConnectionConfig({ ...base, apiKey: 'sk-test-123' }, 'text');
    expect(out).toContain('sk-test-123');
  });

  it('pads label alignment so every value starts in the same column', () => {
    const lines = formatConnectionConfig(
      { ...base, customHeaders: { 'X-Title': 'APITester' } },
      'text',
    ).split('\n');
    expect(lines).toContain('Header X-Title: APITester');
    // The separator column is identical on every line despite the long label.
    const valueStarts = lines.map((line) => line.length - line.replace(/^.*?:\s+/, '').length);
    expect(new Set(valueStarts).size).toBe(1);
  });

  it('emits .env lines using a preset-specific prefix', () => {
    const out = formatConnectionConfig({ ...base, apiKey: 'sk-test-123' }, 'env');
    expect(out.split('\n')).toEqual([
      'OPENAI_BASE_URL=https://api.openai.com/v1',
      'OPENAI_API_KEY=sk-test-123',
      'OPENAI_MODEL=gpt-4o',
    ]);
  });

  it('leaves the local-server key blank instead of a placeholder', () => {
    const out = formatConnectionConfig(
      { ...base, presetId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', modelKey: 'llama3' },
      'env',
    );
    expect(out).toContain('OLLAMA_API_KEY=\n');
  });

  it('renders a runnable curl with the key only when included', () => {
    const withKey = formatConnectionConfig({ ...base, apiKey: 'sk-test-123' }, 'curl');
    expect(withKey).toContain('https://api.openai.com/v1/chat/completions');
    expect(withKey).toContain('Authorization: Bearer sk-test-123');
    expect(withKey).toContain('"model":"gpt-4o"');

    const withoutKey = formatConnectionConfig(base, 'curl');
    expect(withoutKey).not.toContain('Authorization');
  });

  it('preserves custom headers in the curl output', () => {
    const out = formatConnectionConfig(
      { ...base, presetId: 'openrouter', customHeaders: { 'X-Title': 'APITester' } },
      'curl',
    );
    expect(out).toContain('-H "X-Title: APITester"');
  });

  it('falls back to the generic OpenAI prefix for unknown presets', () => {
    expect(envPrefixFor(null)).toBe('OPENAI');
    expect(envPrefixFor('custom')).toBe('OPENAI');
    expect(envPrefixFor('together')).toBe('TOGETHER');
  });
});

describe('writeToClipboard', () => {
  it('uses the async clipboard when available', async () => {
    const writes: string[] = [];
    const original = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t: string) => void writes.push(t) },
    });
    try {
      await expect(writeToClipboard('hello')).resolves.toBe(true);
      expect(writes).toEqual(['hello']);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: original });
    }
  });

  it('returns false rather than throwing when the clipboard is blocked', async () => {
    const original = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error('blocked by permissions policy');
        },
      },
    });
    try {
      await expect(writeToClipboard('secret')).resolves.toBe(false);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: original });
    }
  });
});
