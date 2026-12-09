import type { DatabaseConnection } from '../client.js';

export interface Migration {
  id: string;
  name: string;
  up(db: DatabaseConnection): void;
}
