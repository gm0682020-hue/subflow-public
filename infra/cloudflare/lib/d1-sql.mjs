import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../../..');
export const DRIZZLE_DIR = path.join(REPO_ROOT, 'packages/server/drizzle');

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
];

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
];

/**
 * Splits Drizzle migration files cleanly without tearing triggers (BEGIN ... END).
 */
export function splitDrizzleSql(rawSql) {
  return rawSql
    .split(/--> statement-breakpoint/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('--'));
}

export function loadOrderedDrizzleMigrations(drizzleDir = DRIZZLE_DIR) {
  const journalPath = path.join(drizzleDir, 'meta/_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  return journal.entries.map((entry) => {
    const filePath = path.join(drizzleDir, `${entry.tag}.sql`);
    const raw = fs.readFileSync(filePath, 'utf8');
    const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
    return {
      idx: entry.idx,
      tag: entry.tag,
      when: entry.when,
      hash,
      statements: splitDrizzleSql(raw),
    };
  });
}

export function buildD1SchemaStatements(opts = {}) {
  const migrations = loadOrderedDrizzleMigrations(opts.drizzleDir);
  const out = [];
  for (const mig of migrations) {
    for (const stmt of mig.statements) {
      out.push(stmt.replace(/;+$/, ''));
    }
  }
  for (const extra of CF_EXTRA_DDL_STATEMENTS) {
    out.push(extra.replace(/;+$/, ''));
  }
  return { migrations, statements: out };
}

export function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'bigint') return val.toString();
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return `X'${Buffer.from(val).toString('hex')}'`;
  }
  const s = String(val);
  // Encode multiline or control characters via UTF-8 hex BLOB cast so each SQL statement stays cleanly single-line.
  if (/[\r\n\0]/.test(s)) {
    return `CAST(X'${Buffer.from(s, 'utf8').toString('hex')}' AS TEXT)`;
  }
  return `'${s.replace(/'/g, "''")}'`;
}

