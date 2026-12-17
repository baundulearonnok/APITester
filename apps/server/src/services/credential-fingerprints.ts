import type { RepositoriesBundle } from '../db/index.js';
import type { LocalKeyVault } from '../security/index.js';

export interface BackfillResult {
  /** Credentials that received a fingerprint. */
  updated: number;
  /** Duplicates found in pre-existing data; these were kept but reported. */
  duplicates: Array<{
    credentialId: string;
    label: string;
    providerId: string;
    supersededBy: string;
  }>;
  /** Rows that could not be decrypted (orphaned keystore, corrupt payload). */
  unreadable: number;
}

/**
 * Backfills `secret_fingerprint` for credentials stored before duplicate
 * detection existed. Runs once at boot; afterwards every credential carries a
 * fingerprint and the unique index prevents new duplicates.
 *
 * Pre-existing duplicates are NOT deleted here — silently destroying a stored
 * key is worse than leaving it visible for the user to prune in Config.
 */
export function backfillCredentialFingerprints(
  repos: RepositoriesBundle,
  vault: LocalKeyVault,
): BackfillResult {
  const pending = repos.credentials.listWithoutFingerprint();
  const result: BackfillResult = { updated: 0, duplicates: [], unreadable: 0 };

  for (const record of pending) {
    let plaintext: string;
    try {
      plaintext = vault.decrypt(record.encryptedSecret, record.providerId);
    } catch {
      result.unreadable += 1;
      continue;
    }

    const fingerprint = vault.fingerprintSecret(plaintext);
    const existing = repos.credentials.findByFingerprint(fingerprint);
    if (existing) {
      result.duplicates.push({
        credentialId: record.id,
        label: record.label,
        providerId: record.providerId,
        supersededBy: existing.credentialId,
      });
      continue;
    }

    repos.credentials.setFingerprint(record.id, fingerprint);
    result.updated += 1;
  }

  return result;
}
