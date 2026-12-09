import crypto from 'node:crypto';
import type {
  ChatParameters,
  ConfigurationProfile,
  CreateConfigurationInput,
  CreatePromptTemplateInput,
  PromptTemplate,
  UpdateConfigurationInput,
  UpdatePromptTemplateInput,
} from '@modelpilot/shared';
import type { DatabaseConnection, SqlParam } from '../../client.js';
import type { ConfigurationRepository, PromptLibraryRepository } from '../interfaces.js';
import { parseJson } from './helpers.js';

interface ConfigRow {
  id: string;
  name: string;
  description: string | null;
  provider_id: string | null;
  model_key: string | null;
  system_prompt: string | null;
  parameters_json: string;
  custom_headers_json: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

interface PromptRow {
  id: string;
  title: string;
  category: string;
  description: string | null;
  system_prompt: string | null;
  user_prompt: string;
  variables_json: string;
  tags_json: string;
  is_favorite: number;
  created_at: string;
  updated_at: string;
}

function mapConfigRow(row: ConfigRow): ConfigurationProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    providerId: row.provider_id,
    modelKey: row.model_key,
    systemPrompt: row.system_prompt,
    parameters: parseJson<ChatParameters>(row.parameters_json, { stream: true }),
    customHeaders: parseJson<Record<string, string>>(row.custom_headers_json, {}),
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPromptRow(row: PromptRow): PromptTemplate {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    description: row.description,
    systemPrompt: row.system_prompt,
    userPrompt: row.user_prompt,
    variables: parseJson<string[]>(row.variables_json, []),
    tags: parseJson<string[]>(row.tags_json, []),
    isFavorite: row.is_favorite === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteConfigurationRepository implements ConfigurationRepository {
  constructor(private readonly db: DatabaseConnection) {}

  list(): ConfigurationProfile[] {
    const rows = this.db
      .prepare<ConfigRow>('SELECT * FROM configurations ORDER BY is_default DESC, updated_at DESC')
      .all();
    return rows.map(mapConfigRow);
  }

  findById(id: string): ConfigurationProfile | null {
    const row = this.db
      .prepare<ConfigRow>('SELECT * FROM configurations WHERE id = ?')
      .get(id);
    return row ? mapConfigRow(row) : null;
  }

  create(input: CreateConfigurationInput): ConfigurationProfile {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      if (input.isDefault) {
        this.db.prepare('UPDATE configurations SET is_default = 0').run();
      }
      this.db
        .prepare(
          `INSERT INTO configurations (
            id, name, description, provider_id, model_key, system_prompt,
            parameters_json, custom_headers_json, is_default, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.description ?? null,
          input.providerId ?? null,
          input.modelKey ?? null,
          input.systemPrompt ?? null,
          JSON.stringify(input.parameters ?? { stream: true }),
          JSON.stringify(input.customHeaders ?? {}),
          input.isDefault ? 1 : 0,
          now,
          now,
        );
      return this.findById(id)!;
    });
  }

  update(id: string, input: UpdateConfigurationInput): ConfigurationProfile | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      if (input.isDefault) {
        this.db.prepare('UPDATE configurations SET is_default = 0 WHERE id != ?').run(id);
      }
      this.db
        .prepare(
          `UPDATE configurations SET
            name = ?,
            description = ?,
            provider_id = ?,
            model_key = ?,
            system_prompt = ?,
            parameters_json = ?,
            custom_headers_json = ?,
            is_default = ?,
            updated_at = ?
          WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          input.description !== undefined ? input.description : (existing.description ?? null),
          input.providerId !== undefined ? input.providerId : (existing.providerId ?? null),
          input.modelKey !== undefined ? input.modelKey : (existing.modelKey ?? null),
          input.systemPrompt !== undefined ? input.systemPrompt : (existing.systemPrompt ?? null),
          JSON.stringify(input.parameters ?? existing.parameters),
          JSON.stringify(input.customHeaders ?? existing.customHeaders),
          (input.isDefault ?? existing.isDefault) ? 1 : 0,
          now,
          id,
        );
      return this.findById(id);
    });
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM configurations WHERE id = ?').run(id);
    return res.changes > 0;
  }
}

export class SqlitePromptLibraryRepository implements PromptLibraryRepository {
  constructor(private readonly db: DatabaseConnection) {}

  list(filter?: { category?: string; favoritesOnly?: boolean }): PromptTemplate[] {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (filter?.category) {
      clauses.push('category = ?');
      params.push(filter.category);
    }
    if (filter?.favoritesOnly) {
      clauses.push('is_favorite = 1');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare<PromptRow>(
        `SELECT * FROM prompt_library ${where} ORDER BY is_favorite DESC, updated_at DESC`,
      )
      .all(...params);
    return rows.map(mapPromptRow);
  }

  findById(id: string): PromptTemplate | null {
    const row = this.db
      .prepare<PromptRow>('SELECT * FROM prompt_library WHERE id = ?')
      .get(id);
    return row ? mapPromptRow(row) : null;
  }

  create(input: CreatePromptTemplateInput): PromptTemplate {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO prompt_library (
          id, title, category, description, system_prompt, user_prompt,
          variables_json, tags_json, is_favorite, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.category ?? 'general',
        input.description ?? null,
        input.systemPrompt ?? null,
        input.userPrompt,
        JSON.stringify(input.variables ?? []),
        JSON.stringify(input.tags ?? []),
        input.isFavorite ? 1 : 0,
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(id: string, input: UpdatePromptTemplateInput): PromptTemplate | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE prompt_library SET
          title = ?,
          category = ?,
          description = ?,
          system_prompt = ?,
          user_prompt = ?,
          variables_json = ?,
          tags_json = ?,
          is_favorite = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        input.title ?? existing.title,
        input.category ?? existing.category,
        input.description !== undefined ? input.description : (existing.description ?? null),
        input.systemPrompt !== undefined ? input.systemPrompt : (existing.systemPrompt ?? null),
        input.userPrompt ?? existing.userPrompt,
        JSON.stringify(input.variables ?? existing.variables),
        JSON.stringify(input.tags ?? existing.tags),
        (input.isFavorite ?? existing.isFavorite) ? 1 : 0,
        now,
        id,
      );
    return this.findById(id);
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM prompt_library WHERE id = ?').run(id);
    return res.changes > 0;
  }
}
