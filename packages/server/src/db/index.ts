import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type AppDatabase = BetterSQLite3Database<typeof schema> & {
  $client: Database.Database;
};

export interface DbConnection {
  sqlite: Database.Database;
  db: AppDatabase;
  close: () => void;
}

export function openDatabase(dbPath: string): DbConnection {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('busy_timeout = 8000');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('cache_size = -16000');
  sqlite.pragma('journal_size_limit = 8388608');
  sqlite.pragma('wal_autocheckpoint = 1000');

  const db = drizzle(sqlite, { schema }) as AppDatabase;

  return {
    sqlite,
    db,
    close: () => {
      try {
        sqlite.pragma('wal_checkpoint(PASSIVE)');
      } catch {
        // Ignore checkpoint failures during shutdown
      }
      sqlite.close();
    },
  };
}
