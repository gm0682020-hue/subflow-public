import { and, desc, eq, inArray, like, or, sql, type SQL } from 'drizzle-orm';
import type { AppDatabase } from '../db/index.js';
import {
  auditLogs,
  freeTrials,
  orders,
  receipts,
  subscriptions,
  telegramAdmins,
  users,
  walletTransactions,
} from '../db/schema.js';

export interface TelegramProfileInput {
  id: number;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

export type BotState =
  | { flow: 'topup_amount' }
  | {
      flow: 'topup_receipt';
      amountToman: number;
      cardId?: number | null;
      cardNumberSnapshot?: string | null;
      cardHolderSnapshot?: string | null;
    }
  | {
      flow: 'custom_days';
      orderType: 'purchase' | 'renew';
      productId: number;
      targetSubscriptionId?: number;
    }
  | {
      flow: 'custom_gb';
      orderType: 'purchase' | 'renew';
      productId: number;
      days: number;
      targetSubscriptionId?: number;
    }
  | {
      flow: 'custom_username';
      orderType: 'purchase';
      productId: number;
      variantId?: number;
      days: number;
      gb: number;
      amountToman: number;
      originalAmountToman?: number;
      discountToman?: number;
      promoCode?: string;
      desiredUsername?: string;
      awaitingText?: boolean;
      awaitingPromoText?: boolean;
    }
  | {
      flow: 'order_receipt';
      orderType: 'purchase' | 'renew';
      productId: number;
      variantId?: number;
      days: number;
      gb: number;
      desiredUsername?: string;
      promoCode?: string;
      targetSubscriptionId?: number;
      amountToman: number;
      originalAmountToman?: number;
      discountToman?: number;
      renewalWarningAcknowledged?: boolean;
      cardId?: number | null;
      cardNumberSnapshot?: string | null;
      cardHolderSnapshot?: string | null;
    }
  | {
      flow: 'admin_prompt';
      action:
        | 'add_tg_admin'
        | 'search_user'
        | 'search_subscription'
        | 'wallet_adjust'
        | 'ban_reason'
        | 'direct_message_user'
        | 'gift_custom_params'
        | 'quick_promo_create'
        | 'broadcast_quick'
        | 'referral_percent_edit'
        | 'reject_receipt'
        | 'underpay_receipt'
        | 'retry_order_username'
        | 'faq_add_question'
        | 'faq_add_answer'
        | 'faq_edit_question'
        | 'faq_edit_answer';
      targetId?: number;
      returnMsgId?: number;
      meta?: string;
    }
  | null;

export class UserService {
  constructor(private readonly db: AppDatabase) {}

  upsertTelegramUser(profile: TelegramProfileInput) {
    const now = Date.now();
    this.db
      .insert(users)
      .values({
        id: profile.id,
        username: profile.username ?? null,
        firstName: profile.firstName ?? null,
        lastName: profile.lastName ?? null,
        walletBalance: 0,
        isBanned: 0,
        referralCode: `r${profile.id}`,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.id,
        set: {
          username: profile.username ?? null,
          firstName: profile.firstName ?? null,
          lastName: profile.lastName ?? null,
          botBlockedAt: null,
          referralCode: sql`COALESCE(${users.referralCode}, ${`r${profile.id}`})`,
          updatedAt: now,
        },
      })
      .run();

    return this.getById(profile.id)!;
  }

  markBotBlocked(userId: number): void {
    const now = Date.now();
    this.db
      .update(users)
      .set({ botBlockedAt: now, updatedAt: now })
      .where(eq(users.id, userId))
      .run();
  }

