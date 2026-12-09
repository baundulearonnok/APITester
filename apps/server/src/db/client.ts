import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

export type SqlParam = SQLInputValue;

export interface PreparedStatement<T = Record<string, unknown>> {
  get(...params: SqlParam[]): T | undefined;
  all(...params: SqlParam[]): T[];
  run(...params: SqlParam[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface DatabaseConnection {
  readonly driver: 'node:sqlite';
  readonly path: string;
  exec(sql: string): void;
  prepare<T = Record<string, unknown>>(sql: string): PreparedStatement<T>;
  transaction<T>(fn: () => T): T;
  close(): void;
}

class SqliteStatementWrapper<T = Record<string, unknown>> implements PreparedStatement<T> {
  constructor(private readonly stmt: StatementSync) {}

  get(...params: SqlParam[]): T | undefined {
    return this.stmt.get(...params) as T | undefined;
  }

  all(...params: SqlParam[]): T[] {
    return this.stmt.all(...params) as T[];
  }

  run(...params: SqlParam[]): { changes: number; lastInsertRowid: number | bigint } {
    const res = this.stmt.run(...params);
    return {
      changes: Number(res.changes),
      lastInsertRowid: res.lastInsertRowid,
    };
  }
}

export class SqliteDatabaseConnection implements DatabaseConnection {
  readonly driver = 'node:sqlite' as const;
  readonly path: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configurePragmas();
  }

  private configurePragmas(): void {
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (this.path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare<T = Record<string, unknown>>(sql: string): PreparedStatement<T> {
    return new SqliteStatementWrapper<T>(this.db.prepare(sql));
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if connection is already aborted
      }
      throw err;
    }
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }
}

export function openSqliteDatabase(dbPath: string): DatabaseConnection {
  return new SqliteDatabaseConnection(dbPath);
}
