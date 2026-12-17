import type { Migration } from './types.js';

/**
 * Adds a keyed fingerprint to every stored credential so the same API key can
 * never be stored twice *on the same provider*. The fingerprint is an HMAC of
 * the plaintext under the local master key, so a database copy cannot be
 * reversed into the real secret.
 *
 * Uniqueness is scoped to (provider_id, secret_fingerprint) on purpose:
 * duplicating a provider is an intentional feature that re-stores the same key
 * under a new provider, and two "connections" to the same host may legitimately
 * point at different accounts.
 *
 * Existing rows keep a NULL fingerprint (backfilled at boot, where the vault is
 * available); SQLite ignores NULLs in a unique index, so applying this to a
 * database that already contains duplicates never fails.
 */
export const migration005CredentialFingerprint: Migration = {
  id: '005_credential_fingerprint',
  name: 'Add credential fingerprint for duplicate API key detection',
  up(db) {
    db.exec(`
      ALTER TABLE api_credentials ADD COLUMN secret_fingerprint TEXT;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_api_credentials_provider_fingerprint
        ON api_credentials(provider_id, secret_fingerprint)
        WHERE secret_fingerprint IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_api_credentials_fingerprint
        ON api_credentials(secret_fingerprint)
        WHERE secret_fingerprint IS NOT NULL;
    `);
  },
};
