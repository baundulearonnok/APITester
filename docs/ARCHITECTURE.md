# APITester Architecture

## Monorepo Layout

```text
c:\Dev\APITESTER
├── packages/
│   └── shared/                 # @apitester/shared — TypeScript contracts & Zod schemas
│       └── src/
│           ├── chat.ts         # Normalized chat requests, responses, SSE stream events
│           ├── configurations.ts # Config profiles, conversations, messages, prompt templates
│           ├── errors.ts       # ErrorCategory & NormalizedError contracts
│           ├── logs.ts         # RequestLogRecord, AppSettings, HealthResponse
│           ├── models.ts       # ModelRecord, ModelDiscoveryResult, ModelTestResult
│           ├── protocols.ts    # ProtocolFamily, AuthScheme, ProviderCapabilities
│           ├── providers.ts    # Provider, CredentialSummary, ProviderDiagnosticResult
│           └── workbench.ts    # QuickConnect, ProtocolDetection, Compare, DiagnosticsSummary, Search
├── apps/
│   ├── server/                 # @apitester/server — Fastify v5 + node:sqlite backend
│   │   └── src/
│   │       ├── adapters/       # Provider protocol adapters, HTTP/SSE transport, auto-detector
│   │       ├── config/         # Typed environment loader (env.ts)
│   │       ├── db/             # DatabaseConnection, migrations (001, 002, 003), repository interfaces & SQLite repos
│   │       ├── routes/         # Fastify CRUD, SSE execution, diagnostics, search & settings plugins
│   │       ├── security/       # LocalKeyVault (DPAPI/AES-256-GCM), SSRF guard, secret masking
│   │       ├── services/       # Concurrency runner, health status, context adapter, diagnostics aggregator
│   │       ├── app.ts          # Fastify app builder & lifecycle hooks
│   │       └── index.ts        # Local 127.0.0.1 server entrypoint
│   └── web/                    # @apitester/web — Vite + React 19 + Tailwind CSS v4 frontend
│       └── src/
│           ├── components/     # UI primitives (ui/), layout (TopBar, AppShell, GlobalSearchModal), quick-connect, chat, config, diagnostics
│           ├── lib/            # REST/SSE clients (api.ts, api-connections.ts, api-studio.ts), gsap.ts, utils
│           ├── pages/          # 3 primary pages: ApiTesterPage, ModelsPage, ConfigPage (+ RTL test suites)
│           ├── stores/         # Zustand stores (ui-store.ts defaulting to 'light', workbench-store.ts with 3 tabs)
│           └── styles/         # Warm light (#FAF8F5/#FFFFFF/#D45D27) & optional dark CSS tokens (globals.css)
├── docs/                       # Architecture, protocol, testing, and troubleshooting docs
├── .env.example                # Non-secret environment template
├── start-apitester.bat        # Windows batch launcher
└── start-apitester.ps1        # PowerShell startup script
```

`@apitester/shared` compiles as a composite TypeScript project (`dist/`). Both `@apitester/server` and `@apitester/web` reference it via TypeScript project references (`packages/shared`), while Vite and Vitest alias `@apitester/shared` directly to `packages/shared/src/index.ts` for live development and test speed.

## Modular Provider Adapter Architecture

Located in `apps/server/src/adapters/`:

- **`types.ts`**: Defines `ProviderAdapter`, `AdapterProviderConfig`, and `AdapterExecutionContext`, separating authentication (`bearer`, `x_api_key`, `api_key_header`, `query_param`, `custom_header`, `none`), URL normalization, model discovery, single-turn/multi-turn chat, SSE streaming (`AsyncIterable<NormalizedStreamEvent>`), and health checks.
- **Adapters**:
  - `openai-chat.ts` (`OpenAiChatAdapter`) — `/models` + `/chat/completions`
  - `openai-responses.ts` (`OpenAiResponsesAdapter`) — `/models` + `/responses`
  - `anthropic-messages.ts` (`AnthropicMessagesAdapter`) — `/models` + `/messages`
- **`registry.ts`**: Exposes `getAdapterForProtocol`, `discoverModels`, `executeChat`, `streamChat`, and `runModelTest`.
- **`http-client.ts`**: Centralizes SSRF-validated outbound calls (`validateTargetUrl` / `assertSafeOutboundUrl`), optional `tlsVerify: false` via a dedicated HTTPS agent, request timeouts, 10 MB response size caps (`DEFAULT_MAX_RESPONSE_BYTES`), exponential backoff strictly restricted to idempotent `GET`/`HEAD` requests, timing capture (connection latency, TTFT, total latency, tokens/sec), and automatic redacted logging into `request_logs`.
- **`error-classifier.ts`**: Maps network, TLS, SSRF, timeout, abort, JSON parse, and provider HTTP errors into `NormalizedError` categories with secret scrubbing.
- **`protocol-detector.ts`**: Performs base URL normalization, URL/host heuristic inspection, auth & `/models` checks, and non-destructive capability probes.

## Database Schema & PostgreSQL Migration Path