  attributeReferral(
    userId: number,
    rawStartParam: string,
  ): { attributed: boolean; referrerUserId: number | null } {
    const clean = rawStartParam.trim().replace(/^ref_/i, '');
    if (!clean) return { attributed: false, referrerUserId: null };

    const user = this.getById(userId);
    if (!user || user.referredByUserId !== null) {
      return { attributed: false, referrerUserId: user?.referredByUserId ?? null };
    }

    // Lock attribution permanently once the user has any completed order or submitted/approved receipt
    const hasOrder = this.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.userId, userId), eq(orders.status, 'completed')))
      .get();
    const hasReceipt = this.db
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(eq(receipts.userId, userId), inArray(receipts.status, ['pending', 'approved'])))
      .get();
    if (hasOrder || hasReceipt) {
      return { attributed: false, referrerUserId: null };
    }

    const numericCandidate = clean.startsWith('r') && /^\d+$/.test(clean.slice(1))
      ? Number(clean.slice(1))
      : /^\d+$/.test(clean)
        ? Number(clean)
        : null;

    const referrer =
      numericCandidate !== null
        ? this.getById(numericCandidate)
        : this.db.select().from(users).where(eq(users.referralCode, clean)).get() ?? null;

    if (!referrer || referrer.id === userId) {
      return { attributed: false, referrerUserId: null };
    }

    const res = this.db
      .update(users)
      .set({
        referredByUserId: referrer.id,
        updatedAt: Date.now(),
      })
      .where(and(eq(users.id, userId), sql`${users.referredByUserId} IS NULL`))
      .run();

    return {
      attributed: res.changes > 0,
      referrerUserId: res.changes > 0 ? referrer.id : null,
    };
  }

  getReferralStats(userId: number): {
    referralCode: string;
    invitedCount: number;
    totalCommissionToman: number;
    customCommissionPercent: number | null;
    recentCommissions: Array<{ id: number; amountToman: number; note: string | null; createdAt: number }>;
  } {
    const user = this.getById(userId);
    const referralCode = user?.referralCode || `r${userId}`;
    const invitedRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(users)
      .where(eq(users.referredByUserId, userId))
      .get();
    const commRow = this.db
      .select({ total: sql<number>`COALESCE(SUM(${walletTransactions.amountToman}), 0)` })
      .from(walletTransactions)
      .where(
        and(
          eq(walletTransactions.userId, userId),
          eq(walletTransactions.type, 'referral_commission'),
        ),
      )
      .get();

    const recentCommissions = this.db
      .select({
        id: walletTransactions.id,
        amountToman: walletTransactions.amountToman,
        note: walletTransactions.note,
        createdAt: walletTransactions.createdAt,
      })
      .from(walletTransactions)
      .where(
        and(
          eq(walletTransactions.userId, userId),
          eq(walletTransactions.type, 'referral_commission'),
        ),
      )
      .orderBy(desc(walletTransactions.createdAt), desc(walletTransactions.id))
      .limit(10)
      .all();

    return {
      referralCode,
      invitedCount: Number(invitedRow?.cnt ?? 0),
      totalCommissionToman: Number(commRow?.total ?? 0),
      customCommissionPercent: user?.customCommissionPercent ?? null,
      recentCommissions,
    };
  }

  updateAdminNotes(
    userId: number,
    adminNotes: string | null,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const now = Date.now();
    const updated = this.db
      .update(users)
      .set({ adminNotes: adminNotes?.trim() || null, updatedAt: now })
      .where(eq(users.id, userId))
      .returning()
      .get();
    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'user.update_notes',
          targetType: 'user',
          targetId: String(userId),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          afterJson: JSON.stringify({ adminNotes: updated.adminNotes }),
          payloadJson: JSON.stringify({ hasNotes: Boolean(updated.adminNotes) }),
          createdAt: now,
        })
        .run();
    }
    return updated ?? null;
  }

  setCustomCommissionPercent(
    userId: number,
    percent: number | null,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const now = Date.now();
    const updated = this.db
      .update(users)
      .set({ customCommissionPercent: percent, updatedAt: now })
      .where(eq(users.id, userId))
      .returning()
      .get();
    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'user.set_custom_commission',
          targetType: 'user',
          targetId: String(userId),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          afterJson: JSON.stringify({ customCommissionPercent: percent }),
          payloadJson: JSON.stringify({ customCommissionPercent: percent }),
          createdAt: now,
        })
        .run();
    }
    return updated ?? null;
  }

  getById(userId: number) {
    return this.db.select().from(users).where(eq(users.id, userId)).get() ?? null;
  }

  search(
    query?: string,
    limit = 50,
    offset = 0,
    filter: 'all' | 'banned' | 'has_subs' | 'bot_blocked' | 'has_pending_ticket' = 'all',
  ) {
    const clean = query?.trim().replace(/^@/, '');
    const conds: SQL[] = [];
    if (clean) {
      const idNum = Number(clean);
      const qCond = Number.isInteger(idNum)
        ? or(
            eq(users.id, idNum),
            like(users.username, `%${clean}%`),
            like(users.firstName, `%${clean}%`),
            like(users.referralCode, `%${clean}%`),
          )
        : or(
            like(users.username, `%${clean}%`),
            like(users.firstName, `%${clean}%`),
            like(users.referralCode, `%${clean}%`),
          );
      if (qCond) conds.push(qCond);
    }
    if (filter === 'banned') {
      conds.push(eq(users.isBanned, 1));
    } else if (filter === 'has_subs') {
      conds.push(
        sql`EXISTS (SELECT 1 FROM ${subscriptions} s WHERE s.user_id = ${users.id} AND s.superseded_by_subscription_id IS NULL)`,
      );
    } else if (filter === 'bot_blocked') {
      conds.push(sql`${users.botBlockedAt} IS NOT NULL`);
    } else if (filter === 'has_pending_ticket') {
      conds.push(
        sql`EXISTS (SELECT 1 FROM ${orders} o WHERE o.user_id = ${users.id} AND o.status = 'awaiting_receipt')`,
      );
    }

    const base = this.db.select().from(users);
    const filtered = conds.length > 0 ? base.where(and(...conds)) : base;
    return filtered.orderBy(desc(users.createdAt)).limit(limit).offset(offset).all();
  }

  countAll(): number {
    const row = this.db.select({ count: sql<number>`count(*)` }).from(users).get();
    return row?.count ?? 0;
  }

  searchUsersAdvanced(
    params: {
      q?: string;
      filter?:
        | 'all'
        | 'banned'
        | 'has_subs'
        | 'active_subs'
        | 'tg_admins'
        | 'bot_blocked'
        | 'has_pending_ticket'
        | 'zero_orders'
        | 'trial_no_purchase'
        | 'instant_blocked'
        | 'has_rejected_receipt';
      minBalance?: number;
      minSpent?: number;
      providerKey?: string;
      sortBy?: 'createdAt' | 'walletBalance' | 'spent' | 'ordersCount';
      sortDir?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    } = {},
  ) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 60));
    const offset = Math.max(0, params.offset ?? 0);
    const clean = params.q?.trim().replace(/^@+/, '').toLowerCase() ?? '';
    const minBalance =
      typeof params.minBalance === 'number' && Number.isFinite(params.minBalance)
        ? params.minBalance
        : null;
    const minSpent =
      typeof params.minSpent === 'number' && Number.isFinite(params.minSpent)
        ? params.minSpent
        : null;

    const allUsers = this.db.select().from(users).all();
    const orderRows = this.db
      .select({
        userId: orders.userId,
        orderType: orders.orderType,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        providerKey: orders.providerKey,
        amountToman: orders.amountToman,
      })
      .from(orders)
      .all();
    const subRows = this.db
      .select({
        userId: subscriptions.userId,
        providerKey: subscriptions.providerKey,
        cachedStatus: subscriptions.cachedStatus,
        cachedExpiresAt: subscriptions.cachedExpiresAt,
        isTrial: subscriptions.isTrial,
        superseded: subscriptions.supersededBySubscriptionId,
      })
      .from(subscriptions)
      .all();
    const trialRows = this.db
      .select({ userId: freeTrials.userId, resetAt: freeTrials.resetAt })
      .from(freeTrials)
      .all();
    const receiptAggRows = this.db
      .select({
        userId: receipts.userId,
        status: receipts.status,
      })
      .from(receipts)
      .all();
    const rcptAgg = new Map<number, { approved: number; rejected: number; pending: number }>();
    for (const rr of receiptAggRows) {
      const cur = rcptAgg.get(rr.userId) ?? { approved: 0, rejected: 0, pending: 0 };
      if (rr.status === 'approved') cur.approved += 1;
      else if (rr.status === 'rejected') cur.rejected += 1;
      else if (rr.status === 'pending') cur.pending += 1;
      rcptAgg.set(rr.userId, cur);
    }
    const tgAdminRows = this.db
      .select({
        telegramUserId: telegramAdmins.telegramUserId,
        username: telegramAdmins.username,
        isActive: telegramAdmins.isActive,
      })
      .from(telegramAdmins)
      .all();

    const activeAdminIds = new Set<number>();
    const activeAdminUnames = new Set<string>();
    for (const a of tgAdminRows) {
      if (a.isActive !== 1) continue;
      if (a.telegramUserId) activeAdminIds.add(a.telegramUserId);
      if (a.username) activeAdminUnames.add(a.username.trim().toLowerCase());
    }

    const orderAgg = new Map<
      number,
      { total: number; completed: number; spent: number; awaiting: number; providers: Set<string> }
    >();
    for (const o of orderRows) {
      const cur = orderAgg.get(o.userId) ?? {
        total: 0,
        completed: 0,
        spent: 0,
        awaiting: 0,
        providers: new Set<string>(),
      };
      cur.total += 1;
      if (o.status === 'awaiting_receipt') cur.awaiting += 1;
      if (
        o.status === 'completed' &&
        (o.orderType === 'purchase' || o.orderType === 'renew') &&
        o.paymentMethod !== 'free'
      ) {
        cur.completed += 1;
        cur.spent += o.amountToman;
        cur.providers.add(o.providerKey);
      }
      orderAgg.set(o.userId, cur);
    }

    const now = Date.now();
    const subAgg = new Map<
      number,
      { total: number; active: number; hasTrialSub: boolean; providers: Set<string> }
    >();
    for (const s of subRows) {
      if (s.superseded !== null) continue;
      const cur = subAgg.get(s.userId) ?? {
        total: 0,
        active: 0,
        hasTrialSub: false,
        providers: new Set<string>(),
      };
      cur.total += 1;
      if (s.isTrial === 1) cur.hasTrialSub = true;
      cur.providers.add(s.providerKey);
      const isLocallyExpired = s.cachedExpiresAt !== null && s.cachedExpiresAt <= now;
      if (
        (s.cachedStatus === 'active' || s.cachedStatus === 'on_hold' || !s.cachedStatus) &&
        !isLocallyExpired
      ) {
        cur.active += 1;
      }
      subAgg.set(s.userId, cur);
    }

    const invitedCounts = new Map<number, number>();
    for (const u of allUsers) {
      if (u.referredByUserId) {
        invitedCounts.set(u.referredByUserId, (invitedCounts.get(u.referredByUserId) ?? 0) + 1);
      }
    }

    const activeTrialSet = new Set<number>();
    const claimedTrialSet = new Set<number>();
    for (const t of trialRows) {
      claimedTrialSet.add(t.userId);
      if (t.resetAt === null) activeTrialSet.add(t.userId);
    }

    let summaryActiveSubUsers = 0;
    let summaryPayingUsers = 0;
    let summaryBanned = 0;
    let summaryBlocked = 0;
    let totalWalletLiabilityToman = 0;
    let adminWalletLiabilityToman = 0;

    const enriched = allUsers.map((u) => {
      const oa = orderAgg.get(u.id);
      const sa = subAgg.get(u.id);
      const isTgAdmin =
        activeAdminIds.has(u.id) ||
        (u.username ? activeAdminUnames.has(u.username.trim().toLowerCase()) : false);
      const providersUsed = Array.from(
        new Set([...(oa?.providers ?? []), ...(sa?.providers ?? [])]),
      );

      if ((sa?.active ?? 0) > 0) summaryActiveSubUsers += 1;
      if ((oa?.completed ?? 0) > 0) summaryPayingUsers += 1;
      if (u.isBanned === 1) summaryBanned += 1;
      if (u.botBlockedAt !== null) summaryBlocked += 1;
      totalWalletLiabilityToman += u.walletBalance;
      if (isTgAdmin) adminWalletLiabilityToman += u.walletBalance;

      const hasTrialNoPurchase =
        (claimedTrialSet.has(u.id) || Boolean(sa?.hasTrialSub)) &&
        (oa?.completed ?? 0) === 0 &&
        !isTgAdmin;

      return {
        ...u,
        isTelegramAdmin: isTgAdmin,
        ordersCount: oa?.total ?? 0,
        completedOrdersCount: oa?.completed ?? 0,
        totalSpentToman: oa?.spent ?? 0,
        awaitingReceiptCount: oa?.awaiting ?? 0,
        totalSubsCount: sa?.total ?? 0,
        activeSubsCount: sa?.active ?? 0,
        invitedCount: invitedCounts.get(u.id) ?? 0,
        hasActiveTrial: activeTrialSet.has(u.id),
        hasTrialNoPurchase,
        approvedReceiptsCount: rcptAgg.get(u.id)?.approved ?? 0,
        rejectedReceiptsCount: rcptAgg.get(u.id)?.rejected ?? 0,
        pendingReceiptsCount: rcptAgg.get(u.id)?.pending ?? 0,
        providersUsed,
      };
    });

    const filtered = enriched.filter((u) => {
      if (clean) {
        const idStr = String(u.id);
        const match =
          idStr.includes(clean) ||
          (u.username ?? '').toLowerCase().includes(clean) ||
          (u.firstName ?? '').toLowerCase().includes(clean) ||
          (u.lastName ?? '').toLowerCase().includes(clean) ||
          (u.referralCode ?? '').toLowerCase().includes(clean);
        if (!match) return false;
      }
      if (params.filter === 'banned' && u.isBanned !== 1) return false;
      if (params.filter === 'has_subs' && u.totalSubsCount === 0) return false;
      if (params.filter === 'active_subs' && u.activeSubsCount === 0) return false;
      if (params.filter === 'tg_admins' && !u.isTelegramAdmin) return false;
      if (params.filter === 'bot_blocked' && u.botBlockedAt === null) return false;
      if (params.filter === 'has_pending_ticket' && u.awaitingReceiptCount === 0) return false;
      if (params.filter === 'zero_orders' && u.completedOrdersCount > 0) return false;
      if (params.filter === 'trial_no_purchase' && !u.hasTrialNoPurchase) return false;
      if (params.filter === 'instant_blocked' && u.instantDeliveryBlocked !== 1) return false;
      if (params.filter === 'has_rejected_receipt' && u.rejectedReceiptsCount === 0) return false;
      if (minBalance !== null && u.walletBalance < minBalance) return false;
      if (minSpent !== null && u.totalSpentToman < minSpent) return false;
      if (params.providerKey && !u.providersUsed.includes(params.providerKey)) return false;
      return true;
    });

    const sortBy = params.sortBy ?? 'createdAt';
    const dir = params.sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      const av =
        sortBy === 'walletBalance'
          ? a.walletBalance
          : sortBy === 'spent'
            ? a.totalSpentToman
            : sortBy === 'ordersCount'
              ? a.completedOrdersCount
              : a.createdAt;
      const bv =
        sortBy === 'walletBalance'
          ? b.walletBalance
          : sortBy === 'spent'
            ? b.totalSpentToman
            : sortBy === 'ordersCount'
              ? b.completedOrdersCount
              : b.createdAt;
      return av === bv ? b.id - a.id : (av - bv) * dir;
    });

    return {
      users: filtered.slice(offset, offset + limit),
      totalMatched: filtered.length,
      summary: {
        totalUsers: allUsers.length,
        activeSubUsers: summaryActiveSubUsers,
        payingUsers: summaryPayingUsers,
        bannedUsers: summaryBanned,
        botBlockedUsers: summaryBlocked,
        totalWalletLiabilityToman,
        customerWalletLiabilityToman: Math.max(0, totalWalletLiabilityToman - adminWalletLiabilityToman),
        adminWalletLiabilityToman,
      },
    };
  }

  setBanStatus(
    userId: number,
    isBanned: boolean,
    reason: string | null,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const before = this.getById(userId);
    const now = Date.now();
    this.db
      .update(users)
      .set({
        isBanned: isBanned ? 1 : 0,
        banReason: isBanned ? reason : null,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .run();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: isBanned ? 'user.ban' : 'user.unban',
        targetType: 'user',
        targetId: String(userId),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: before ? JSON.stringify({ isBanned: before.isBanned, banReason: before.banReason }) : null,
        afterJson: JSON.stringify({ isBanned: isBanned ? 1 : 0, banReason: isBanned ? reason : null }),
        payloadJson: JSON.stringify({ reason }),
        createdAt: now,
      })
      .run();

    return this.getById(userId);
  }

  setInstantDeliveryBlocked(
    userId: number,
    blocked: boolean,
    note: string | null,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const before = this.getById(userId);
    const now = Date.now();
    this.db
      .update(users)
      .set({
        instantDeliveryBlocked: blocked ? 1 : 0,
        instantTrustNote: note?.trim() || (blocked ? before?.instantTrustNote ?? null : null),
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .run();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: blocked ? 'user.instant_block' : 'user.instant_unblock',
        targetType: 'user',
        targetId: String(userId),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: before
          ? JSON.stringify({
              instantDeliveryBlocked: before.instantDeliveryBlocked,
              instantTrustNote: before.instantTrustNote,
            })
          : null,
        afterJson: JSON.stringify({
          instantDeliveryBlocked: blocked ? 1 : 0,
          instantTrustNote: note?.trim() || null,
        }),
        payloadJson: JSON.stringify({ blocked, note }),
        createdAt: now,
      })
      .run();

    return this.getById(userId);
  }

  getBotState(userId: number): BotState {
    const row = this.db
      .select({ botState: users.botState, updatedAt: users.updatedAt })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    if (!row?.botState) return null;
    try {
      const parsed = JSON.parse(row.botState) as (Exclude<BotState, null> & { _ts?: number }) | null;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.flow !== 'string') {
        return null;
      }
      const lastTouch = typeof parsed._ts === 'number' ? parsed._ts : row.updatedAt;
      const ttlMs =
        parsed.flow === 'topup_receipt' || parsed.flow === 'order_receipt'
          ? 6 * 3600_000
          : 90 * 60_000;
      if (Date.now() - lastTouch > ttlMs) {
        this.setBotState(userId, null);
        return null;
      }
      const { _ts: _ignored, ...cleanState } = parsed;
      return cleanState as BotState;
    } catch {
      return null;
    }
  }

  setBotState(userId: number, state: BotState): void {
    const now = Date.now();
    const stateJson = state ? JSON.stringify({ ...state, _ts: now }) : null;
    if (stateJson !== null && Number.isInteger(userId) && userId > 0) {
      this.db
        .insert(users)
        .values({
          id: userId,
          walletBalance: 0,
          isBanned: 0,
          referralCode: `r${userId}`,
          botState: stateJson,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: users.id,
          set: {
            botState: stateJson,
            updatedAt: now,
          },
        })
        .run();
      return;
    }
    this.db
      .update(users)
      .set({
        botState: stateJson,
        updatedAt: now,
      })
      .where(eq(users.id, userId))
      .run();
  }
}