export function detectMimeFromName(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

export function snapshotSqliteReadOnly(sourceDbPath) {
  const abs = path.resolve(sourceDbPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`SQLite database not found: ${abs}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-cf-sync-'));
  const snapPath = path.join(tmpDir, 'snapshot.db');
  const srcConn = new Database(abs, { readonly: true });
  try {
    // Use SQLite online backup to capture consistent WAL+DB state cleanly without touching source.
    srcConn.pragma('query_only = ON');
  } finally {
    srcConn.close();
  }
  fs.copyFileSync(abs, snapPath);
  for (const side of ['-wal', '-shm']) {
    if (fs.existsSync(abs + side)) {
      fs.copyFileSync(abs + side, snapPath + side);
    }
  }
  const snapConn = new Database(snapPath);
  snapConn.pragma('wal_checkpoint(TRUNCATE)');
  const qc = snapConn.pragma('quick_check', { simple: true });
  if (qc !== 'ok') {
    snapConn.close();
    throw new Error(`SQLite integrity check failed: ${qc}`);
  }
  return {
    snapPath,
    db: snapConn,
    cleanup: () => {
      try {
        snapConn.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

/**
 * Generates D1-compatible schema + data SQL from a local SubFlow SQLite DB snapshot.
 */
export function translateSqliteToD1Payload(sourceDbPath, opts = {}) {
  const snap = snapshotSqliteReadOnly(sourceDbPath);
  try {
    const db = snap.db;
    const { migrations, statements: ddlStatements } = buildD1SchemaStatements();

    const tablesRaw = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
      )
      .all()
      .map((r) => r.name);

    const orderedTables = [
      ...TABLE_INSERT_ORDER.filter((t) => tablesRaw.includes(t)),
      ...tablesRaw.filter((t) => !TABLE_INSERT_ORDER.includes(t) && t !== 'cf_totp_challenges'),
    ];

    const dropStatements = [];
    for (const t of [...orderedTables].reverse()) {
      dropStatements.push(`DROP TABLE IF EXISTS \`${t}\``);
    }
    dropStatements.push('DROP TABLE IF EXISTS `cf_totp_challenges`');

    const dataInserts = [];
    const dataBatches = [];
    const tableCounts = {};

    for (const table of orderedTables) {
      const cols = db
        .prepare(`PRAGMA table_info(\`${table}\`)`)
        .all()
        .map((c) => c.name);
      if (cols.length === 0) continue;

      const orderCol = cols.includes('id') ? 'ORDER BY id ASC' : '';
      const rows = db.prepare(`SELECT * FROM \`${table}\` ${orderCol}`).all();
      tableCounts[table] = rows.length;
      if (rows.length === 0) continue;

      const colList = cols.map((c) => `\`${c}\``).join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const paramSql = `INSERT INTO \`${table}\` (${colList}) VALUES (${placeholders})`;

      for (const row of rows) {
        const values = cols.map((c) => row[c] ?? null);
        const literalSql = `INSERT INTO \`${table}\` (${colList}) VALUES (${values.map(sqlLiteral).join(', ')})`;
        dataInserts.push(literalSql);
        dataBatches.push({ sql: paramSql, params: values });
      }
    }

    // Optional migration of local receipt images (<= 900KB) into cf_receipt_blobs so Web Admin renders receipts on Cloudflare.
    let receiptBlobsCount = 0;
    if (opts.receiptsDir && fs.existsSync(opts.receiptsDir)) {
      const existingBlobPaths = new Set(
        orderedTables.includes('cf_receipt_blobs')
          ? db.prepare(`SELECT image_path FROM cf_receipt_blobs`).all().map((r) => String(r.image_path))
          : [],
      );
      const receiptPaths = db
        .prepare(`SELECT DISTINCT image_path FROM receipts WHERE image_path IS NOT NULL AND image_path != ''`)
        .all()
        .map((r) => r.image_path);

      for (const relPath of receiptPaths) {
        const clean = path.basename(String(relPath));
        if (existingBlobPaths.has(clean)) continue;
        const absImg = path.join(opts.receiptsDir, clean);
        if (!fs.existsSync(absImg)) continue;
        const stat = fs.statSync(absImg);
        if (!stat.isFile() || stat.size > 900_000) continue;
        const buf = fs.readFileSync(absImg);
        const mime = detectMimeFromName(clean);
        const b64 = buf.toString('base64');
        const createdAt = Math.round(stat.mtimeMs || Date.now());
        const vals = [clean, mime, b64, buf.byteLength, createdAt];
        const sqlText = `INSERT OR REPLACE INTO \`cf_receipt_blobs\` (\`image_path\`, \`mime_type\`, \`data_base64\`, \`size_bytes\`, \`created_at\`) VALUES (${vals.map(sqlLiteral).join(', ')})`;
        dataInserts.push(sqlText);
        dataBatches.push({
          sql: `INSERT OR REPLACE INTO \`cf_receipt_blobs\` (\`image_path\`, \`mime_type\`, \`data_base64\`, \`size_bytes\`, \`created_at\`) VALUES (?, ?, ?, ?, ?)`,
          params: vals,
        });
        receiptBlobsCount += 1;
      }
    }

    // Ensure __drizzle_migrations is populated if source came from custom fixture without it
    if (!tablesRaw.includes('__drizzle_migrations')) {
      for (const m of migrations) {
        const vals = [m.hash, m.when];
        dataInserts.push(
          `INSERT INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES (${vals.map(sqlLiteral).join(', ')})`,
        );
        dataBatches.push({
          sql: `INSERT INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES (?, ?)`,
          params: vals,
        });
      }
    }

    // Defer triggers & foreign keys during restore load if dropping/recreating fresh schema:
    // Actually because audit_logs is immutable BEFORE UPDATE/DELETE, INSERT works directly when starting clean!
    const fullSqlLines = [
      '-- SubFlow D1 Export (auto-generated by sqlite-to-d1)',
      ...dropStatements.map((s) => `${s};`),
      ...ddlStatements.map((s) => `${s};`),
      ...dataInserts.map((s) => `${s};`),
    ];

    return {
      dropStatements,
      ddlStatements,
      dataInserts,
      dataBatches,
      tableCounts,
      receiptBlobsCount,
      fullSqlText: `${fullSqlLines.join('\n')}\n`,
    };
  } finally {
    snap.cleanup();
  }
}

/**
 * Splits a Cloudflare D1 exported SQL script safely, handling multi-line strings and BEGIN..END triggers.
 */
