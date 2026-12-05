import { and, desc, eq, like, lt, or, sql, type SQL } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { redactLogValue, scrubSecretString, type LogLevel, type StructuredLogEntry } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { systemLogs } from '../db/schema.js';

const MAX_SYSTEM_LOGS = 3000;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

export class SystemLogService {
  private writesSincePrune = 0;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
  ) {}

  writeEntry(entry: StructuredLogEntry): void {
    if (!this.sqlite.open) return;
    try {
      const meta = entry.meta ?? {};
      const userIdRaw = meta.userId ?? meta.fromId;
      const orderIdRaw = meta.orderId;
      const providerRaw = meta.providerKey;
      const userId =
        typeof userIdRaw === 'number' && Number.isInteger(userIdRaw) ? userIdRaw : null;
      const orderId =
        typeof orderIdRaw === 'number' && Number.isInteger(orderIdRaw) ? orderIdRaw : null;
      const providerKey = typeof providerRaw === 'string' ? providerRaw.slice(0, 60) : null;
      const createdAt = Date.parse(entry.ts) || Date.now();

      this.db
        .insert(systemLogs)
        .values({
          level: entry.level,
          module: scrubSecretString(entry.module).slice(0, 120),
          message: scrubSecretString(entry.msg).slice(0, 500),
          reqId: entry.reqId ?? null,
          userId,
          orderId,
          providerKey,
          metaJson: JSON.stringify(redactLogValue(meta)),
          createdAt,
        })
        .run();

      this.writesSincePrune += 1;
      if (this.writesSincePrune >= 100) {
        this.writesSincePrune = 0;
        this.prune();
      }
    } catch {
      // Safe no-op during shutdown or pre-migration checks
    }
  }

  recordEvent(input: {
    level: LogLevel;
    module: string;
    message: string;
    reqId?: string;
    userId?: number;
    orderId?: number;
    providerKey?: string;
    meta?: Record<string, unknown>;
  }): void {
    this.writeEntry({
      ts: new Date().toISOString(),
      level: input.level,
      reqId: input.reqId,
      module: input.module,
      msg: input.message,
      meta: {
        ...(input.meta ?? {}),
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        ...(input.orderId !== undefined ? { orderId: input.orderId } : {}),
        ...(input.providerKey !== undefined ? { providerKey: input.providerKey } : {}),
      },
    });
  }

  prune(): void {
    if (!this.sqlite.open) return;
    try {
      const cutoff = Date.now() - RETENTION_MS;
      this.db.delete(systemLogs).where(lt(systemLogs.createdAt, cutoff)).run();
      const totalRow = this.db
        .select({ total: sql<number>`count(*)` })
        .from(systemLogs)
        .get();
      if ((totalRow?.total ?? 0) > MAX_SYSTEM_LOGS) {
        this.sqlite
          .prepare(
            `DELETE FROM system_logs WHERE id NOT IN (SELECT id FROM system_logs ORDER BY id DESC LIMIT ?)`,
          )
          .run(MAX_SYSTEM_LOGS);
      }
    } catch {
      // Ignore pruning errors
    }
  }

  list(params: {
    level?: LogLevel;
    module?: string;
    q?: string;
    userId?: number;
    limit?: number;
    offset?: number;
  } = {}) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 80));
    const offset = Math.max(0, params.offset ?? 0);
    const conds: SQL[] = [];

    if (params.level) {
      conds.push(eq(systemLogs.level, params.level));
    }
    if (params.module?.trim()) {
      conds.push(like(systemLogs.module, `%${params.module.trim()}%`));
    }
    if (params.userId && Number.isInteger(params.userId)) {
      conds.push(eq(systemLogs.userId, params.userId));
    }
    if (params.q?.trim()) {
      const term = `%${params.q.trim()}%`;
      const qCond = or(
        like(systemLogs.message, term),
        like(systemLogs.module, term),
        like(systemLogs.metaJson, term),
      );
      if (qCond) conds.push(qCond);
    }

    const base = this.db.select().from(systemLogs);
    const filtered = conds.length > 0 ? base.where(and(...conds)) : base;
    return filtered
      .orderBy(desc(systemLogs.createdAt), desc(systemLogs.id))
      .limit(limit)
      .offset(offset)
      .all();
  }

  getSummaryCounts() {
    const rows = this.db
      .select({
        level: systemLogs.level,
        cnt: sql<number>`count(*)`,
      })
      .from(systemLogs)
      .groupBy(systemLogs.level)
      .all();
    const out = { info: 0, warn: 0, error: 0 };
    for (const r of rows) {
      if (r.level === 'info' || r.level === 'warn' || r.level === 'error') {
        out[r.level] = r.cnt;
      }
    }
    return out;
  }
}
