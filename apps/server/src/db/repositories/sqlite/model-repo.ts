import crypto from 'node:crypto';
import type {
  CreateModelInput,
  ModelCapabilities,
  ModelRecord,
  ModelTestResult,
  NormalizedError,
} from '@modelpilot/shared';
import type { DatabaseConnection, SqlParam } from '../../client.js';
import type { ModelRepository, ModelTestResultRepository } from '../interfaces.js';
import { parseJson } from './helpers.js';

interface ModelRow {
  id: string;
  provider_id: string;
  model_key: string;
  display_name: string;
  source: ModelRecord['source'];
  context_window: number | null;
  max_output_tokens: number | null;
  capabilities_json: string;
  pricing_input_per_1m: number | null;
  pricing_output_per_1m: number | null;
  tags_json: string;
  enabled: number;
  is_favorite: number;
  last_used_at: string | null;
  discovered_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ModelTestRow {
  id: string;
  model_id: string | null;
  provider_id: string | null;
  model_key: string;
  test_kind: ModelTestResult['testKind'];
  success: number;
  status_code: number | null;
  ttft_ms: number | null;
  total_latency_ms: number | null;
  tokens_per_sec: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  output_preview: string | null;
  error_json: string | null;
  created_at: string;
}

function mapModelRow(row: ModelRow): ModelRecord {
  return {
    id: row.id,
    providerId: row.provider_id,
    modelKey: row.model_key,
    displayName: row.display_name,
    source: row.source,
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    capabilities: parseJson<ModelCapabilities>(row.capabilities_json, {}),
    pricingInputPer1M: row.pricing_input_per_1m,
    pricingOutputPer1M: row.pricing_output_per_1m,
    tags: parseJson<string[]>(row.tags_json, []),
    enabled: row.enabled === 1,
    isFavorite: row.is_favorite === 1,
    lastUsedAt: row.last_used_at,
    discoveredAt: row.discovered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTestRow(row: ModelTestRow): ModelTestResult {
  return {
    id: row.id,
    modelId: row.model_id,
    providerId: row.provider_id,
    modelKey: row.model_key,
    testKind: row.test_kind,
    success: row.success === 1,
    statusCode: row.status_code,
    ttftMs: row.ttft_ms,
    totalLatencyMs: row.total_latency_ms,
    tokensPerSec: row.tokens_per_sec,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    outputPreview: row.output_preview,
    error: row.error_json ? parseJson<NormalizedError | null>(row.error_json, null) : null,
    createdAt: row.created_at,
  };
}

export class SqliteModelRepository implements ModelRepository {
  constructor(private readonly db: DatabaseConnection) {}

  list(filter?: { providerId?: string; enabledOnly?: boolean; favoritesOnly?: boolean }): ModelRecord[] {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (filter?.providerId) {
      clauses.push('provider_id = ?');
      params.push(filter.providerId);
    }
    if (filter?.enabledOnly) {
      clauses.push('enabled = 1');
    }
    if (filter?.favoritesOnly) {
      clauses.push('is_favorite = 1');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare<ModelRow>(`SELECT * FROM models ${where} ORDER BY is_favorite DESC, display_name ASC`)
      .all(...params);
    return rows.map(mapModelRow);
  }

  findById(id: string): ModelRecord | null {
    const row = this.db.prepare<ModelRow>('SELECT * FROM models WHERE id = ?').get(id);
    return row ? mapModelRow(row) : null;
  }

  findByProviderAndKey(providerId: string, modelKey: string): ModelRecord | null {
    const row = this.db
      .prepare<ModelRow>('SELECT * FROM models WHERE provider_id = ? AND model_key = ?')
      .get(providerId, modelKey);
    return row ? mapModelRow(row) : null;
  }

  createManual(input: CreateModelInput): ModelRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO models (
          id, provider_id, model_key, display_name, source, context_window, max_output_tokens,
          capabilities_json, pricing_input_per_1m, pricing_output_per_1m, tags_json, enabled,
          discovered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.providerId,
        input.modelKey,
        input.displayName ?? input.modelKey,
        input.contextWindow ?? null,
        input.maxOutputTokens ?? null,
        JSON.stringify(input.capabilities ?? {}),
        input.pricingInputPer1M ?? null,
        input.pricingOutputPer1M ?? null,
        JSON.stringify(input.tags ?? []),
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    return this.findById(id)!;
  }

  upsertDiscovered(
    providerId: string,
    models: Array<Omit<CreateModelInput, 'providerId'>>,
  ): ModelRecord[] {
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      const stmt = this.db.prepare(`
        INSERT INTO models (
          id, provider_id, model_key, display_name, source, context_window, max_output_tokens,
          capabilities_json, pricing_input_per_1m, pricing_output_per_1m, tags_json, enabled,
          discovered_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'discovered', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider_id, model_key) DO UPDATE SET
          display_name = excluded.display_name,
          context_window = COALESCE(excluded.context_window, models.context_window),
          max_output_tokens = COALESCE(excluded.max_output_tokens, models.max_output_tokens),
          capabilities_json = excluded.capabilities_json,
          pricing_input_per_1m = COALESCE(excluded.pricing_input_per_1m, models.pricing_input_per_1m),
          pricing_output_per_1m = COALESCE(excluded.pricing_output_per_1m, models.pricing_output_per_1m),
          discovered_at = excluded.discovered_at,
          updated_at = excluded.updated_at
      `);

      for (const m of models) {
        stmt.run(
          crypto.randomUUID(),
          providerId,
          m.modelKey,
          m.displayName ?? m.modelKey,
          m.contextWindow ?? null,
          m.maxOutputTokens ?? null,
          JSON.stringify(m.capabilities ?? {}),
          m.pricingInputPer1M ?? null,
          m.pricingOutputPer1M ?? null,
          JSON.stringify(m.tags ?? []),
          m.enabled === false ? 0 : 1,
          now,
          now,
          now,
        );
      }

      return this.list({ providerId });
    });
  }

  setEnabled(id: string, enabled: boolean): ModelRecord | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE models SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, now, id);
    if (res.changes === 0) return null;
    return this.findById(id);
  }

