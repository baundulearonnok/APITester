import type { FastifyInstance } from 'fastify';
import { chatRoutes } from './chat.js';
import { compareRoutes } from './compare.js';
import { configurationsRoutes } from './configurations.js';
import { conversationsRoutes } from './conversations.js';
import { diagnosticsRoutes } from './diagnostics.js';
import { modelsCrudRoutes } from './models-crud.js';
import { modelsExecutionRoutes } from './models-execution.js';
import { promptsRoutes } from './prompts.js';
import { providerActionsRoutes } from './provider-actions.js';
import { providersRoutes } from './providers.js';
import { quickConnectRoutes } from './quick-connect.js';
import { searchRoutes } from './search.js';
import { settingsRoutes } from './settings.js';

const crudRegistered = new WeakSet<FastifyInstance>();
const executionRegistered = new WeakSet<FastifyInstance>();

export async function registerCrudRoutes(app: FastifyInstance): Promise<void> {
  if (crudRegistered.has(app)) return;
  crudRegistered.add(app);
  await app.register(providersRoutes);
  await app.register(configurationsRoutes);
  await app.register(conversationsRoutes);
  await app.register(promptsRoutes);
  await app.register(diagnosticsRoutes);
  await app.register(settingsRoutes);
  await app.register(searchRoutes);
  await app.register(modelsCrudRoutes);
}

export async function registerExecutionRoutes(app: FastifyInstance): Promise<void> {
  if (executionRegistered.has(app)) return;
  executionRegistered.add(app);
  await app.register(quickConnectRoutes);
  await app.register(providerActionsRoutes);
  await app.register(modelsExecutionRoutes);
  await app.register(chatRoutes);
  await app.register(compareRoutes);
}

export async function registerAllRoutes(app: FastifyInstance): Promise<void> {
  await registerCrudRoutes(app);
  await registerExecutionRoutes(app);
}
