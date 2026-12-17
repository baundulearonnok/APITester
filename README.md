<div align="center">

# APITester

**A local-first AI API workbench — inspect, test, compare, and chat with any model endpoint.**

Connect any OpenAI-compatible, OpenAI Responses, or Anthropic Messages endpoint, watch it auto-detect the protocol, and work with real streams, real latency numbers, and real token counts. No mocks, no fake progress bars, no cloud middleman.

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-D45D27.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524-339933.svg?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6.svg?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-v5-000000.svg?style=flat-square&logo=fastify&logoColor=white)](https://fastify.dev/)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF.svg?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)

[Features](#-features) · [Architecture](#-architecture) · [Quick Start](#-quick-start) · [How It Works](#-how-it-works) · [API](#-api-overview) · [Security](#-security) · [Testing](#-testing)

</div>

---

## Why APITester?

Most AI API tools are either thin curl wrappers or hosted dashboards that want your keys. APITester runs entirely on your machine:

- **Bring any endpoint.** Any base URL, any key, three protocol families, custom headers, optional TLS skip for local gateways.
- **See what actually happens.** Real SSE streams, TTFT, total latency, tokens/sec, token usage, and redacted request logs you can inspect.
- **Never get stuck on a dead model.** If a model is inaccessible (no balance, retired, wrong model ID), APITester records the failure, removes it from your inventory, and **automatically moves on to the next working model** — the answer still arrives.
- **Keep your inventory clean.** Dead and untested models are never saved during Quick Connect, are hidden by default, and can be pruned manually or automatically.
- **Compare models side by side.** Stream 2–4 models concurrently with per-column cancel, isolated errors, and measured metrics.

---

## Table of Contents

- [Features](#-features)
- [Architecture](#-architecture)
  - [System Overview](#system-overview)
  - [Chat Request Lifecycle & Auto-Failover](#chat-request-lifecycle--auto-failover)
  - [Data Model](#data-model)
- [Tech Stack](#-tech-stack)
- [Project Structure](#-project-structure)
- [Quick Start](#-quick-start)
  - [Prerequisites](#prerequisites)
  - [Install & Run](#install--run)
  - [Environment Variables](#environment-variables)
  - [Scripts](#scripts)
- [How It Works](#-how-it-works)
  - [Protocol Adapters & Auto-Detection](#protocol-adapters--auto-detection)
  - [Error Classification & Dead-Model Detection](#error-classification--dead-model-detection)
  - [Auto-Failover & Inventory Hygiene](#auto-failover--inventory-hygiene)
  - [Model Health Statuses](#model-health-statuses)
  - [SSE Streaming](#sse-streaming)
- [API Overview](#-api-overview)
- [Security](#-security)
- [Testing](#-testing)
- [Documentation](#-documentation)
- [Contributing](#-contributing)
- [License](#-license)

---

## Features

APITester is a focused **three-page workbench** (`API Tester`, `Models`, `Config`) with a warm-light default theme (`#FAF8F5` canvas, `#FFFFFF` cards, terracotta `#D45D27` accent) and an optional dark theme. `Ctrl+K` opens global search across models, providers, conversations, prompts, and configurations.

### API Tester — connect anything in seconds

- **Quick Connect wizard**: paste a Base URL and optional API key (or pick a preset), and APITester normalizes the URL, auto-detects the protocol, verifies auth, discovers models, and runs live readiness probes over SSE.
- **Only working models get saved**: models that fail testing (quota, 403, 404, unsupported) are excluded from your inventory — no dead weight from the start.
- **Direct chat handoff**: click **Chat** on any model row to save the connection and jump straight into the Models page with that model selected.
- **Saved connections strip**: reconnect, re-test, sync models, or copy a ready-to-use connection snippet for any saved provider.

### Models — your living inventory

- **Card-based explorer** with health badges, protocol tags, favorites, measured latency & TTFT, search, sorting, and a details drawer.
- **Functional-only by default**: dead/untested models are hidden unless you switch the filter to **All**.
- **One-click cleanup**: **Prune Dead** removes every model whose latest test failed; **Test & Sync Functional** re-tests and prunes in one pass.
- **Batch testing** with configurable concurrency and per-model progress over SSE.
- **Chat playground**: SSE streaming chat with syntax-highlighted Markdown, reasoning display, stop / regenerate / edit-and-resend, system prompt, parameter controls (temperature, top-p, max tokens, penalties, seed, reasoning effort, JSON mode, extra params), prompt library, and cross-protocol context adaptation warnings.
- **Resilient by design**: automatic failover to the next working model, inline "Switched automatically from X to Y" notice, and a recovery banner for transient failures (timeout, rate limit, 5xx).
- **Multi-Model Compare (2–4)**: stream models side by side with independent column cancellation, isolated errors, and per-model latency/token metrics.

### Config — full control

- **Active & last-tested summary**: editable Base URL, masked API key with rotate/update modal, last test result, and OpenAI/Anthropic version settings (`apiVersion`, `organizationId`, `anthropic-version`).
- **Overview & Profiles**: reusable configuration profiles plus JSON import/export (secrets omitted unless explicitly confirmed).
- **Prompt Library**: reusable templates with `{{variable}}` substitution and favorites.
- **Connections**: full provider CRUD, protocol detection, diagnostics, TLS / private-network toggles, credential rotation, defaults, and duplicate-key detection.
- **Diagnostics**: latency history chart and a masked **Request Inspector** fed by `request_logs`.
- **Preferences**: slow-latency threshold, default test prompt/tokens/repetitions, concurrency limit, periodic health-check interval, auto-prune dead models, SSRF private-network default, compact density, and theme.

---

## Architecture

### System Overview

APITester is an npm-workspaces monorepo with a shared contract package, a Fastify backend, and a React SPA. Everything runs locally and talks only to the endpoints you configure.

```mermaid
flowchart LR
    subgraph Client["Browser — React 19 + Vite"]
        UI["Workbench UI<br/>API Tester · Models · Config"]
        State["TanStack Query + Zustand"]
        UI --> State
    end

    subgraph Server["Fastify v5 — 127.0.0.1:3141"]
        Routes["REST + SSE Routes"]
        Services["Services<br/>health · model sync · context adapter"]
        Adapters["Protocol Adapters<br/>OpenAI Chat · Responses · Anthropic"]
        Security["Security<br/>Key Vault · SSRF Guard · Masking"]
        Routes --> Services
        Routes --> Adapters
        Services --> Adapters
        Adapters --> Security
    end

    subgraph Local["Local Persistence"]
        DB[("SQLite via node:sqlite<br/>WAL mode")]
        Vault["keystore.json<br/>DPAPI-wrapped AES master key"]
    end

    subgraph Providers["AI Providers"]
        Chat["OpenAI Chat Completions"]
        Responses["OpenAI Responses"]
        Anthropic["Anthropic Messages"]
    end

    State -->|"HTTP + SSE"| Routes
    Routes --> DB
    Services --> DB
    Security --> Vault
    Adapters -->|"HTTPS + SSE"| Chat
    Adapters --> Responses
    Adapters --> Anthropic
```

**Key design choices**

| Decision | Why |
| --- | --- |
| Shared Zod contracts in `@apitester/shared` | One source of truth for requests, SSE events, errors, and DB records across server and web. |
| Protocol adapter registry | Adding a new protocol means implementing one `ProviderAdapter`, not touching routes. |
| Repository interfaces over `node:sqlite` | Zero native dependencies today, clean path to PostgreSQL later. |
| SSE for all long-running work | Quick Connect, chat, compare, and batch tests stream real progress with request-scoped `AbortController` cleanup. |
| Local-only bind + encrypted vault | Keys never leave your machine and are never stored in plaintext. |

### Chat Request Lifecycle & Auto-Failover

When a model turns out to be permanently inaccessible, the stream does **not** stop with an error. The server records the failure, prunes the dead model, emits a `fallback` event, and retries the next best candidate — up to 6 alternates — until an answer is produced or candidates are exhausted.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant W as Chat Panel
    participant S as /api/chat/stream
    participant A as Protocol Adapter
    participant M1 as Dead model
    participant M2 as Working model
    participant DB as SQLite

    U->>W: Send prompt
    W->>S: POST /api/chat/stream
    S->>A: streamChat(selected model)
    A->>M1: POST /chat/completions
    M1-->>A: HTTP 403 — quota or model not found
    A-->>S: NormalizedError (dead model)
    S->>DB: Save failed test result + delete model
    S-->>W: SSE event fallback (from, to, reason, pruned)
    S->>A: streamChat(next candidate)
    A->>M2: POST /chat/completions
    M2-->>A: streamed tokens
    A-->>S: delta / reasoning_delta / usage
    S-->>W: SSE events delta, done
    W-->>U: Answer rendered, active model updated
```

Only **permanent** access failures trigger failover (`quota`, `model_not_found`, `unsupported`, or HTTP 402/403/404/410). Transient problems (timeout, rate limit, 5xx, network blips) keep the message in place and show the recovery banner so you can retry or resend to another model.

### Data Model

Eleven normalized tables back the workspace. Deleting a provider cascades to its credentials, capabilities, and models while preserving historical test results and logs with `ON DELETE SET NULL`.

```mermaid
erDiagram
    PROVIDERS ||--o{ API_CREDENTIALS : holds
    PROVIDERS ||--o{ PROVIDER_CAPABILITIES : describes
    PROVIDERS ||--o{ MODELS : exposes
    PROVIDERS ||--o{ CONFIGURATIONS : configures
    PROVIDERS ||--o{ CONVERSATIONS : chats
    MODELS ||--o{ MODEL_TEST_RESULTS : measured_by
    CONVERSATIONS ||--o{ MESSAGES : contains
    PROVIDERS ||--o{ REQUEST_LOGS : emits
    MODELS ||--o{ REQUEST_LOGS : emits
    CONVERSATIONS ||--o{ REQUEST_LOGS : emits

    PROVIDERS {
        TEXT id PK
        TEXT name
        TEXT protocol
        TEXT base_url
        TEXT auth_scheme
        INTEGER tls_verify
        INTEGER allow_private_network
    }
    API_CREDENTIALS {
        TEXT id PK
        TEXT provider_id FK
        TEXT encrypted_secret
        TEXT masked_value
        INTEGER is_default
    }
    MODELS {
        TEXT id PK
        TEXT provider_id FK
        TEXT model_key
        TEXT display_name
        INTEGER is_favorite
        TEXT last_used_at
    }
    MODEL_TEST_RESULTS {
        TEXT id PK
        TEXT model_id FK
        TEXT model_key
        INTEGER success
        REAL ttft_ms
        REAL total_latency_ms
        TEXT error_json
    }
    CONVERSATIONS {
        TEXT id PK
        TEXT title
        TEXT provider_id FK
        TEXT system_prompt
    }
    MESSAGES {
        TEXT id PK
        TEXT conversation_id FK
        TEXT role
        TEXT content
        TEXT reasoning_content
        TEXT timing_json
    }
    REQUEST_LOGS {
        TEXT id PK
        TEXT provider_id FK
        TEXT model_key
        INTEGER status_code
        TEXT error_category
    }
```

Also present: `configurations` (reusable parameter profiles), `prompt_library` (templates + variables), and `app_settings` (singleton preferences, active selection).

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Monorepo | npm workspaces (`packages/shared`, `apps/server`, `apps/web`) |
| Runtime | Node.js `>= 24` (uses built-in `node:sqlite`) |
| Language | TypeScript 5.8 (composite project references) |
| Backend | Fastify v5, Zod, `@fastify/cors`, native `fetch` streaming |
| Database | `node:sqlite` (`DatabaseSync`), WAL mode, foreign keys on |
| Frontend | React 19, Vite 7, Tailwind CSS v4, TanStack Query, Zustand, GSAP |
| UI / Markdown | lucide-react, `react-markdown`, `remark-gfm`, `highlight.js` |
| Testing | Vitest, React Testing Library + jsdom, Playwright |

---

## Project Structure

```text
.
├── packages/
│   └── shared/                  # @apitester/shared — Zod contracts & types
│       └── src/
│           ├── chat.ts          # Chat requests, responses, SSE stream events
│           ├── models.ts        # Models, discovery, test results, health
│           ├── protocols.ts     # Protocol families, auth schemes, capabilities
│           ├── providers.ts     # Provider & credential contracts
│           ├── workbench.ts     # Quick Connect, compare, diagnostics, search
│           ├── configurations.ts# Profiles, conversations, messages, prompts
│           ├── logs.ts          # Request logs, app settings, health
│           └── errors.ts        # NormalizedError & categories
├── apps/
│   ├── server/                  # @apitester/server — Fastify + SQLite
│   │   └── src/
│   │       ├── adapters/        # Protocol adapters, HTTP client, detector, classifier
│   │       ├── config/          # Typed env loader
│   │       ├── db/              # Connection, migrations, repository interfaces & SQLite repos
│   │       ├── routes/          # CRUD, SSE execution, diagnostics, search, settings
│   │       ├── security/        # Key vault (DPAPI + AES-256-GCM), SSRF guard, masking
│   │       ├── services/        # Concurrency, health status, model sync, context adapter
│   │       ├── app.ts           # Fastify app builder & lifecycle hooks
│   │       └── index.ts         # 127.0.0.1 entrypoint
│   └── web/                     # @apitester/web — React + Vite + Tailwind
│       └── src/
│           ├── components/      # UI primitives, layout, quick-connect, chat, config, diagnostics
│           ├── lib/             # REST/SSE clients, GSAP helpers, utilities
│           ├── pages/           # ApiTesterPage, ModelsPage, ConfigPage
│           ├── stores/          # Zustand UI + workbench stores
│           └── styles/          # Warm-light & dark theme tokens
├── docs/                        # Architecture, protocols, testing, troubleshooting
├── e2e/                         # Playwright specs + local mock AI server
├── .env.example
├── start-apitester.bat         # Windows launcher
├── start-apitester.ps1         # PowerShell launcher
└── LICENSE                      # Apache License 2.0
```

---

## Quick Start

### Prerequisites

- **Node.js 24 or newer** and npm
- Windows 10/11, macOS, or Linux (launcher scripts are Windows-first; `npm` commands are cross-platform)

### Install & Run

```bash
git clone <your-fork-or-repo-url> apitester
cd apitester
npm install
npm run dev
```

Then open **http://127.0.0.1:5173**. The API server listens on **http://127.0.0.1:3141**.

On Windows you can also double-click `start-apitester.bat` or run `.\start-apitester.ps1`, which check Node, install dependencies if needed, build `@apitester/shared`, and launch both processes.

> No keys needed to boot. Open **API Tester**, paste any endpoint's Base URL + API key (or pick a preset), and let Quick Connect discover what works.

### Environment Variables

Copy `.env.example` to `.env` to override defaults. All values are optional.

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address for the API server. Keep loopback for local-only use. |
| `PORT` | `3141` | API server port. |
| `LOG_LEVEL` | `info` | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace` \| `silent`. |
| `CORS_ORIGIN` | `http://127.0.0.1:5173,http://localhost:5173` | Comma-separated allowed origins. |
| `DATABASE_PATH` | `./data/apitester.db` | SQLite database path (relative to the server working directory). |
| `KEYSTORE_PATH` | `./data/keystore.json` | Wrapped master key for credential encryption. |
| `ALLOW_PRIVATE_NETWORK_DEFAULT` | `false` | Default for new providers' private-network flag. |
| `VITE_API_BASE_URL` | `http://127.0.0.1:3141` | API base URL used by the frontend. |

Runtime data lives under `apps/server/data/` (git-ignored): `apitester.db`, `keystore.json`, and optional backups.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start API server (`3141`) and Vite dev server (`5173`) concurrently. |
| `npm run dev:server` | Start only the Fastify backend in watch mode. |
| `npm run dev:web` | Start only the Vite frontend. |
| `npm run build` | Build shared → server → web for production. |
| `npm run typecheck` | Build shared, then `tsc --noEmit` for server and web. |
| `npm test` | Run Vitest suites across shared, server, and web. |
| `npm run test:e2e` | Run Playwright end-to-end tests against a local mock AI server. |

---

## How It Works

### Protocol Adapters & Auto-Detection

Every provider uses one of three adapters, all implementing the same `ProviderAdapter` contract (auth, URL normalization, discovery, chat, streaming, health check):

| Protocol | Endpoints | Notes |
| --- | --- | --- |
| `openai_compatible` | `GET /models`, `POST /chat/completions` | Works with OpenAI and most third-party gateways. |
| `openai_responses` | `GET /models`, `POST /responses` | OpenAI Responses API shape. |
| `anthropic_messages` | `GET /models`, `POST /messages` | Sends `anthropic-version`; supports `x-api-key` and bearer auth. |

**Detection** (`protocol-detector.ts`) normalizes the base URL, applies host/path heuristics, checks auth and `/models`, then sends a minimal non-streaming probe per candidate protocol. If a probe model is inaccessible (no balance, unknown model, unsupported endpoint), it **skips that model and tries the next discovered one** rather than failing the whole provider.

Auth schemes supported: `bearer`, `x_api_key`, `api_key_header`, `query_param`, `custom_header`, `none` — plus custom headers and optional `apiVersion` / `organizationId`.

### Error Classification & Dead-Model Detection

`error-classifier.ts` turns transport, TLS, SSRF, timeout, abort, JSON, and HTTP failures into a `NormalizedError` with a stable category, retryability, and a remediation hint, scrubbing secrets along the way.

| Category | Typical cause |
| --- | --- |
| `quota` | Insufficient balance / credits, "requires at least one API balance top-up", billing limits |
| `auth` | Invalid or missing API key (401, or 403 unrelated to billing) |
| `model_not_found` | Retired or unknown model ID |
| `unsupported` | Endpoint or feature not implemented by this provider |
| `rate_limit` | 429 / throttling |
| `timeout` | Client-side or gateway timeout |
| `network` | DNS, TLS, connection reset, unreachable host |
| `server_error` | Provider 5xx |
| `ssrf_blocked` | URL blocked by the SSRF guard |
| `invalid_request` / `validation_error` | Bad parameters or schema failures |
| `aborted` | User cancelled the stream |

A failure is treated as a **dead model** (`isDeadModelError`) when it is `quota`, `model_not_found`, or `unsupported`, an `auth` error with status 403, or any error with HTTP 402/403/404/410. Transient categories never mark a model dead.

### Auto-Failover & Inventory Hygiene

- **Chat failover** (`/api/chat/stream`): on a dead-model error before any output is committed, the server records a failed test result, deletes the model from `models`, emits a `fallback` SSE event (`fromProviderId`, `fromModelKey`, `toProviderId`, `toModelKey`, `reason`, `attempt`, `pruned`), and retries. Candidates exclude models with a failed latest test and prefer `available` → `slow` → `unknown`, same provider, favorites, and recently used. Up to 6 alternates are attempted. The conversation and assistant message are re-attributed to the model that actually answered.
- **Compare**: each failed dead target is recorded and pruned independently; other columns keep streaming.
- **Quick Connect**: only models that pass live testing are persisted — dead models are never written to the inventory.
- **Provider discovery**: skips models whose latest test is a known-dead error.
- **UI**: dead models are hidden from the quick model switcher and recovery picker, the Models page defaults to functional-only, and a toast plus inline notice explain each switch.
- **Existing clutter**: run **Prune Dead** on the Models page, or enable **auto-remove dead models** in Preferences (optionally with a periodic health-check interval) to keep the inventory clean over time.

### Model Health Statuses

Derived from each model's latest test result and the configurable `slowThresholdMs` (default 2500 ms):

| Status | Meaning |
| --- | --- |
| `available` | Latest test succeeded within the slow threshold. |
| `slow` | Latest test succeeded but exceeded the threshold. |
| `auth_error` | 401/403 authentication failure. |
| `rate_limited` | 429 or quota exhaustion. |
| `timeout` | Timed out. |
| `unavailable` | Other failure. |
| `unknown` | Never tested. |

### SSE Streaming

All long-running work uses Server-Sent Events (`text/event-stream`, JSON `data:` frames) with per-request `AbortController` cleanup when the client disconnects:

| Endpoint | Event types |
| --- | --- |
| `POST /api/quick-connect/stream` | `step`, `detection`, `models_discovered`, `model_test_progress`, `partial_error`, `complete`, `error` |
| `POST /api/chat/stream` | `start`, `delta`, `reasoning_delta`, `tool_call_delta`, `usage`, `fallback`, `done`, `error` |
| `POST /api/compare/stream` | `target_start`, `target_delta`, `target_reasoning_delta`, `target_usage`, `target_done`, `target_error`, `target_aborted`, `compare_done` |
| `POST /api/models/test-batch/stream` | Per-model test progress and final summary |

Compare streams return an `X-Compare-Run-Id` header so individual columns can be cancelled via `POST /api/compare/cancel` without affecting the others.

---

## API Overview

All routes are served under `http://127.0.0.1:3141`. Health checks live at `GET /health` and `GET /api/health`.

| Group | Endpoints |
| --- | --- |
| Providers & credentials | `GET/POST /api/providers`, `GET/PATCH/DELETE /api/providers/:id`, `POST /api/providers/:id/duplicate`, `POST /api/providers/:id/credentials`, `PATCH/DELETE /api/providers/:id/credentials/:credId`, `POST .../credentials/:credId/default`, `POST .../credentials/:credId/rotate` |
| Detection & provider models | `POST /api/providers/:id/detect`, `POST /api/providers/:id/test`, `POST /api/providers/:id/models/discover`, `POST /api/providers/:id/models/save-functional`, `POST /api/providers/:id/models/sync-functional`, `POST /api/quick-connect/detect`, `POST /api/quick-connect/stream` |
| Models | `GET/POST /api/models`, `GET/PATCH/DELETE /api/models/:id`, `POST /api/models/:id/favorite`, `GET /api/models/:id/tests`, `POST /api/models/discover`, `POST /api/models/test`, `POST /api/models/test-batch`, `POST /api/models/test-batch/stream`, `POST /api/models/prune-unavailable`, `POST /api/models/sync-functional` |
| Chat & compare | `POST /api/chat/stream`, `POST /api/compare/stream`, `POST /api/compare/cancel` |
| Conversations | `GET/POST /api/conversations`, `GET/PATCH/DELETE /api/conversations/:id`, `POST /api/conversations/:id/export`, `POST /api/conversations/:id/adapt-preview`, `POST/DELETE /api/conversations/:id/messages/:msgId`, `POST /api/conversations/:id/messages/:msgId/truncate` |
| Configurations & prompts | `GET/POST /api/configurations`, `PATCH/DELETE /api/configurations/:id`, `POST /api/configurations/:id/activate`, `POST /api/configurations/:id/duplicate`, `POST /api/configurations/export`, `POST /api/configurations/import`, `GET/POST/PATCH/DELETE /api/prompts` |
| Diagnostics & settings | `GET /api/diagnostics/summary`, `GET/DELETE /api/diagnostics/logs`, `GET /api/diagnostics/logs/:id`, `GET/PATCH /api/settings`, `GET /api/search` |

Request and response bodies are validated with Zod schemas from `@apitester/shared`; validation failures return a structured `NormalizedError`.

---

## Security

APITester assumes it runs on a trusted local machine and still applies defense in depth:

- **Loopback by default** — the server binds `127.0.0.1`; CORS is restricted to the local dev origins.
- **Encrypted credentials at rest** — a random 32-byte master key is generated on first boot and wrapped with Windows `CurrentUser` DPAPI (falling back to `scrypt` machine-bound wrapping when DPAPI is unavailable). Each API key is encrypted with AES-256-GCM, a fresh 12-byte IV, and `provider.id` as AAD. Keys are never returned by the API or written to logs.
- **SSRF guard** — only `http:`/`https:` URLs, no embedded credentials, DNS resolution checked for rebinding, and loopback / RFC1918 / CGNAT / link-local / multicast ranges blocked unless a provider explicitly opts into `allowPrivateNetwork`. Cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`, `100.100.100.200`, `metadata.google.internal`, `metadata.goog`, `fd00:ec2::254`) are always blocked.
- **Redaction everywhere** — bearer tokens, API key prefixes, query-string secrets (`?key=`, `?api_key=`), and sensitive headers (`Authorization`, `x-api-key`, `api-key`, `x-goog-api-key`, `cookie`, …) are scrubbed before logging to `request_logs` or returning errors.
- **Safe exports** — configuration export omits secrets unless you explicitly enable inclusion and confirm it.

Found a vulnerability? Please open a private security advisory rather than a public issue.

---

## Testing

```bash
npm test                 # shared + server + web (Vitest)
npm run test:e2e         # Playwright end-to-end
npm run typecheck        # tsc --noEmit across workspaces
```

- **`@apitester/shared`** — Zod contracts and validation.
- **`@apitester/server`** — migrations, security (vault, SSRF, masking), adapter streaming and protocol detection against a real local `node:http` server, route integration, chat failover and dead-model pruning, Quick Connect filtering, scheduler behavior.
- **`@apitester/web`** — React Testing Library suites covering navigation, Quick Connect → Chat, Models/Chat/Compare, Config diagnostics, and preferences.
- **`e2e/`** — Playwright specs backed by a local mock AI server (`e2e/mock-ai-server.ts`).

See [docs/TESTING.md](docs/TESTING.md) for targeted suite commands.

---

## Documentation

- [Architecture Guide](docs/ARCHITECTURE.md) — monorepo layout, adapters, schema, security, SSE design.
- [API & Provider Protocols](docs/API_PROTOCOLS.md) — protocol shapes, detection flow, error mapping.
- [Testing Guide](docs/TESTING.md) — workspace commands and suite descriptions.
- [Troubleshooting](docs/TROUBLESHOOTING.md) — Windows 11 setup and common issues.

---

## Contributing

Contributions are welcome!

1. Fork the repository and create a feature branch.
2. Keep changes typed and covered by tests (`npm run typecheck && npm test`).
3. Follow the existing patterns: shared contracts in `packages/shared`, protocol logic in `adapters/`, data access through repository interfaces.
4. Open a pull request describing the motivation and behavior change.

For larger changes, please open an issue first to align on the approach.

---

## License

Licensed under the **Apache License, Version 2.0**. See [LICENSE](LICENSE) for the full text.

```
Copyright 2026 APITester contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
