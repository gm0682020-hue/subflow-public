import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { AppDatabase } from '../db/index.js';
import { adminUsers, auditLogs, telegramAdmins, users } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';

export type TelegramAdminRole = 'super_admin' | 'admin';

export interface ResolvedTelegramAdmin {
  id: number;
  telegramUserId: number | null;
  username: string | null;
  displayName: string | null;
  role: TelegramAdminRole;
  adminUserId: number;
}

export class TelegramAdminService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
  ) {}

  private defaultAdminUserId(): number {
    const first = this.db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(eq(adminUsers.isActive, 1))
      .limit(1)
      .get();
    return first?.id ?? 1;
  }

  bootstrapFromLegacy(adminNotifyChatIds: number[]): void {
    const linkedPanelAdmins = this.db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.isActive, 1))
      .all()
      .filter((a) => typeof a.telegramUserId === 'number' && a.telegramUserId > 0);

    const now = Date.now();
    for (const pa of linkedPanelAdmins) {
      if (!pa.telegramUserId) continue;
      const existing = this.db
        .select()
        .from(telegramAdmins)
        .where(eq(telegramAdmins.telegramUserId, pa.telegramUserId))
        .get();
      if (!existing) {
        const userRow = this.db
          .select()
          .from(users)
          .where(eq(users.id, pa.telegramUserId))
          .get();
        this.db
          .insert(telegramAdmins)
          .values({
            telegramUserId: pa.telegramUserId,
            username: userRow?.username?.toLowerCase() ?? null,
            displayName: userRow?.firstName ?? pa.username,
            role: 'super_admin',
            isActive: 1,
            addedBy: 'bootstrap',
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();
      }
    }

    for (const chatId of adminNotifyChatIds) {
      if (!Number.isInteger(chatId) || chatId <= 0) continue;
      const existing = this.db
        .select()
        .from(telegramAdmins)
        .where(eq(telegramAdmins.telegramUserId, chatId))
        .get();
      if (!existing) {
        this.db
          .insert(telegramAdmins)
          .values({
            telegramUserId: chatId,
            username: null,
            displayName: `Admin ${chatId}`,
            role: 'admin',
            isActive: 1,
            addedBy: 'legacy_notify',
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();
      }
    }
  }

  listAdmins() {
    return this.db
      .select()
      .from(telegramAdmins)
      .orderBy(desc(telegramAdmins.isActive), desc(telegramAdmins.createdAt))
      .all();
  }

  listActiveAlertTelegramIds(): number[] {
    return this.db
      .select({ telegramUserId: telegramAdmins.telegramUserId })
      .from(telegramAdmins)
      .where(eq(telegramAdmins.isActive, 1))
      .all()
      .map((r) => r.telegramUserId)
      .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
  }

  resolveAdmin(telegramUserId: number, username?: string | null): ResolvedTelegramAdmin | null {
    const cleanUsername = username?.trim().replace(/^@+/, '').toLowerCase() || null;

    const byId = this.db
      .select()
      .from(telegramAdmins)
      .where(and(eq(telegramAdmins.telegramUserId, telegramUserId), eq(telegramAdmins.isActive, 1)))
      .get();
    if (byId) {
      if (cleanUsername && byId.username !== cleanUsername) {
        this.db
          .update(telegramAdmins)
          .set({ username: cleanUsername, updatedAt: Date.now() })
          .where(eq(telegramAdmins.id, byId.id))
          .run();
      }
      return {
        id: byId.id,
        telegramUserId: byId.telegramUserId,
        username: cleanUsername ?? byId.username,
        displayName: byId.displayName,
        role: byId.role,
        adminUserId: this.defaultAdminUserId(),
      };
    }

    if (cleanUsername) {
      const boundRow = runImmediateTx(this.sqlite, this.db, (txDb) => {
        const match = txDb
          .select()
          .from(telegramAdmins)
          .where(
            and(
              sql`lower(${telegramAdmins.username}) = ${cleanUsername}`,
              isNull(telegramAdmins.telegramUserId),
              eq(telegramAdmins.isActive, 1),
            ),
          )
          .get();
        if (!match) return null;
        return txDb
          .update(telegramAdmins)
          .set({ telegramUserId, updatedAt: Date.now() })
          .where(and(eq(telegramAdmins.id, match.id), isNull(telegramAdmins.telegramUserId)))
          .returning()
          .get();
      });

      if (boundRow) {
        return {
          id: boundRow.id,
          telegramUserId: boundRow.telegramUserId,
          username: boundRow.username,
          displayName: boundRow.displayName,
          role: boundRow.role,
          adminUserId: this.defaultAdminUserId(),
        };
      }
    }

    const panelAdmin = this.db
      .select({ id: adminUsers.id, username: adminUsers.username })
      .from(adminUsers)
      .where(and(eq(adminUsers.telegramUserId, telegramUserId), eq(adminUsers.isActive, 1)))
      .get();
    if (panelAdmin) {
      return {
        id: 0,
        telegramUserId,
        username: cleanUsername ?? panelAdmin.username,
        displayName: panelAdmin.username,
        role: 'super_admin',
        adminUserId: panelAdmin.id,
      };
    }

    return null;
  }

  addOrUpdateAdmin(input: {
    target: string | number;
    role?: TelegramAdminRole;
    addedBy: string;
    actorAdminUserId?: number | null;
    meta?: { ipAddress?: string; userAgent?: string };
  }) {
    const raw = String(input.target).trim();
    if (!raw) {
      throw new Error('شناسه عددی یا یوزرنیم تلگرام را وارد کنید.');
    }

    const isNumeric = /^-?\d+$/.test(raw);
    let telegramUserId: number | null = isNumeric ? Number(raw) : null;
    let username: string | null = isNumeric ? null : raw.replace(/^@+/, '').toLowerCase();

    if (telegramUserId !== null && (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0)) {
      throw new Error('شناسه عددی تلگرام نامعتبر است.');
    }
    if (username !== null && !/^[a-z0-9_]{3,32}$/i.test(username)) {
      throw new Error('یوزرنیم تلگرام نامعتبر است (حروف انگلیسی، عدد و زیرخط بدون @، ۳ تا ۳۲ کاراکتر).');
    }

    // Resolve against users table automatically if known
    if (telegramUserId !== null) {
      const known = this.db.select().from(users).where(eq(users.id, telegramUserId)).get();
      if (known?.username) username = known.username.toLowerCase();
    } else if (username) {
      const known = this.db
        .select()
        .from(users)
        .where(sql`lower(${users.username}) = ${username}`)
        .get();
      if (known) telegramUserId = known.id;
    }

    const role: TelegramAdminRole = input.role ?? 'admin';
    const now = Date.now();

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const existing =
        (telegramUserId !== null
          ? txDb
              .select()
              .from(telegramAdmins)
              .where(eq(telegramAdmins.telegramUserId, telegramUserId))
              .get()
          : undefined) ??
        (username
          ? txDb
              .select()
              .from(telegramAdmins)
              .where(sql`lower(${telegramAdmins.username}) = ${username}`)
              .get()
          : undefined);

      const knownUser =
        telegramUserId !== null
          ? txDb.select().from(users).where(eq(users.id, telegramUserId)).get()
          : undefined;
      const displayName = knownUser?.firstName ?? (username ? `@${username}` : `Admin ${telegramUserId}`);

      const row = existing
        ? txDb
            .update(telegramAdmins)
            .set({
              telegramUserId: telegramUserId ?? existing.telegramUserId,
              username: username ?? existing.username,
              displayName: existing.displayName ?? displayName,
              role,
              isActive: 1,
              updatedAt: now,
            })
            .where(eq(telegramAdmins.id, existing.id))
            .returning()
            .get()
        : txDb
            .insert(telegramAdmins)
            .values({
              telegramUserId,
              username,
              displayName,
              role,
              isActive: 1,
              addedBy: input.addedBy,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();

      txDb
        .insert(auditLogs)
        .values({
          adminUserId: input.actorAdminUserId ?? null,
          action: existing ? 'telegram_admin.update' : 'telegram_admin.add',
          targetType: 'telegram_admin',
          targetId: String(row.id),
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          afterJson: JSON.stringify(row),
          payloadJson: JSON.stringify({ target: raw, role, addedBy: input.addedBy }),
          createdAt: now,
        })
        .run();

      return row;
    });
  }

  removeAdmin(
    id: number,
    opts: { actorAdminUserId?: number | null; meta?: { ipAddress?: string; userAgent?: string } } = {},
  ): boolean {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const row = txDb.select().from(telegramAdmins).where(eq(telegramAdmins.id, id)).get();
      if (!row) return false;
      if (row.role === 'super_admin') {
        const superCount = txDb
          .select({ cnt: sql<number>`count(*)` })
          .from(telegramAdmins)
          .where(and(eq(telegramAdmins.role, 'super_admin'), eq(telegramAdmins.isActive, 1)))
          .get();
        if ((superCount?.cnt ?? 0) <= 1) {
          throw new Error('حذف آخرین سوپرادمین فعال امکان‌پذیر نیست.');
        }
      }
      const res = txDb.delete(telegramAdmins).where(eq(telegramAdmins.id, id)).run();
      if (res.changes > 0) {
        txDb
          .insert(auditLogs)
          .values({
            adminUserId: opts.actorAdminUserId ?? null,
            action: 'telegram_admin.remove',
            targetType: 'telegram_admin',
            targetId: String(id),
            ipAddress: opts.meta?.ipAddress ?? null,
            userAgent: opts.meta?.userAgent ?? null,
            beforeJson: JSON.stringify(row),
            payloadJson: JSON.stringify({ id }),
            createdAt: Date.now(),
          })
          .run();
        return true;
      }
      return false;
    });
  }
}
