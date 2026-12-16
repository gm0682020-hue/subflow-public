import { and, desc, eq, gte, ne, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { AppError } from '../core/domain/errors.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, orders, products, receipts, subscriptions, users } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { NotifierService } from './notifier.service.js';
import { handlePaidOrderProvisionFailure } from './order-failure.js';
import type { OrderService } from './order.service.js';
import type { ProvisioningService } from './provisioning.service.js';
import type { ReceiptService } from './receipt.service.js';
import type { SettingsService } from './settings.service.js';
import type { SubscriptionService } from './subscription.service.js';
import type { WalletService } from './wallet.service.js';

const GB_BYTES = 1024 * 1024 * 1024;

export interface ParsedRenewalCheckpoint {
  preExpiresAtMs?: number | null;
  preTotalBytes?: number;
  preUsedBytes?: number;
  preStatus?: string | null;
  targetSubId?: number;
  addedGb?: number;
  addedDays?: number;
  applied?: boolean;
  replacedSubscriptionUrl?: boolean;
}

export interface ReceiptImpactSummary {
  receiptId: number;
  purpose: 'wallet_topup' | 'order_payment';
  status: string;
  instantProvisioned: boolean;
  provisionalWalletCreditToman: number;
  userWalletBalance: number;
  userInstantBlocked: boolean;
  enforcementStatus: string;
  duplicates: {
    duplicateImageReceiptIds: number[];
    duplicateRefReceiptIds: number[];
    hasDuplicate: boolean;
  };
  linkedOrder: {
    id: number;
    orderType: string;
    status: string;
    amountToman: number;
    isProvisional: boolean;
    canRollbackRenewal: boolean;
  } | null;
  linkedSubscription: {
    id: number;
    providerKey: string;
    upstreamId: string;
    label: string;
    status: string;
    usedBytes: number;
    totalBytes: number;
    expiresAtMs: number | null;
    supersededBySubscriptionId: number | null;
  } | null;
  downstreamWalletOrders: Array<{
    orderId: number;
    orderType: string;
    amountToman: number;
    status: string;
    subscriptionId: number | null;
    subscriptionStatus: string | null;
  }>;
  savedEnforcement: Record<string, unknown> | null;
}

export interface EnforceRejectedResult {
  enforcementStatus: 'auto_revoked' | 'manual_pending';
  disabledSubscriptionIds: number[];
  rolledBackSubscriptionIds: number[];
  clawedBackWalletToman: number;
  remainingUnrecoveredToman: number;
  ambiguousReasons: string[];
  errors: string[];
}

export class InstantDeliveryService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly settingsService: SettingsService,
    private readonly receiptService: ReceiptService,
    private readonly walletService: WalletService,
    private readonly orderService: OrderService,
    private readonly provisioningService: ProvisioningService,
    private readonly subscriptionService: SubscriptionService,
    private readonly notifierService: NotifierService,
  ) {}

  private countPendingProvisional(userId: number, excludeReceiptId?: number): number {
    const conds = [
      eq(receipts.userId, userId),
      eq(receipts.status, 'pending'),
      eq(receipts.instantProvisioned, 1),
    ];
    if (excludeReceiptId !== undefined) {
      conds.push(ne(receipts.id, excludeReceiptId));
    }
    const row = this.db
      .select({ total: sql<number>`count(*)` })
      .from(receipts)
      .where(and(...conds))
      .get();
    return Number(row?.total ?? 0);
  }

  evaluateOrderEligibility(params: {
    userId: number;
    orderType: 'purchase' | 'renew';
    productId: number | null;
    amountToman: number;
    receiptId: number;
  }): { eligible: boolean; reasonCode?: string; reasonMessageFa?: string } {
    const cfg = this.settingsService.getAll();
    if (!cfg.instant_delivery_enabled) {
      return { eligible: false, reasonCode: 'instant_disabled', reasonMessageFa: 'تحویل آنی غیرفعال است.' };
    }
    if (params.orderType === 'renew' && !cfg.instant_delivery_renew_enabled) {
      return {
        eligible: false,
        reasonCode: 'instant_renew_disabled',
        reasonMessageFa: 'تحویل آنی برای تمدید غیرفعال است.',
      };
    }

    const user = this.db.select().from(users).where(eq(users.id, params.userId)).get();
    if (!user || user.isBanned === 1) {
      return { eligible: false, reasonCode: 'user_banned', reasonMessageFa: 'کاربر مسدود است.' };
    }
    if (user.instantDeliveryBlocked === 1) {
      return {
        eligible: false,
        reasonCode: 'user_instant_blocked',
        reasonMessageFa: 'تحویل آنی برای این کاربر محدود شده است.',
      };
    }

    if (params.productId) {
      const prod = this.db
        .select({ allowInstantDelivery: products.allowInstantDelivery })
        .from(products)
        .where(eq(products.id, params.productId))
        .get();
      if (prod && prod.allowInstantDelivery === 0) {
        return {
          eligible: false,
          reasonCode: 'product_instant_disabled',
          reasonMessageFa: 'تحویل آنی برای این محصول غیرفعال است.',
        };
      }
    }

    if (
      cfg.instant_delivery_max_amount_toman > 0 &&
      params.amountToman > cfg.instant_delivery_max_amount_toman
    ) {
      return {
        eligible: false,
        reasonCode: 'amount_over_instant_limit',
        reasonMessageFa: 'مبلغ سفارش بالاتر از سقف تحویل آنی است.',
      };
    }

    if (cfg.instant_delivery_max_pending_per_user > 0) {
      const openInstant = this.countPendingProvisional(params.userId, params.receiptId);
      if (openInstant >= cfg.instant_delivery_max_pending_per_user) {
        return {
          eligible: false,
          reasonCode: 'pending_instant_cap_reached',
          reasonMessageFa: 'سقف سفارش‌های تحویل‌آنی تاییدنشده همزمان پر شده است.',
        };
      }
    }

    const rcpt = this.receiptService.getById(params.receiptId);
    if (rcpt && cfg.instant_delivery_block_duplicates) {
      const dup = this.receiptService.findDuplicateIndicators(rcpt);
      if (dup.hasDuplicate) {
        return {
          eligible: false,
          reasonCode: 'duplicate_receipt_detected',
          reasonMessageFa: 'تصویر رسید یا کد پیگیری تکراری تشخیص داده شد.',
        };
      }
    }

    return { eligible: true };
  }

  async tryProvisionOrderImmediately(params: {
    orderId: number;
    receiptId: number;
    notifyUser?: boolean;
  }): Promise<{
    provisioned: boolean;
    reasonCode?: string;
    reasonMessageFa?: string;
    subscription?: typeof subscriptions.$inferSelect;
  }> {
    const order = this.db.select().from(orders).where(eq(orders.id, params.orderId)).get();
    const receipt = this.db.select().from(receipts).where(eq(receipts.id, params.receiptId)).get();
    if (!order || !receipt || order.orderType === 'trial') {
      return { provisioned: false, reasonCode: 'invalid_order' };
    }

    const check = this.evaluateOrderEligibility({
      userId: order.userId,
      orderType: order.orderType as 'purchase' | 'renew',
      productId: order.productId,
      amountToman: order.amountToman,
      receiptId: receipt.id,
    });

    if (!check.eligible) {
      this.db
        .update(receipts)
        .set({
          enforcementSummaryJson: JSON.stringify({
            instantSkippedReason: check.reasonCode,
            instantSkippedMessage: check.reasonMessageFa,
          }),
        })
        .where(eq(receipts.id, receipt.id))
        .run();
      return {
        provisioned: false,
        reasonCode: check.reasonCode,
        reasonMessageFa: check.reasonMessageFa,
      };
    }

    const promoted = runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const updatedOrder = txDb
        .update(orders)
        .set({
          status: 'paid_provisioning',
          isProvisional: 1,
          updatedAt: now,
        })
        .where(and(eq(orders.id, order.id), eq(orders.status, 'awaiting_receipt')))
        .returning()
        .get();
      if (!updatedOrder) return false;
      txDb
        .update(receipts)
        .set({ instantProvisioned: 1 })
        .where(eq(receipts.id, receipt.id))
        .run();
      return true;
    });

    if (!promoted) {
      return { provisioned: false, reasonCode: 'already_claimed' };
    }

    const prov = await this.provisioningService.executeOrder(order.id);
    if (prov.outcome === 'completed') {
      if (params.notifyUser !== false) {
        const cfg = this.settingsService.getAll();
        const notice = cfg.bot_texts.instant_delivery_notice?.trim() ||
          '⚡ سرویس شما برای جلوگیری از معطلی به‌صورت موقت فعال و تحویل شد. رسید شما در صف بررسی ادمین است و در صورت عدم تطابق، سرویس غیرفعال خواهد شد.';
        const header =
          order.orderType === 'renew'
            ? `⚡ تمدید آنی اشتراک شما انجام شد.\n\n${notice}`
            : `⚡ سفارش شما تحویل آنی شد.\n\n${notice}`;
        await this.notifierService.deliverSubscriptionToUser(
          order.userId,
          prov.subscription,
          header,
          order.id,
        );
      }
      return { provisioned: true, subscription: prov.subscription };
    }

    if (prov.outcome === 'failed') {
      await handlePaidOrderProvisionFailure(
        { orderService: this.orderService, notifierService: this.notifierService },
        {
          order: prov.order,
          failureKind: prov.failureKind,
          reasonCode: prov.reasonCode,
          error: prov.error,
          source: 'instant_delivery',
          allowAutoRefund: false,
        },
      );
    }

    return { provisioned: true };
  }

  tryProvisionTopupImmediately(receiptId: number): {
    credited: boolean;
    amountToman: number;
    reasonCode?: string;
    reasonMessageFa?: string;
  } {
    const cfg = this.settingsService.getAll();
    if (!cfg.instant_delivery_enabled || !cfg.instant_delivery_wallet_topup_enabled) {
      return {
        credited: false,
        amountToman: 0,
        reasonCode: 'topup_instant_disabled',
        reasonMessageFa: 'شارژ آنی کیف‌پول پیش از تایید ادمین غیرفعال است.',
      };
    }

    const rcpt = this.receiptService.getById(receiptId);
    if (!rcpt || rcpt.purpose !== 'wallet_topup' || rcpt.status !== 'pending') {
      return { credited: false, amountToman: 0, reasonCode: 'invalid_receipt' };
    }

    const user = this.db.select().from(users).where(eq(users.id, rcpt.userId)).get();
    if (!user || user.isBanned === 1 || user.instantDeliveryBlocked === 1) {
      return {
        credited: false,
        amountToman: 0,
        reasonCode: 'user_instant_blocked',
        reasonMessageFa: 'کاربر برای دریافت اعتبار آنی محدود شده است.',
      };
    }

    if (
      cfg.instant_delivery_max_amount_toman > 0 &&
      rcpt.amountToman > cfg.instant_delivery_max_amount_toman
    ) {
      return {
        credited: false,
        amountToman: 0,
        reasonCode: 'amount_over_instant_limit',
        reasonMessageFa: 'مبلغ شارژ بالاتر از سقف اعتبار آنی است.',
      };
    }

    if (cfg.instant_delivery_max_pending_per_user > 0) {
      const openCount = this.countPendingProvisional(rcpt.userId, rcpt.id);
      if (openCount >= cfg.instant_delivery_max_pending_per_user) {
        return {
          credited: false,
          amountToman: 0,
          reasonCode: 'pending_instant_cap_reached',
          reasonMessageFa: 'سقف رسیدهای معلق تحویل‌آنی پر شده است.',
        };
      }
    }

    if (cfg.instant_delivery_block_duplicates) {
      const dup = this.receiptService.findDuplicateIndicators(rcpt);
      if (dup.hasDuplicate) {
        return {
          credited: false,
          amountToman: 0,
          reasonCode: 'duplicate_receipt_detected',
          reasonMessageFa: 'رسید یا کد پیگیری تکراری است.',
        };
      }
    }

    const applied = runImmediateTx(this.sqlite, this.db, (txDb) => {
      const upd = txDb
        .update(receipts)
        .set({
          instantProvisioned: 1,
          provisionalWalletCreditToman: rcpt.amountToman,
        })
        .where(
          and(
            eq(receipts.id, rcpt.id),
            eq(receipts.status, 'pending'),
            eq(receipts.instantProvisioned, 0),
          ),
        )
        .returning()
        .get();
      if (!upd) return false;
      this.walletService.applyTxMutation(txDb, {
        userId: rcpt.userId,
        type: 'receipt_topup',
        amountToman: rcpt.amountToman,
        idempotencyKey: `provisional_receipt_credit:${rcpt.id}`,
        referenceType: 'receipt',
        referenceId: rcpt.id,
        note: `اعتبار موقت شارژ رسید #${rcpt.id} (در انتظار تایید)`,
      });
      return true;
    });

    return { credited: applied, amountToman: applied ? rcpt.amountToman : 0 };
  }

  computeReceiptImpact(receiptId: number): ReceiptImpactSummary | null {
    const rcpt = this.receiptService.getById(receiptId);
    if (!rcpt) return null;
    const user = this.db.select().from(users).where(eq(users.id, rcpt.userId)).get();
    const order = rcpt.orderId
      ? this.db.select().from(orders).where(eq(orders.id, rcpt.orderId)).get()
      : null;

    let linkedSub: typeof subscriptions.$inferSelect | null = null;
    let canRollbackRenewal = false;
    if (order) {
      if (order.orderType === 'renew' && order.renewalCheckpointJson) {
        try {
          const cp = JSON.parse(order.renewalCheckpointJson) as ParsedRenewalCheckpoint;
          canRollbackRenewal = Boolean(cp.applied && (cp.preTotalBytes !== undefined || cp.replacedSubscriptionUrl));
        } catch {
          canRollbackRenewal = false;
        }
      }
      linkedSub =
        this.db.select().from(subscriptions).where(eq(subscriptions.orderId, order.id)).get() ??
        (order.targetSubscriptionId
          ? this.db
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.id, order.targetSubscriptionId))
              .get() ?? null
          : null);
    }

    const downstreamWalletOrders: ReceiptImpactSummary['downstreamWalletOrders'] = [];
    if (rcpt.purpose === 'wallet_topup' && rcpt.instantProvisioned === 1) {
      const wOrders = this.db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, rcpt.userId),
            eq(orders.paymentMethod, 'wallet'),
            gte(orders.createdAt, rcpt.createdAt),
            ne(orders.status, 'rejected'),
            ne(orders.status, 'refunded'),
          ),
        )
        .orderBy(desc(orders.createdAt))
        .limit(10)
        .all();
      for (const wo of wOrders) {
        const sub =
          this.db.select().from(subscriptions).where(eq(subscriptions.orderId, wo.id)).get() ?? null;
        downstreamWalletOrders.push({
          orderId: wo.id,
          orderType: wo.orderType,
          amountToman: wo.amountToman,
          status: wo.status,
          subscriptionId: sub?.id ?? null,
          subscriptionStatus: sub?.cachedStatus ?? null,
        });
      }
    }

    let savedEnforcement: Record<string, unknown> | null = null;
    if (rcpt.enforcementSummaryJson) {
      try {
        savedEnforcement = JSON.parse(rcpt.enforcementSummaryJson) as Record<string, unknown>;
      } catch {
        savedEnforcement = null;
      }
    }

    return {
      receiptId: rcpt.id,
      purpose: rcpt.purpose,
      status: rcpt.status,
      instantProvisioned: rcpt.instantProvisioned === 1,
      provisionalWalletCreditToman: rcpt.provisionalWalletCreditToman,
      userWalletBalance: user?.walletBalance ?? 0,
      userInstantBlocked: user?.instantDeliveryBlocked === 1,
      enforcementStatus: rcpt.enforcementStatus,
      duplicates: this.receiptService.findDuplicateIndicators(rcpt),
      linkedOrder: order
        ? {
            id: order.id,
            orderType: order.orderType,
            status: order.status,
            amountToman: order.amountToman,
            isProvisional: order.isProvisional === 1,
            canRollbackRenewal,
          }
        : null,
      linkedSubscription: linkedSub
        ? {
            id: linkedSub.id,
            providerKey: linkedSub.providerKey,
            upstreamId: linkedSub.upstreamId,
            label: linkedSub.label,
            status: linkedSub.cachedStatus ?? 'active',
            usedBytes: linkedSub.cachedUsedBytes ?? 0,
            totalBytes: linkedSub.cachedTotalBytes ?? 0,
            expiresAtMs: linkedSub.cachedExpiresAt,
            supersededBySubscriptionId: linkedSub.supersededBySubscriptionId,
          }
        : null,
      downstreamWalletOrders,
      savedEnforcement,
    };
  }

  private async rollbackRenewalOrder(
    order: typeof orders.$inferSelect,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{
    action: 'disabled' | 'rolled_back' | 'ambiguous';
    subscriptionId: number | null;
    note: string;
  }> {
    let cp: ParsedRenewalCheckpoint | null = null;
    if (order.renewalCheckpointJson) {
      try {
        cp = JSON.parse(order.renewalCheckpointJson) as ParsedRenewalCheckpoint;
      } catch {
        cp = null;
      }
    }

    const replacementSub = this.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.orderId, order.id))
      .get();
    if (cp?.replacedSubscriptionUrl && replacementSub) {
      await this.subscriptionService.setSubscriptionEnabled(replacementSub.id, false, adminUserId, meta);
      return {
        action: 'disabled',
        subscriptionId: replacementSub.id,
        note: `اشتراک جایگزین #${replacementSub.id} غیرفعال شد؛ اشتراک قبلی #${order.targetSubscriptionId ?? '-'} در صورت نیاز به‌صورت دستی قابل بررسی است.`,
      };
    }

    const targetId = cp?.targetSubId ?? order.targetSubscriptionId;
    if (!targetId) {
      return { action: 'ambiguous', subscriptionId: null, note: 'اشتراک هدف تمدید یافت نشد.' };
    }
    const targetSub = this.db.select().from(subscriptions).where(eq(subscriptions.id, targetId)).get();
    if (!targetSub || !this.registry.has(targetSub.providerKey)) {
      return { action: 'ambiguous', subscriptionId: targetId, note: 'ارائه‌دهنده اشتراک در دسترس نیست.' };
    }

    const adapter = this.registry.get(targetSub.providerKey);
    const live = await adapter.getSubscriptionStatus(targetSub.upstreamId).catch(() => null);
    const now = Date.now();
    const preTotalBytes = cp?.preTotalBytes;
    const preExpiresAtMs = cp?.preExpiresAtMs;

    const alreadyExpiredBeforeRenew = preExpiresAtMs !== undefined && preExpiresAtMs !== null && preExpiresAtMs <= now;
    const burnedPastOldLimit =
      preTotalBytes !== undefined &&
      preTotalBytes > 0 &&
      live !== null &&
      live.usedBytes >= preTotalBytes;

    if (alreadyExpiredBeforeRenew || burnedPastOldLimit) {
      await this.subscriptionService.setSubscriptionEnabled(targetSub.id, false, adminUserId, meta);
      return {
        action: 'disabled',
        subscriptionId: targetSub.id,
        note: burnedPastOldLimit
          ? `کاربر پیش از بررسی بیش از سهمیه قبلی مصرف کرده بود؛ اشتراک #${targetSub.id} غیرفعال شد.`
          : `زمان قبلی اشتراک #${targetSub.id} به پایان رسیده بود؛ اشتراک غیرفعال شد.`,
      };
    }

    if (preTotalBytes !== undefined || preExpiresAtMs !== undefined) {
      const totalGb =
        preTotalBytes !== undefined && preTotalBytes > 0
          ? Math.max(0.1, Math.round((preTotalBytes / GB_BYTES) * 100) / 100)
          : undefined;
      const totalDays =
        preExpiresAtMs !== undefined && preExpiresAtMs !== null && preExpiresAtMs > now
          ? Math.max(1, Math.ceil((preExpiresAtMs - now) / 86_400_000))
          : undefined;
      if (totalGb !== undefined || totalDays !== undefined) {
        try {
          await this.subscriptionService.updateSubscriptionLimits(
            targetSub.id,
            { totalGb, totalDays },
            adminUserId,
            meta,
          );
          return {
            action: 'rolled_back',
            subscriptionId: targetSub.id,
            note: `اشتراک #${targetSub.id} دقیقاً به مقادیر قبل از تمدید بازگردانده شد.`,
          };
        } catch {
          return {
            action: 'ambiguous',
            subscriptionId: targetSub.id,
            note: `تغییر مستقیم حجم/زمان برای پنل اشتراک #${targetSub.id} پشتیبانی نمی‌شود یا با خطا مواجه شد؛ کنترل دستی لازم است.`,
          };
        }
      }
    }

    return {
      action: 'ambiguous',
      subscriptionId: targetSub.id,
      note: `امکان بازگشت خودکار کامل تمدید #${targetSub.id} وجود نداشت؛ کنترل دستی لازم است.`,
    };
  }

  async rollbackSubscriptionLastRenewal(
    subscriptionId: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const latestRenewOrder = this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.targetSubscriptionId, subscriptionId),
          eq(orders.orderType, 'renew'),
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(1)
      .get();
    if (!latestRenewOrder || !latestRenewOrder.renewalCheckpointJson) {
      throw new AppError('NOT_FOUND', 'سابقه تمدید قابل بازگشت برای این اشتراک یافت نشد.', 404);
    }
    return this.rollbackRenewalOrder(latestRenewOrder, adminUserId, meta);
  }

  async enforceRejectedReceipt(input: {
    receiptId: number;
    adminUserId: number;
    mode: 'auto_revoke' | 'manual_only';
    restrictUserInstant?: boolean;
    rejectionReason?: string;
    meta?: { ipAddress?: string; userAgent?: string };
  }): Promise<EnforceRejectedResult> {
    const impact = this.computeReceiptImpact(input.receiptId);
    if (!impact) {
      throw new AppError('NOT_FOUND', 'رسید یافت نشد.', 404);
    }
    const rcpt = this.receiptService.getById(input.receiptId)!;
    const now = Date.now();

    if (input.restrictUserInstant) {
      this.db
        .update(users)
        .set({
          instantDeliveryBlocked: 1,
          instantTrustNote:
            input.rejectionReason?.trim() || `محدودشده پس از رد رسید #${rcpt.id}`,
          updatedAt: now,
        })
        .where(eq(users.id, rcpt.userId))
        .run();
    }

    if (input.mode === 'manual_only') {
      const summary = {
        mode: 'manual_only',
        instantProvisioned: impact.instantProvisioned,
        linkedOrderId: impact.linkedOrder?.id ?? null,
        linkedSubscriptionId: impact.linkedSubscription?.id ?? null,
        provisionalWalletCreditToman: impact.provisionalWalletCreditToman,
        userWalletBalance: impact.userWalletBalance,
        note: 'رسید بدون دستکاری خودکار سرویس/کیف‌پول رد شد؛ مدیریت دستی فعال است.',
      };
      this.db
        .update(receipts)
        .set({
          enforcementStatus: 'manual_pending',
          enforcementSummaryJson: JSON.stringify(summary),
        })
        .where(eq(receipts.id, rcpt.id))
        .run();

      this.db
        .insert(auditLogs)
        .values({
          adminUserId: input.adminUserId,
          action: 'receipt.enforce_manual',
          targetType: 'receipt',
          targetId: String(rcpt.id),
          ipAddress: input.meta?.ipAddress ?? null,
          userAgent: input.meta?.userAgent ?? null,
          payloadJson: JSON.stringify(summary),
          createdAt: now,
        })
        .run();

      return {
        enforcementStatus: 'manual_pending',
        disabledSubscriptionIds: [],
        rolledBackSubscriptionIds: [],
        clawedBackWalletToman: 0,
        remainingUnrecoveredToman: impact.provisionalWalletCreditToman,
        ambiguousReasons: ['رد ثبتی برای مدیریت دستی انتخاب شد.'],
        errors: [],
      };
    }

    const disabledSubscriptionIds: number[] = [];
    const rolledBackSubscriptionIds: number[] = [];
    const ambiguousReasons: string[] = [];
    const errors: string[] = [];
    let clawedBackWalletToman = 0;

    // 1. Order-linked subscription disable / renewal rollback
    if (impact.linkedOrder) {
      const ord = this.db.select().from(orders).where(eq(orders.id, impact.linkedOrder.id)).get();
      if (ord) {
        if (ord.orderType === 'purchase' && impact.linkedSubscription) {
          if (impact.linkedSubscription.status !== 'disabled') {
            try {
              await this.subscriptionService.setSubscriptionEnabled(
                impact.linkedSubscription.id,
                false,
                input.adminUserId,
                input.meta,
              );
              disabledSubscriptionIds.push(impact.linkedSubscription.id);
            } catch (err) {
              errors.push(
                err instanceof Error ? err.message : `خطا در غیرفعال‌سازی اشتراک #${impact.linkedSubscription.id}`,
              );
            }
          }
        } else if (ord.orderType === 'renew' && ord.isProvisional === 1) {
          try {
            const rb = await this.rollbackRenewalOrder(ord, input.adminUserId, input.meta);
            if (rb.action === 'disabled' && rb.subscriptionId) {
              disabledSubscriptionIds.push(rb.subscriptionId);
            } else if (rb.action === 'rolled_back' && rb.subscriptionId) {
              rolledBackSubscriptionIds.push(rb.subscriptionId);
            } else {
              ambiguousReasons.push(rb.note);
            }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : 'خطا در بازگردانی تمدید');
          }
        }
      }
    }

    // 2. Non-negative wallet clawback + unambiguous topup purchase revocation
    let remainingTainted = rcpt.provisionalWalletCreditToman;
    if (remainingTainted > 0) {
      const clawRes = runImmediateTx(this.sqlite, this.db, (txDb) => {
        const freshUser = txDb
          .select({ walletBalance: users.walletBalance })
          .from(users)
          .where(eq(users.id, rcpt.userId))
          .get();
        const available = freshUser?.walletBalance ?? 0;
        const canClaw = Math.min(available, remainingTainted);
        if (canClaw > 0) {
          const tx = this.walletService.applyTxMutation(txDb, {
            userId: rcpt.userId,
            type: 'fraud_clawback',
            amountToman: -canClaw,
            idempotencyKey: `fraud_clawback:${rcpt.id}`,
            referenceType: 'receipt',
            referenceId: rcpt.id,
            note: `بازپس‌گیری موجودی نامعتبر رسید #${rcpt.id}`,
            createdByAdminId: input.adminUserId,
          });
          if (tx.applied) {
            txDb
              .update(receipts)
              .set({ provisionalWalletCreditToman: Math.max(0, remainingTainted - canClaw) })
              .where(eq(receipts.id, rcpt.id))
              .run();
            return canClaw;
          }
        }
        return 0;
      });
      clawedBackWalletToman += clawRes;
      remainingTainted = Math.max(0, remainingTainted - clawRes);
    }

    if (remainingTainted > 0 && impact.downstreamWalletOrders.length > 0) {
      const purchaseOrders = impact.downstreamWalletOrders.filter(
        (d) => d.orderType === 'purchase' && d.subscriptionId && d.subscriptionStatus !== 'disabled',
      );
      const totalDownstream = impact.downstreamWalletOrders.reduce((s, d) => s + d.amountToman, 0);
      if (purchaseOrders.length === impact.downstreamWalletOrders.length && totalDownstream <= rcpt.amountToman) {
        for (const po of purchaseOrders) {
          try {
            await this.subscriptionService.setSubscriptionEnabled(
              po.subscriptionId!,
              false,
              input.adminUserId,
              input.meta,
            );
            disabledSubscriptionIds.push(po.subscriptionId!);
            remainingTainted = Math.max(0, remainingTainted - po.amountToman);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : `خطا در قطع اشتراک #${po.subscriptionId}`);
          }
        }
      } else {
        ambiguousReasons.push(
          `بخشی از اعتبار شارژشده قبلاً خرج ${impact.downstreamWalletOrders.length} سفارش (از جمله تمدید یا موجودی ترکیبی) شده؛ بررسی دستی در پرونده کاربر لازم است.`,
        );
      }
    }

    const enforcementStatus: 'auto_revoked' | 'manual_pending' =
      ambiguousReasons.length > 0 || errors.length > 0 ? 'manual_pending' : 'auto_revoked';

    const summary = {
      mode: 'auto_revoke',
      disabledSubscriptionIds,
      rolledBackSubscriptionIds,
      clawedBackWalletToman,
      remainingUnrecoveredToman: remainingTainted,
      ambiguousReasons,
      errors,
      updatedAt: now,
    };

    this.db
      .update(receipts)
      .set({
        enforcementStatus,
        enforcementSummaryJson: JSON.stringify(summary),
      })
      .where(eq(receipts.id, rcpt.id))
      .run();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId: input.adminUserId,
        action: 'receipt.enforce_auto',
        targetType: 'receipt',
        targetId: String(rcpt.id),
        ipAddress: input.meta?.ipAddress ?? null,
        userAgent: input.meta?.userAgent ?? null,
        payloadJson: JSON.stringify(summary),
        createdAt: now,
      })
      .run();

    return {
      enforcementStatus,
      disabledSubscriptionIds,
      rolledBackSubscriptionIds,
      clawedBackWalletToman,
      remainingUnrecoveredToman: remainingTainted,
      ambiguousReasons,
      errors,
    };
  }
}
