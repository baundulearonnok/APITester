import type { Migration } from './types.js';

export const migration003WarmLightDefault: Migration = {
  id: '003_warm_light_default',
  name: 'Set warm light theme as default for app_settings on upgrade',
  up(db) {
    db.prepare(
      "UPDATE app_settings SET theme = 'light', updated_at = ? WHERE id = 'default' AND theme = 'dark'",
    ).run(new Date().toISOString());
  },
};
