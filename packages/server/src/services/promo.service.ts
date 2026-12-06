import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { AppError } from '../core/domain/errors.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, orders, promoCodes, promoRedemptions, users } from '../db/schema.js';
import type { SettingsService } from './settings.service.js';

export const createPromoSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .transform((s) => s.toUpperCase())
    .refine((s) => /^[A-Z0-9_-]{3,32}$/.test(s), {
      message: 'کد تخفیف باید ۳ تا ۳۲ کاراکتر (حروف انگلیسی، عدد، - یا _) باشد.',
    }),
  discountType: z.enum(['percent', 'fixed_toman']),
  discountValue: z.number().int().positive(),
  maxDiscountToman: z.number().int().min(0).default(0),
  minOrderToman: z.number().int().min(0).default(0),
  maxTotalUses: z.number().int().min(0).default(0),
  maxUsesPerUser: z.number().int().min(0).default(1),
  appliesToProductId: z.number().int().positive().nullable().default(null),
  startsAt: z.number().int().positive().nullable().default(null),
  expiresAt: z.number().int().positive().nullable().default(null),
  appliesToFlow: z.enum(['all', 'new', 'renewal']).default('all'),
  firstOrderOnly: z.boolean().default(false),
  restrictedUserId: z.number().int().positive().nullable().default(null),
  restrictedUserIds: z.array(z.number().int().positive()).default([]),
  requiredReferrerUserId: z.number().int().positive().nullable().default(null),
  note: z.string().max(240).nullable().default(null),
  isActive: z.boolean().default(true),
});

export const updatePromoSchema = z.object({
  discountType: z.enum(['percent', 'fixed_toman']).optional(),
  discountValue: z.number().int().positive().optional(),
  maxDiscountToman: z.number().int().min(0).optional(),
  minOrderToman: z.number().int().min(0).optional(),
  maxTotalUses: z.number().int().min(0).optional(),
  maxUsesPerUser: z.number().int().min(0).optional(),
  appliesToProductId: z.number().int().positive().nullable().optional(),
  startsAt: z.number().int().positive().nullable().optional(),
  expiresAt: z.number().int().positive().nullable().optional(),
  appliesToFlow: z.enum(['all', 'new', 'renewal']).optional(),
  firstOrderOnly: z.boolean().optional(),
  restrictedUserId: z.number().int().positive().nullable().optional(),
  restrictedUserIds: z.array(z.number().int().positive()).optional(),
  requiredReferrerUserId: z.number().int().positive().nullable().optional(),
  note: z.string().max(240).nullable().optional(),
  isActive: z.boolean().optional(),
});

function parseRestrictedUserIds(raw: string | null | undefined, legacySingle: number | null): number[] {
  const out = new Set<number>();
  if (legacySingle && Number.isInteger(legacySingle) && legacySingle > 0) {
    out.add(legacySingle);
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const n = Number(item);
          if (Number.isInteger(n) && n > 0) out.add(n);
        }
      }
    } catch {
      // ignore malformed json
    }
  }
  return Array.from(out);
}

export interface PromoEvaluation {
  promoCodeId: number;
  code: string;
  discountToman: number;
  finalAmountToman: number;
}

