import crypto from 'node:crypto';
import type { RequestLogRecord } from '@modelpilot/shared';
import type { DatabaseConnection, SqlParam } from '../../client.js';
import type {
  CreateRequestLogParams,
  RequestLogQuery,
  RequestLogRepository,
} from '../interfaces.js';
import { parseJson } from './helpers.js';

interface RequestLogRow {
  id: string;
  provider_id: string | null;
  model_id: string | null;
  model_key: string | null;
  conversation_id: string | null;
  request_type: RequestLogRecord['requestType'];
  method: string;
  target_url: string;
  request_headers_redacted_json: string;
  request_body_redacted: string | null;
  response_status: number | null;
  response_headers_redacted_json: string;
  response_body_redacted: string | null;
  ttft_ms: number | null;
  total_latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  success: number;
  error_category: RequestLogRecord['errorCategory'];
  error_message: string | null;
  created_at: string;
}

function mapLogRow(row: RequestLogRow): RequestLogRecord {
  return {
    id: row.id,
    providerId: row.provider_id,
    modelId: row.model_id,
    modelKey: row.model_key,
    conversationId: row.conversation_id,
    requestType: row.request_type,
    method: row.method,
    targetUrl: row.target_url,
    requestHeadersRedacted: parseJson<Record<string, string>>(
      row.request_headers_redacted_json,
      {},
    ),
    requestBodyRedacted: row.request_body_redacted,
    responseStatus: row.response_status,
    responseHeadersRedacted: parseJson<Record<string, string>>(
      row.response_headers_redacted_json,
      {},
    ),
    responseBodyRedacted: row.response_body_redacted,
    ttftMs: row.ttft_ms,
    totalLatencyMs: row.total_latency_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    success: row.success === 1,
    errorCategory: row.error_category,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

export class SqliteRequestLogRepository implements RequestLogRepository {
  constructor(private readonly db: DatabaseConnection) {}

  list(query?: RequestLogQuery): RequestLogRecord[] {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (query?.providerId) {
      clauses.push('provider_id = ?');
      params.push(query.providerId);
    }
    if (query?.conversationId) {
      clauses.push('conversation_id = ?');
      params.push(query.conversationId);
    }
    if (query?.requestType) {
      clauses.push('request_type = ?');
      params.push(query.requestType);
    }
    if (query?.success !== undefined) {
      clauses.push('success = ?');
      params.push(query.success ? 1 : 0);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = query?.limit ?? 100;
    const offset = query?.offset ?? 0;

    const rows = this.db
      .prepare<RequestLogRow>(
        `SELECT * FROM request_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);
    return rows.map(mapLogRow);
  }

  findById(id: string): RequestLogRecord | null {
    const row = this.db
      .prepare<RequestLogRow>('SELECT * FROM request_logs WHERE id = ?')
      .get(id);
    return row ? mapLogRow(row) : null;
  }

  create(params: CreateRequestLogParams): RequestLogRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO request_logs (
          id, provider_id, model_id, model_key, conversation_id, request_type,
          method, target_url, request_headers_redacted_json, request_body_redacted,
          response_status, response_headers_redacted_json, response_body_redacted,
          ttft_ms, total_latency_ms, input_tokens, output_tokens, success,
          error_category, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.providerId ?? null,
        params.modelId ?? null,
        params.modelKey ?? null,
        params.conversationId ?? null,
        params.requestType,
        params.method,
        params.targetUrl,
        JSON.stringify(params.requestHeadersRedacted ?? {}),
        params.requestBodyRedacted ?? null,
        params.responseStatus ?? null,
        JSON.stringify(params.responseHeadersRedacted ?? {}),
        params.responseBodyRedacted ?? null,
        params.ttftMs ?? null,
        params.totalLatencyMs ?? null,
        params.inputTokens ?? null,
        params.outputTokens ?? null,
        params.success ? 1 : 0,
        params.errorCategory ?? null,
        params.errorMessage ?? null,
        now,
      );
    return this.findById(id)!;
  }

  clearOlderThan(isoTimestamp: string): number {
    const res = this.db
      .prepare('DELETE FROM request_logs WHERE created_at < ?')
      .run(isoTimestamp);
    return res.changes;
  }
}
