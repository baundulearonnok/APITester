import type { DatabaseConnection } from '../../client.js';
import type { RepositoriesBundle } from '../interfaces.js';
import {
  SqliteConfigurationRepository,
  SqlitePromptLibraryRepository,
} from './config-repo.js';
import {
  SqliteConversationRepository,
  SqliteMessageRepository,
} from './conversation-repo.js';
import { SqliteCredentialRepository } from './credential-repo.js';
import { SqliteRequestLogRepository } from './log-repo.js';
import {
  SqliteModelRepository,
  SqliteModelTestResultRepository,
} from './model-repo.js';
import { SqliteProviderRepository } from './provider-repo.js';
import { SqliteAppSettingsRepository } from './settings-repo.js';

export function createSqliteRepositories(db: DatabaseConnection): RepositoriesBundle {
  return {
    providers: new SqliteProviderRepository(db),
    credentials: new SqliteCredentialRepository(db),
    models: new SqliteModelRepository(db),
    modelTests: new SqliteModelTestResultRepository(db),
    configurations: new SqliteConfigurationRepository(db),
    conversations: new SqliteConversationRepository(db),
    messages: new SqliteMessageRepository(db),
    promptLibrary: new SqlitePromptLibraryRepository(db),
    requestLogs: new SqliteRequestLogRepository(db),
    appSettings: new SqliteAppSettingsRepository(db),
  };
}

export * from './provider-repo.js';
export * from './credential-repo.js';
export * from './model-repo.js';
export * from './config-repo.js';
export * from './conversation-repo.js';
export * from './log-repo.js';
export * from './settings-repo.js';
