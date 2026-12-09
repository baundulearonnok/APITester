import crypto from 'node:crypto';
import type { CredentialSummary } from '@modelpilot/shared';
import type { DatabaseConnection } from '../../client.js';
import type {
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
            last_rotated_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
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
  ): CredentialSummary | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE api_credentials
         SET encrypted_secret = ?, masked_value = ?, last_rotated_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(encryptedSecret, maskedValue, now, now, id);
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
