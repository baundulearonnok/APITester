import crypto from 'node:crypto';
import type {
  CreateProviderInput,
  Provider,
  ProviderCapabilities,
  UpdateProviderInput,
} from '@modelpilot/shared';
import { ProviderCapabilitiesSchema } from '@modelpilot/shared';
import type { DatabaseConnection } from '../../client.js';
import type { ProviderRepository } from '../interfaces.js';
import { parseJson, slugify } from './helpers.js';

interface ProviderRow {
  id: string;
  name: string;
  slug: string;
  preset_id: Provider['presetId'];
  protocol: Provider['protocol'];
  base_url: string;
  auth_scheme: Provider['authScheme'];
  auth_header_name: string | null;
  custom_headers_json: string;
  allow_private_network: number;
  tls_verify: number;
  api_version: string | null;
  organization_id: string | null;
  timeout_ms: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface CapabilityRow {
  provider_id: string;
  supports_chat: number;
  supports_streaming: number;
  supports_models_endpoint: number;
  supports_system_prompt: number;
  supports_temperature: number;
  supports_top_p: number;
  supports_max_tokens: number;
  supports_stop_sequences: number;
  supports_tools: number;
  supports_json_mode: number;
  supports_vision: number;
  supports_reasoning: number;
  max_context_window: number | null;
  custom_fields_json: string;
}

function mapCapabilitiesRow(row: CapabilityRow): ProviderCapabilities {
  return {
    supportsChat: row.supports_chat === 1,
    supportsStreaming: row.supports_streaming === 1,
    supportsModelsEndpoint: row.supports_models_endpoint === 1,
    supportsSystemPrompt: row.supports_system_prompt === 1,
    supportsTemperature: row.supports_temperature === 1,
    supportsTopP: row.supports_top_p === 1,
    supportsMaxTokens: row.supports_max_tokens === 1,
    supportsStopSequences: row.supports_stop_sequences === 1,
    supportsTools: row.supports_tools === 1,
    supportsJsonMode: row.supports_json_mode === 1,
    supportsVision: row.supports_vision === 1,
    supportsReasoning: row.supports_reasoning === 1,
    maxContextWindow: row.max_context_window,
    customFields: parseJson<Record<string, unknown>>(row.custom_fields_json, {}),
  };
}

function mapProviderRow(row: ProviderRow, capabilities?: ProviderCapabilities): Provider {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    presetId: row.preset_id,
    protocol: row.protocol,
    baseUrl: row.base_url,
    authScheme: row.auth_scheme,
    authHeaderName: row.auth_header_name,
    customHeaders: parseJson<Record<string, string>>(row.custom_headers_json, {}),
    allowPrivateNetwork: row.allow_private_network === 1,
    tlsVerify: row.tls_verify === 1,
    apiVersion: row.api_version,
    organizationId: row.organization_id,
    timeoutMs: row.timeout_ms,
    enabled: row.enabled === 1,
    capabilities,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteProviderRepository implements ProviderRepository {
  constructor(private readonly db: DatabaseConnection) {}

  private getCapabilities(providerId: string): ProviderCapabilities | undefined {
    const row = this.db
      .prepare<CapabilityRow>('SELECT * FROM provider_capabilities WHERE provider_id = ?')
      .get(providerId);
    return row ? mapCapabilitiesRow(row) : undefined;
  }

  private resolveUniqueSlug(baseSlug: string): string {
    let candidate = baseSlug;
    let suffix = 1;
    while (this.findBySlug(candidate)) {
      suffix += 1;
      candidate = `${baseSlug}-${suffix}`;
    }
    return candidate;
  }

  list(): Provider[] {
    const rows = this.db
      .prepare<ProviderRow>('SELECT * FROM providers ORDER BY created_at ASC')
      .all();
    const capsRows = this.db
      .prepare<CapabilityRow>('SELECT * FROM provider_capabilities')
      .all();
    const capsMap = new Map<string, ProviderCapabilities>();
    for (const c of capsRows) {
      capsMap.set(c.provider_id, mapCapabilitiesRow(c));
    }
    return rows.map((row) => mapProviderRow(row, capsMap.get(row.id)));
  }

  findById(id: string): Provider | null {
    const row = this.db
      .prepare<ProviderRow>('SELECT * FROM providers WHERE id = ?')
      .get(id);
    if (!row) return null;
    return mapProviderRow(row, this.getCapabilities(row.id));
  }

  findBySlug(slug: string): Provider | null {
    const row = this.db
      .prepare<ProviderRow>('SELECT * FROM providers WHERE slug = ?')
      .get(slug);
    if (!row) return null;
    return mapProviderRow(row, this.getCapabilities(row.id));
  }

  create(input: CreateProviderInput): Provider {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const desiredSlug = slugify(input.slug ?? input.name);
    const slug = this.resolveUniqueSlug(desiredSlug);

    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO providers (
            id, name, slug, preset_id, protocol, base_url, auth_scheme, auth_header_name,
            custom_headers_json, allow_private_network, tls_verify, api_version, organization_id,
            timeout_ms, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          slug,
          input.presetId ?? null,
          input.protocol,
          input.baseUrl,
          input.authScheme ?? 'bearer',
          input.authHeaderName ?? null,
          JSON.stringify(input.customHeaders ?? {}),
          input.allowPrivateNetwork ? 1 : 0,
          input.tlsVerify === false ? 0 : 1,
          input.apiVersion ?? null,
          input.organizationId ?? null,
          input.timeoutMs ?? 60_000,
          input.enabled === false ? 0 : 1,
          now,
          now,
        );

      const caps = this.upsertCapabilities(id, input.capabilities ?? {});
      const row = this.db.prepare<ProviderRow>('SELECT * FROM providers WHERE id = ?').get(id)!;
      return mapProviderRow(row, caps);
    });
  }

