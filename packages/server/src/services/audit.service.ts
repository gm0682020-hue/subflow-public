import { and, desc, eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/index.js';
import { auditLogs } from '../db/schema.js';

export interface AuditWriteInput {
  adminUserId?: number | null;
  action: string;
  targetType: string;
  targetId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  before?: unknown;
  after?: unknown;
  payload?: unknown;
}

export class AuditService {
  constructor(private readonly db: AppDatabase) {}

  record(input: AuditWriteInput, targetDb: AppDatabase = this.db): void {
    targetDb
      .insert(auditLogs)
      .values({
        adminUserId: input.adminUserId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        beforeJson: input.before !== undefined ? JSON.stringify(input.before) : null,
        afterJson: input.after !== undefined ? JSON.stringify(input.after) : null,
        payloadJson: JSON.stringify(input.payload ?? {}),
        createdAt: Date.now(),
      })
      .run();
  }

  list(params: { limit?: number; offset?: number; action?: string } = {}) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 50));
    const offset = Math.max(0, params.offset ?? 0);
    if (params.action) {
      return this.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.action, params.action)))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(limit)
        .offset(offset)
        .all();
    }
    return this.db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(limit)
      .offset(offset)
      .all();
  }
}
