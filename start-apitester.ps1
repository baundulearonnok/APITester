$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host "=== APITester — Personal AI API Workbench ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is not installed or not in PATH. Node.js v24+ is required."
  exit 1
}

$nodeVersion = node -v
Write-Host "Node.js: $nodeVersion" -ForegroundColor DarkGray

if (-not (Test-Path (Join-Path $PSScriptRoot "node_modules"))) {
  Write-Host "Installing npm workspace dependencies..." -ForegroundColor Yellow
  npm install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not (Test-Path (Join-Path $PSScriptRoot "packages\shared\dist\index.js"))) {
  Write-Host "Building @apitester/shared..." -ForegroundColor Yellow
  npm run build --workspace=@apitester/shared
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "Starting APITester server (127.0.0.1:3141) and web UI (127.0.0.1:5173)..." -ForegroundColor Green
npm run dev
