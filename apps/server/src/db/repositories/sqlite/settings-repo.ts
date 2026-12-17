import type { AppSettings, UpdateAppSettingsInput } from '@apitester/shared';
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
  slow_threshold_ms: number;
  default_test_prompt: string;
  default_test_max_tokens: number;
  default_test_repetitions: number;
  concurrent_test_limit: number;
  model_cache_ttl_sec: number;
  health_check_interval_minutes: number;
  prune_dead_models_on_test: number;
  active_configuration_id: string | null;
  active_provider_id: string | null;
  active_model_key: string | null;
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
    slowThresholdMs: row.slow_threshold_ms,
    defaultTestPrompt: row.default_test_prompt,
    defaultTestMaxTokens: row.default_test_max_tokens,
    defaultTestRepetitions: row.default_test_repetitions,
    concurrentTestLimit: row.concurrent_test_limit,
    modelCacheTtlSec: row.model_cache_ttl_sec,
    healthCheckIntervalMinutes: row.health_check_interval_minutes,
    pruneDeadModelsOnTest: row.prune_dead_models_on_test === 1,
    activeConfigurationId: row.active_configuration_id,
    activeProviderId: row.active_provider_id,
    activeModelKey: row.active_model_key,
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
          redact_logs_by_default, auto_save_conversations, compact_density,
          slow_threshold_ms, default_test_prompt, default_test_max_tokens,
          default_test_repetitions, concurrent_test_limit, model_cache_ttl_sec,
          health_check_interval_minutes, prune_dead_models_on_test,
          active_configuration_id, active_provider_id, active_model_key, updated_at
        ) VALUES ('default', 'light', 60000, 0, 1, 1, 0, 2500, 'Reply with OK.', 16, 1, 3, 300, 0, 0, NULL, NULL, NULL, ?)`,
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
          slow_threshold_ms = ?,
          default_test_prompt = ?,
          default_test_max_tokens = ?,
          default_test_repetitions = ?,
          concurrent_test_limit = ?,
          model_cache_ttl_sec = ?,
          health_check_interval_minutes = ?,
          prune_dead_models_on_test = ?,
          active_configuration_id = ?,
          active_provider_id = ?,
          active_model_key = ?,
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
        input.slowThresholdMs ?? current.slowThresholdMs,
        input.defaultTestPrompt ?? current.defaultTestPrompt,
        input.defaultTestMaxTokens ?? current.defaultTestMaxTokens,
        input.defaultTestRepetitions ?? current.defaultTestRepetitions,
        input.concurrentTestLimit ?? current.concurrentTestLimit,
        input.modelCacheTtlSec ?? current.modelCacheTtlSec,
        input.healthCheckIntervalMinutes ?? current.healthCheckIntervalMinutes,
        (input.pruneDeadModelsOnTest ?? current.pruneDeadModelsOnTest) ? 1 : 0,
        input.activeConfigurationId !== undefined
          ? input.activeConfigurationId
          : (current.activeConfigurationId ?? null),
        input.activeProviderId !== undefined
          ? input.activeProviderId
          : (current.activeProviderId ?? null),
        input.activeModelKey !== undefined
          ? input.activeModelKey
          : (current.activeModelKey ?? null),
        now,
      );
    return this.get();
  }
}
