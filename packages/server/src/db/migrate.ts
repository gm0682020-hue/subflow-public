import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { loadDotEnvIfPresent } from '../config/env.js';
import { openDatabase, type AppDatabase } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../drizzle');

export function runMigrations(db: AppDatabase, migrationsFolder = DEFAULT_MIGRATIONS_DIR): void {
  migrate(db, { migrationsFolder });
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('migrate.ts') ||
  process.argv[1]?.endsWith('migrate.js')
) {
  loadDotEnvIfPresent(process.env.ENV_FILE || '.env');
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const conn = openDatabase(dbPath);
  try {
    runMigrations(conn.db);
    process.stdout.write(`${JSON.stringify({ event: 'migrations_complete', dbPath })}\n`);
  } finally {
    conn.close();
  }
}
