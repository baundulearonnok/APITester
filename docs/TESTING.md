# Testing Guide

APITester verifies shared schemas, database migrations, security controls, provider adapters, Fastify routes, React UI components, and end-to-end browser workflows against real local HTTP endpoints.

## Workspace Commands

Run from the repository root (`c:\Dev\APITESTER`):

```powershell
# 1. Type-check all workspaces (builds @apitester/shared first)
npm run typecheck

# 2. Run all Vitest suites across shared, server, and web
npm test

# 3. Full production build (shared + server + web Vite bundle)
npm run build

# 4. Playwright end-to-end suite
npm run test:e2e
```

## Targeted Test Suites

### `@apitester/shared` (Zod contracts & validation)
```powershell
npm run test --workspace=@apitester/shared
```
Covers provider defaults, URL validation, chat/stream schemas, protocol detection schemas, compare targets, and secret-export confirmation validation (`packages/shared/src/index.test.ts`).

### `@apitester/server` (DB, Security, Adapters, Routes)
```powershell
# All server tests
npm run test --workspace=@apitester/server

# Individual suites
npx --workspace=@apitester/server vitest run src/security/security.test.ts
npx --workspace=@apitester/server vitest run src/db/migrations/migrations.test.ts
npx --workspace=@apitester/server vitest run src/adapters/adapters.test.ts
npx --workspace=@apitester/server vitest run src/routes/routes.test.ts
npx --workspace=@apitester/server vitest run src/routes/execution-routes.test.ts
npx --workspace=@apitester/server vitest run src/app.test.ts
```
Adapter and execution route tests spin up a real local `node:http` server on `127.0.0.1` (with `allowPrivateNetwork: true` on the test provider) to test SSE streaming, model discovery, protocol detection, error classification, SSRF blocking, and `request_logs` secret masking.

### `@apitester/web` (Vitest + React Testing Library + jsdom)
```powershell
# All frontend tests
npm run test --workspace=@apitester/web

# Core UI, 3-tab navigation, and Quick Connect -> Chat flow
npx --workspace=@apitester/web vitest run src/pages/core-pages.test.tsx

# Studio workflows (Models card grid + Chat/Compare, Config hero + Diagnostics + Preferences)
npx --workspace=@apitester/web vitest run src/pages/studio-pages.test.tsx
```

### Playwright End-to-End Tests
```powershell
# Install Chromium browser binary once if not already present
npx playwright install chromium

# Run E2E suite
npm run test:e2e
```

## Safe Live Provider Smoke Testing

When testing against a real external API (OpenAI, Anthropic, OpenRouter, etc.) or a local runtime (Ollama, LM Studio, vLLM):

1. **Keep SSRF protection enabled for cloud providers**: Leave `allowPrivateNetwork` unchecked (`false`) for external HTTPS APIs. Enable `allowPrivateNetwork` only for local/LAN runtimes (`http://127.0.0.1:11434/v1`, `http://127.0.0.1:1234/v1`, etc.).
2. **Never commit API keys or `.env` files**: Keep credentials in the encrypted local vault (`./data/keystore.json` + `./data/apitester.db`, both gitignored).
3. **Use Quick Connect in non-saving mode first** (or run `Detect Protocol` / `Fetch Models` before confirming save) to verify endpoint normalization, auth headers, and model discovery with low-token readiness probes (`defaultTestMaxTokens: 16`).
4. **Verify log redaction**: After running a live request, inspect the entry in **API Diagnostics -> Request Inspector** to confirm `Authorization`, `x-api-key`, `api-key`, and token strings remain masked.
