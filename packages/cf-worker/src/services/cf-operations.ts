import { and, count, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { AppError } from '../../../server/src/core/domain/errors.js';
import {
  auditLogs,
  bankCards,
  orders,
  productVariants,
  products,
  providerInstances,
  receipts,
  subscriptions,
  telegramAdmins,
  userMessages,
  users,
  walletTransactions,
} from '../../../server/src/db/schema.js';
import type { ParsedRenewalCheckpoint, ReceiptImpactSummary } from '../../../server/src/services/instant-delivery.service.js';
import { firstRow, type AppD1Database } from '../db/d1.js';
import type { CfPanelManagerService } from './cf-panel.service.js';
import type { CfSettingsService } from './cf-settings.service.js';

const GB_BYTES = 1024 * 1024 * 1024;

export async function callTelegramBotApi(
  botToken: string | undefined,
  method: string,
  payload: Record<string, unknown> = {},
): Promise<{ ok: boolean; result?: unknown; description?: string }> {
  const token = botToken?.trim();
  if (!token) {
    return { ok: false, description: 'TELEGRAM_BOT_TOKEN در Cloudflare Worker تنظیم نشده است.' };
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as { ok: boolean; result?: unknown; description?: string };
}

export async function computeSetupChecklistD1(
  db: AppD1Database,
  settingsService: CfSettingsService,
  brandMeta: { brandName: string; brandTitle: string; usernamePrefix: string; domainUrl: string },
) {
  const cfg = await settingsService.load();
  const [panelsRow, prodRow, cardRow, tgAdminRow] = await Promise.all([
    db.select({ total: count() }).from(providerInstances).where(eq(providerInstances.isEnabled, 1)),
    db.select({ total: count() }).from(products).where(eq(products.isActive, 1)),
    db.select({ total: count() }).from(bankCards).where(eq(bankCards.isActive, 1)),
    db.select({ total: count() }).from(telegramAdmins).where(eq(telegramAdmins.isActive, 1)),
  ]);

  const activePanels = Number(firstRow(panelsRow)?.total ?? 0);
  const activeProducts = Number(firstRow(prodRow)?.total ?? 0);
  const activeCards = Number(firstRow(cardRow)?.total ?? 0);
  const activeTgAdmins = Number(firstRow(tgAdminRow)?.total ?? 0);
  const channelsDone = Boolean(
    (cfg.receipt_archive_channel.enabled && cfg.receipt_archive_channel.chatId.trim()) ||
      (cfg.admin_alerts_channel.enabled && cfg.admin_alerts_channel.chatId.trim()),
  );
  const brandDone = Boolean((cfg.brand_name?.trim() || brandMeta.brandName) && cfg.admin_locale);

  const steps = [
    { key: 'panels' as const, done: activePanels > 0, count: activePanels, targetSubtab: 'apis' as const },
    { key: 'products' as const, done: activeProducts > 0, count: activeProducts, targetSubtab: 'catalog' as const },
    { key: 'cards' as const, done: activeCards > 0, count: activeCards, targetSubtab: 'cards' as const },
    { key: 'telegram_admins' as const, done: activeTgAdmins > 0, count: activeTgAdmins, targetSubtab: 'telegram' as const },
    { key: 'channels' as const, done: channelsDone, targetSubtab: 'channels' as const },
    { key: 'brand' as const, done: brandDone, targetSubtab: 'setup' as const },
  ];

  const completedCount = steps.filter((s) => s.done).length;
  return {
    steps,
    completedCount,
    totalCount: steps.length,
    isReady: activePanels > 0 && activeProducts > 0 && activeCards > 0 && activeTgAdmins > 0,
    advisories: [],
    effectiveBrand: {
      brandName: cfg.brand_name?.trim() || brandMeta.brandName,
      brandTitle: cfg.brand_title?.trim() || brandMeta.brandTitle,
      usernamePrefix: cfg.username_prefix ?? brandMeta.usernamePrefix,
      miniappUrl: brandMeta.domainUrl,
    },
  };
}

export async function getReceiptImpactSummaryD1(
  db: AppD1Database,
  receiptId: number,
): Promise<ReceiptImpactSummary | null> {
  const rcpt = firstRow(await db.select().from(receipts).where(eq(receipts.id, receiptId)));
  if (!rcpt) return null;
  const user = firstRow(await db.select().from(users).where(eq(users.id, rcpt.userId)));

  const [dupImgRows, dupRefRows] = await Promise.all([
    rcpt.imageSha256
      ? db
          .select({ id: receipts.id })
          .from(receipts)
          .where(and(eq(receipts.imageSha256, rcpt.imageSha256), ne(receipts.id, rcpt.id)))
      : Promise.resolve([]),
    rcpt.referenceCode
      ? db
          .select({ id: receipts.id })
          .from(receipts)
          .where(and(eq(receipts.referenceCode, rcpt.referenceCode), ne(receipts.id, rcpt.id)))
      : Promise.resolve([]),
  ]);

  let linkedOrder: ReceiptImpactSummary['linkedOrder'] = null;
  let linkedSubscription: ReceiptImpactSummary['linkedSubscription'] = null;

  if (rcpt.orderId) {
    const ord = firstRow(await db.select().from(orders).where(eq(orders.id, rcpt.orderId)));
    if (ord) {
      let cp: ParsedRenewalCheckpoint | null = null;
      if (ord.renewalCheckpointJson) {
        try {
          cp = JSON.parse(ord.renewalCheckpointJson) as ParsedRenewalCheckpoint;
        } catch {
          cp = null;
        }
      }
      linkedOrder = {
        id: ord.id,
        orderType: ord.orderType,
        status: ord.status,
        amountToman: ord.amountToman,
        isProvisional: ord.isProvisional === 1,
        canRollbackRenewal: ord.orderType === 'renew' && Boolean(cp && cp.applied !== false),
      };

      let sub = null;
      if (ord.orderType === 'renew' && ord.targetSubscriptionId) {
        sub = firstRow(await db.select().from(subscriptions).where(eq(subscriptions.id, ord.targetSubscriptionId)));
      } else {
        sub = firstRow(await db.select().from(subscriptions).where(eq(subscriptions.orderId, ord.id)));
      }
      if (sub) {
        linkedSubscription = {
          id: sub.id,
          providerKey: sub.providerKey,
          upstreamId: sub.upstreamId,
          label: sub.label,
          status: sub.cachedStatus ?? 'active',
          usedBytes: sub.cachedUsedBytes ?? 0,
          totalBytes: sub.cachedTotalBytes ?? 0,
          expiresAtMs: sub.cachedExpiresAt ?? null,
          supersededBySubscriptionId: sub.supersededBySubscriptionId ?? null,
        };
      }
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
    provisionalWalletCreditToman: rcpt.provisionalWalletCreditToman ?? 0,
    userWalletBalance: user?.walletBalance ?? 0,
    userInstantBlocked: user?.instantDeliveryBlocked === 1,
    enforcementStatus: rcpt.enforcementStatus ?? 'none',
    duplicates: {
      duplicateImageReceiptIds: dupImgRows.map((d) => d.id),
      duplicateRefReceiptIds: dupRefRows.map((d) => d.id),
      hasDuplicate: dupImgRows.length > 0 || dupRefRows.length > 0,
    },
    linkedOrder,
    linkedSubscription,
    downstreamWalletOrders: [],
    savedEnforcement,
  };
}

export async function reviewReceiptD1(
  db: AppD1Database,
  panelMgr: CfPanelManagerService,
  receiptId: number,
  adminId: number,
  input: {
    decision: 'approved' | 'rejected';
    rejectionReason?: string;
    approvedAmountToman?: number;
    enforcementMode?: 'auto_revoke' | 'manual_only';
    restrictUserInstant?: boolean;
  },
  meta: { ipAddress?: string; userAgent?: string } = {},
) {
  const rcpt = firstRow(await db.select().from(receipts).where(eq(receipts.id, receiptId)));
  if (!rcpt) throw new AppError('NOT_FOUND', 'رسید یافت نشد.', 404);
  if (rcpt.status !== 'pending') {
    throw new AppError('ALREADY_REVIEWED', 'این رسید قبلاً بررسی شده است.', 409);
  }

  const now = Date.now();
  const approvedAmt = input.approvedAmountToman ?? rcpt.amountToman;

  if (input.decision === 'approved') {
    if (rcpt.purpose === 'wallet_topup') {
      const alreadyCredited = rcpt.instantProvisioned === 1 ? rcpt.provisionalWalletCreditToman : 0;
      const diff = approvedAmt - alreadyCredited;
      const user = firstRow(await db.select().from(users).where(eq(users.id, rcpt.userId)));
      if (!user) throw new AppError('NOT_FOUND', 'کاربر یافت نشد.', 404);
      const nextBal = Math.max(0, user.walletBalance + diff);

      const batch = [
        db.$raw
          .prepare(
            `UPDATE receipts SET status = 'approved', reviewed_by_admin_id = ?, reviewed_via = 'web_admin', reviewed_at = ?, approved_amount_toman = ?, enforcement_status = ? WHERE id = ?`,
          )
          .bind(adminId, now, approvedAmt, rcpt.instantProvisioned === 1 ? 'verified_clean' : 'none', rcpt.id),
      ];
      if (diff !== 0) {
        batch.push(
          db.$raw.prepare(`UPDATE users SET wallet_balance = ?, updated_at = ? WHERE id = ?`).bind(nextBal, now, user.id),
          db.$raw
            .prepare(
              `INSERT INTO wallet_transactions (user_id, type, amount_toman, balance_after, idempotency_key, reference_type, reference_id, note, created_by_admin_id, created_at)
               VALUES (?, 'topup', ?, ?, ?, 'receipt', ?, ?, ?, ?)`,
            )
            .bind(
              user.id,
              diff,
              nextBal,
              `cf:receipt:approve:${rcpt.id}:${now}`,
              rcpt.id,
              `تایید رسید #${rcpt.id}`,
              adminId,
              now,
            ),
        );
      }
      batch.push(
        db.$raw
          .prepare(
            `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
             VALUES (?, 'receipt.approve', 'receipt', ?, ?, ?, ?, ?)`,
          )
          .bind(adminId, String(rcpt.id), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ approvedAmt }), now),
      );
      await db.$raw.batch(batch);
      return { ok: true, approvedAmountToman: approvedAmt };
    }

    // Order receipt approve
    const batch = [
      db.$raw
        .prepare(
          `UPDATE receipts SET status = 'approved', reviewed_by_admin_id = ?, reviewed_via = 'web_admin', reviewed_at = ?, approved_amount_toman = ?, enforcement_status = ? WHERE id = ?`,
        )
        .bind(adminId, now, approvedAmt, rcpt.instantProvisioned === 1 ? 'verified_clean' : 'none', rcpt.id),
    ];
    if (rcpt.orderId) {
      batch.push(
        db.$raw
          .prepare(`UPDATE orders SET is_provisional = 0, updated_at = ? WHERE id = ?`)
          .bind(now, rcpt.orderId),
      );
    }
    batch.push(
      db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
           VALUES (?, 'receipt.approve', 'receipt', ?, ?, ?, ?, ?)`,
        )
        .bind(adminId, String(rcpt.id), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ orderId: rcpt.orderId }), now),
    );
    await db.$raw.batch(batch);
    return { ok: true, approvedAmountToman: approvedAmt };
  }

  // REJECTED
  const mode = input.enforcementMode ?? 'auto_revoke';
  const summary: Record<string, unknown> = {
    mode,
    disabledSubscriptionIds: [] as number[],
    clawedBackWalletToman: 0,
    remainingUnrecoveredToman: 0,
    errors: [] as string[],
  };
  let enforcementStatus = mode === 'manual_only' ? 'manual_pending' : 'auto_revoked';

  if (mode === 'auto_revoke') {
    if (rcpt.purpose === 'wallet_topup' && rcpt.provisionalWalletCreditToman > 0) {
      const user = firstRow(await db.select().from(users).where(eq(users.id, rcpt.userId)));
      if (user) {
        const claw = Math.min(user.walletBalance, rcpt.provisionalWalletCreditToman);
        const rem = Math.max(0, rcpt.provisionalWalletCreditToman - claw);
        summary.clawedBackWalletToman = claw;
        summary.remainingUnrecoveredToman = rem;
        if (claw > 0) {
          const nextBal = user.walletBalance - claw;
          await db.$raw.batch([
            db.$raw.prepare(`UPDATE users SET wallet_balance = ?, updated_at = ? WHERE id = ?`).bind(nextBal, now, user.id),
            db.$raw
              .prepare(
                `INSERT INTO wallet_transactions (user_id, type, amount_toman, balance_after, idempotency_key, reference_type, reference_id, note, created_by_admin_id, created_at)
                 VALUES (?, 'fraud_clawback', ?, ?, ?, 'receipt', ?, ?, ?, ?)`,
              )
              .bind(
                user.id,
                -claw,
                nextBal,
                `cf:receipt:clawback:${rcpt.id}:${now}`,
                rcpt.id,
                `برگشت اعتبار رسید ردشده #${rcpt.id}`,
                adminId,
                now,
              ),
          ]);
        }
        if (rem > 0) enforcementStatus = 'manual_pending';
      }
    } else if (rcpt.purpose === 'order_payment' && rcpt.orderId) {
      const sub = firstRow(await db.select().from(subscriptions).where(eq(subscriptions.orderId, rcpt.orderId)));
      if (sub) {
        try {
          if (panelMgr.registry.has(sub.providerKey)) {
            await panelMgr.registry.get(sub.providerKey).disableSubscription(sub.upstreamId);
          }
          await db
            .update(subscriptions)
            .set({ cachedStatus: 'disabled', updatedAt: now })
            .where(eq(subscriptions.id, sub.id));
          (summary.disabledSubscriptionIds as number[]).push(sub.id);
        } catch (err) {
          (summary.errors as string[]).push(err instanceof Error ? err.message : 'Disable failed');
          enforcementStatus = 'manual_pending';
        }
      }
      await db.update(orders).set({ status: 'rejected', updatedAt: now }).where(eq(orders.id, rcpt.orderId));
    }
  }

  const rejectBatch = [
    db.$raw
      .prepare(
        `UPDATE receipts SET status = 'rejected', reviewed_by_admin_id = ?, reviewed_via = 'web_admin', rejection_reason = ?, reviewed_at = ?, enforcement_status = ?, enforcement_summary_json = ? WHERE id = ?`,
      )
      .bind(
        adminId,
        input.rejectionReason?.trim() || 'رد توسط ادمین',
        now,
        enforcementStatus,
        JSON.stringify(summary),
        rcpt.id,
      ),
    db.$raw
      .prepare(
        `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
         VALUES (?, 'receipt.reject', 'receipt', ?, ?, ?, ?, ?)`,
      )
      .bind(adminId, String(rcpt.id), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify(summary), now),
  ];
  if (input.restrictUserInstant) {
    rejectBatch.push(
      db.$raw
        .prepare(`UPDATE users SET instant_delivery_blocked = 1, updated_at = ? WHERE id = ?`)
        .bind(now, rcpt.userId),
    );
  }
  await db.$raw.batch(rejectBatch);
  return { ok: true, enforcementStatus, summary };
}

