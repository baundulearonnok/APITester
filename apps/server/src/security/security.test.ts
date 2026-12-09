import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalKeyVault,
  SsrfBlockedError,
  assertSafeOutboundUrl,
  maskSecret,
  redactHeaders,
  redactValue,
  validateOutboundUrlSync,
} from './index.js';

describe('security/crypto LocalKeyVault', () => {
  it('encrypts and decrypts secrets with AES-256-GCM and enforces AAD', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'modelpilot-vault-'));
    const keystorePath = path.join(tempDir, 'keystore.json');

    try {
      const vault = LocalKeyVault.initialize({ keystorePath, useDpapi: false });
      const secret = 'sk-proj-example-secret-value-987654';
      const encrypted = vault.encrypt(secret, 'provider-1');

      expect(encrypted.startsWith('v1:')).toBe(true);
      expect(encrypted).not.toContain(secret);

      // Re-open from disk to verify keystore persistence
      const reopened = LocalKeyVault.initialize({ keystorePath, useDpapi: false });
      expect(reopened.decrypt(encrypted, 'provider-1')).toBe(secret);

      // Wrong AAD must fail decryption
      expect(() => reopened.decrypt(encrypted, 'provider-2')).toThrow();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('security/ssrf validation', () => {
  it('blocks non-http(s) schemes and embedded credentials', () => {
    expect(() => validateOutboundUrlSync('file:///etc/passwd')).toThrow(SsrfBlockedError);
    expect(() => validateOutboundUrlSync('ftp://example.com/file')).toThrow(SsrfBlockedError);
    expect(() => validateOutboundUrlSync('https://user:pass@api.openai.com/v1')).toThrow(
      SsrfBlockedError,
    );
  });

  it('blocks loopback, private, link-local, and metadata IPs by default', () => {
    const blocked = [
      'http://127.0.0.1:11434/api/tags',
      'http://localhost:11434/v1/models',
      'http://10.0.0.5:8080/v1',
      'http://172.16.0.10/v1',
      'http://192.168.1.50:1234/v1',
      'http://[::1]:8000/v1',
      'http://[::ffff:127.0.0.1]:8080/v1',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
    ];

    for (const url of blocked) {
      expect(() => validateOutboundUrlSync(url, { allowPrivateNetwork: false })).toThrow(
        SsrfBlockedError,
      );
    }
  });

  it('allows localhost and LAN when allowPrivateNetwork=true, while still blocking cloud metadata', async () => {
    const allowedLocal = await assertSafeOutboundUrl('http://127.0.0.1:11434/api/tags', {
      allowPrivateNetwork: true,
      resolveDns: false,
    });
    expect(allowedLocal.hostname).toBe('127.0.0.1');

    const allowedLan = await assertSafeOutboundUrl('http://192.168.1.25:1234/v1', {
      allowPrivateNetwork: true,
      resolveDns: false,
    });
    expect(allowedLan.hostname).toBe('192.168.1.25');

    // Cloud metadata remains blocked even with allowPrivateNetwork=true
    await expect(
      assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/', {
        allowPrivateNetwork: true,
        resolveDns: false,
      }),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it('allows public HTTPS API endpoints', async () => {
    const parsed = await assertSafeOutboundUrl('https://api.openai.com/v1/chat/completions', {
      allowPrivateNetwork: false,
      resolveDns: false,
    });
    expect(parsed.origin).toBe('https://api.openai.com');
  });
});

describe('security/masking redaction', () => {
  it('masks secrets and recursively redacts headers and payloads', () => {
    const secret = 'sk-proj-supersecretkey1234567890';
    const masked = maskSecret(secret);
    expect(masked).not.toContain('supersecretkey');
    expect(masked).toContain('•••••');

    const headers = redactHeaders({
      Authorization: `Bearer ${secret}`,
      'x-api-key': 'ant-secret-key-abcdef',
      'api-key': 'az-secret-99999999',
      'Content-Type': 'application/json',
    });

    expect(headers['Authorization']).not.toContain(secret);
    expect(headers['x-api-key']).not.toContain('ant-secret');
    expect(headers['api-key']).not.toContain('99999999');
    expect(headers['Content-Type']).toBe('application/json');

    const body = redactValue({
      nested: {
        authorization: `Bearer ${secret}`,
        note: `Using key ${secret} on https://example.com?api_key=abc123`,
      },
      items: [{ token: 'my-secret-token-value' }],
    }) as {
      nested: { authorization: string; note: string };
      items: Array<{ token: string }>;
    };

    expect(body.nested.authorization).not.toContain(secret);
    expect(body.nested.note).not.toContain(secret);
    expect(body.nested.note).toContain('api_key=[REDACTED]');
    expect(body.items[0]!.token).not.toContain('my-secret-token-value');
  });
});
