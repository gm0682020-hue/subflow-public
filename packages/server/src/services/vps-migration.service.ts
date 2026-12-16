import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import {
  CF_EXTRA_DDL_STATEMENTS,
  TABLE_INSERT_ORDER,
  detectImageMimeType,
  splitSqlDumpStatements,
  sqlLiteral,
} from '../db/d1-bridge-core.js';
import { DEFAULT_MIGRATIONS_DIR } from '../db/migrate.js';
import {
  BackupRestoreError,
  BackupRestoreService,
  type BackupRestoreResult,
} from './backup-restore.service.js';

const MAX_IMPORT_RAW_BYTES = 128 * 1024 * 1024;
const MAX_RECEIPT_BLOB_BYTES = 900_000;
const CF_ID_RE = /^[a-f0-9-]{16,64}$/i;

export interface MigrationStatusPayload {
  runtime: 'vps' | 'cloudflare';
  totalRows: number;
  tableCounts: Record<string, number>;
  receiptBlobsCount: number;
  receiptsBytes: number;
  dbSizeBytes: number;
  supportsDirectCloudflareSync: boolean;
}

export interface CloudflareTargetInput {
  accountId: string;
  databaseId: string;
  apiToken: string;
  includeReceipts?: boolean;
}

function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function loadDdlStatements(): {
  ddlStatements: string[];
  migrations: Array<{ hash: string; when: number }>;
} {
  const journalPath = path.join(DEFAULT_MIGRATIONS_DIR, 'meta/_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ tag: string; when: number }>;
  };
  const ddlStatements: string[] = [];
  const migrations: Array<{ hash: string; when: number }> = [];

  for (const entry of journal.entries) {
    const raw = fs.readFileSync(path.join(DEFAULT_MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
    const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
    migrations.push({ hash, when: entry.when });
    for (const part of raw.split(/--> statement-breakpoint/g)) {
      const cleaned = part.trim().replace(/;+$/, '');
      if (cleaned && !cleaned.startsWith('--')) {
        ddlStatements.push(cleaned);
      }
    }
  }
  for (const extra of CF_EXTRA_DDL_STATEMENTS) {
    ddlStatements.push(extra.replace(/;+$/, ''));
  }
  return { ddlStatements, migrations };
}

async function cfApiRequest<T = unknown>(
  apiToken: string,
  method: string,
  apiPath: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiToken}`,
  };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (typeof body === 'string') {
      headers['Content-Type'] = 'text/plain';
      payload = body;
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    method,
    headers,
    body: payload,
  });
  const json = (await res.json().catch(() => null)) as {
    success?: boolean;
    errors?: Array<{ code?: number; message?: string }>;
    result?: T;
  } | null;
  if (!res.ok || !json?.success) {
    const errText = json?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
    throw new BackupRestoreError('CLOUDFLARE_API_ERROR', `خطای ارتباط با Cloudflare: ${errText}`, 400);
  }
  return json.result as T;
}

export class VpsMigrationService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly dbPath: string,
    private readonly receiptsDir: string,
    private readonly backupDir: string,
  ) {}

  getStatus(): MigrationStatusPayload {
    const tablesRaw = (
      this.sqlite
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    const tableCounts: Record<string, number> = {};
    let totalRows = 0;
    for (const t of tablesRaw) {
      const row = this.sqlite.prepare(`SELECT COUNT(*) AS c FROM \`${t}\``).get() as { c: number };
      tableCounts[t] = row.c;
      totalRows += row.c;
    }

    let receiptBlobsCount = 0;
    let receiptsBytes = 0;
    if (this.receiptsDir && fs.existsSync(this.receiptsDir)) {
      for (const name of fs.readdirSync(this.receiptsDir)) {
        const abs = path.join(this.receiptsDir, name);
        try {
          const st = fs.statSync(abs);
          if (st.isFile()) {
            receiptBlobsCount += 1;
            receiptsBytes += st.size;
          }
        } catch {
          // ignore race
        }
      }
    }

    let dbSizeBytes = 0;
    if (this.dbPath && this.dbPath !== ':memory:' && fs.existsSync(this.dbPath)) {
      try {
        dbSizeBytes = fs.statSync(this.dbPath).size;
      } catch {
        // ignore
      }
    }

    return {
      runtime: 'vps',
      totalRows,
      tableCounts,
      receiptBlobsCount,
      receiptsBytes,
      dbSizeBytes,
      supportsDirectCloudflareSync: true,
    };
  }

  async exportD1Sql(opts: { includeReceipts?: boolean } = {}): Promise<{
    sql: string;
    fileName: string;
    tableCounts: Record<string, number>;
    receiptBlobsCount: number;
    statementCount: number;
  }> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-d1-exp-'));
    const snapPath = path.join(tmpDir, 'snap.db');
    let snapDb: Database.Database | null = null;
    try {
      await this.sqlite.backup(snapPath);
      snapDb = new Database(snapPath, { readonly: true });

      const { ddlStatements, migrations } = loadDdlStatements();
      const tablesRaw = (
        snapDb
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
          )
          .all() as Array<{ name: string }>
      ).map((r) => r.name);

      const orderedTables = [
        ...TABLE_INSERT_ORDER.filter((t) => tablesRaw.includes(t)),
        ...tablesRaw.filter(
          (t) =>
            !(TABLE_INSERT_ORDER as readonly string[]).includes(t) &&
            t !== 'cf_totp_challenges',
        ),
      ];

      const dropStatements: string[] = [];
      for (const t of [...orderedTables].reverse()) {
        dropStatements.push(`DROP TABLE IF EXISTS \`${t}\``);
      }
      dropStatements.push('DROP TABLE IF EXISTS `cf_totp_challenges`');

      const dataInserts: string[] = [];
      const tableCounts: Record<string, number> = {};

      for (const table of orderedTables) {
        const cols = (
          snapDb.prepare(`PRAGMA table_info(\`${table}\`)`).all() as Array<{ name: string }>
        ).map((c) => c.name);
        if (cols.length === 0) continue;

        const orderCol = cols.includes('id') ? 'ORDER BY id ASC' : '';
        const rows = snapDb
          .prepare(`SELECT * FROM \`${table}\` ${orderCol}`)
          .all() as Array<Record<string, unknown>>;
        tableCounts[table] = rows.length;
        if (rows.length === 0) continue;

        const colList = cols.map((c) => `\`${c}\``).join(', ');
        for (const row of rows) {
          const vals = cols.map((c) => sqlLiteral(row[c] ?? null)).join(', ');
          dataInserts.push(`INSERT INTO \`${table}\` (${colList}) VALUES (${vals})`);
        }
      }

      let receiptBlobsCount = 0;
      if (opts.includeReceipts !== false && this.receiptsDir && fs.existsSync(this.receiptsDir)) {
        const existing = new Set<string>(
          orderedTables.includes('cf_receipt_blobs')
            ? (
                snapDb.prepare(`SELECT image_path FROM cf_receipt_blobs`).all() as Array<{
                  image_path: string;
                }>
              ).map((r) => String(r.image_path))
            : [],
        );
        const receiptPaths = (
          snapDb
            .prepare(
              `SELECT DISTINCT image_path FROM receipts WHERE image_path IS NOT NULL AND image_path != ''`,
            )
            .all() as Array<{ image_path: string }>
        ).map((r) => r.image_path);

        for (const rel of receiptPaths) {
          const clean = path.basename(String(rel));
          if (!clean || existing.has(clean)) continue;
          const absImg = path.join(this.receiptsDir, clean);
          if (!fs.existsSync(absImg)) continue;
          const st = fs.statSync(absImg);
          if (!st.isFile() || st.size > MAX_RECEIPT_BLOB_BYTES) continue;
          const buf = fs.readFileSync(absImg);
          const mime = detectImageMimeType(clean);
          const vals = [clean, mime, buf.toString('base64'), buf.byteLength, Math.round(st.mtimeMs || Date.now())];
          dataInserts.push(
            `INSERT OR REPLACE INTO \`cf_receipt_blobs\` (\`image_path\`, \`mime_type\`, \`data_base64\`, \`size_bytes\`, \`created_at\`) VALUES (${vals.map(sqlLiteral).join(', ')})`,
          );
          receiptBlobsCount += 1;
        }
      }

      if (!tablesRaw.includes('__drizzle_migrations')) {
        for (const m of migrations) {
          dataInserts.push(
            `INSERT INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES (${sqlLiteral(m.hash)}, ${sqlLiteral(m.when)})`,
          );
        }
      }

      const allStatements = [...dropStatements, ...ddlStatements, ...dataInserts];
      const sql = `${allStatements.map((s) => `${s};`).join('\n')}\n`;
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
      return {
        sql,
        fileName: `subflow-d1-${stamp}.sql`,
        tableCounts,
        receiptBlobsCount,
        statementCount: allStatements.length,
      };
    } finally {
      if (snapDb) {
        try {
          snapDb.close();
        } catch {
          // ignore
        }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async importD1Sql(opts: {
    bytes: Buffer;
    fileName: string;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult & { extractedReceiptBlobs: number }> {
    let rawBuf = opts.bytes;
    if (isGzipBuffer(rawBuf)) {
      try {
        rawBuf = zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_IMPORT_RAW_BYTES });
      } catch {
        throw new BackupRestoreError('INVALID_GZIP', 'فایل فشرده .sql.gz معتبر نیست یا حجم آن بیش از حد مجاز است.', 400);
      }
    }
    if (rawBuf.byteLength > MAX_IMPORT_RAW_BYTES) {
      throw new BackupRestoreError('FILE_TOO_LARGE', 'حجم فایل SQL از ۱۲۸ مگابایت بیشتر است.', 413);
    }

    const sqlText = rawBuf.toString('utf8');
    const statements = splitSqlDumpStatements(sqlText);
    if (statements.length === 0) {
      throw new BackupRestoreError('EMPTY_SQL', 'فایل SQL ارسالی خالی است.', 400);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-d1-imp-'));
    const tempDbPath = path.join(tmpDir, 'imported.db');
    let tempDb: Database.Database | null = null;
    let extractedReceiptBlobs = 0;

    try {
      tempDb = new Database(tempDbPath);
      tempDb.pragma('foreign_keys = OFF');
      tempDb.exec('BEGIN TRANSACTION;');
      for (const stmt of statements) {
        const upper = stmt.trim().toUpperCase();
        if (upper === 'BEGIN' || upper === 'BEGIN TRANSACTION' || upper === 'COMMIT') continue;
        if (/\b_cf_KV\b|\bd1_migrations\b/i.test(stmt)) continue;
        tempDb.exec(`${stmt};`);
      }
      tempDb.exec('COMMIT;');

      const hasBlobs = tempDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cf_receipt_blobs'`)
        .get();
      if (hasBlobs && this.receiptsDir) {
        fs.mkdirSync(this.receiptsDir, { recursive: true });
        const rows = tempDb
          .prepare(`SELECT image_path, data_base64 FROM cf_receipt_blobs`)
          .all() as Array<{ image_path: string; data_base64: string }>;
        for (const r of rows) {
          const clean = path.basename(String(r.image_path || ''));
          if (!clean) continue;
          fs.writeFileSync(path.join(this.receiptsDir, clean), Buffer.from(String(r.data_base64), 'base64'));
          extractedReceiptBlobs += 1;
        }
      }

      tempDb.exec('DROP TABLE IF EXISTS cf_totp_challenges; DROP TABLE IF EXISTS cf_receipt_blobs;');
      tempDb.pragma('foreign_keys = ON');
      const fkErrs = tempDb.pragma('foreign_key_check') as unknown[];
      if (Array.isArray(fkErrs) && fkErrs.length > 0) {
        throw new BackupRestoreError(
          'FOREIGN_KEY_ERROR',
          `بررسی کلیدهای خارجی روی فایل D1 ناموفق بود (${fkErrs.length} خطا).`,
          400,
        );
      }
      const integrity = tempDb.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new BackupRestoreError('INTEGRITY_ERROR', `بررسی سلامت دیتابیس ناموفق بود: ${String(integrity)}`, 400);
      }
      tempDb.pragma('journal_mode = DELETE');
      tempDb.close();
      tempDb = null;

      const dbBytes = fs.readFileSync(tempDbPath);
      const restoreService = new BackupRestoreService(this.sqlite, this.dbPath, {
        backupDir: this.backupDir,
      });
      const restoreRes = await restoreService.restoreFromUploadedBuffer({
        bytes: dbBytes,
        fileName: opts.fileName.replace(/\.sql(\.gz)?$/i, '.db'),
        adminUserId: opts.adminUserId,
        meta: opts.meta,
      });

      return {
        ...restoreRes,
        extractedReceiptBlobs,
      };
    } catch (err) {
      if (tempDb) {
        try {
          tempDb.close();
        } catch {
          // ignore
        }
      }
      if (err instanceof BackupRestoreError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new BackupRestoreError('D1_IMPORT_FAILED', `خطا در پردازش فایل D1 SQL: ${msg}`, 400);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async pushToCloudflare(input: CloudflareTargetInput): Promise<{
    ok: true;
    databaseId: string;
    tableCounts: Record<string, number>;
    receiptBlobsCount: number;
    statementCount: number;
  }> {
    if (!CF_ID_RE.test(input.accountId) || !CF_ID_RE.test(input.databaseId)) {
      throw new BackupRestoreError('INVALID_CF_ID', 'شناسه Account ID یا D1 Database ID معتبر نیست.', 400);
    }
    const exported = await this.exportD1Sql({ includeReceipts: input.includeReceipts !== false });
    const etag = crypto.createHash('md5').update(exported.sql, 'utf8').digest('hex');

    const init = await cfApiRequest<{
      status: string;
      filename?: string;
      upload_url?: string;
    }>(input.apiToken, 'POST', `/accounts/${input.accountId}/d1/database/${input.databaseId}/import`, {
      action: 'init',
      etag,
    });

    if (init.status !== 'complete') {
      if (init.upload_url) {
        const up = await fetch(init.upload_url, {
          method: 'PUT',
          body: exported.sql,
        });
        if (!up.ok) {
          throw new BackupRestoreError('CF_UPLOAD_FAILED', `آپلود فایل SQL به کلادفلر ناموفق بود (${up.status}).`, 400);
        }
      }
      let state = await cfApiRequest<{
        status: string;
        at_bookmark?: string;
        error?: string;
      }>(input.apiToken, 'POST', `/accounts/${input.accountId}/d1/database/${input.databaseId}/import`, {
        action: 'ingest',
        etag,
        filename: init.filename,
      });
      while (state.status === 'active') {
        await new Promise((r) => setTimeout(r, 1200));
        state = await cfApiRequest<{
          status: string;
          at_bookmark?: string;
          error?: string;
        }>(input.apiToken, 'POST', `/accounts/${input.accountId}/d1/database/${input.databaseId}/import`, {
          action: 'poll',
          current_bookmark: state.at_bookmark,
        });
      }
      if (state.error) {
        throw new BackupRestoreError('CF_IMPORT_FAILED', `ایمپورت در کلادفلر با خطا متوقف شد: ${state.error}`, 400);
      }
    }

    return {
      ok: true,
      databaseId: input.databaseId,
      tableCounts: exported.tableCounts,
      receiptBlobsCount: exported.receiptBlobsCount,
      statementCount: exported.statementCount,
    };
  }

  async pullFromCloudflare(
    input: CloudflareTargetInput & {
      adminUserId: number | null;
      meta: { ipAddress?: string; userAgent?: string };
    },
  ): Promise<BackupRestoreResult & { extractedReceiptBlobs: number }> {
    if (!CF_ID_RE.test(input.accountId) || !CF_ID_RE.test(input.databaseId)) {
      throw new BackupRestoreError('INVALID_CF_ID', 'شناسه Account ID یا D1 Database ID معتبر نیست.', 400);
    }
    let state = await cfApiRequest<{
      status: string;
      at_bookmark?: string;
      result?: { signed_url?: string };
    }>(input.apiToken, 'POST', `/accounts/${input.accountId}/d1/database/${input.databaseId}/export`, {
      output_format: 'polling',
      dump_options: { compatibility: 'd1' },
    });

    while (state.status === 'active') {
      await new Promise((r) => setTimeout(r, 1000));
      state = await cfApiRequest<{
        status: string;
        at_bookmark?: string;
        result?: { signed_url?: string };
      }>(input.apiToken, 'POST', `/accounts/${input.accountId}/d1/database/${input.databaseId}/export`, {
        output_format: 'polling',
        current_bookmark: state.at_bookmark,
      });
    }

    const signedUrl = state.result?.signed_url;
    if (!signedUrl) {
      throw new BackupRestoreError('CF_EXPORT_FAILED', 'کلادفلر لینک دانلود خروجی D1 را برنگرداند.', 400);
    }
    const dlRes = await fetch(signedUrl);
    if (!dlRes.ok) {
      throw new BackupRestoreError('CF_DOWNLOAD_FAILED', `دانلود خروجی D1 ناموفق بود (${dlRes.status}).`, 400);
    }
    const sqlText = await dlRes.text();
    return this.importD1Sql({
      bytes: Buffer.from(sqlText, 'utf8'),
      fileName: `cf-d1-${input.databaseId}.sql`,
      adminUserId: input.adminUserId,
      meta: input.meta,
    });
  }
}