  setFavorite(id: string, isFavorite: boolean): ModelRecord | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE models SET is_favorite = ?, updated_at = ? WHERE id = ?')
      .run(isFavorite ? 1 : 0, now, id);
    if (res.changes === 0) return null;
    return this.findById(id);
  }

  touchLastUsed(id: string, timestamp: string = new Date().toISOString()): void {
    this.db
      .prepare('UPDATE models SET last_used_at = ?, updated_at = ? WHERE id = ?')
      .run(timestamp, timestamp, id);
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM models WHERE id = ?').run(id);
    return res.changes > 0;
  }
}

export class SqliteModelTestResultRepository implements ModelTestResultRepository {
  constructor(private readonly db: DatabaseConnection) {}

  listByModel(modelId: string, limit = 50): ModelTestResult[] {
    const rows = this.db
      .prepare<ModelTestRow>(
        'SELECT * FROM model_test_results WHERE model_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(modelId, limit);
    return rows.map(mapTestRow);
  }

  listRecent(limit = 50): ModelTestResult[] {
    const rows = this.db
      .prepare<ModelTestRow>(
        'SELECT * FROM model_test_results ORDER BY created_at DESC LIMIT ?',
      )
      .all(limit);
    return rows.map(mapTestRow);
  }

  create(result: Omit<ModelTestResult, 'id' | 'createdAt'>): ModelTestResult {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO model_test_results (
          id, model_id, provider_id, model_key, test_kind, success, status_code,
          ttft_ms, total_latency_ms, tokens_per_sec, input_tokens, output_tokens,
          output_preview, error_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        result.modelId ?? null,
        result.providerId ?? null,
        result.modelKey,
        result.testKind,
        result.success ? 1 : 0,
        result.statusCode ?? null,
        result.ttftMs ?? null,
        result.totalLatencyMs ?? null,
        result.tokensPerSec ?? null,
        result.inputTokens ?? null,
        result.outputTokens ?? null,
        result.outputPreview ?? null,
        result.error ? JSON.stringify(result.error) : null,
        now,
      );

    const row = this.db
      .prepare<ModelTestRow>('SELECT * FROM model_test_results WHERE id = ?')
      .get(id)!;
    return mapTestRow(row);
  }
}
