import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PAYLOAD_VERSION = 'v1';
const MASTER_KEY_BYTES = 32;
const IV_BYTES = 12;

export type KeystoreMode = 'dpapi' | 'machine_bound' | 'ephemeral';

interface KeystoreFile {
  version: 1;
  mode: Exclude<KeystoreMode, 'ephemeral'>;
  salt: string;
  wrappedKey: string;
  createdAt: string;
}

export interface LocalKeyVaultOptions {
  keystorePath: string;
  useDpapi?: boolean;
}

export class CryptoVaultError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'CryptoVaultError';
    this.code = code;
  }
}

function getMachineFingerprint(salt: Buffer): Buffer {
  const material = [
    os.hostname(),
    os.userInfo().username,
    os.homedir(),
    os.platform(),
    os.arch(),
    'apitester-local-vault-v1',
  ].join('|');

  return crypto.scryptSync(material, salt, MASTER_KEY_BYTES, {
    N: 16384,
    r: 8,
    p: 1,
  });
}

function wrapWithAesKey(wrappingKey: Buffer, plaintextKey: Buffer): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', wrappingKey, iv);
  cipher.setAAD(Buffer.from('apitester-master-key-v1', 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function unwrapWithAesKey(wrappingKey: Buffer, wrapped: string): Buffer {
  const parts = wrapped.split(':');
  if (parts.length !== 3) {
    throw new CryptoVaultError('INVALID_KEYSTORE', 'Corrupted wrapped master key format');
  }
  const [ivB64, tagB64, cipherB64] = parts as [string, string, string];
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', wrappingKey, iv);
  decipher.setAAD(Buffer.from('apitester-master-key-v1', 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function dpapiProtect(rawKey: Buffer, entropy: Buffer): string {
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String($env:MP_DPAPI_DATA)',
    '$entropy = [Convert]::FromBase64String($env:MP_DPAPI_ENTROPY)',
    '$protected = [System.Security.Cryptography.ProtectedData]::Protect($data, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($protected)',
  ].join('; ');

  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      env: {
        ...process.env,
        MP_DPAPI_DATA: rawKey.toString('base64'),
        MP_DPAPI_ENTROPY: entropy.toString('base64'),
      },
    },
  );
  return output.trim();
}

function dpapiUnprotect(protectedB64: string, entropy: Buffer): Buffer {
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String($env:MP_DPAPI_DATA)',
    '$entropy = [Convert]::FromBase64String($env:MP_DPAPI_ENTROPY)',
    '$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($raw)',
  ].join('; ');

  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      env: {
        ...process.env,
        MP_DPAPI_DATA: protectedB64,
        MP_DPAPI_ENTROPY: entropy.toString('base64'),
      },
    },
  );
  return Buffer.from(output.trim(), 'base64');
}

export class LocalKeyVault {
  private readonly masterKey: Buffer;
  readonly mode: KeystoreMode;
  readonly keystorePath: string;

  private constructor(masterKey: Buffer, mode: KeystoreMode, keystorePath: string) {
    this.masterKey = masterKey;
    this.mode = mode;
    this.keystorePath = keystorePath;
  }

  static initialize(options: LocalKeyVaultOptions): LocalKeyVault {
    const { keystorePath, useDpapi = process.platform === 'win32' } = options;

    if (keystorePath === ':memory:') {
      return new LocalKeyVault(crypto.randomBytes(MASTER_KEY_BYTES), 'ephemeral', keystorePath);
    }

    const dir = path.dirname(keystorePath);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(keystorePath)) {
      return LocalKeyVault.loadExisting(keystorePath);
    }

    const masterKey = crypto.randomBytes(MASTER_KEY_BYTES);
    const salt = crypto.randomBytes(16);

    let mode: Exclude<KeystoreMode, 'ephemeral'> = 'machine_bound';
    let wrappedKey: string;

