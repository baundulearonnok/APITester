import type { AppSettings, UpdateAppSettingsInput } from '@modelpilot/shared';
import type { DatabaseConnection } from '../../client.js';
import type { AppSettingsRepository } from '../interfaces.js';

interface AppSettingsRow {
  id: string;
  theme: AppSettings['theme'];
  default_timeout_ms: number;
  allow_private_network_default: number;
  redact_logs_by_default: number;
  auto_save_conversations: number;
  compact_density: number;
  updated_at: string;
}

function mapSettingsRow(row: AppSettingsRow): AppSettings {
  return {
    theme: row.theme,
    defaultTimeoutMs: row.default_timeout_ms,
    allowPrivateNetworkDefault: row.allow_private_network_default === 1,
    redactLogsByDefault: row.redact_logs_by_default === 1,
    autoSaveConversations: row.auto_save_conversations === 1,
    compactDensity: row.compact_density === 1,
    updatedAt: row.updated_at,
  };
}

export class SqliteAppSettingsRepository implements AppSettingsRepository {
  constructor(private readonly db: DatabaseConnection) {}

  get(): AppSettings {
    const row = this.db
      .prepare<AppSettingsRow>("SELECT * FROM app_settings WHERE id = 'default'")
      .get();
    if (row) return mapSettingsRow(row);

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_settings (
          id, theme, default_timeout_ms, allow_private_network_default,
          redact_logs_by_default, auto_save_conversations, compact_density, updated_at
        ) VALUES ('default', 'dark', 60000, 0, 1, 1, 0, ?)`,
      )
      .run(now);
    return mapSettingsRow(
      this.db
        .prepare<AppSettingsRow>("SELECT * FROM app_settings WHERE id = 'default'")
        .get()!,
    );
  }

  update(input: UpdateAppSettingsInput): AppSettings {
    const current = this.get();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE app_settings SET
          theme = ?,
          default_timeout_ms = ?,
          allow_private_network_default = ?,
          redact_logs_by_default = ?,
          auto_save_conversations = ?,
          compact_density = ?,
          updated_at = ?
        WHERE id = 'default'`,
      )
      .run(
        input.theme ?? current.theme,
        input.defaultTimeoutMs ?? current.defaultTimeoutMs,
        (input.allowPrivateNetworkDefault ?? current.allowPrivateNetworkDefault) ? 1 : 0,
        (input.redactLogsByDefault ?? current.redactLogsByDefault) ? 1 : 0,
        (input.autoSaveConversations ?? current.autoSaveConversations) ? 1 : 0,
        (input.compactDensity ?? current.compactDensity) ? 1 : 0,
        now,
      );
    return this.get();
  }
}
