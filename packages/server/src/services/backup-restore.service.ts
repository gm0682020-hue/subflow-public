import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type Database from 'better-sqlite3';
import { logger } from '../core/logging/logger.js';
import { openDatabase } from '../db/index.js';
import { DEFAULT_MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { seedDatabase, type SeedOptions } from '../db/seed.js';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const OPENSSL_SALTED_HEADER = Buffer.from('Salted__', 'ascii');
const MAX_UPLOAD_BYTES = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

export interface RestorableBackupEntry {
  name: string;
  fullPath: string;
  category: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual';
  sizeBytes: number;
  modifiedAtMs: number;
  restorable: boolean;
  reason?: string;
}

export interface BackupRestoreResult {
  ok: true;
  sourceType: 'latest' | 'file' | 'upload';
  sourceName: string;
  preRestoreBackupPath: string | null;
  rebuiltToLatestBuild: true;
  migrationsBefore: number;
  migrationsAfter: number;
  migrationsApplied: number;
  swapScheduled: boolean;
  counts: {
    users: number;
    orders: number;
    subscriptions: number;
    products: number;
    panels: number;
    transactions: number;
    userMessages: number;
  };
}

export class BackupRestoreError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: 400 | 404 | 409 | 413 = 400,
  ) {
    super(message);
    this.name = 'BackupRestoreError';
  }
}

function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function removeSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      try {
        fs.unlinkSync(sidecar);
      } catch {
        // ignore cleanup race
      }
    }
  }
}

export function applyPendingRestoreIfPresent(dbPath: string): boolean {
  if (!dbPath || dbPath === ':memory:') return false;
  const pendingPath = `${dbPath}.pending-restore`;
  if (!fs.existsSync(pendingPath)) return false;

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  removeSidecars(dbPath);
  try {
    fs.renameSync(pendingPath, dbPath);
  } catch {
    fs.copyFileSync(pendingPath, dbPath);
    fs.unlinkSync(pendingPath);
  }
  removeSidecars(dbPath);
  try {
    fs.chmodSync(dbPath, 0o640);
  } catch {
    // ignore on platforms/filesystems without POSIX modes
  }
  return true;
}

