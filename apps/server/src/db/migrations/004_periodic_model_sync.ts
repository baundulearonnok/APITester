import type { Migration } from './types.js';

export const migration004PeriodicModelSync: Migration = {
  id: '004_periodic_model_sync',
  name: 'Add periodic model sync and dead-model pruning settings',
  up(db) {
    db.exec(`
      ALTER TABLE app_settings ADD COLUMN health_check_interval_minutes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE app_settings ADD COLUMN prune_dead_models_on_test INTEGER NOT NULL DEFAULT 0;
    `);
  },
};