export class PromoService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly settingsService: SettingsService,
  ) {}

  listPromoCodes() {
    const rows = this.db
      .select()
      .from(promoCodes)
      .orderBy(desc(promoCodes.createdAt), desc(promoCodes.id))
      .all();

    const sums = this.sqlite
      .prepare(
        `SELECT promo_code_id, COALESCE(SUM(discount_toman), 0) AS total_discount
         FROM promo_redemptions
         WHERE status IN ('reserved', 'redeemed')
         GROUP BY promo_code_id`,
      )
      .all() as Array<{ promo_code_id: number; total_discount: number }>;
    const sumMap = new Map(sums.map((s) => [s.promo_code_id, Number(s.total_discount) || 0]));

    return rows.map((r) => ({
      ...r,
      firstOrderOnly: r.firstOrderOnly === 1,
      isActive: r.isActive === 1,
      restrictedUserIds: parseRestrictedUserIds(r.restrictedUserIdsJson, r.restrictedUserId),
      totalDiscountGrantedToman: sumMap.get(r.id) ?? 0,
    }));
  }

  listRedemptions(promoCodeId: number, limit = 100) {
    return this.db
      .select({
        id: promoRedemptions.id,
        promoCodeId: promoRedemptions.promoCodeId,
        userId: promoRedemptions.userId,
        username: users.username,
        firstName: users.firstName,
        orderId: promoRedemptions.orderId,
        discountToman: promoRedemptions.discountToman,
        status: promoRedemptions.status,
        releasedAt: promoRedemptions.releasedAt,
        releaseReason: promoRedemptions.releaseReason,
        createdAt: promoRedemptions.createdAt,
      })
      .from(promoRedemptions)
      .leftJoin(users, eq(promoRedemptions.userId, users.id))
      .where(eq(promoRedemptions.promoCodeId, promoCodeId))
      .orderBy(desc(promoRedemptions.createdAt), desc(promoRedemptions.id))
      .limit(limit)
      .all();
  }

  createPromoCode(
    input: z.input<typeof createPromoSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const data = createPromoSchema.parse(input);
    if (data.discountType === 'percent' && (data.discountValue < 1 || data.discountValue > 100)) {
      throw new AppError('INVALID_PROMO', 'درصد تخفیف باید بین ۱ تا ۱۰۰ باشد.', 400);
    }

    const existing = this.db
      .select({ id: promoCodes.id })
      .from(promoCodes)
      .where(eq(promoCodes.code, data.code))
      .get();
    if (existing) {
      throw new AppError('PROMO_EXISTS', 'این کد تخفیف قبلاً ثبت شده است.', 409);
    }

    const mergedRestrictedIds = Array.from(
      new Set([
        ...(data.restrictedUserIds ?? []),
        ...(data.restrictedUserId ? [data.restrictedUserId] : []),
      ]),
    );
    const now = Date.now();
    const created = this.db
      .insert(promoCodes)
      .values({
        code: data.code,
        discountType: data.discountType,
        discountValue: data.discountValue,
        maxDiscountToman: data.maxDiscountToman,
        minOrderToman: data.minOrderToman,
        maxTotalUses: data.maxTotalUses,
        usedCount: 0,
        maxUsesPerUser: data.maxUsesPerUser,
        appliesToProductId: data.appliesToProductId,
        startsAt: data.startsAt,
        expiresAt: data.expiresAt,
        appliesToFlow: data.appliesToFlow,
        firstOrderOnly: data.firstOrderOnly ? 1 : 0,
        restrictedUserId: mergedRestrictedIds.length === 1 ? mergedRestrictedIds[0]! : data.restrictedUserId,
        restrictedUserIdsJson: mergedRestrictedIds.length > 0 ? JSON.stringify(mergedRestrictedIds) : null,
        requiredReferrerUserId: data.requiredReferrerUserId,
        note: data.note?.trim() || null,
        isActive: data.isActive ? 1 : 0,
        createdByAdminId: adminUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'promo.create',
        targetType: 'promo_code',
        targetId: String(created.id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        afterJson: JSON.stringify(created),
        payloadJson: JSON.stringify({ code: created.code }),
        createdAt: now,
      })
      .run();

    return {
      ...created,
      firstOrderOnly: created.firstOrderOnly === 1,
      isActive: created.isActive === 1,
      restrictedUserIds: mergedRestrictedIds,
      totalDiscountGrantedToman: 0,
    };
  }

  updatePromoCode(
    id: number,
    input: z.input<typeof updatePromoSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const existing = this.db.select().from(promoCodes).where(eq(promoCodes.id, id)).get();
    if (!existing) return null;

    const patch = updatePromoSchema.parse(input);
    const nextType = patch.discountType ?? existing.discountType;
    const nextValue = patch.discountValue ?? existing.discountValue;
    if (nextType === 'percent' && (nextValue < 1 || nextValue > 100)) {
      throw new AppError('INVALID_PROMO', 'درصد تخفیف باید بین ۱ تا ۱۰۰ باشد.', 400);
    }

    let nextRestrictedIds: number[] | undefined;
    if (patch.restrictedUserIds !== undefined || patch.restrictedUserId !== undefined) {
      nextRestrictedIds = Array.from(
        new Set([
          ...(patch.restrictedUserIds ?? []),
          ...(patch.restrictedUserId ? [patch.restrictedUserId] : []),
        ]),
      );
    }

    const now = Date.now();
    const updated = this.db
      .update(promoCodes)
      .set({
        ...(patch.discountType !== undefined ? { discountType: patch.discountType } : {}),
        ...(patch.discountValue !== undefined ? { discountValue: patch.discountValue } : {}),
        ...(patch.maxDiscountToman !== undefined ? { maxDiscountToman: patch.maxDiscountToman } : {}),
        ...(patch.minOrderToman !== undefined ? { minOrderToman: patch.minOrderToman } : {}),
        ...(patch.maxTotalUses !== undefined ? { maxTotalUses: patch.maxTotalUses } : {}),
        ...(patch.maxUsesPerUser !== undefined ? { maxUsesPerUser: patch.maxUsesPerUser } : {}),
        ...(patch.appliesToProductId !== undefined ? { appliesToProductId: patch.appliesToProductId } : {}),
        ...(patch.startsAt !== undefined ? { startsAt: patch.startsAt } : {}),
        ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
        ...(patch.appliesToFlow !== undefined ? { appliesToFlow: patch.appliesToFlow } : {}),
        ...(patch.firstOrderOnly !== undefined ? { firstOrderOnly: patch.firstOrderOnly ? 1 : 0 } : {}),
        ...(nextRestrictedIds !== undefined
          ? {
              restrictedUserId: nextRestrictedIds.length === 1 ? nextRestrictedIds[0]! : null,
              restrictedUserIdsJson:
                nextRestrictedIds.length > 0 ? JSON.stringify(nextRestrictedIds) : null,
            }
          : {}),
        ...(patch.requiredReferrerUserId !== undefined
          ? { requiredReferrerUserId: patch.requiredReferrerUserId }
          : {}),
        ...(patch.note !== undefined ? { note: patch.note?.trim() || null } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive ? 1 : 0 } : {}),
        updatedAt: now,
      })
      .where(eq(promoCodes.id, id))
      .returning()
      .get();

    if (!updated) return null;
    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'promo.update',
        targetType: 'promo_code',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: JSON.stringify(existing),
        afterJson: JSON.stringify(updated),
        payloadJson: JSON.stringify(patch),
        createdAt: now,
      })
      .run();

    return {
      ...updated,
      firstOrderOnly: updated.firstOrderOnly === 1,
      isActive: updated.isActive === 1,
      restrictedUserIds: parseRestrictedUserIds(updated.restrictedUserIdsJson, updated.restrictedUserId),
    };
  }

  togglePromoCode(
    id: number,
    isActive: boolean,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const existing = this.db.select().from(promoCodes).where(eq(promoCodes.id, id)).get();
    if (!existing) return null;

    const now = Date.now();
    const updated = this.db
      .update(promoCodes)
      .set({ isActive: isActive ? 1 : 0, updatedAt: now })
      .where(eq(promoCodes.id, id))
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: isActive ? 'promo.enable' : 'promo.disable',
        targetType: 'promo_code',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        payloadJson: JSON.stringify({ code: existing.code, isActive }),
        createdAt: now,
      })
      .run();

    return updated ? { ...updated, isActive: updated.isActive === 1 } : null;
  }

  deletePromoCode(
    id: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): boolean {
    const existing = this.db.select().from(promoCodes).where(eq(promoCodes.id, id)).get();
    if (!existing) return false;
    const res = this.db.delete(promoCodes).where(eq(promoCodes.id, id)).run();
    if (res.changes > 0) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'promo.delete',
          targetType: 'promo_code',
          targetId: String(id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify(existing),
          payloadJson: JSON.stringify({ code: existing.code }),
          createdAt: Date.now(),
        })
        .run();
      return true;
    }
    return false;
  }

  evaluateForOrder(
    params: {
      code: string;
      userId: number;
      productId: number;
      originalAmountToman: number;
      flow?: 'new' | 'renewal';
    },
    dbHandle: AppDatabase = this.db,
  ): PromoEvaluation {
    const normalized = params.code.trim().toUpperCase();
    if (!normalized) {
      throw new AppError('INVALID_PROMO', 'کد تخفیف وارد نشده است.', 400);
    }

    const promo = dbHandle
      .select()
      .from(promoCodes)
      .where(eq(promoCodes.code, normalized))
      .get();

    if (!promo || promo.isActive !== 1) {
      throw new AppError('PROMO_NOT_FOUND', 'کد تخفیف معتبر نیست یا غیرفعال شده است.', 404);
    }

    const now = Date.now();
    if (promo.startsAt !== null && promo.startsAt > now) {
      throw new AppError('PROMO_NOT_STARTED', 'زمان شروع استفاده از این کد تخفیف هنوز فرا نرسیده است.', 400);
    }
    if (promo.expiresAt !== null && promo.expiresAt <= now) {
      throw new AppError('PROMO_EXPIRED', 'مهلت استفاده از این کد تخفیف به پایان رسیده است.', 400);
    }

    const allowedIds = parseRestrictedUserIds(promo.restrictedUserIdsJson, promo.restrictedUserId);
    if (allowedIds.length > 0 && !allowedIds.includes(params.userId)) {
      throw new AppError('PROMO_RESTRICTED_USER', 'این کد تخفیف فقط برای کاربران مجاز فعال است.', 403);
    }

    if (promo.requiredReferrerUserId !== null) {
      const userRow = dbHandle
        .select({ referredByUserId: users.referredByUserId })
        .from(users)
        .where(eq(users.id, params.userId))
        .get();
      if (!userRow || userRow.referredByUserId !== promo.requiredReferrerUserId) {
        throw new AppError(
          'PROMO_REFERRER_RESTRICTED',
          'این کد تخفیف فقط برای زیرمجموعه‌های معرف تعیین‌شده قابل استفاده است.',
          403,
        );
      }
    }

    if (promo.appliesToFlow !== 'all' && (!params.flow || promo.appliesToFlow !== params.flow)) {
      throw new AppError(
        'PROMO_WRONG_FLOW',
        promo.appliesToFlow === 'new'
          ? 'این کد تخفیف فقط برای خرید اشتراک جدید قابل استفاده است.'
          : 'این کد تخفیف فقط برای تمدید اشتراک قابل استفاده است.',
        400,
      );
    }

    if (promo.appliesToProductId !== null && promo.appliesToProductId !== params.productId) {
      throw new AppError('PROMO_WRONG_PRODUCT', 'این کد تخفیف برای سرویس انتخاب‌شده قابل استفاده نیست.', 400);
    }

    if (promo.firstOrderOnly === 1) {
      const priorOrders = dbHandle
        .select({ total: count() })
        .from(orders)
        .where(
          and(
            eq(orders.userId, params.userId),
            inArray(orders.status, [
              'completed',
              'paid_provisioning',
              'provisioning_in_progress',
              'awaiting_receipt',
            ]),
            inArray(orders.orderType, ['purchase', 'renew']),
          ),
        )
        .get();
      if ((priorOrders?.total ?? 0) > 0) {
        throw new AppError('PROMO_FIRST_ORDER_ONLY', 'این کد تخفیف فقط مخصوص اولین خرید کاربران جدید است.', 400);
      }
    }

    if (promo.minOrderToman > 0 && params.originalAmountToman < promo.minOrderToman) {
      throw new AppError(
        'PROMO_MIN_ORDER',
        `حداقل مبلغ سفارش برای این کد ${promo.minOrderToman.toLocaleString('en-US')} تومان است.`,
        400,
      );
    }

    if (promo.maxTotalUses > 0 && promo.usedCount >= promo.maxTotalUses) {
      throw new AppError('PROMO_EXHAUSTED', 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.', 409);
    }

    if (promo.maxUsesPerUser > 0) {
      const userCountRow = dbHandle
        .select({ total: count() })
        .from(promoRedemptions)
        .where(
          and(
            eq(promoRedemptions.promoCodeId, promo.id),
            eq(promoRedemptions.userId, params.userId),
            inArray(promoRedemptions.status, ['reserved', 'redeemed']),
          ),
        )
        .get();
      if ((userCountRow?.total ?? 0) >= promo.maxUsesPerUser) {
        throw new AppError(
          'PROMO_USER_LIMIT',
          'شما قبلاً از حداکثر سهمیه مجاز این کد تخفیف استفاده کرده‌اید.',
          409,
        );
      }
    }

    let rawDiscount =
      promo.discountType === 'percent'
        ? Math.floor((params.originalAmountToman * promo.discountValue) / 100)
        : promo.discountValue;

    if (promo.discountType === 'percent' && promo.maxDiscountToman > 0) {
      rawDiscount = Math.min(rawDiscount, promo.maxDiscountToman);
    }

    // Valid promo codes may discount an order all the way down to 0 Toman;
    // allow_zero_price continues to guard base product/variant pricing in PricingService.
    const discountToman = Math.max(0, Math.min(rawDiscount, params.originalAmountToman));
    const finalAmountToman = params.originalAmountToman - discountToman;

    return {
      promoCodeId: promo.id,
      code: promo.code,
      discountToman,
      finalAmountToman,
    };
  }

  redeemInTx(
    txDb: AppDatabase,
    params: {
      promoCodeId: number;
      userId: number;
      orderId: number;
      discountToman: number;
      status?: 'reserved' | 'redeemed';
    },
  ): void {
    const res = txDb
      .update(promoCodes)
      .set({
        usedCount: sql`${promoCodes.usedCount} + 1`,
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(promoCodes.id, params.promoCodeId),
          sql`(${promoCodes.maxTotalUses} = 0 OR ${promoCodes.usedCount} < ${promoCodes.maxTotalUses})`,
        ),
      )
      .run();

    if (res.changes === 0) {
      throw new AppError('PROMO_EXHAUSTED', 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.', 409);
    }

    txDb
      .insert(promoRedemptions)
      .values({
        promoCodeId: params.promoCodeId,
        userId: params.userId,
        orderId: params.orderId,
        discountToman: params.discountToman,
        status: params.status ?? 'redeemed',
        createdAt: Date.now(),
      })
      .run();
  }

  markRedeemedInTx(txDb: AppDatabase, orderId: number): void {
    txDb
      .update(promoRedemptions)
      .set({ status: 'redeemed' })
      .where(
        and(
          eq(promoRedemptions.orderId, orderId),
          eq(promoRedemptions.status, 'reserved'),
        ),
      )
      .run();
  }

  private releaseByStatusInTx(
    txDb: AppDatabase,
    orderId: number,
    fromStatuses: Array<'reserved' | 'redeemed'>,
    reason: string,
  ): boolean {
    const now = Date.now();
    const released = txDb
      .update(promoRedemptions)
      .set({
        status: 'released',
        releasedAt: now,
        releaseReason: reason.slice(0, 300),
      })
      .where(
        and(
          eq(promoRedemptions.orderId, orderId),
          inArray(promoRedemptions.status, fromStatuses),
        ),
      )
      .returning()
      .get();

    if (!released) {
      return false;
    }

    txDb
      .update(promoCodes)
      .set({
        usedCount: sql`MAX(0, ${promoCodes.usedCount} - 1)`,
        updatedAt: now,
      })
      .where(eq(promoCodes.id, released.promoCodeId))
      .run();

    return true;
  }

  releaseReservationInTx(txDb: AppDatabase, orderId: number, reason: string): boolean {
    return this.releaseByStatusInTx(txDb, orderId, ['reserved'], reason);
  }

  releaseOnRefundInTx(txDb: AppDatabase, orderId: number, reason: string): boolean {
    return this.releaseByStatusInTx(txDb, orderId, ['reserved', 'redeemed'], reason);
  }
}