  update(id: string, input: UpdateProviderInput): Provider | null {
    const existing = this.findById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextSlug = input.slug ? slugify(input.slug) : existing.slug;

    return this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE providers SET
            name = ?,
            slug = ?,
            preset_id = ?,
            protocol = ?,
            base_url = ?,
            auth_scheme = ?,
            auth_header_name = ?,
            custom_headers_json = ?,
            allow_private_network = ?,
            tls_verify = ?,
            api_version = ?,
            organization_id = ?,
            timeout_ms = ?,
            enabled = ?,
            updated_at = ?
          WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          nextSlug,
          input.presetId !== undefined ? input.presetId : (existing.presetId ?? null),
          input.protocol ?? existing.protocol,
          input.baseUrl ?? existing.baseUrl,
          input.authScheme ?? existing.authScheme,
          input.authHeaderName !== undefined
            ? input.authHeaderName
            : (existing.authHeaderName ?? null),
          JSON.stringify(input.customHeaders ?? existing.customHeaders),
          (input.allowPrivateNetwork ?? existing.allowPrivateNetwork) ? 1 : 0,
          (input.tlsVerify ?? existing.tlsVerify) ? 1 : 0,
          input.apiVersion !== undefined ? input.apiVersion : (existing.apiVersion ?? null),
          input.organizationId !== undefined
            ? input.organizationId
            : (existing.organizationId ?? null),
          input.timeoutMs ?? existing.timeoutMs,
          (input.enabled ?? existing.enabled) ? 1 : 0,
          now,
          id,
        );

      if (input.capabilities) {
        this.upsertCapabilities(id, input.capabilities);
      }

      return this.findById(id);
    });
  }

  upsertCapabilities(
    providerId: string,
    capabilities: Partial<ProviderCapabilities>,
  ): ProviderCapabilities {
    const current = this.getCapabilities(providerId);
    const merged = ProviderCapabilitiesSchema.parse({
      ...(current ?? {}),
      ...capabilities,
    });
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO provider_capabilities (
          provider_id, supports_chat, supports_streaming, supports_models_endpoint,
          supports_system_prompt, supports_temperature, supports_top_p, supports_max_tokens,
          supports_stop_sequences, supports_tools, supports_json_mode, supports_vision,
          supports_reasoning, max_context_window, custom_fields_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider_id) DO UPDATE SET
          supports_chat = excluded.supports_chat,
          supports_streaming = excluded.supports_streaming,
          supports_models_endpoint = excluded.supports_models_endpoint,
          supports_system_prompt = excluded.supports_system_prompt,
          supports_temperature = excluded.supports_temperature,
          supports_top_p = excluded.supports_top_p,
          supports_max_tokens = excluded.supports_max_tokens,
          supports_stop_sequences = excluded.supports_stop_sequences,
          supports_tools = excluded.supports_tools,
          supports_json_mode = excluded.supports_json_mode,
          supports_vision = excluded.supports_vision,
          supports_reasoning = excluded.supports_reasoning,
          max_context_window = excluded.max_context_window,
          custom_fields_json = excluded.custom_fields_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        providerId,
        merged.supportsChat ? 1 : 0,
        merged.supportsStreaming ? 1 : 0,
        merged.supportsModelsEndpoint ? 1 : 0,
        merged.supportsSystemPrompt ? 1 : 0,
        merged.supportsTemperature ? 1 : 0,
        merged.supportsTopP ? 1 : 0,
        merged.supportsMaxTokens ? 1 : 0,
        merged.supportsStopSequences ? 1 : 0,
        merged.supportsTools ? 1 : 0,
        merged.supportsJsonMode ? 1 : 0,
        merged.supportsVision ? 1 : 0,
        merged.supportsReasoning ? 1 : 0,
        merged.maxContextWindow ?? null,
        JSON.stringify(merged.customFields ?? {}),
        now,
      );

    return merged;
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    return res.changes > 0;
  }
}