Persistence uses Node.js built-in `node:sqlite` (`DatabaseSync`) wrapped behind `DatabaseConnection` (`apps/server/src/db/client.ts`) with `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and `WAL` mode for file-backed databases.

### Normalized Tables (`001_initial_schema` + `002_workbench_extensions` + `003_warm_light_default`)

| Table | Purpose | Deletion Semantics |
| --- | --- | --- |
| `providers` | Provider endpoint, protocol, auth scheme, TLS/network flags | Primary parent |
| `api_credentials` | Encrypted secrets (`encrypted_secret`), `masked_value`, default flag | `ON DELETE CASCADE` on `provider_id` |
| `provider_capabilities` | Per-provider feature flags & context window metadata | `ON DELETE CASCADE` on `provider_id` |
| `models` | Discovered & manual models, capabilities, pricing, `is_favorite`, `last_used_at` | `ON DELETE CASCADE` on `provider_id` |
| `model_test_results` | Historical probe results (`ttft_ms`, `total_latency_ms`, `tokens_per_sec`, errors) | `ON DELETE SET NULL` on `provider_id` & `model_id` |
| `configurations` | Reusable parameter/header profiles | `ON DELETE SET NULL` on `provider_id` |
| `conversations` | Chat threads (`title`, `system_prompt`, `pinned`, `archived`, `message_count`) | `ON DELETE SET NULL` on `provider_id` & `configuration_id` |
| `messages` | Ordered messages (`role`, `content`, `reasoning_content`, `tool_calls_json`, `usage_json`, `timing_json`, `error_json`) | `ON DELETE CASCADE` on `conversation_id`; `ON DELETE SET NULL` on `provider_id` |
| `prompt_library` | Reusable prompt templates & variables | Independent |
| `request_logs` | Redacted HTTP/SSE telemetry for Request Inspector & Diagnostics | `ON DELETE SET NULL` on `provider_id`, `model_id`, `conversation_id` |
| `app_settings` | Singleton (`id = 'default'`) storing theme (`'light'` default, `'dark'` optional), test defaults, thresholds, and active selection | Independent |

### PostgreSQL Migration Path

All services and Fastify route handlers interact exclusively with repository interfaces in `apps/server/src/db/repositories/interfaces.ts` (`RepositoriesBundle`). Introducing PostgreSQL later only requires:
1. Implementing a `pg` / `postgres` driver adapter + SQL migrations matching the 11 tables.
2. Implementing `RepositoriesBundle` under `apps/server/src/db/repositories/postgres/`.
3. Selecting the repository bundle in `buildApp()` based on configuration.

## Security Architecture

1. **Key Vault (`apps/server/src/security/crypto.ts`)**:
   - Generates a random 32-byte master key on first boot.
   - On Windows, wraps the master key via `CurrentUser` DPAPI (`ProtectedData::Protect`) and stores the wrapped blob + random 16-byte salt in `KEYSTORE_PATH` (`./data/keystore.json`), falling back to `scryptSync` machine-fingerprint wrapping if DPAPI is unavailable.
   - Encrypts individual API credentials with `AES-256-GCM`, a fresh 12-byte random IV, and `provider.id` as Additional Authenticated Data (AAD), formatted as `v1:<iv>:<tag>:<ciphertext>`.
2. **SSRF Guard (`apps/server/src/security/ssrf.ts`)**:
   - Restricts schemes to `http:` and `https:` and rejects embedded URL credentials (`user:pass@host`).
   - Validates both literal IPs (IPv4, IPv6, and IPv4-mapped IPv6 like `::ffff:127.0.0.1`) and DNS lookup results (`dns.lookup(..., { all: true })`).
   - Blocks loopback, RFC1918 private networks, CGNAT (`100.64.0.0/10`), link-local, and multicast/reserved ranges unless `allowPrivateNetwork: true` is set on the provider.
   - Always blocks cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `100.100.100.200`, `metadata.google.internal`, `metadata.goog`, `fd00:ec2::254`), even when `allowPrivateNetwork` is `true`.
3. **Secret Masking (`apps/server/src/security/masking.ts`)**:
   - `maskSecret` preserves only brief non-sensitive edge characters (`sk-pro•••••1234`) or masks short strings completely (`••••••`).
   - `redactHeaders` and `redactValue` recursively sanitize headers, nested JSON bodies, and embedded query-string secrets before writing `request_logs` or returning diagnostic details.

## SSE Streaming Design

APITester streams three real-time workflows over Server-Sent Events (`text/event-stream`, `data: <json>\n\n`), orchestrated in `apps/server/src/routes/adapter-helpers.ts` (`beginSseStream`) with request-level `AbortController` cleanup on client disconnect:

- **Quick Connect (`/api/quick-connect/stream`)**: Emits `QuickConnectSseEvent` (`step`, `detection`, `models_discovered`, `model_test_progress`, `partial_error`, `complete`, `error`).
- **Chat Playground (`/api/chat/stream`)**: Emits `NormalizedStreamEvent` (`start`, `delta`, `reasoning_delta`, `tool_call_delta`, `usage`, `done`, `error`).
- **Multi-Model Compare (`/api/compare/stream`)**: Returns `X-Compare-Run-Id` and streams `CompareSseEvent` (`target_start`, `target_delta`, `target_reasoning_delta`, `target_usage`, `target_done`, `target_error`, `target_aborted`, `compare_done`) keyed by `targetIndex` and `targetId`, allowing independent per-column cancellation via `POST /api/compare/cancel`.
