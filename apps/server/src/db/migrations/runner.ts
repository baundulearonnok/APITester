import type { DatabaseConnection } from '../client.js';
import { migration001InitialSchema } from './001_initial_schema.js';
import { migration002WorkbenchExtensions } from './002_workbench_extensions.js';
import { migration003WarmLightDefault } from './003_warm_light_default.js';
import { migration004PeriodicModelSync } from './004_periodic_model_sync.js';
import { migration005CredentialFingerprint } from './005_credential_fingerprint.js';
import type { Migration } from './types.js';

export const ALL_MIGRATIONS: Migration[] = [
  migration001InitialSchema,
  migration002WorkbenchExtensions,
  migration003WarmLightDefault,
  migration004PeriodicModelSync,
  migration005CredentialFingerprint,
];

export interface MigrationRunResult {
  applied: string[];
  alreadyApplied: string[];
}

export function runMigrations(
  db: DatabaseConnection,
  migrations: Migration[] = ALL_MIGRATIONS,
): MigrationRunResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const rows = db
    .prepare<{ id: string }>('SELECT id FROM _migrations ORDER BY id ASC')
    .all();
  const appliedSet = new Set(rows.map((r) => r.id));

  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  for (const migration of migrations) {
    if (appliedSet.has(migration.id)) {
      alreadyApplied.push(migration.id);
      continue;
    }

    db.transaction(() => {
      migration.up(db);
      db.prepare(
        'INSERT INTO _migrations (id, name, applied_at) VALUES (?, ?, ?)',
      ).run(migration.id, migration.name, new Date().toISOString());
    });
    applied.push(migration.id);
  }

  return { applied, alreadyApplied };
}
