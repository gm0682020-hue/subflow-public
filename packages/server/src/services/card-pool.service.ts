import { asc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { AppError } from '../core/domain/errors.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, bankCards, orders, receipts } from '../db/schema.js';
import type { SettingsService } from './settings.service.js';

export const createCardSchema = z.object({
  label: z.string().max(80).default(''),
  cardNumber: z.string().min(8).max(40),
  cardHolder: z.string().min(1).max(120),
  dailyCapToman: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

export interface CardSnapshot {
  cardId: number | null;
  cardNumber: string;
  cardHolder: string;
}

/**
 * Computes midnight of the current configured TIMEZONE day in UTC ms
 * so daily card caps reset deterministically in the store's local calendar day.
 */
export function startOfConfiguredDayMs(
  nowMs = Date.now(),
  rawTz = process.env.TIMEZONE || 'Asia/Tehran',
): number {
  const tz = rawTz.trim() || 'Asia/Tehran';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(nowMs));
    const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const hour = getNum('hour') % 24;
    const minute = getNum('minute');
    const second = getNum('second');
    const elapsedInDayMs = ((hour * 60 + minute) * 60 + second) * 1000 + (nowMs % 1000);
    return nowMs - elapsedInDayMs;
  } catch {
    const fallbackOffsetMs = 210 * 60 * 1000;
    const shifted = nowMs + fallbackOffsetMs;
    return Math.floor(shifted / 86_400_000) * 86_400_000 - fallbackOffsetMs;
  }
}

export class CardPoolService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly settingsService: SettingsService,
  ) {}

  private getTodayUsedByCard(nowMs = Date.now()): Map<number, number> {
    const dayStart = startOfConfiguredDayMs(nowMs);
    const rows = this.sqlite
      .prepare(
        `SELECT card_id, COALESCE(SUM(COALESCE(approved_amount_toman, amount_toman)), 0) AS used
         FROM receipts
         WHERE card_id IS NOT NULL AND (status = 'approved' OR approved_amount_toman IS NOT NULL) AND created_at >= ?
         GROUP BY card_id`,
      )
      .all(dayStart) as Array<{ card_id: number; used: number }>;

    const map = new Map<number, number>();
    for (const r of rows) {
      map.set(r.card_id, Number(r.used) || 0);
    }
    return map;
  }

  listCards(nowMs = Date.now()) {
    const usedMap = this.getTodayUsedByCard(nowMs);
    return this.db
      .select()
      .from(bankCards)
      .orderBy(asc(bankCards.sortOrder), asc(bankCards.id))
      .all()
      .map((c) => ({
        id: c.id,
        label: c.label,
        cardNumber: c.cardNumber,
        cardHolder: c.cardHolder,
        dailyCapToman: c.dailyCapToman,
        usedTodayToman: usedMap.get(c.id) ?? 0,
        isActive: c.isActive === 1,
        sortOrder: c.sortOrder,
        lastAssignedAt: c.lastAssignedAt,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      }));
  }

  createCard(
    input: z.input<typeof createCardSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const data = createCardSchema.parse(input);
    const now = Date.now();
    const row = this.db
      .insert(bankCards)
      .values({
        label: data.label.trim(),
        cardNumber: data.cardNumber.trim(),
        cardHolder: data.cardHolder.trim(),
        dailyCapToman: data.dailyCapToman,
        isActive: data.isActive ? 1 : 0,
        sortOrder: data.sortOrder,
        lastAssignedAt: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'card.create',
        targetType: 'bank_card',
        targetId: String(row.id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        afterJson: JSON.stringify(row),
        payloadJson: JSON.stringify(data),
        createdAt: now,
      })
      .run();

    return {
      ...row,
      isActive: row.isActive === 1,
      usedTodayToman: 0,
    };
  }

  updateCard(
    id: number,
    patch: Partial<z.input<typeof createCardSchema>>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const existing = this.db.select().from(bankCards).where(eq(bankCards.id, id)).get();
    if (!existing) return null;

    const now = Date.now();
    const updated = this.db
      .update(bankCards)
      .set({
        ...(patch.label !== undefined ? { label: patch.label.trim() } : {}),
        ...(patch.cardNumber !== undefined ? { cardNumber: patch.cardNumber.trim() } : {}),
        ...(patch.cardHolder !== undefined ? { cardHolder: patch.cardHolder.trim() } : {}),
        ...(patch.dailyCapToman !== undefined ? { dailyCapToman: patch.dailyCapToman } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive ? 1 : 0 } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: now,
      })
      .where(eq(bankCards.id, id))
      .returning()
      .get();

    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'card.update',
          targetType: 'bank_card',
          targetId: String(id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify(existing),
          afterJson: JSON.stringify(updated),
          payloadJson: JSON.stringify(patch),
          createdAt: now,
        })
        .run();
    }

    const usedMap = this.getTodayUsedByCard(now);
    return updated
      ? { ...updated, isActive: updated.isActive === 1, usedTodayToman: usedMap.get(updated.id) ?? 0 }
      : null;
  }

  deleteCard(
    id: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): boolean {
    const existing = this.db.select().from(bankCards).where(eq(bankCards.id, id)).get();
    if (!existing) return false;
    this.db.update(orders).set({ cardId: null }).where(eq(orders.cardId, id)).run();
    this.db.update(receipts).set({ cardId: null }).where(eq(receipts.cardId, id)).run();
    const res = this.db.delete(bankCards).where(eq(bankCards.id, id)).run();
    if (res.changes > 0) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'card.delete',
          targetType: 'bank_card',
          targetId: String(id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify(existing),
          payloadJson: '{}',
          createdAt: Date.now(),
        })
        .run();
      return true;
    }
    return false;
  }

  /**
   * Read-only card preview for /bootstrap config fallback.
   * Never mutates lastAssignedAt and never throws if pool cards are temporarily capped.
   */
  peekDefaultCard(nowMs = Date.now()): CardSnapshot | null {
    const cfg = this.settingsService.getAll();
    const cards = this.listCards(nowMs);
    if (cards.length === 0) {
      const legacyNum = cfg.payment_card_number.trim();
      if (!legacyNum) return null;
      return {
        cardId: null,
        cardNumber: legacyNum,
        cardHolder: cfg.payment_card_holder.trim() || '—',
      };
    }
    const activeCards = cards.filter((c) => c.isActive);
    if (activeCards.length === 0) return null;
    const eligible = activeCards.filter(
      (c) => c.dailyCapToman <= 0 || c.usedTodayToman < c.dailyCapToman,
    );
    const candidate =
      (cfg.active_card_id ? eligible.find((c) => c.id === cfg.active_card_id) : undefined) ??
      eligible[0] ??
      activeCards[0];
    return candidate
      ? { cardId: candidate.id, cardNumber: candidate.cardNumber, cardHolder: candidate.cardHolder }
      : null;
  }

  /**
   * Selects the active bank card according to configured rotation mode & daily caps.
   * Returns null in cardless mode when no active cards are configured.
   */
  selectCardForTicket(nowMs = Date.now()): CardSnapshot | null {
    const cfg = this.settingsService.getAll();
    const cards = this.listCards(nowMs);

    if (cards.length === 0) {
      const legacyNum = cfg.payment_card_number.trim();
      if (!legacyNum) return null;
      return {
        cardId: null,
        cardNumber: legacyNum,
        cardHolder: cfg.payment_card_holder.trim() || '—',
      };
    }

    const activeCards = cards.filter((c) => c.isActive);
    if (activeCards.length === 0) {
      return null;
    }

    const eligible = activeCards.filter(
      (c) => c.dailyCapToman <= 0 || c.usedTodayToman < c.dailyCapToman,
    );

    if (eligible.length === 0) {
      throw new AppError(
        'NO_AVAILABLE_CARD',
        'در حال حاضر کارت بانکی فعالی با ظرفیت مجاز موجود نیست. لطفاً با پشتیبانی تماس بگیرید.',
        503,
      );
    }

    let chosen = eligible[0]!;
    if (cfg.card_rotation_mode === 'single_manual') {
      if (cfg.active_card_id) {
        const pinned = eligible.find((c) => c.id === cfg.active_card_id);
        if (pinned) chosen = pinned;
      }
    } else if (cfg.card_rotation_mode === 'round_robin') {
      chosen = [...eligible].sort((a, b) =>
        a.lastAssignedAt !== b.lastAssignedAt
          ? a.lastAssignedAt - b.lastAssignedAt
          : a.sortOrder !== b.sortOrder
            ? a.sortOrder - b.sortOrder
            : a.id - b.id,
      )[0]!;
    } else if (cfg.card_rotation_mode === 'least_daily_volume') {
      chosen = [...eligible].sort((a, b) =>
        a.usedTodayToman !== b.usedTodayToman
          ? a.usedTodayToman - b.usedTodayToman
          : a.lastAssignedAt !== b.lastAssignedAt
            ? a.lastAssignedAt - b.lastAssignedAt
            : a.sortOrder - b.sortOrder,
      )[0]!;
    } else if (cfg.card_rotation_mode === 'random') {
      const idx = Math.floor(Math.random() * eligible.length);
      chosen = eligible[idx] ?? chosen;
    }

    this.db
      .update(bankCards)
      .set({ lastAssignedAt: nowMs })
      .where(eq(bankCards.id, chosen.id))
      .run();

    return {
      cardId: chosen.id,
      cardNumber: chosen.cardNumber,
      cardHolder: chosen.cardHolder,
    };
  }
}
