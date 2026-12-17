import type { Migration } from './types.js';

export const migration001InitialSchema: Migration = {
  id: '001_initial_schema',
  name: 'Initial normalized workbench schema',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        preset_id TEXT,
        protocol TEXT NOT NULL,
        base_url TEXT NOT NULL,
        auth_scheme TEXT NOT NULL DEFAULT 'bearer',
        auth_header_name TEXT,
        custom_headers_json TEXT NOT NULL DEFAULT '{}',
        allow_private_network INTEGER NOT NULL DEFAULT 0,
        timeout_ms INTEGER NOT NULL DEFAULT 60000,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_providers_enabled ON providers(enabled);
      CREATE INDEX IF NOT EXISTS idx_providers_protocol ON providers(protocol);

      CREATE TABLE IF NOT EXISTS api_credentials (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT 'Default',
        encrypted_secret TEXT NOT NULL,
        masked_value TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 1,
        last_rotated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_api_credentials_provider_id
        ON api_credentials(provider_id);

      CREATE TABLE IF NOT EXISTS provider_capabilities (
        provider_id TEXT PRIMARY KEY REFERENCES providers(id) ON DELETE CASCADE,
        supports_chat INTEGER NOT NULL DEFAULT 1,
        supports_streaming INTEGER NOT NULL DEFAULT 1,
        supports_models_endpoint INTEGER NOT NULL DEFAULT 1,
        supports_system_prompt INTEGER NOT NULL DEFAULT 1,
        supports_temperature INTEGER NOT NULL DEFAULT 1,
        supports_top_p INTEGER NOT NULL DEFAULT 1,
        supports_max_tokens INTEGER NOT NULL DEFAULT 1,
        supports_stop_sequences INTEGER NOT NULL DEFAULT 1,
        supports_tools INTEGER NOT NULL DEFAULT 0,
        supports_json_mode INTEGER NOT NULL DEFAULT 0,
        supports_vision INTEGER NOT NULL DEFAULT 0,
        supports_reasoning INTEGER NOT NULL DEFAULT 0,
        max_context_window INTEGER,
        custom_fields_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        model_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'discovered',
        context_window INTEGER,
        max_output_tokens INTEGER,
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        pricing_input_per_1m REAL,
        pricing_output_per_1m REAL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        discovered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider_id, model_key)
      );

      CREATE INDEX IF NOT EXISTS idx_models_provider_id ON models(provider_id);
      CREATE INDEX IF NOT EXISTS idx_models_model_key ON models(model_key);

      CREATE TABLE IF NOT EXISTS model_test_results (
        id TEXT PRIMARY KEY,
        model_id TEXT REFERENCES models(id) ON DELETE SET NULL,
        provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_key TEXT NOT NULL,
        test_kind TEXT NOT NULL,
        success INTEGER NOT NULL,
        status_code INTEGER,
        ttft_ms REAL,
        total_latency_ms REAL,
        tokens_per_sec REAL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        output_preview TEXT,
        error_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_model_test_results_model_created
        ON model_test_results(model_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_model_test_results_provider_created
        ON model_test_results(provider_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS configurations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_key TEXT,
        system_prompt TEXT,
        parameters_json TEXT NOT NULL DEFAULT '{}',
        custom_headers_json TEXT NOT NULL DEFAULT '{}',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_configurations_provider_id
        ON configurations(provider_id);

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_key TEXT,
        configuration_id TEXT REFERENCES configurations(id) ON DELETE SET NULL,
        system_prompt TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        last_message_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_listing
        ON conversations(archived, pinned, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_provider_id
        ON conversations(provider_id);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        reasoning_content TEXT,
        tool_calls_json TEXT NOT NULL DEFAULT '[]',
        provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_key TEXT,
        status TEXT NOT NULL DEFAULT 'completed',
        usage_json TEXT,
        timing_json TEXT,
        error_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
        ON messages(conversation_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS prompt_library (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        description TEXT,
        system_prompt TEXT,
        user_prompt TEXT NOT NULL,
        variables_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        is_favorite INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_prompt_library_category
        ON prompt_library(category);
      CREATE INDEX IF NOT EXISTS idx_prompt_library_favorite
        ON prompt_library(is_favorite);

      CREATE TABLE IF NOT EXISTS request_logs (
        id TEXT PRIMARY KEY,
        provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_id TEXT REFERENCES models(id) ON DELETE SET NULL,
        model_key TEXT,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        request_type TEXT NOT NULL,
        method TEXT NOT NULL,
        target_url TEXT NOT NULL,
        request_headers_redacted_json TEXT NOT NULL DEFAULT '{}',
        request_body_redacted TEXT,
        response_status INTEGER,
        response_headers_redacted_json TEXT NOT NULL DEFAULT '{}',
        response_body_redacted TEXT,
        ttft_ms REAL,
        total_latency_ms REAL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        success INTEGER NOT NULL,
        error_category TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_request_logs_created_at
        ON request_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_request_logs_provider_id
        ON request_logs(provider_id);
      CREATE INDEX IF NOT EXISTS idx_request_logs_conversation_id
        ON request_logs(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_request_logs_request_type
        ON request_logs(request_type);

      CREATE TABLE IF NOT EXISTS app_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        theme TEXT NOT NULL DEFAULT 'light',
        default_timeout_ms INTEGER NOT NULL DEFAULT 60000,
        allow_private_network_default INTEGER NOT NULL DEFAULT 0,
        redact_logs_by_default INTEGER NOT NULL DEFAULT 1,
        auto_save_conversations INTEGER NOT NULL DEFAULT 1,
        compact_density INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    db.prepare(`
      INSERT OR IGNORE INTO app_settings (
        id, theme, default_timeout_ms, allow_private_network_default,
        redact_logs_by_default, auto_save_conversations, compact_density, updated_at
      ) VALUES ('default', 'light', 60000, 0, 1, 1, 0, ?)
    `).run(now);
  },
};
