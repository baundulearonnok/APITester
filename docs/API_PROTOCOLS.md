# API & Provider Protocols

## Supported AI Provider Protocols

APITester ships three modular protocol adapters in `apps/server/src/adapters/` plus normalized cross-protocol context adaptation in `apps/server/src/services/context-adapter.ts`.

### 1. OpenAI Chat Completions (`openai_compatible`)

- **Adapter**: `OpenAiChatAdapter` (`apps/server/src/adapters/openai-chat.ts`)
- **Endpoints**:
  - `GET /models` — Discovers available models
  - `POST /chat/completions` — Executes synchronous or SSE-streamed completions
- **Auth Headers**: Supports `bearer` (`Authorization: Bearer <key>`), `x_api_key`, `api_key_header`, `custom_header`, `query_param`, or `none` (for local Ollama/LM Studio/vLLM), plus optional `OpenAI-Organization` when `organizationId` is set.
- **Streaming & Payloads**:
  - Requests `stream: true` with `stream_options: { include_usage: true }` when supported.
  - Parses SSE frames until `data: [DONE]`.
  - Extracts `delta.content`, `delta.reasoning_content` (when exposed by reasoning models), `delta.tool_calls`, `finish_reason`, and token `usage`.
  - Merges `parameters.extraParams` into the outbound request payload.

### 2. OpenAI Responses API (`openai_responses`)

- **Adapter**: `OpenAiResponsesAdapter` (`apps/server/src/adapters/openai-responses.ts`)
- **Endpoints**:
  - `GET /models` — Discovers available models
  - `POST /responses` — Executes Responses API turns
- **Payload Mapping**:
  - Maps normalized messages to Responses `input` items and top-level `instructions`.
  - Supports `previous_response_id` and Responses-specific options via `parameters.extraParams`.
- **Streaming Events**:
  - Handles `response.output_text.delta`, `response.reasoning_summary_text.delta` / reasoning deltas, `response.completed`, `response.failed`, and token usage extraction (`input_tokens`, `output_tokens`, `total_tokens`).

### 3. Anthropic Messages API (`anthropic_messages`)

- **Adapter**: `AnthropicMessagesAdapter` (`apps/server/src/adapters/anthropic-messages.ts`)
- **Endpoints**:
  - `GET /models` — Discovers models when exposed by the endpoint
  - `POST /messages` — Executes Anthropic Messages requests
- **Auth & Headers**:
  - Uses `x-api-key: <key>` (or configured `authScheme`) and `anthropic-version` (default `2023-06-01`, overridable via `provider.apiVersion`).
- **Payload & Streaming**:
  - Extracts system messages into top-level `system`.
  - Streams `message_start`, `content_block_start`, `content_block_delta` (`text_delta`, `thinking_delta`, `input_json_delta`), `message_delta`, and `message_stop` into `NormalizedStreamEvent`.

## Auto-Detection Rules (`protocol-detector.ts`)

`detectProtocol` supports `ProtocolDetectionMode`: `'auto' | 'openai_compatible' | 'openai_responses' | 'anthropic_messages'`.

1. **URL Normalization**: Strips trailing slashes and endpoint suffixes (`/chat/completions`, `/responses`, `/messages`, `/models`) without duplicating `/v1`.
2. **Host & Path Hints**: Checks URL patterns (e.g. `anthropic.com`, `/anthropic`, `/messages`, `/responses`, `/chat/completions`, `/v1`).
3. **Auth & Model Discovery**: Probes `GET /models` with appropriate auth headers.
4. **Non-Destructive Capability Probes**:
   - Does **not** assume `/models` success proves chat works, or that `/chat/completions` proves `/responses` works.
   - Marks each endpoint (`models`, `chatCompletions`, `responses`, `anthropicMessages`) individually as `'supported'`, `'unsupported'`, or `'unknown'`.
   - Returns `ProtocolDetectionResult` with `normalizedBaseUrl`, `detectedProtocol`, `detectedAuthScheme`, `confidence` (`high | medium | low | none`), `authValid`, `responseTimeMs`, and `evidence` strings.

## Error Classification (`error-classifier.ts`)

All adapter, transport, and validation failures normalize into `NormalizedError` (`packages/shared/src/errors.ts`) with secret scrubbing applied before returning or logging:

| `ErrorCategory` | Typical Cause |
| --- | --- |
| `auth` | Invalid API key, `401 Unauthorized`, `403 Forbidden` |
| `model_not_found` | `404` or provider model-not-found error |
| `unsupported` | Unsupported endpoint (`404`/`405`/`501`) or unregistered protocol |
| `rate_limit` | `429` rate limit exceeded |
| `quota` | Insufficient quota / billing limit |
| `invalid_request` | `400`/`422`, schema mismatch, or context length exceeded |
| `timeout` | Request or stream idle timeout (`timeoutMs`) |
| `network` | DNS failure, connection refused, TLS error |
| `ssrf_blocked` | Disallowed URL scheme, private/loopback IP without opt-in, or metadata endpoint |
| `parse_error` | Malformed JSON or unexpected SSE/response structure |
| `server_error` | Upstream `5xx` provider error |
| `aborted` | Client disconnect or explicit stream cancellation |
| `encryption_error` | Local vault / DPAPI / decryption failure |
| `validation_error` | Zod request validation failure |
| `unknown` | Unclassified error |

