import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = path.join(os.tmpdir(), 'apitester-e2e');

fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

process.env.HOST = '127.0.0.1';
process.env.PORT = '3241';
process.env.LOG_LEVEL = 'warn';
process.env.CORS_ORIGIN = 'http://127.0.0.1:5273,http://localhost:5273';
process.env.DATABASE_PATH = path.join(tmpDir, 'apitester-e2e.db');
process.env.KEYSTORE_PATH = path.join(tmpDir, 'keystore-e2e.json');
process.env.ALLOW_PRIVATE_NETWORK_DEFAULT = 'false';

await import('../apps/server/dist/index.js');
