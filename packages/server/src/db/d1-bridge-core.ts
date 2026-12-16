/**
 * Pure (runtime-agnostic) SQLite <-> Cloudflare D1 SQL translation primitives.
 * Safe to import from both Node.js (@subflow/server) and Cloudflare Workers (@subflow/cf-worker).
 */

export const TABLE_INSERT_ORDER = [
  'admin_users',
  'users',
  'settings',
  'bank_cards',
  'provider_instances',
  'products',
  'product_variants',
  'promo_codes',
  'campaigns',
  'telegram_admins',
  'orders',
  'subscriptions',
  'free_trials',
  'receipts',
  'receipt_admin_messages',
  'wallet_transactions',
  'promo_redemptions',
  'admin_sessions',
  'admin_login_attempts',
  'audit_logs',
  'system_logs',
  'user_messages',
  'health_snapshots',
  'system_incidents',
  'processed_telegram_updates',
  '__drizzle_migrations',
  'cf_receipt_blobs',
] as const;

export const CF_EXTRA_DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS \`cf_totp_challenges\` (
  \`token\` text PRIMARY KEY NOT NULL,
  \`admin_id\` integer NOT NULL,
  \`expires_at\` integer NOT NULL,
  \`attempts\` integer NOT NULL DEFAULT 0,
  \`invalidated\` integer NOT NULL DEFAULT 0,
  \`created_at\` integer NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS \`idx_cf_totp_exp\` ON \`cf_totp_challenges\` (\`expires_at\`)`,
  `CREATE TABLE IF NOT EXISTS \`cf_receipt_blobs\` (
  \`image_path\` text PRIMARY KEY NOT NULL,
  \`mime_type\` text NOT NULL,
  \`data_base64\` text NOT NULL,
  \`size_bytes\` integer NOT NULL,
  \`created_at\` integer NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS \`__drizzle_migrations\` (
  \`id\` INTEGER PRIMARY KEY AUTOINCREMENT,
  \`hash\` text NOT NULL,
  \`created_at\` numeric
)`,
] as const;

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Uint8Array) {
    return `X'${toHex(val)}'`;
  }
  const s = String(val);
  // Encode multiline or control characters via UTF-8 hex BLOB cast so each statement remains single-line.
  if (/[\r\n\0]/.test(s)) {
    const encoded = new TextEncoder().encode(s);
    return `CAST(X'${toHex(encoded)}' AS TEXT)`;
  }
  return `'${s.replace(/'/g, "''")}'`;
}

export function detectImageMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return 'image/jpeg';
}

function isWordAt(src: string, idx: number, word: string): boolean {
  const end = idx + word.length;
  if (end > src.length) return false;
  if (src.slice(idx, end).toUpperCase() !== word) return false;
  const prev = idx > 0 ? src[idx - 1]! : ' ';
  const next = end < src.length ? src[end]! : ' ';
  return !/[A-Za-z0-9_]/.test(prev) && !/[A-Za-z0-9_]/.test(next);
}

/**
 * Splits a SQLite / D1 dump into individual executable statements,
 * preserving triggers/blocks (BEGIN/CASE ... END) and string literals.
 */
export function splitSqlDumpStatements(sqlText: string): string[] {
  const statements: string[] = [];
  let buf = '';
  let inSingleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;
  let beginDepth = 0;

  for (let i = 0; i < sqlText.length; i += 1) {
    const ch = sqlText[i]!;
    const next = i + 1 < sqlText.length ? sqlText[i + 1]! : '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingleQuote) {
      buf += ch;
      if (ch === "'" && next === "'") {
        buf += next;
        i += 1;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      buf += ch;
      continue;
    }

    if (isWordAt(sqlText, i, 'BEGIN') || isWordAt(sqlText, i, 'CASE')) {
      beginDepth += 1;
    } else if (isWordAt(sqlText, i, 'END') && beginDepth > 0) {
      beginDepth -= 1;
    }

    if (ch === ';' && beginDepth === 0) {
      const trimmed = buf.trim();
      if (trimmed) statements.push(trimmed);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) statements.push(tail);
  return statements;
}