## APITester REST & SSE Endpoints

### Health
- `GET /health`, `GET /api/health` — Returns `HealthResponse` (`status`, `dbReady`, `dbDriver`, `uptimeSec`).

### Quick Connect
- `POST /api/quick-connect/detect` — Runs protocol detection without saving.
- `POST /api/quick-connect/stream` — SSE stream of `QuickConnectSseEvent` (`validating`, `detecting_protocol`, `authenticating`, `fetching_models`, `testing_models`, `finalizing`, `complete`). Persists provider/credentials/models only when `saveProvider: true`.

### Providers & Credentials
- `GET /api/providers` — List providers with masked credential summaries.
- `POST /api/providers` — Create provider (and optional initial encrypted credential).
- `GET /api/providers/:id` — Get provider details and credentials.
- `PATCH /api/providers/:id` — Update provider fields/capabilities.
- `DELETE /api/providers/:id` — Delete provider (cascades credentials/models; preserves conversations, messages, logs, configs, and test results via `ON DELETE SET NULL`).
- `POST /api/providers/:id/duplicate` — Clone provider config (without copying raw secrets).
- `POST /api/providers/:id/detect` — Run protocol auto-detection for an existing provider.
- `POST /api/providers/:id/test` — Run provider health diagnostic (`ProviderDiagnosticResult`).
- `POST /api/providers/:id/models/discover` — Discover and upsert provider models.
- `POST /api/providers/:id/credentials` — Add encrypted credential.
- `PATCH /api/providers/:id/credentials/:credId/default` — Set default credential.
- `POST /api/providers/:id/credentials/:credId/rotate` — Rotate credential secret.
- `DELETE /api/providers/:id/credentials/:credId` — Delete credential.

### Models & Health Testing
- `GET /api/models` — List `ModelWithHealth[]` + summary (`?providerId=&protocol=&status=&search=&favoritesOnly=`).
- `POST /api/models` — Add a manual model entry.
- `PATCH /api/models/:id/favorite` — Toggle `isFavorite`.
- `DELETE /api/models/:id` — Delete model.
- `GET /api/models/:id/tests` — List historical `ModelTestResult[]`.
- `POST /api/models/discover` — Discover models for a provider.
- `POST /api/models/test` — Run real test(s) (`repetitions` supported) and persist `model_test_results`.
- `POST /api/models/test-batch` — Run controlled-concurrency batch tests (`concurrentTestLimit`).
- `POST /api/models/test-batch/stream` — Stream batch model test progress via SSE.

### Chat & Multi-Model Compare
- `POST /api/chat/stream` — Stream `NormalizedStreamEvent` SSE frames (`NormalizedChatRequest`), adapt messages across protocols via `context-adapter.ts`, and persist messages when `saveToHistory !== false`.
- `POST /api/compare/stream` — Concurrently stream 2–4 targets (`CompareSseEvent`), returning `X-Compare-Run-Id`.
- `POST /api/compare/cancel` — Cancel an individual target stream by `runId` + `targetIndex`/`targetId`.

### Conversations & Prompt Library
- `GET /api/conversations` (`?search=&includeArchived=`), `POST /api/conversations`, `GET /api/conversations/:id`, `PATCH /api/conversations/:id`, `DELETE /api/conversations/:id`
- `GET /api/conversations/:id/export` (`?format=json|markdown`)
- `POST /api/conversations/:id/adapt-preview` — Preview cross-protocol adaptation warnings without modifying history
- `POST /api/conversations/:id/messages/:msgId/truncate` — Truncate from a message onward (for Edit & Resend / Regenerate)
- `DELETE /api/conversations/:id/messages/:msgId` — Delete a single message
- `GET /api/prompts`, `POST /api/prompts`, `PATCH /api/prompts/:id`, `DELETE /api/prompts/:id`

### Configurations, Diagnostics, Search & Settings
- `GET /api/configurations`, `POST /api/configurations`, `PATCH /api/configurations/:id`, `POST /api/configurations/:id/duplicate`, `POST /api/configurations/:id/activate`, `DELETE /api/configurations/:id`
- `POST /api/configurations/export` — Export bundle (secrets omitted by default; requires `includeSecrets: true` + `confirmSecretExport: true` to include plaintext secrets)
- `POST /api/configurations/import` — Validate, sanitize, and import configuration/provider bundle
- `GET /api/diagnostics/summary` — Real `DiagnosticsSummary`
- `GET /api/diagnostics/logs`, `GET /api/diagnostics/logs/:id`, `DELETE /api/diagnostics/logs`
- `GET /api/search?q=` — `GlobalSearchResponse` across models, providers, conversations, prompts, and configurations
- `GET /api/settings`, `PATCH /api/settings` — Read/update `AppSettings`
