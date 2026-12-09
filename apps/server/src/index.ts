import { buildApp } from './app.js';
import { loadServerConfig } from './config/env.js';

async function main(): Promise<void> {
  const config = loadServerConfig();
  const app = await buildApp({ config });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down ModelPilot server');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    host: config.host,
    port: config.port,
  });

  app.log.info(`ModelPilot server listening at http://${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error('Failed to start ModelPilot server:', err);
  process.exit(1);
});
