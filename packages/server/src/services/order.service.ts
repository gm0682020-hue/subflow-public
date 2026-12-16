import { and, desc, eq, inArray, like, lt, or, sql, type SQL } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { AppError, RenewalWarningRequiredError } from '../core/domain/errors.js';
import { normalizeCustomUsername } from '../core/domain/username.js';
import type { AppDatabase } from '../db/index.js';
import {
  auditLogs,
  orders,
  products,
  productVariants,
  receipts,
  subscriptions,
  users,
  walletTransactions,
} from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { PricingService } from './pricing.service.js';
import type { PromoService } from './promo.service.js';
import type { WalletService } from './wallet.service.js';

export class OrderService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly walletService: WalletService,
    private readonly pricingService: PricingService,
    private readonly promoService?: PromoService,
  ) {}

  createWalletOrder(input: {
    userId: number;
    orderType: 'purchase' | 'renew';
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    desiredUsername?: string;
    promoCode?: string;
    expectedAmountToman?: number;
    targetSubscriptionId?: number;
    renewalWarningAcknowledged?: boolean;
    idempotencyKey: string;
  }) {
    const normalizedUsername = input.desiredUsername?.trim()
      ? normalizeCustomUsername(input.desiredUsername)
      : null;

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const existing = txDb
        .select()
        .from(orders)
        .where(eq(orders.idempotencyKey, input.idempotencyKey))
        .get();
      if (existing) {
        return existing;
      }

      const user = txDb.select().from(users).where(eq(users.id, input.userId)).get();
      if (!user || user.isBanned === 1) {
        throw new Error('User is banned or does not exist');
      }

      const hasPromo = Boolean(input.promoCode?.trim()) && Boolean(this.promoService);
      const quote = this.pricingService.quoteOrder({
        variantId: input.variantId,
        productId: input.productId,
        days: input.days,
        gb: input.gb,
        expectedAmountToman: hasPromo ? undefined : input.expectedAmountToman,
      });

      const promoEval =
        hasPromo && this.promoService
          ? this.promoService.evaluateForOrder(
              {
                code: input.promoCode!,
                userId: input.userId,
                productId: quote.productId,
                originalAmountToman: quote.amountToman,
                flow: input.orderType === 'renew' ? 'renewal' : 'new',
              },
              txDb,
            )
          : null;

      const finalAmountToman = promoEval ? promoEval.finalAmountToman : quote.amountToman;
      if (hasPromo && input.expectedAmountToman !== undefined && finalAmountToman !== input.expectedAmountToman) {
        throw new Error('Price changed after applying discount; please refresh.');
      }

      let providerKey = quote.providerKey;
      if (input.orderType === 'renew') {
        if (!input.targetSubscriptionId) {
          throw new AppError('VALIDATION_ERROR', 'انتخاب اشتراک هدف برای تمدید الزامی است.', 400);
        }
        const sub = txDb
          .select()
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.id, input.targetSubscriptionId),
              eq(subscriptions.userId, input.userId),
            ),
          )
          .get();
        if (!sub || sub.isTrial === 1 || sub.supersededBySubscriptionId !== null) {
          throw new AppError('NOT_FOUND', 'اشتراک قابل تمدید یافت نشد.', 404);
        }
        if (sub.providerKey !== quote.providerKey) {
          throw new AppError(
            'PROVIDER_MISMATCH',
            'تعرفه انتخاب‌شده با سرویس‌دهنده این اشتراک همخوانی ندارد.',
            400,
          );
        }
        providerKey = sub.providerKey;
        if (!quote.preservesSubscriptionUrlOnRenew && !input.renewalWarningAcknowledged) {
          throw new RenewalWarningRequiredError();
        }
      }

      const now = Date.now();
      const order = txDb
        .insert(orders)
        .values({
          userId: input.userId,
          orderType: input.orderType,
          paymentMethod: 'wallet',
          providerKey,
          productId: quote.productId,
          variantId: quote.variantId,
          targetSubscriptionId: input.targetSubscriptionId ?? null,
          requestedDays: quote.days,
          requestedGb: quote.gb,
          desiredUsername: normalizedUsername,
          renewalWarningAcknowledged: input.renewalWarningAcknowledged ? 1 : 0,
          amountToman: finalAmountToman,
          costTomanSnapshot: quote.costToman,
          promoCodeId: promoEval?.promoCodeId ?? null,
          discountToman: promoEval?.discountToman ?? 0,
          status: 'paid_provisioning',
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      if (promoEval && this.promoService) {
        this.promoService.redeemInTx(txDb, {
          promoCodeId: promoEval.promoCodeId,
          userId: input.userId,
          orderId: order.id,
          discountToman: promoEval.discountToman,
          status: 'redeemed',
        });
        if (finalAmountToman === 0) {
          txDb
            .insert(auditLogs)
            .values({
              adminUserId: null,
              action: 'order.promo_100_percent',
              targetType: 'order',
              targetId: String(order.id),
              afterJson: JSON.stringify({
                userId: input.userId,
                promoCodeId: promoEval.promoCodeId,
                originalAmountToman: quote.amountToman,
                discountToman: promoEval.discountToman,
              }),
              payloadJson: JSON.stringify({ promoCodeId: promoEval.promoCodeId }),
              createdAt: now,
            })
            .run();
        }
      }

      if (finalAmountToman > 0) {
        this.walletService.applyTxMutation(txDb, {
          userId: input.userId,
          type: 'order_debit',
          amountToman: -finalAmountToman,
          idempotencyKey: `order_debit:${order.id}`,
          referenceType: 'order',
          referenceId: order.id,
          note: `پرداخت از کیف پول برای سفارش #${order.id}`,
        });
      }

      return order;
    });
  }

  getById(orderId: number) {
    return this.db.select().from(orders).where(eq(orders.id, orderId)).get() ?? null;
  }

  updateDesiredUsername(
    orderId: number,
    desiredUsername: string | null,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const clean = desiredUsername ? normalizeCustomUsername(desiredUsername) : null;
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const updated = txDb
        .update(orders)
        .set({ desiredUsername: clean, updatedAt: now })
        .where(eq(orders.id, orderId))
        .returning()
        .get();
      if (updated) {
        txDb
          .insert(auditLogs)
          .values({
            adminUserId,
            action: 'order.update_username',
            targetType: 'order',
            targetId: String(orderId),
            ipAddress: meta.ipAddress ?? null,
            userAgent: meta.userAgent ?? null,
            afterJson: JSON.stringify({ desiredUsername: clean }),
            payloadJson: JSON.stringify({ desiredUsername: clean }),
            createdAt: now,
          })
          .run();
      }
      return updated ?? null;
    });
  }

  listByUser(userId: number, limit = 50) {
    return this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit)
      .all();
  }

  listFailedProvisioningOrders() {
    return this.db
      .select({
        order: orders,
        username: users.username,
        firstName: users.firstName,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .where(eq(orders.status, 'paid_provisioning_failed'))
      .orderBy(desc(orders.updatedAt))
      .all();
  }

  refundFailedOrder(
    orderId: number,
    adminUserId: number | null,
    meta: { ipAddress?: string; userAgent?: string; reason?: string; auto?: boolean } = {},
  ) {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const order = txDb
        .update(orders)
        .set({
          status: 'refunded',
          nextRetryAt: null,
          updatedAt: now,
        })
        .where(and(eq(orders.id, orderId), eq(orders.status, 'paid_provisioning_failed')))
        .returning()
        .get();

      if (!order) {
        return { outcome: 'not_refundable' as const };
      }

      let walletBalanceAfter = 0;
      if (order.amountToman > 0) {
        const notePrefix = meta.auto
          ? `بازگشت خودکار وجه سفارش ناموفق #${order.id}`
          : `بازگشت وجه سفارش ناموفق #${order.id}`;
        const txRes = this.walletService.applyTxMutation(txDb, {
          userId: order.userId,
          type: 'order_refund',
          amountToman: order.amountToman,
          idempotencyKey: `order_refund:${order.id}`,
          referenceType: 'order',
          referenceId: order.id,
          note: meta.reason ? `${notePrefix} — ${meta.reason.slice(0, 120)}` : notePrefix,
          createdByAdminId: adminUserId,
        });
        walletBalanceAfter = txRes.balanceAfter;
      } else {
        const u = txDb
          .select({ walletBalance: users.walletBalance })
          .from(users)
          .where(eq(users.id, order.userId))
          .get();
        walletBalanceAfter = u?.walletBalance ?? 0;
      }

      if (order.promoCodeId && this.promoService) {
        this.promoService.releaseOnRefundInTx(txDb, order.id, 'order_refunded');
      }

      txDb
        .insert(auditLogs)
        .values({
          adminUserId,
          action: meta.auto ? 'order.auto_refund' : 'order.refund',
          targetType: 'order',
          targetId: String(order.id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify({ status: 'paid_provisioning_failed' }),
          afterJson: JSON.stringify({ status: 'refunded', walletBalanceAfter }),
          payloadJson: JSON.stringify({
            amountToman: order.amountToman,
            auto: Boolean(meta.auto),
            reason: meta.reason ?? null,
          }),
          createdAt: now,
        })
        .run();

      return { outcome: 'refunded' as const, order, walletBalanceAfter };
    });
  }

  recoverStuckOrders(maxAgeMs = 60_000): number {
    const cutoff = Date.now() - maxAgeMs;
    const now = Date.now();
    const res = this.db
      .update(orders)
      .set({
        status: 'paid_provisioning_failed',
        lastError: 'Recovered after server restart while provisioning',
        updatedAt: now,
      })
      .where(
        and(eq(orders.status, 'provisioning_in_progress'), lt(orders.updatedAt, cutoff)),
      )
      .run();
    return res.changes;
  }

  createAdminGiftOrder(input: {
    userId: number;
    productId: number;
    providerKey: string;
    requestedDays: number;
    requestedGb: number;
    desiredUsername?: string | null;
    adminUserId: number;
    note?: string;
    meta?: { ipAddress?: string; userAgent?: string };
  }) {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const user = txDb.select().from(users).where(eq(users.id, input.userId)).get();
      if (!user) {
        throw new Error('کاربر یافت نشد.');
      }

      const now = Date.now();
      const order = txDb
        .insert(orders)
        .values({
          userId: input.userId,
          orderType: 'purchase',
          paymentMethod: 'free',
          providerKey: input.providerKey,
          productId: input.productId,
          variantId: null,
          targetSubscriptionId: null,
          requestedDays: input.requestedDays,
          requestedGb: input.requestedGb,
          desiredUsername: input.desiredUsername?.trim() || null,
          renewalWarningAcknowledged: 1,
          amountToman: 0,
          status: 'paid_provisioning',
          idempotencyKey: `admin_gift:${input.userId}:${now}:${Math.random().toString(36).slice(2, 8)}`,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      txDb
        .insert(auditLogs)
        .values({
          adminUserId: input.adminUserId,
          action: 'user.gift_subscription',
          targetType: 'user',
          targetId: String(input.userId),
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          afterJson: JSON.stringify({
            orderId: order.id,
            productId: input.productId,
            requestedDays: input.requestedDays,
            requestedGb: input.requestedGb,
          }),
          payloadJson: JSON.stringify({ note: input.note ?? null }),
          createdAt: now,
        })
        .run();

      return order;
    });
  }

  listAwaitingReceiptOrders(limit = 100) {
    return this.db
      .select({
        order: orders,
        username: users.username,
        firstName: users.firstName,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .where(eq(orders.status, 'awaiting_receipt'))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit)
      .all();
  }

  dismissStaleOrder(
    orderId: number,
    adminUserId: number,
    reason: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const updated = txDb
        .update(orders)
        .set({
          status: 'rejected',
          lastError: `admin_dismissed: ${reason.slice(0, 200)}`,
          updatedAt: now,
        })
        .where(and(eq(orders.id, orderId), eq(orders.status, 'awaiting_receipt')))
        .returning()
        .get();

      if (!updated) return null;

      this.promoService?.releaseReservationInTx(txDb, updated.id, `admin_dismissed: ${reason}`);

      txDb
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'order.dismiss_stale',
          targetType: 'order',
          targetId: String(updated.id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify({ status: 'awaiting_receipt' }),
          afterJson: JSON.stringify({ status: 'rejected', reason }),
          payloadJson: JSON.stringify({ reason }),
          createdAt: now,
        })
        .run();

      return updated;
    });
  }

  listAdminOrders(
    params: {
      status?: string;
      orderType?: string;
      paymentMethod?: string;
      providerKey?: string;
      userId?: number;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 80));
    const offset = Math.max(0, params.offset ?? 0);
    const conds: SQL[] = [];

    if (params.status === 'in_progress') {
      conds.push(inArray(orders.status, ['paid_provisioning', 'provisioning_in_progress']));
    } else if (params.status) {
      conds.push(eq(orders.status, params.status as typeof orders.$inferSelect['status']));
    }
    if (params.orderType) {
      conds.push(eq(orders.orderType, params.orderType as typeof orders.$inferSelect['orderType']));
    }
    if (params.paymentMethod) {
      conds.push(
        eq(orders.paymentMethod, params.paymentMethod as typeof orders.$inferSelect['paymentMethod']),
      );
    }
    if (params.providerKey) {
      conds.push(eq(orders.providerKey, params.providerKey));
    }
    if (params.userId && Number.isInteger(params.userId) && params.userId > 0) {
      conds.push(eq(orders.userId, params.userId));
    }

    const cleanQ = params.q?.trim().replace(/^@+/, '');
    if (cleanQ) {
      const idNum = Number(cleanQ);
      const parts: SQL[] = [
        like(users.username, `%${cleanQ}%`),
        like(users.firstName, `%${cleanQ}%`),
        like(orders.desiredUsername, `%${cleanQ}%`),
        like(orders.lastError, `%${cleanQ}%`),
      ];
      if (Number.isInteger(idNum) && idNum > 0) {
        parts.push(eq(orders.id, idNum), eq(orders.userId, idNum));
      }
      const joined = or(...parts);
      if (joined) conds.push(joined);
    }

    const whereExpr = conds.length > 0 ? and(...conds) : undefined;
    const rows = this.db
      .select({
        order: orders,
        username: users.username,
        firstName: users.firstName,
        productName: products.name,
        variantName: productVariants.name,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .leftJoin(products, eq(orders.productId, products.id))
      .leftJoin(productVariants, eq(orders.variantId, productVariants.id))
      .where(whereExpr)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit)
      .offset(offset)
      .all();

    const orderIds = rows.map((r) => r.order.id);
    const receiptRows =
      orderIds.length > 0
        ? this.db
            .select({
              id: receipts.id,
              orderId: receipts.orderId,
              status: receipts.status,
              imagePath: receipts.imagePath,
            })
            .from(receipts)
            .where(inArray(receipts.orderId, orderIds))
            .all()
        : [];
    const receiptMap = new Map<number, (typeof receiptRows)[number]>();
    for (const r of receiptRows) {
      if (r.orderId) receiptMap.set(r.orderId, r);
    }

    const countRows = this.db
      .select({
        status: orders.status,
        cnt: sql<number>`COUNT(*)`,
      })
      .from(orders)
      .groupBy(orders.status)
      .all();
    const byStatus = new Map(countRows.map((c) => [c.status, Number(c.cnt) || 0]));
    const allCount = countRows.reduce((acc, c) => acc + (Number(c.cnt) || 0), 0);

    return {
      orders: rows.map((r) => {
        const rec = receiptMap.get(r.order.id);
        return {
          ...r,
          receiptId: rec?.id ?? null,
          receiptStatus: rec?.status ?? null,
          hasReceiptImage: Boolean(rec?.imagePath),
        };
      }),
      counts: {
        all: allCount,
        completed: byStatus.get('completed') ?? 0,
        paid_provisioning_failed: byStatus.get('paid_provisioning_failed') ?? 0,
        in_progress:
          (byStatus.get('paid_provisioning') ?? 0) +
          (byStatus.get('provisioning_in_progress') ?? 0),
        awaiting_receipt: byStatus.get('awaiting_receipt') ?? 0,
        rejected: byStatus.get('rejected') ?? 0,
        refunded: byStatus.get('refunded') ?? 0,
      },
    };
  }

  getAdminOrderDetail(orderId: number) {
    const row = this.db
      .select({
        order: orders,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        walletBalance: users.walletBalance,
        isBanned: users.isBanned,
        productName: products.name,
        variantName: productVariants.name,
        variantTrafficGb: productVariants.trafficGb,
        variantDurationDays: productVariants.durationDays,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .leftJoin(products, eq(orders.productId, products.id))
      .leftJoin(productVariants, eq(orders.variantId, productVariants.id))
      .where(eq(orders.id, orderId))
      .get();

    if (!row) return null;

    const receipt =
      this.db.select().from(receipts).where(eq(receipts.orderId, orderId)).get() ?? null;

    const walletTxs = this.db
      .select()
      .from(walletTransactions)
      .where(
        and(
          eq(walletTransactions.referenceType, 'order'),
          eq(walletTransactions.referenceId, orderId),
        ),
      )
      .orderBy(desc(walletTransactions.createdAt), desc(walletTransactions.id))
      .all();

    const sub =
      (row.order.targetSubscriptionId
        ? this.db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.id, row.order.targetSubscriptionId))
            .get()
        : this.db.select().from(subscriptions).where(eq(subscriptions.orderId, orderId)).get()) ??
      null;

    return {
      order: row.order,
      user: {
        id: row.order.userId,
        username: row.username,
        firstName: row.firstName,
        lastName: row.lastName,
        walletBalance: row.walletBalance ?? 0,
        isBanned: row.isBanned === 1,
      },
      productName: row.productName,
      variantName: row.variantName,
      variantTrafficGb: row.variantTrafficGb,
      variantDurationDays: row.variantDurationDays,
      receipt: receipt
        ? {
            ...receipt,
            hasImage: Boolean(receipt.imagePath),
          }
        : null,
      walletTransactions: walletTxs,
      subscription: sub,
    };
  }
}
