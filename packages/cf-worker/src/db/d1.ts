import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../../../server/src/db/schema.js';
import type { D1Database } from '../types/env.js';

export type AppD1Database = DrizzleD1Database<typeof schema> & {
  $raw: D1Database;
};

export function openD1(d1: D1Database): AppD1Database {
  const db = drizzle(d1 as unknown as Parameters<typeof drizzle>[0], { schema }) as unknown as AppD1Database;
  db.$raw = d1;
  return db;
}

export function asRows<T>(rows: T[] | undefined | null): T[] {
  return Array.isArray(rows) ? rows : [];
}

export function firstRow<T>(rows: T[] | undefined | null): T | null {
  return Array.isArray(rows) && rows.length > 0 ? (rows[0] ?? null) : null;
}

export async function ensureCfExtraTables(d1: D1Database): Promise<void> {
  await d1.batch([
    d1.prepare(`CREATE TABLE IF NOT EXISTS \`cf_totp_challenges\` (
      \`token\` text PRIMARY KEY NOT NULL,
      \`admin_id\` integer NOT NULL,
      \`expires_at\` integer NOT NULL,
      \`attempts\` integer NOT NULL DEFAULT 0,
      \`invalidated\` integer NOT NULL DEFAULT 0,
      \`created_at\` integer NOT NULL
    )`),
    d1.prepare(
      `CREATE INDEX IF NOT EXISTS \`idx_cf_totp_exp\` ON \`cf_totp_challenges\` (\`expires_at\`)`,
    ),
    d1.prepare(`CREATE TABLE IF NOT EXISTS \`cf_receipt_blobs\` (
      \`image_path\` text PRIMARY KEY NOT NULL,
      \`mime_type\` text NOT NULL,
      \`data_base64\` text NOT NULL,
      \`size_bytes\` integer NOT NULL,
      \`created_at\` integer NOT NULL
    )`),
  ]);
}
