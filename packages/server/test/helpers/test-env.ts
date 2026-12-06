import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, type DbConnection } from '../../src/db/index.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seedDatabase, type SeedOptions } from '../../src/db/seed.js';

export const TEST_BOT_TOKEN = '123456789:TEST_BOT_SECRET_KEY_0123456789abcdef';
export const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const TEST_ADMIN_SECRET = 'admin-session-secret-0123456789abcdef0123456789abcdef';
export const TEST_JWT_SECRET = 'miniapp-jwt-secret-0123456789abcdef0123456789abcdef';

export function createTestDb(seedOpts: SeedOptions = {}): DbConnection {
  const conn = openDatabase(':memory:');
  runMigrations(conn.db);
  seedDatabase(conn.db, {
    bootstrapAdminUsername: 'admin',
    bootstrapAdminPassword: 'StrongAdminPassword!123',
    ...seedOpts,
  });
  return conn;
}

export function createTempDir(prefix = 'subflow-test-'): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors on Windows
      }
    },
  };
}

export function buildSignedTelegramInitData(
  user: { id: number; username?: string; first_name?: string; last_name?: string },
  opts: { botToken?: string; authDateSec?: number; startParam?: string; tamperHash?: boolean } = {},
): string {
  const botToken = opts.botToken ?? TEST_BOT_TOKEN;
  const authDateSec = opts.authDateSec ?? Math.floor(Date.now() / 1000);
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateSec));
  params.set('query_id', 'AAEAAAE');
  params.set('user', JSON.stringify(user));
  if (opts.startParam) {
    params.set('start_param', opts.startParam);
  }

  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  let hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  if (opts.tamperHash) {
    hash = `${hash.slice(0, -2)}ff`;
  }
  params.set('hash', hash);
  return params.toString();
}
