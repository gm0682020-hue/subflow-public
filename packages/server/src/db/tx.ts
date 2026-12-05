import type Database from 'better-sqlite3';
import type { AppDatabase } from './index.js';

/**
 * Executes a synchronous SQLite transaction using BEGIN IMMEDIATE so write locks
 * are acquired upfront, eliminating SQLITE_BUSY upgrade deadlocks under concurrency.
 * Never perform network I/O inside `fn`.
 */
export function runImmediateTx<T>(
  sqlite: Database.Database,
  db: AppDatabase,
  fn: (txDb: AppDatabase) => T,
): T {
  const runner = sqlite.transaction(() => fn(db));
  return runner.immediate();
}
