import crypto from 'node:crypto';
import type {
  Conversation,
  CreateConversationInput,
  MessageRecord,
  NormalizedError,
  TimingMetrics,
  ToolCall,
  UsageMetrics,
} from '@apitester/shared';
import type { DatabaseConnection, SqlParam } from '../../client.js';
import type {
  AppendMessageParams,
  ConversationRepository,
  MessageRepository,
} from '../interfaces.js';
import { parseJson } from './helpers.js';

interface ConversationRow {
  id: string;
  title: string;
  provider_id: string | null;
  model_key: string | null;
  configuration_id: string | null;
  system_prompt: string | null;
  pinned: number;
  archived: number;
  message_count: number;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: MessageRecord['role'];
  content: string;
  reasoning_content: string | null;
  tool_calls_json: string;
  provider_id: string | null;
  model_key: string | null;
  status: MessageRecord['status'];
  usage_json: string | null;
  timing_json: string | null;
  error_json: string | null;
  created_at: string;
}

function mapConversationRow(row: ConversationRow): Conversation {
  return {
    id: row.id,
    title: row.title,
    providerId: row.provider_id,
    modelKey: row.model_key,
    configurationId: row.configuration_id,
    systemPrompt: row.system_prompt,
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    messageCount: row.message_count,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    reasoningContent: row.reasoning_content,
    toolCalls: parseJson<ToolCall[]>(row.tool_calls_json, []),
    providerId: row.provider_id,
    modelKey: row.model_key,
    status: row.status,
    usage: row.usage_json ? parseJson<UsageMetrics | null>(row.usage_json, null) : null,
    timing: row.timing_json ? parseJson<TimingMetrics | null>(row.timing_json, null) : null,
    error: row.error_json ? parseJson<NormalizedError | null>(row.error_json, null) : null,
    createdAt: row.created_at,
  };
}

export class SqliteConversationRepository implements ConversationRepository {
  constructor(private readonly db: DatabaseConnection) {}

  list(options?: { includeArchived?: boolean; limit?: number }): Conversation[] {
    const includeArchived = options?.includeArchived ?? false;
    const limit = options?.limit ?? 100;
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (!includeArchived) {
      clauses.push('archived = 0');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare<ConversationRow>(
        `SELECT * FROM conversations ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ?`,
      )
      .all(...params, limit);
    return rows.map(mapConversationRow);
  }

  findById(id: string): Conversation | null {
    const row = this.db
      .prepare<ConversationRow>('SELECT * FROM conversations WHERE id = ?')
      .get(id);
    return row ? mapConversationRow(row) : null;
  }

  create(input: CreateConversationInput): Conversation {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO conversations (
          id, title, provider_id, model_key, configuration_id, system_prompt,
          pinned, archived, message_count, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, ?, ?)`,
      )
      .run(
        id,
        input.title ?? 'New Session',
        input.providerId ?? null,
        input.modelKey ?? null,
        input.configurationId ?? null,
        input.systemPrompt ?? null,
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        Conversation,
        'title' | 'providerId' | 'modelKey' | 'configurationId' | 'systemPrompt' | 'pinned' | 'archived'
      >
    >,
  ): Conversation | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE conversations SET
          title = ?,
          provider_id = ?,
          model_key = ?,
          configuration_id = ?,
          system_prompt = ?,
          pinned = ?,
          archived = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.providerId !== undefined ? patch.providerId : (existing.providerId ?? null),
        patch.modelKey !== undefined ? patch.modelKey : (existing.modelKey ?? null),
        patch.configurationId !== undefined
          ? patch.configurationId
          : (existing.configurationId ?? null),
        patch.systemPrompt !== undefined ? patch.systemPrompt : (existing.systemPrompt ?? null),
        (patch.pinned ?? existing.pinned) ? 1 : 0,
        (patch.archived ?? existing.archived) ? 1 : 0,
        now,
        id,
      );
    return this.findById(id);
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    return res.changes > 0;
  }
}

export class SqliteMessageRepository implements MessageRepository {
  constructor(private readonly db: DatabaseConnection) {}

  listByConversation(conversationId: string): MessageRecord[] {
    const rows = this.db
      .prepare<MessageRow>(
        'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC',
      )
      .all(conversationId);
    return rows.map(mapMessageRow);
  }

  findById(id: string): MessageRecord | null {
    const row = this.db.prepare<MessageRow>('SELECT * FROM messages WHERE id = ?').get(id);
    return row ? mapMessageRow(row) : null;
  }

  append(params: AppendMessageParams): MessageRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (
            id, conversation_id, role, content, reasoning_content, tool_calls_json,
            provider_id, model_key, status, usage_json, timing_json, error_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          params.conversationId,
          params.role,
          params.content,
          params.reasoningContent ?? null,
          JSON.stringify(params.toolCalls ?? []),
          params.providerId ?? null,
          params.modelKey ?? null,
          params.status ?? 'completed',
          params.usage ? JSON.stringify(params.usage) : null,
          params.timing ? JSON.stringify(params.timing) : null,
          params.error ? JSON.stringify(params.error) : null,
          now,
        );

      this.db
        .prepare(
          `UPDATE conversations
           SET message_count = message_count + 1,
               last_message_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(now, now, params.conversationId);

      return this.findById(id)!;
    });
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        MessageRecord,
        | 'content'
        | 'reasoningContent'
        | 'toolCalls'
        | 'status'
        | 'usage'
        | 'timing'
        | 'error'
        | 'providerId'
        | 'modelKey'
      >
    >,
  ): MessageRecord | null {
    const existing = this.findById(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE messages SET
          content = ?,
          reasoning_content = ?,
          tool_calls_json = ?,
          status = ?,
          usage_json = ?,
          timing_json = ?,
          error_json = ?,
          provider_id = ?,
          model_key = ?
        WHERE id = ?`,
      )
      .run(
        patch.content ?? existing.content,
        patch.reasoningContent !== undefined
          ? patch.reasoningContent
          : (existing.reasoningContent ?? null),
        JSON.stringify(patch.toolCalls ?? existing.toolCalls),
        patch.status ?? existing.status,
        patch.usage !== undefined
          ? patch.usage
            ? JSON.stringify(patch.usage)
            : null
          : existing.usage
            ? JSON.stringify(existing.usage)
            : null,
        patch.timing !== undefined
          ? patch.timing
            ? JSON.stringify(patch.timing)
            : null
          : existing.timing
            ? JSON.stringify(existing.timing)
            : null,
        patch.error !== undefined
          ? patch.error
            ? JSON.stringify(patch.error)
            : null
          : existing.error
            ? JSON.stringify(existing.error)
            : null,
        patch.providerId !== undefined ? patch.providerId : (existing.providerId ?? null),
        patch.modelKey !== undefined ? patch.modelKey : (existing.modelKey ?? null),
        id,
      );
    return this.findById(id);
  }

  delete(id: string): boolean {
    return this.db.transaction(() => {
      const existing = this.findById(id);
      if (!existing) return false;
      const res = this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
      if (res.changes > 0) {
        this.db
          .prepare(
            `UPDATE conversations
             SET message_count = MAX(0, message_count - 1),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(new Date().toISOString(), existing.conversationId);
        return true;
      }
      return false;
    });
  }
}