export async function getUserFullDetailD1(db: AppD1Database, userId: number) {
  const user = firstRow(await db.select().from(users).where(eq(users.id, userId)));
  if (!user) return null;

  const [ordersRows, subsRows, txRows, receiptsRows, msgsRows, tgAdminRows, freeTrialRows] = await Promise.all([
    db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.createdAt), desc(orders.id)).limit(50),
    db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), isNull(subscriptions.supersededBySubscriptionId)))
      .orderBy(desc(subscriptions.createdAt)),
    db
      .select()
      .from(walletTransactions)
      .where(eq(walletTransactions.userId, userId))
      .orderBy(desc(walletTransactions.createdAt), desc(walletTransactions.id))
      .limit(50),
    db
      .select()
      .from(receipts)
      .where(eq(receipts.userId, userId))
      .orderBy(desc(receipts.createdAt), desc(receipts.id))
      .limit(50),
    db
      .select()
      .from(userMessages)
      .where(eq(userMessages.userId, userId))
      .orderBy(desc(userMessages.createdAt), desc(userMessages.id))
      .limit(40),
    db.select().from(telegramAdmins).where(eq(telegramAdmins.telegramUserId, userId)),
    db.$raw.prepare(`SELECT COUNT(*) AS cnt FROM free_trials WHERE user_id = ? AND reset_at IS NULL`).bind(userId).first<{ cnt: number }>(),
  ]);

  const completedPurchaseOrders = ordersRows.filter(
    (o) => o.status === 'completed' && (o.orderType === 'purchase' || o.orderType === 'renew') && o.paymentMethod !== 'free',
  );
  const totalSpentToman = completedPurchaseOrders.reduce((s, o) => s + o.amountToman, 0);
  const tgAdmin = firstRow(tgAdminRows);

  return {
    user,
    isTelegramAdmin: Boolean(tgAdmin && tgAdmin.isActive === 1),
    telegramAdminRole: tgAdmin && tgAdmin.isActive === 1 ? tgAdmin.role : null,
    activeFreeTrials: Number(freeTrialRows?.cnt ?? 0),
    orders: ordersRows,
    subscriptions: subsRows,
    transactions: txRows,
    receipts: receiptsRows,
    messages: msgsRows,
    stats: {
      totalSpentToman,
      completedPurchaseCount: completedPurchaseOrders.length,
      approvedReceiptsCount: receiptsRows.filter((r) => r.status === 'approved').length,
      rejectedReceiptsCount: receiptsRows.filter((r) => r.status === 'rejected').length,
      pendingInstantCount: receiptsRows.filter((r) => r.status === 'pending' && r.instantProvisioned === 1).length,
      referralInvitedCount: 0,
      referralCommissionEarnedToman: txRows
        .filter((t) => t.type === 'referral_commission')
        .reduce((s, t) => s + t.amountToman, 0),
    },
  };
}

export async function syncSubscriptionD1(
  db: AppD1Database,
  panelMgr: CfPanelManagerService,
  subId: number,
) {
  const sub = firstRow(await db.select().from(subscriptions).where(eq(subscriptions.id, subId)));
  if (!sub) throw new AppError('NOT_FOUND', 'اشتراک یافت نشد.', 404);
  if (!panelMgr.registry.has(sub.providerKey)) {
    return sub;
  }
  const live = await panelMgr.registry.get(sub.providerKey).getSubscriptionStatus(sub.upstreamId);
  const now = Date.now();
  const updated = await db
    .update(subscriptions)
    .set({
      cachedStatus: live.status,
      cachedUsedBytes: live.usedBytes,
      cachedTotalBytes: live.totalBytes,
      cachedExpiresAt: live.expiresAtMs,
      subscriptionUrl: live.subscriptionUrl || sub.subscriptionUrl,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(subscriptions.id, sub.id))
    .returning();
  return updated[0] ?? sub;
}

export { GB_BYTES, products, productVariants };
