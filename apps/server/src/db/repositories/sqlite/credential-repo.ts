import crypto from 'node:crypto';
import type { CredentialSummary } from '@apitester/shared';
import type { DatabaseConnection } from '../../client.js';
import type {
  CredentialConflict,
  CredentialConflictScope,
  CreateStoredCredentialParams,
  CredentialRepository,
  StoredCredentialRecord,
} from '../interfaces.js';

interface CredentialRow {
  id: string;
  provider_id: string;
  label: string;
  encrypted_secret: string;
  masked_value: string;
  secret_fingerprint: string | null;
  is_default: number;
  last_rotated_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapSummary(row: CredentialRow): CredentialSummary {
  return {
    id: row.id,
    providerId: row.provider_id,
    label: row.label,
    maskedValue: row.masked_value,
    isDefault: row.is_default === 1,
    lastRotatedAt: row.last_rotated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFull(row: CredentialRow): StoredCredentialRecord {
  return {
    ...mapSummary(row),
    encryptedSecret: row.encrypted_secret,
  };
}

export class SqliteCredentialRepository implements CredentialRepository {
  constructor(private readonly db: DatabaseConnection) {}

  listByProvider(providerId: string): CredentialSummary[] {
    const rows = this.db
      .prepare<CredentialRow>(
        'SELECT * FROM api_credentials WHERE provider_id = ? ORDER BY is_default DESC, created_at ASC',
      )
      .all(providerId);
    return rows.map(mapSummary);
  }

  findById(id: string): StoredCredentialRecord | null {
    const row = this.db
      .prepare<CredentialRow>('SELECT * FROM api_credentials WHERE id = ?')
      .get(id);
    return row ? mapFull(row) : null;
  }

  findDefaultForProvider(providerId: string): StoredCredentialRecord | null {
    const row = this.db
      .prepare<CredentialRow>(
        'SELECT * FROM api_credentials WHERE provider_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1',
      )
      .get(providerId);
    return row ? mapFull(row) : null;
  }

  findByFingerprint(
    fingerprint: string,
    scope: CredentialConflictScope = 'global',
    providerId?: string,
  ): CredentialConflict | null {
    if (!fingerprint) return null;
    const select = `SELECT c.id, c.label, c.provider_id, p.name AS provider_name
           FROM api_credentials c
           LEFT JOIN providers p ON p.id = c.provider_id
          WHERE c.secret_fingerprint = ?`;
    const row =
      scope === 'provider' && providerId
        ? this.db
            .prepare<{
              id: string;
              label: string;
              provider_id: string;
              provider_name: string | null;
            }>(`${select} AND c.provider_id = ? LIMIT 1`)
            .get(fingerprint, providerId)
        : this.db
            .prepare<{
              id: string;
              label: string;
              provider_id: string;
              provider_name: string | null;
            }>(`${select} LIMIT 1`)
            .get(fingerprint);
    if (!row) return null;
    return {
      credentialId: row.id,
      credentialLabel: row.label,
      providerId: row.provider_id,
      providerName: row.provider_name ?? 'Unknown provider',
    };
  }

  listWithoutFingerprint(): StoredCredentialRecord[] {
    const rows = this.db
      .prepare<CredentialRow>(
        'SELECT * FROM api_credentials WHERE secret_fingerprint IS NULL ORDER BY created_at ASC',
      )
      .all();
    return rows.map(mapFull);
  }

  setFingerprint(id: string, fingerprint: string): void {
    this.db
      .prepare('UPDATE api_credentials SET secret_fingerprint = ? WHERE id = ?')
      .run(fingerprint, id);
  }

  create(params: CreateStoredCredentialParams): CredentialSummary {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      if (params.isDefault) {
        this.db
          .prepare('UPDATE api_credentials SET is_default = 0 WHERE provider_id = ?')
          .run(params.providerId);
      }

      this.db
        .prepare(
          `INSERT INTO api_credentials (
            id, provider_id, label, encrypted_secret, masked_value, is_default,
            last_rotated_at, created_at, updated_at, secret_fingerprint
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          id,
          params.providerId,
          params.label,
          params.encryptedSecret,
          params.maskedValue,
          params.isDefault ? 1 : 0,
          now,
          now,
          params.secretFingerprint ?? null,
        );

      const row = this.db
        .prepare<CredentialRow>('SELECT * FROM api_credentials WHERE id = ?')
        .get(id)!;
      return mapSummary(row);
    });
  }

  setDefault(providerId: string, credentialId: string): boolean {
    return this.db.transaction(() => {
      const target = this.db
        .prepare<CredentialRow>(
          'SELECT * FROM api_credentials WHERE id = ? AND provider_id = ?',
        )
        .get(credentialId, providerId);
      if (!target) return false;

      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE api_credentials SET is_default = 0, updated_at = ? WHERE provider_id = ?')
        .run(now, providerId);
      this.db
        .prepare('UPDATE api_credentials SET is_default = 1, updated_at = ? WHERE id = ?')
        .run(now, credentialId);
      return true;
    });
  }

  rotateSecret(
    id: string,
    encryptedSecret: string,
    maskedValue: string,
    secretFingerprint: string | null = null,
  ): CredentialSummary | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE api_credentials
         SET encrypted_secret = ?, masked_value = ?, secret_fingerprint = ?,
             last_rotated_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(encryptedSecret, maskedValue, secretFingerprint, now, now, id);
    if (res.changes === 0) return null;
    const row = this.db
      .prepare<CredentialRow>('SELECT * FROM api_credentials WHERE id = ?')
      .get(id);
    return row ? mapSummary(row) : null;
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM api_credentials WHERE id = ?').run(id);
    return res.changes > 0;
  }
}
