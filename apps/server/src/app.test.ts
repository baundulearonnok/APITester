import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadServerConfig } from './config/env.js';
import { openSqliteDatabase } from './db/index.js';

describe('ModelPilot server bootstrap', () => {
  it('responds on /health and /api/health with dbReady=true', async () => {
    const config = loadServerConfig({
      HOST: '127.0.0.1',
      PORT: '3141',
      LOG_LEVEL: 'silent',
      DATABASE_PATH: ':memory:',
      KEYSTORE_PATH: ':memory:',
    });

    const db = openSqliteDatabase(':memory:');
    const app = await buildApp({ config, db, useDpapi: false });

    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status).toBe('ok');
      expect(body.service).toBe('modelpilot-server');
      expect(body.dbReady).toBe(true);
      expect(body.dbDriver).toBe('node:sqlite');

      const apiRes = await app.inject({ method: 'GET', url: '/api/health' });
      expect(apiRes.statusCode).toBe(200);
      expect(apiRes.json().dbReady).toBe(true);
    } finally {
      await app.close();
      db.close();
    }
  });
});