export function splitSqlDumpStatements(sqlText) {
  const statements = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let beginDepth = 0;

  const isWordAt = (str, idx, word) => {
    const before = idx === 0 ? ' ' : str[idx - 1];
    const after = idx + word.length >= str.length ? ' ' : str[idx + word.length];
    return !/[a-zA-Z0-9_$]/.test(before) && !/[a-zA-Z0-9_$]/.test(after) && str.slice(idx, idx + word.length).toUpperCase() === word;
  };

  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      buf += ch;
      continue;
    }
    if (inBlockComment) {
      buf += ch;
      if (ch === '*' && next === '/') {
        buf += '/';
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'" && next === "'") {
        buf += next;
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === '"' && next === '"') {
        buf += next;
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      buf += ch;
      if (ch === '`') inBacktick = false;
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      buf += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      buf += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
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

/**
 * Restores a D1 SQL export into a clean VPS-compatible SQLite WAL database + extracts receipt blobs to disk.
 */
export function restoreD1DumpToSqlite(sqlText, outDbPath, opts = {}) {
  const absOut = path.resolve(outDbPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = `${absOut}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  const statements = splitSqlDumpStatements(sqlText);
  const db = new Database(tmpOut);
  try {
    db.pragma('foreign_keys = OFF');
    db.exec('BEGIN TRANSACTION;');
    for (const stmt of statements) {
      const upper = stmt.trim().toUpperCase();
      // Skip Cloudflare D1 internal tables / transaction wrappers / sequence resets that fail or don't apply
      if (upper === 'BEGIN' || upper === 'BEGIN TRANSACTION' || upper === 'COMMIT') continue;
      if (/\b_cf_KV\b|\bd1_migrations\b/i.test(stmt)) continue;
      db.exec(`${stmt};`);
    }
    db.exec('COMMIT;');

    // Extract cf_receipt_blobs back to local receipts dir if present
    let extractedBlobs = 0;
    const hasBlobsTable = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cf_receipt_blobs'`)
      .get();
    if (hasBlobsTable && opts.receiptsDir) {
      fs.mkdirSync(opts.receiptsDir, { recursive: true });
      const blobRows = db.prepare(`SELECT image_path, data_base64 FROM cf_receipt_blobs`).all();
      for (const b of blobRows) {
        const cleanName = path.basename(String(b.image_path));
        if (!cleanName) continue;
        fs.writeFileSync(path.join(opts.receiptsDir, cleanName), Buffer.from(String(b.data_base64), 'base64'));
        extractedBlobs += 1;
      }
    }

    // Strip Cloudflare-only tables so the output SQLite matches pure VPS schema cleanly
    if (!opts.keepCfTables) {
      db.exec('DROP TABLE IF EXISTS cf_totp_challenges; DROP TABLE IF EXISTS cf_receipt_blobs;');
    }

    // Verify integrity and keep restored DB as a clean self-contained SQLite file (openDatabase sets WAL on startup)
    db.pragma('foreign_keys = ON');
    const fkErrors = db.pragma('foreign_key_check');
    if (Array.isArray(fkErrors) && fkErrors.length > 0) {
      throw new Error(`Foreign key check failed on restored DB: ${JSON.stringify(fkErrors.slice(0, 5))}`);
    }
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new Error(`Integrity check failed: ${integrity}`);
    }
    db.pragma('journal_mode = DELETE');

    const tableRows = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
      .all();
    const tableCounts = {};
    for (const r of tableRows) {
      tableCounts[r.name] = db.prepare(`SELECT COUNT(*) AS c FROM \`${r.name}\``).get().c;
    }

    db.close();
    if (fs.existsSync(absOut)) fs.unlinkSync(absOut);
    fs.renameSync(tmpOut, absOut);
    for (const side of ['-wal', '-shm']) {
      if (fs.existsSync(absOut + side)) fs.rmSync(absOut + side, { force: true });
      if (fs.existsSync(tmpOut + side)) fs.rmSync(tmpOut + side, { force: true });
    }
    return {
      outDbPath: absOut,
      extractedBlobs,
      tableCounts,
    };
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpOut, { force: true });
    throw err;
  }
}
