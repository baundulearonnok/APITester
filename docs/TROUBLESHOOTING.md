# Windows 11 Troubleshooting

## 1. Local AI Runtimes Blocked (`SSRF_BLOCKED`)

**Symptom**: Connecting to Ollama (`http://127.0.0.1:11434/v1`), LM Studio (`http://127.0.0.1:1234/v1`), or vLLM on localhost/LAN fails with an `ssrf_blocked` error.

**Cause**: By default, `ssrf.ts` blocks loopback (`127.0.0.0/8`, `localhost`, `::1`) and private LAN IP ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) unless explicitly permitted.

**Fix**:
- Enable **Allow Private Network** (`allowPrivateNetwork: true`) on that provider in Quick Connect or API Connections, or update the default in **Settings** (`ALLOW_PRIVATE_NETWORK_DEFAULT`).
- Note: Cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) remain blocked even when `allowPrivateNetwork` is enabled.

## 2. DPAPI / Keystore Decryption Issues

**Symptom**: `KEYSTORE_LOAD_FAILED` or `DECRYPT_FAILED` when starting the server or calling a provider.

**Cause**:
- `data/keystore.json` uses Windows `CurrentUser` DPAPI (`ProtectedData`). Moving `data/` between different Windows user accounts or machines will prevent DPAPI unwrapping.
- Running a `machine_bound` keystore on a different machine/user also changes the machine fingerprint.

**Fix**:
- On the new user account or machine, delete or move `./data/keystore.json` (and re-enter/rotate the affected API keys in **API Connections**).
- Never copy `keystore.json` or `apitester.db` across machines expecting raw secrets to transfer; use **Configuration Center -> Export** instead.

## 3. Port Conflicts (`3141` or `5173` Already in Use)

**Symptom**: `EADDRINUSE: address already in use 127.0.0.1:3141` or Vite picking a different port instead of `5173`.

**Fix**:
1. Check what is listening:
   ```powershell
   Get-NetTCPConnection -LocalPort 3141,5173 -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,State,OwningProcess
   ```
2. Override ports in `.env` (copy `.env.example` to `.env`):
   ```ini
   PORT=3142
   CORS_ORIGIN=http://127.0.0.1:5173
   VITE_API_BASE_URL=http://127.0.0.1:3142
   ```
   If Vite runs on a different origin (e.g. `http://localhost:5173`), ensure `CORS_ORIGIN` includes that origin (comma-separated, e.g. `http://127.0.0.1:5173,http://localhost:5173`).

## 4. CORS Errors in Browser DevTools

**Symptom**: Frontend requests fail with `CORS` errors when accessing `http://localhost:5173` vs `http://127.0.0.1:5173`.

**Fix**:
- Open `http://127.0.0.1:5173` (matching `apps/web/vite.config.ts` and `.env.example`), **or**
- Set `CORS_ORIGIN=http://127.0.0.1:5173,http://localhost:5173` in `.env` (this is also the default in `apps/server/src/config/env.ts` when `CORS_ORIGIN` is unset).

## 5. Self-Signed TLS Certificates on Local / Corporate Gateways

**Symptom**: Requests to an internal HTTPS gateway fail with `network` / certificate verification errors.

**Fix**:
- Prefer installing the internal root CA into Windows / Node (`NODE_EXTRA_CA_CERTS`).
- For isolated local/dev gateways only, disable **Verify TLS** (`tlsVerify: false`) in that provider's connection settings.

## 6. PowerShell Execution Policy Blocks `start-apitester.ps1`

**Symptom**: Running `.\start-apitester.ps1` directly in PowerShell reports that running scripts is disabled.

**Fix**:
- Launch via `start-apitester.bat` (which invokes PowerShell with `-ExecutionPolicy Bypass`), or run:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-apitester.ps1
  ```

## 7. `esbuild` / `npm install` Warning on `allow-scripts`

**Symptom**: `npm install` prints `npm warn install-scripts 1 package has install scripts not yet covered by allowScripts: esbuild`.

**Info**: `esbuild` ships platform binaries via optional dependencies (`@esbuild/win32-x64`). Verify Vite and Vitest work by running `npm test` and `npm run build`. If `esbuild` binary resolution fails in a restricted environment, approve `esbuild` explicitly or reinstall cleanly.