    if (useDpapi && process.platform === 'win32') {
      try {
        wrappedKey = dpapiProtect(masterKey, salt);
        mode = 'dpapi';
      } catch {
        const wrappingKey = getMachineFingerprint(salt);
        wrappedKey = wrapWithAesKey(wrappingKey, masterKey);
        mode = 'machine_bound';
      }
    } else {
      const wrappingKey = getMachineFingerprint(salt);
      wrappedKey = wrapWithAesKey(wrappingKey, masterKey);
    }

    const payload: KeystoreFile = {
      version: 1,
      mode,
      salt: salt.toString('base64'),
      wrappedKey,
      createdAt: new Date().toISOString(),
    };

    fs.writeFileSync(keystorePath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });

    return new LocalKeyVault(masterKey, mode, keystorePath);
  }

  private static loadExisting(keystorePath: string): LocalKeyVault {
    try {
      const raw = fs.readFileSync(keystorePath, 'utf8');
      const parsed = JSON.parse(raw) as KeystoreFile;
      if (parsed.version !== 1 || !parsed.salt || !parsed.wrappedKey) {
        throw new CryptoVaultError('INVALID_KEYSTORE', 'Unsupported or invalid keystore file');
      }
      const salt = Buffer.from(parsed.salt, 'base64');

      if (parsed.mode === 'dpapi') {
        if (process.platform !== 'win32') {
          throw new CryptoVaultError(
            'DPAPI_UNSUPPORTED',
            'DPAPI keystore can only be decrypted on Windows',
          );
        }
        const masterKey = dpapiUnprotect(parsed.wrappedKey, salt);
        if (masterKey.length !== MASTER_KEY_BYTES) {
          throw new CryptoVaultError('INVALID_KEY_LENGTH', 'Unwrapped DPAPI master key has invalid length');
        }
        return new LocalKeyVault(masterKey, 'dpapi', keystorePath);
      }

      const wrappingKey = getMachineFingerprint(salt);
      const masterKey = unwrapWithAesKey(wrappingKey, parsed.wrappedKey);
      if (masterKey.length !== MASTER_KEY_BYTES) {
        throw new CryptoVaultError('INVALID_KEY_LENGTH', 'Unwrapped master key has invalid length');
      }
      return new LocalKeyVault(masterKey, 'machine_bound', keystorePath);
    } catch (err) {
      if (err instanceof CryptoVaultError) throw err;
      throw new CryptoVaultError('KEYSTORE_LOAD_FAILED', 'Failed to load local keystore', err);
    }
  }

  encrypt(plaintext: string, aad?: string): string {
    if (!plaintext) {
      throw new CryptoVaultError('EMPTY_SECRET', 'Cannot encrypt an empty secret');
    }
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
    if (aad) {
      cipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PAYLOAD_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  /**
   * Deterministic, keyed digest of a secret used for duplicate detection.
   * HMAC with the master key means a leaked database cannot be rainbow-tabled
   * back to a key, unlike a bare SHA-256 hash of the secret.
   */
  fingerprintSecret(plaintext: string): string {
    if (!plaintext) {
      throw new CryptoVaultError('EMPTY_SECRET', 'Cannot fingerprint an empty secret');
    }
    return crypto
      .createHmac('sha256', this.masterKey)
      .update('apitester-credential-fingerprint-v1', 'utf8')
      .update(plaintext.trim().normalize('NFKC'), 'utf8')
      .digest('hex');
  }

  decrypt(encodedPayload: string, aad?: string): string {
    const parts = encodedPayload.split(':');
    if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
      throw new CryptoVaultError('INVALID_CIPHERTEXT', 'Unsupported encrypted payload format');
    }
    const [, ivB64, tagB64, cipherB64] = parts as [string, string, string, string];
    try {
      const iv = Buffer.from(ivB64, 'base64');
      const tag = Buffer.from(tagB64, 'base64');
      const ciphertext = Buffer.from(cipherB64, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
      if (aad) {
        decipher.setAAD(Buffer.from(aad, 'utf8'));
      }
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch (err) {
      throw new CryptoVaultError('DECRYPT_FAILED', 'Failed to decrypt credential payload', err);
    }
  }
}