export class BackupRestoreService {
  private restoreInFlight = false;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly dbPath: string,
    private readonly opts: {
      backupDir?: string;
      seedOptions?: SeedOptions;
      migrationsFolder?: string;
      scheduleDatabaseSwap?: (stagedCleanDbPath: string) => void;
    } = {},
  ) {}

  getCandidateDirs(): string[] {
    const configuredDir = this.opts.backupDir?.trim() || process.env.BACKUP_DIR?.trim() || '';
    return Array.from(
      new Set([
        ...(configuredDir ? [configuredDir] : []),
        ...(this.dbPath && this.dbPath !== ':memory:'
          ? [path.join(path.dirname(this.dbPath), 'backups')]
          : []),
        path.resolve('data', 'backups'),
      ]),
    ).filter((d) => fs.existsSync(d));
  }

  listRestorableBackups(): RestorableBackupEntry[] {
    const entries: RestorableBackupEntry[] = [];
    const seen = new Set<string>();

    const walk = (
      dir: string,
      prefix: string,
      depth: number,
      cat: RestorableBackupEntry['category'],
    ) => {
      if (depth > 3) return;
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of items) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (seen.has(full)) continue;
        seen.add(full);
        if (entry.isDirectory()) {
          const nextCat: RestorableBackupEntry['category'] =
            entry.name.startsWith('pre-restore')
              ? 'pre-restore'
              : entry.name.startsWith('pre-')
                ? 'pre-deploy'
                : entry.name === 'manual'
                  ? 'manual'
                  : cat;
          walk(full, prefix ? `${prefix}/${entry.name}` : entry.name, depth + 1, nextCat);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!/\.(db|sqlite|sqlite3|gz|enc)$/i.test(entry.name)) continue;
        if (/(\.pending-restore|-wal|-shm|-journal)$/i.test(entry.name)) continue;

        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
          if (st.isSymbolicLink()) continue;
        } catch {
          continue;
        }
        const relName = prefix ? `${prefix}/${entry.name}` : entry.name;
        const resolvedCat: RestorableBackupEntry['category'] =
          relName.includes('pre-restore')
            ? 'pre-restore'
            : relName.includes('pre-')
              ? 'pre-deploy'
              : cat;
        const encrypted = /\.enc$/i.test(entry.name);
        entries.push({
          name: relName,
          fullPath: full,
          category: resolvedCat,
          sizeBytes: st.size,
          modifiedAtMs: st.mtimeMs,
          restorable: !encrypted && st.size >= 100 && st.size <= MAX_UPLOAD_BYTES,
          ...(encrypted ? { reason: 'فایل رمزنگاری‌شده (.enc) نیازمند رمزگشایی قبلی است.' } : {}),
        });
      }
    };

    for (const dir of this.getCandidateDirs()) {
      walk(dir, '', 0, 'scheduled');
    }
    entries.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs);
    return entries;
  }

  findLatestAutoBackup(): RestorableBackupEntry | null {
    const all = this.listRestorableBackups().filter((b) => b.restorable);
    return all.find((b) => b.category !== 'pre-restore') ?? all[0] ?? null;
  }

  private resolveSafeBackupFile(relativeName: string): RestorableBackupEntry {
    const normalizedReq = relativeName.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!normalizedReq || normalizedReq.includes('..')) {
      throw new BackupRestoreError('INVALID_BACKUP_NAME', 'نام فایل بکاپ نامعتبر است.', 400);
    }

    const catalog = this.listRestorableBackups();
    const matched = catalog.find((entry) => entry.name === normalizedReq);
    if (!matched) {
      throw new BackupRestoreError('BACKUP_NOT_FOUND', 'فایل بکاپ انتخاب‌شده یافت نشد.', 404);
    }
    if (!matched.restorable) {
      throw new BackupRestoreError(
        'BACKUP_NOT_RESTORABLE',
        matched.reason || 'این فایل بکاپ قابل بازگردانی مستقیم نیست.',
        400,
      );
    }

    const insideCandidate = this.getCandidateDirs().some((base) => {
      const rel = path.relative(path.resolve(base), path.resolve(matched.fullPath));
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (!insideCandidate) {
      throw new BackupRestoreError('INVALID_BACKUP_PATH', 'مسیر فایل بکاپ خارج از پوشه مجاز است.', 400);
    }
    return matched;
  }

  private resolveWritablePreRestoreDir(): string {
    const candidates: string[] = [];
    const configuredDir = this.opts.backupDir?.trim() || process.env.BACKUP_DIR?.trim() || '';
    if (configuredDir) {
      candidates.push(path.join(configuredDir, 'pre-restore'));
    }
    if (this.dbPath && this.dbPath !== ':memory:') {
      candidates.push(path.join(path.dirname(this.dbPath), 'backups', 'pre-restore'));
    }
    candidates.push(path.join(os.tmpdir(), 'subflow-pre-restore'));

    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return dir;
      } catch {
        // try next fallback directory
      }
    }
    throw new BackupRestoreError(
      'BACKUP_DIR_UNWRITABLE',
      'مسیر قابل نوشتن برای ذخیره نسخه پشتیبان امن پیش از بازگردانی یافت نشد.',
      400,
    );
  }

  private resolveWritableStageDir(): string {
    const candidates: string[] = [];
    if (this.dbPath && this.dbPath !== ':memory:') {
      candidates.push(path.dirname(this.dbPath));
    }
    candidates.push(os.tmpdir());
    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return dir;
      } catch {
        // fallback to os.tmpdir
      }
    }
    return os.tmpdir();
  }

  private prepareStageFromBytes(
    rawBytes: Buffer,
    sourceLabel: string,
    adminUserId: number | null,
    meta: { ipAddress?: string; userAgent?: string },
  ) {
    if (!rawBytes || rawBytes.length < 100) {
      throw new BackupRestoreError('EMPTY_OR_INVALID_FILE', 'فایل بکاپ خالی یا ناقص است.', 400);
    }
    if (rawBytes.length > MAX_UPLOAD_BYTES) {
      throw new BackupRestoreError('FILE_TOO_LARGE', 'حجم فایل بکاپ از سقف ۱۲۸ مگابایت بیشتر است.', 413);
    }
    if (
      rawBytes.length >= OPENSSL_SALTED_HEADER.length &&
      rawBytes.subarray(0, OPENSSL_SALTED_HEADER.length).equals(OPENSSL_SALTED_HEADER)
    ) {
      throw new BackupRestoreError(
        'ENCRYPTED_BACKUP_UNSUPPORTED',
        'فایل بکاپ رمزنگاری‌شده است؛ ابتدا آن را رمزگشایی کرده و فایل .db یا .db.gz را آپلود کنید.',
        400,
      );
    }

    let dbBytes = rawBytes;
    if (isGzipBuffer(rawBytes)) {
      try {
        dbBytes = zlib.gunzipSync(rawBytes, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
      } catch {
        throw new BackupRestoreError(
          'INVALID_GZIP',
          'فایل فشرده (.gz) معتبر نیست یا هنگام دانلود/آپلود آسیب دیده است.',
          400,
        );
      }
    }

    if (
      dbBytes.length < SQLITE_HEADER.length ||
      !dbBytes.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)
    ) {
      throw new BackupRestoreError(
        'INVALID_SQLITE',
        'فایل انتخاب‌شده یک دیتابیس معتبر SQLite نیست (پشتیبانی از .db، .sqlite، .sqlite3 و .gz).',
        400,
      );
    }

    const stageDir = this.resolveWritableStageDir();
    const stagePath = path.join(
      stageDir,
      `.subflow-restore-stage-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.db`,
    );

    fs.writeFileSync(stagePath, dbBytes, { mode: 0o600 });
    let stageConn: ReturnType<typeof openDatabase> | null = null;
    try {
      stageConn = openDatabase(stagePath);
      const integrity = stageConn.sqlite.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new BackupRestoreError(
          'CORRUPT_SQLITE',
          `بررسی سلامت دیتابیس بکاپ ناموفق بود: ${String(integrity)}`,
          400,
        );
      }

      const tableRows = stageConn.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const tables = new Set(tableRows.map((r) => r.name));
      if (
        !tables.has('users') ||
        !tables.has('settings') ||
        (!tables.has('products') && !tables.has('orders') && !tables.has('subscriptions'))
      ) {
        throw new BackupRestoreError(
          'NOT_SUBFLOW_BACKUP',
          'این فایل SQLite مربوط به ساختار دیتابیس SubFlow نیست.',
          400,
        );
      }

      const countMigrations = () => {
        try {
          const row = stageConn!.sqlite
            .prepare('SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"')
            .get() as { cnt: number } | undefined;
          return Number(row?.cnt ?? 0);
        } catch {
          return 0;
        }
      };

      const migrationsBefore = countMigrations();
      runMigrations(stageConn.db, this.opts.migrationsFolder ?? DEFAULT_MIGRATIONS_DIR);
      seedDatabase(stageConn.db, this.opts.seedOptions ?? {});
      const migrationsAfter = countMigrations();
      const migrationsApplied = Math.max(0, migrationsAfter - migrationsBefore);

      const safeCount = (tableName: string): number => {
        try {
          const r = stageConn!.sqlite
            .prepare(`SELECT COUNT(*) AS cnt FROM "${tableName}"`)
            .get() as { cnt: number } | undefined;
          return Number(r?.cnt ?? 0);
        } catch {
          return 0;
        }
      };

      const counts = {
        users: safeCount('users'),
        orders: safeCount('orders'),
        subscriptions: safeCount('subscriptions'),
        products: safeCount('products'),
        panels: safeCount('provider_instances'),
        transactions: safeCount('transactions'),
        userMessages: safeCount('user_messages'),
      };

      // Record an audit marker inside the restored DB itself without tripping foreign keys
      try {
        let validActorId: number | null = null;
        if (adminUserId !== null) {
          const actor = stageConn.sqlite
            .prepare('SELECT id FROM admin_users WHERE id = ?')
            .get(adminUserId) as { id: number } | undefined;
          validActorId = actor?.id ?? null;
        }
        stageConn.sqlite
          .prepare(
            `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            validActorId,
            'system.backup_restore',
            'database',
            sourceLabel.slice(0, 120),
            meta.ipAddress ?? null,
            meta.userAgent ?? null,
            JSON.stringify({
              sourceLabel,
              migrationsBefore,
              migrationsAfter,
              migrationsApplied,
              rebuiltToLatestBuild: true,
              counts,
            }),
            Date.now(),
          );
      } catch {
        // best-effort audit entry inside restored DB
      }

      stageConn.sqlite.pragma('wal_checkpoint(TRUNCATE)');
      stageConn.sqlite.pragma('journal_mode = DELETE');
      stageConn.close();
      stageConn = null;
      removeSidecars(stagePath);

      return {
        stagePath,
        migrationsBefore,
        migrationsAfter,
        migrationsApplied,
        counts,
      };
    } catch (err) {
      if (stageConn) {
        try {
          stageConn.close();
        } catch {
          // ignore close failure
        }
      }
      if (fs.existsSync(stagePath)) {
        try {
          fs.unlinkSync(stagePath);
        } catch {
          // ignore cleanup failure
        }
      }
      removeSidecars(stagePath);
      if (err instanceof BackupRestoreError) throw err;
      throw new BackupRestoreError(
        'STAGE_MIGRATION_FAILED',
        err instanceof Error
          ? `خطا در بازسازی و همگام‌سازی بکاپ با آخرین بیلد: ${err.message}`
          : 'خطا در بازسازی بکاپ با آخرین بیلد.',
        400,
      );
    }
  }

  private async createPreRestoreSnapshot(): Promise<string | null> {
    if (!this.dbPath || this.dbPath === ':memory:') return null;
    const preDir = this.resolveWritablePreRestoreDir();
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
    const prePath = path.join(preDir, `app-pre-restore-${stamp}.db`);
    await this.sqlite.backup(prePath);
    try {
      fs.chmodSync(prePath, 0o600);
    } catch {
      // ignore chmod on unsupported fs
    }
    const { sqlite: checkSqlite, close } = openDatabase(prePath);
    try {
      const checkRes = checkSqlite.pragma('integrity_check', { simple: true });
      if (checkRes !== 'ok') {
        throw new Error(`Pre-restore backup integrity failed: ${String(checkRes)}`);
      }
    } finally {
      close();
    }
    removeSidecars(prePath);
    return prePath;
  }

  private async executeRestore(params: {
    sourceType: 'latest' | 'file' | 'upload';
    sourceName: string;
    bytes: Buffer;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    if (this.restoreInFlight) {
      throw new BackupRestoreError(
        'RESTORE_IN_PROGRESS',
        'فرآیند بازگردانی دیگری هم‌اکنون در حال اجرا است. چند لحظه صبر کنید.',
        409,
      );
    }
    this.restoreInFlight = true;
    let stagedPath: string | null = null;
    try {
      const staged = this.prepareStageFromBytes(
        params.bytes,
        params.sourceName,
        params.adminUserId,
        params.meta,
      );
      stagedPath = staged.stagePath;

      const preRestoreBackupPath = await this.createPreRestoreSnapshot();

      const swapScheduled = Boolean(this.opts.scheduleDatabaseSwap);
      if (this.opts.scheduleDatabaseSwap) {
        this.opts.scheduleDatabaseSwap(staged.stagePath);
        stagedPath = null; // ownership transferred to swapper
      }

      logger.info('backup', 'Prepared verified backup restore upgraded to latest build', {
        sourceType: params.sourceType,
        sourceName: params.sourceName,
        migrationsApplied: staged.migrationsApplied,
        preRestoreBackupPath,
        swapScheduled,
      });

      return {
        ok: true,
        sourceType: params.sourceType,
        sourceName: params.sourceName,
        preRestoreBackupPath,
        rebuiltToLatestBuild: true,
        migrationsBefore: staged.migrationsBefore,
        migrationsAfter: staged.migrationsAfter,
        migrationsApplied: staged.migrationsApplied,
        swapScheduled,
        counts: staged.counts,
      };
    } finally {
      if (stagedPath && fs.existsSync(stagedPath)) {
        try {
          fs.unlinkSync(stagedPath);
        } catch {
          // ignore
        }
        removeSidecars(stagedPath);
      }
      this.restoreInFlight = false;
    }
  }

  async restoreFromLatest(params: {
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const latest = this.findLatestAutoBackup();
    if (!latest) {
      throw new BackupRestoreError(
        'NO_BACKUP_FOUND',
        'هیچ فایل بکاپ قابل بازگردانی روی سرور یافت نشد.',
        404,
      );
    }
    const bytes = fs.readFileSync(latest.fullPath);
    return this.executeRestore({
      sourceType: 'latest',
      sourceName: latest.name,
      bytes,
      adminUserId: params.adminUserId,
      meta: params.meta,
    });
  }

  async restoreFromNamedFile(params: {
    fileName: string;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const target = this.resolveSafeBackupFile(params.fileName);
    const bytes = fs.readFileSync(target.fullPath);
    return this.executeRestore({
      sourceType: 'file',
      sourceName: target.name,
      bytes,
      adminUserId: params.adminUserId,
      meta: params.meta,
    });
  }

  async restoreFromUploadedBuffer(params: {
    bytes: Buffer;
    fileName: string;
    adminUserId: number | null;
    meta: { ipAddress?: string; userAgent?: string };
  }): Promise<BackupRestoreResult> {
    const safeName = path.basename(params.fileName || 'manual-backup.db').slice(0, 120) || 'manual-backup.db';
    return this.executeRestore({
      sourceType: 'upload',
      sourceName: safeName,
      bytes: params.bytes,
      adminUserId: params.adminUserId,
      meta: params.meta,
    });
  }
}
