import type { Migration } from './types.js';

export const migration002WorkbenchExtensions: Migration = {
  id: '002_workbench_extensions',
  name: 'Add provider TLS/version fields, model favorites/recency, and workbench settings',
  up(db) {
    db.exec(`
      ALTER TABLE providers ADD COLUMN tls_verify INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE providers ADD COLUMN api_version TEXT;
      ALTER TABLE providers ADD COLUMN organization_id TEXT;

      ALTER TABLE models ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE models ADD COLUMN last_used_at TEXT;

      CREATE INDEX IF NOT EXISTS idx_models_favorite ON models(is_favorite);
      CREATE INDEX IF NOT EXISTS idx_models_last_used_at ON models(last_used_at DESC);

      ALTER TABLE app_settings ADD COLUMN slow_threshold_ms INTEGER NOT NULL DEFAULT 2500;
      ALTER TABLE app_settings ADD COLUMN default_test_prompt TEXT NOT NULL DEFAULT 'Reply with OK.';
      ALTER TABLE app_settings ADD COLUMN default_test_max_tokens INTEGER NOT NULL DEFAULT 16;
      ALTER TABLE app_settings ADD COLUMN default_test_repetitions INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE app_settings ADD COLUMN concurrent_test_limit INTEGER NOT NULL DEFAULT 3;
      ALTER TABLE app_settings ADD COLUMN model_cache_ttl_sec INTEGER NOT NULL DEFAULT 300;
      ALTER TABLE app_settings ADD COLUMN active_configuration_id TEXT;
      ALTER TABLE app_settings ADD COLUMN active_provider_id TEXT;
      ALTER TABLE app_settings ADD COLUMN active_model_key TEXT;
    `);
  },
};
