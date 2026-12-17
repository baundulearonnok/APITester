import cors from '@fastify/cors';
import type { HealthResponse } from '@apitester/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ServerConfig } from './config/env.js';
import {
  createSqliteRepositories,
  openSqliteDatabase,
  runMigrations,
  type DatabaseConnection,
  type RepositoriesBundle,
} from './db/index.js';
import { LocalKeyVault } from './security/index.js';
import { registerAllRoutes } from './routes/index.js';
import { backfillCredentialFingerprints } from './services/credential-fingerprints.js';
import { startModelSyncScheduler } from './services/model-sync-scheduler.js';

export interface BuildAppOptions {
  config: ServerConfig;
  db?: DatabaseConnection;
  vault?: LocalKeyVault;
  useDpapi?: boolean;
  enableScheduler?: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: DatabaseConnection;
    repos: RepositoriesBundle;
    vault: LocalKeyVault;
    serverConfig: ServerConfig;
  }
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  const app = Fastify({
    logger: {
      level: config.logLevel,
    },
  });

  const db = options.db ?? openSqliteDatabase(config.databasePath);
  const ownsDb = !options.db;
  runMigrations(db);

  const vault =
    options.vault ??
    LocalKeyVault.initialize({
      keystorePath: config.keystorePath,
      useDpapi: options.useDpapi,
    });

  const repos = createSqliteRepositories(db);

  const fingerprintBackfill = backfillCredentialFingerprints(repos, vault);
  if (fingerprintBackfill.updated > 0) {
    app.log.info(
      { updated: fingerprintBackfill.updated },
      'Backfilled API key fingerprints for duplicate detection',
    );
  }
  if (fingerprintBackfill.duplicates.length > 0) {
    app.log.warn(
      {
        duplicates: fingerprintBackfill.duplicates.map((d) => `${d.providerId}/${d.label}`),
      },
      'Pre-existing duplicate API keys detected — review Stored Credentials in Config',
    );
  }

  app.decorate('db', db);
  app.decorate('repos', repos);
  app.decorate('vault', vault);
  app.decorate('serverConfig', config);

  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
  });

  const healthHandler = async (): Promise<HealthResponse> => {
    let dbReady = false;
    try {
      const row = db.prepare<{ ok: number }>('SELECT 1 AS ok').get();
      dbReady = row?.ok === 1;
    } catch {
      dbReady = false;
    }

    return {
      status: 'ok',
      service: 'apitester-server',
      version: '0.1.0',
      uptimeSec: Math.round(process.uptime() * 100) / 100,
      dbReady,
      dbDriver: db.driver,
      timestamp: new Date().toISOString(),
    };
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  await registerAllRoutes(app);

  const scheduler =
    options.enableScheduler === false
      ? null
      : startModelSyncScheduler(
          { repos, vault },
          { logger: app.log },
        );

  app.addHook('onClose', async () => {
    scheduler?.stop();
    if (ownsDb) {
      db.close();
    }
  });

  return app;
}
