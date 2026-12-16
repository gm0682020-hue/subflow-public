import { and, count, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import {
  resolveEffectiveOrderCostToman,
  resolveEffectiveVariantPricing,
  resolvePanelPricingFromConfigJson,
} from '../../../server/src/core/domain/pricing.js';
import {
  orders,
  products,
  productVariants,
  providerInstances,
  receipts,
  subscriptions,
  telegramAdmins,
  users,
  walletTransactions,
} from '../../../server/src/db/schema.js';
import type { AdminMetrics, ProviderMetricSummary } from '../../../server/src/services/metrics.service.js';
import { firstRow, type AppD1Database } from '../db/d1.js';

export class CfMetricsService {
  constructor(private readonly db: AppD1Database) {}

  async getActiveAdminUserIds(): Promise<number[]> {
    const adminRows = await this.db
      .select({ telegramUserId: telegramAdmins.telegramUserId, username: telegramAdmins.username })
      .from(telegramAdmins)
      .where(eq(telegramAdmins.isActive, 1));

    const idSet = new Set<number>();
    const unameSet = new Set<string>();
    for (const row of adminRows) {
      if (row.telegramUserId && row.telegramUserId > 0) idSet.add(row.telegramUserId);
      if (row.username) unameSet.add(row.username.trim().toLowerCase());
    }
    if (unameSet.size > 0) {
      const allUsers = await this.db.select({ id: users.id, username: users.username }).from(users);
      for (const u of allUsers) {
        if (u.username && unameSet.has(u.username.trim().toLowerCase())) idSet.add(u.id);
      }
    }
    return Array.from(idSet);
  }

  async getOverviewMetrics(options: { excludeAdmins?: boolean } = {}): Promise<AdminMetrics> {
    const excludeAdmins = options.excludeAdmins === true;
    const adminIds = await this.getActiveAdminUserIds();
    const now = Date.now();
    const d7 = now - 7 * 86_400_000;
    const h24Later = now + 24 * 3600_000;
    const dayAgo = now - 86_400_000;
    const monthAgo = now - 30 * 86_400_000;

    const baseOrderConds = [
      eq(orders.status, 'completed'),
      inArray(orders.orderType, ['purchase', 'renew']),
      ne(orders.paymentMethod, 'free'),
    ];
    const filteredOrderConds =
      excludeAdmins && adminIds.length > 0
        ? [...baseOrderConds, notInArray(orders.userId, adminIds)]
        : baseOrderConds;

    const topupConds = [
      eq(receipts.status, 'approved'),
      eq(receipts.purpose, 'wallet_topup'),
      ...(excludeAdmins && adminIds.length > 0 ? [notInArray(receipts.userId, adminIds)] : []),
    ];

    const [
      userCountRows,
      activeSubsRows,
      pendingReceiptsRows,
      provisionalPendingRows,
      manualPendingRows,
      reviewed7dRows,
      riskSubsRows,
      totalWalletRows,
      paidAggRows,
      grossAggRows,
      adminAggRows,
      walletOrderRows,
      directReceiptRows,
      todayAggRows,
      monthAggRows,
      walletTopupRows,
      orderByProvider,
      subsByProvider,
    ] = await Promise.all([
      this.db.select({ total: count() }).from(users),
      this.db
        .select({ total: count() })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.isTrial, 0),
            isNull(subscriptions.supersededBySubscriptionId),
            sql`(${subscriptions.cachedStatus} IS NULL OR ${subscriptions.cachedStatus} = 'active' OR ${subscriptions.cachedStatus} = 'on_hold')`,
            sql`(${subscriptions.cachedExpiresAt} IS NULL OR ${subscriptions.cachedExpiresAt} > ${now})`,
          ),
        ),
      this.db.select({ total: count() }).from(receipts).where(eq(receipts.status, 'pending')),
      this.db
        .select({ cnt: count(), sumToman: sql<number>`COALESCE(SUM(${receipts.amountToman}), 0)` })
        .from(receipts)
        .where(and(eq(receipts.status, 'pending'), eq(receipts.instantProvisioned, 1))),
      this.db.select({ total: count() }).from(receipts).where(eq(receipts.enforcementStatus, 'manual_pending')),
      this.db
        .select({
          rejectedCnt: sql<number>`COALESCE(SUM(CASE WHEN ${receipts.status} = 'rejected' THEN 1 ELSE 0 END), 0)`,
          totalCnt: count(),
        })
        .from(receipts)
        .where(and(inArray(receipts.status, ['approved', 'rejected']), sql`${receipts.reviewedAt} >= ${d7}`)),
      this.db
        .select({
          cachedUsedBytes: subscriptions.cachedUsedBytes,
          cachedTotalBytes: subscriptions.cachedTotalBytes,
          cachedExpiresAt: subscriptions.cachedExpiresAt,
        })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.isTrial, 0),
            isNull(subscriptions.supersededBySubscriptionId),
            sql`(${subscriptions.cachedStatus} IS NULL OR ${subscriptions.cachedStatus} = 'active' OR ${subscriptions.cachedStatus} = 'on_hold')`,
          ),
        ),
      this.db.select({ total: sql<number>`COALESCE(SUM(${users.walletBalance}), 0)` }).from(users),
      this.db
        .select({
          revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
          payingUsers: sql<number>`COUNT(DISTINCT ${orders.userId})`,
        })
        .from(orders)
        .where(and(...filteredOrderConds)),
      this.db
        .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
        .from(orders)
        .where(and(...baseOrderConds)),
      adminIds.length > 0
        ? this.db
            .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
            .from(orders)
            .where(and(...baseOrderConds, inArray(orders.userId, adminIds)))
        : Promise.resolve([{ revenue: 0 }]),
      this.db
        .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
        .from(orders)
        .where(and(...filteredOrderConds, eq(orders.paymentMethod, 'wallet'))),
      this.db
        .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
        .from(orders)
        .where(and(...filteredOrderConds, eq(orders.paymentMethod, 'card_to_card'))),
      this.db
        .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
        .from(orders)
        .where(and(...filteredOrderConds, sql`${orders.createdAt} >= ${dayAgo}`)),
      this.db
        .select({ revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)` })
        .from(orders)
        .where(and(...filteredOrderConds, sql`${orders.createdAt} >= ${monthAgo}`)),
      this.db
        .select({
          revenue: sql<number>`COALESCE(SUM(COALESCE(${receipts.approvedAmountToman}, ${receipts.amountToman})), 0)`,
        })
        .from(receipts)
        .where(and(...topupConds)),
      this.db
        .select({
          providerKey: orders.providerKey,
          completedOrders: count(),
          revenueToman: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
        })
        .from(orders)
        .where(and(...filteredOrderConds))
        .groupBy(orders.providerKey),
      this.db
        .select({
          providerKey: subscriptions.providerKey,
          activeSubscriptions: count(),
        })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.isTrial, 0),
            isNull(subscriptions.supersededBySubscriptionId),
            sql`(${subscriptions.cachedStatus} IS NULL OR ${subscriptions.cachedStatus} = 'active' OR ${subscriptions.cachedStatus} = 'on_hold')`,
            sql`(${subscriptions.cachedExpiresAt} IS NULL OR ${subscriptions.cachedExpiresAt} > ${now})`,
          ),
        )
        .groupBy(subscriptions.providerKey),
    ]);

    let expiringSoon24hCount = 0;
    let highUsage85Count = 0;
    for (const s of riskSubsRows) {
      if (s.cachedExpiresAt && s.cachedExpiresAt > now && s.cachedExpiresAt <= h24Later) expiringSoon24hCount += 1;
      if (s.cachedTotalBytes && s.cachedTotalBytes > 0 && s.cachedUsedBytes !== null) {
        if (s.cachedUsedBytes / s.cachedTotalBytes >= 0.85) highUsage85Count += 1;
      }
    }

    const providerKeys = new Set<string>([
      ...orderByProvider.map((r) => r.providerKey),
      ...subsByProvider.map((r) => r.providerKey),
    ]);
    const perProvider: ProviderMetricSummary[] = Array.from(providerKeys).map((providerKey) => {
      const ord = orderByProvider.find((o) => o.providerKey === providerKey);
      const sub = subsByProvider.find((s) => s.providerKey === providerKey);
      return {
        providerKey,
        completedOrders: Number(ord?.completedOrders ?? 0),
        revenueToman: Number(ord?.revenueToman ?? 0),
        activeSubscriptions: Number(sub?.activeSubscriptions ?? 0),
      };
    });

    const paidAgg = firstRow(paidAggRows);
    const revenue = Number(paidAgg?.revenue ?? 0);
    const payingUsers = Number(paidAgg?.payingUsers ?? 0);
    const grossRevenue = Number(firstRow(grossAggRows)?.revenue ?? 0);
    const adminRevenue = Number(firstRow(adminAggRows)?.revenue ?? 0);
    const provisionalAgg = firstRow(provisionalPendingRows);
    const rev7d = firstRow(reviewed7dRows);

    return {
      totalUsers: Number(firstRow(userCountRows)?.total ?? 0),
      activeSubscriptions: Number(firstRow(activeSubsRows)?.total ?? 0),
      totalRevenueToman: revenue,
      pendingReceipts: Number(firstRow(pendingReceiptsRows)?.total ?? 0),
      provisionalPendingCount: Number(provisionalAgg?.cnt ?? 0),
      provisionalPendingToman: Number(provisionalAgg?.sumToman ?? 0),
      manualPendingCount: Number(firstRow(manualPendingRows)?.total ?? 0),
      rejectedReceipts7d: Number(rev7d?.rejectedCnt ?? 0),
      totalReviewedReceipts7d: Number(rev7d?.totalCnt ?? 0),
      expiringSoon24hCount,
      highUsage85Count,
      totalWalletLiabilityToman: Number(firstRow(totalWalletRows)?.total ?? 0),
      payingUsersCount: payingUsers,
      averagePurchasePerPayingUserToman: payingUsers > 0 ? Math.round(revenue / payingUsers) : 0,
      excludedAdminPurchases: excludeAdmins,
      revenueBreakdown: {
        grossRevenueToman: grossRevenue,
        customerRevenueToman: Math.max(0, grossRevenue - adminRevenue),
        adminRevenueToman: adminRevenue,
        walletOrderRevenueToman: Number(firstRow(walletOrderRows)?.revenue ?? 0),
        directReceiptRevenueToman: Number(firstRow(directReceiptRows)?.revenue ?? 0),
        walletTopupApprovedToman: Number(firstRow(walletTopupRows)?.revenue ?? 0),
        todayRevenueToman: Number(firstRow(todayAggRows)?.revenue ?? 0),
        monthRevenueToman: Number(firstRow(monthAggRows)?.revenue ?? 0),
        adminUsersCount: adminIds.length,
      },
      perProvider,
    };
  }

  async getComprehensiveAnalytics(options: { window?: 'today' | '7d' | '30d' | 'all'; excludeAdmins?: boolean } = {}) {
    const window = options.window ?? '30d';
    const excludeAdmins = options.excludeAdmins === true;
    const now = Date.now();
    const startMs =
      window === 'today'
        ? now - 86_400_000
        : window === '7d'
          ? now - 7 * 86_400_000
          : window === '30d'
            ? now - 30 * 86_400_000
            : 0;
    const seriesDays = window === 'today' ? 1 : window === '7d' ? 7 : 30;
    const activeAdminIds = await this.getActiveAdminUserIds();
    const adminIdSet = new Set(excludeAdmins ? activeAdminIds : []);
    const allAdminIdSet = new Set(activeAdminIds);
    const toTehranDay = (ms: number) => new Date(ms + 210 * 60_000).toISOString().slice(0, 10);

    const [allUsers, allOrders, allSubs, allReceipts, allWalletTx, allProductsList, allVariantRows, allPanels] = await Promise.all([
      this.db.select().from(users),
      this.db
        .select({
          id: orders.id,
          userId: orders.userId,
          orderType: orders.orderType,
          paymentMethod: orders.paymentMethod,
          providerKey: orders.providerKey,
          productId: orders.productId,
          variantId: orders.variantId,
          requestedGb: orders.requestedGb,
          amountToman: orders.amountToman,
          costTomanSnapshot: orders.costTomanSnapshot,
          discountToman: orders.discountToman,
          status: orders.status,
          createdAt: orders.createdAt,
          completedAt: orders.completedAt,
        })
        .from(orders),
      this.db.select().from(subscriptions),
      this.db.select().from(receipts),
      this.db.select().from(walletTransactions),
      this.db.select().from(products),
      this.db.select().from(productVariants),
      this.db.select({ instanceKey: providerInstances.instanceKey, configJson: providerInstances.configJson }).from(providerInstances),
    ]);

    const panelMap = new Map(allPanels.map((r) => [r.instanceKey, resolvePanelPricingFromConfigJson(r.configJson)]));
    const fullProdMap = new Map(allProductsList.map((p) => [p.id, p]));
    const fullVarMap = new Map(allVariantRows.map((v) => [v.id, v]));
    const zeroCostVariantsCount = allVariantRows.filter((v) => {
      if (v.isActive !== 1) return false;
      const prod = fullProdMap.get(v.productId);
      if (!prod) return Number(v.costPriceToman) <= 0;
      return resolveEffectiveVariantPricing(v, prod, panelMap.get(prod.providerKey) ?? null).costPriceToman <= 0;
    }).length;
    const productNameMap = new Map(allProductsList.map((p) => [p.id, p.name]));

    const buckets = new Map<
      string,
      {
        dayKey: string;
        revenueToman: number;
        costToman: number;
        profitToman: number;
        discountsToman: number;
        commissionsToman: number;
        ordersCount: number;
        newUsersCount: number;
        topupsToman: number;
        approvedReceiptsCount: number;
        rejectedReceiptsCount: number;
      }
    >();
    for (let i = seriesDays - 1; i >= 0; i--) {
      const dk = toTehranDay(now - i * 86_400_000);
      buckets.set(dk, {
        dayKey: dk,
        revenueToman: 0,
        costToman: 0,
        profitToman: 0,
        discountsToman: 0,
        commissionsToman: 0,
        ordersCount: 0,
        newUsersCount: 0,
        topupsToman: 0,
        approvedReceiptsCount: 0,
        rejectedReceiptsCount: 0,
      });
    }

    const d7 = now - 7 * 86_400_000;
    const d30 = now - 30 * 86_400_000;
    let newUsers7d = 0;
    let newUsers30d = 0;
    let bannedUsers = 0;
    let botBlockedUsers = 0;
    let totalWalletLiabilityToman = 0;
    let adminWalletLiabilityToman = 0;
    let allUsersWalletLiabilityToman = 0;
    const invitedByMap = new Map<number, number>();
    const userMap = new Map(allUsers.map((u) => [u.id, u]));

    for (const u of allUsers) {
      if (u.createdAt >= d7) newUsers7d += 1;
      if (u.createdAt >= d30) newUsers30d += 1;
      if (u.isBanned === 1) bannedUsers += 1;
      if (u.botBlockedAt !== null) botBlockedUsers += 1;
      allUsersWalletLiabilityToman += u.walletBalance;
      const isTgAdmin = allAdminIdSet.has(u.id);
      if (isTgAdmin) adminWalletLiabilityToman += u.walletBalance;
      if (!(excludeAdmins && isTgAdmin)) totalWalletLiabilityToman += u.walletBalance;
      if (u.referredByUserId) invitedByMap.set(u.referredByUserId, (invitedByMap.get(u.referredByUserId) ?? 0) + 1);
      const b = buckets.get(toTehranDay(u.createdAt));
      if (b) b.newUsersCount += 1;
    }

    const userPaidCount = new Map<number, number>();
    const userPaidSum = new Map<number, number>();
    const trialOnlyUsers = new Set<number>();
    const panelStats = new Map<
      string,
      {
        providerKey: string;
        totalOrders: number;
        completedOrders: number;
        failedOrders: number;
        revenueToman: number;
        costToman: number;
        discountsToman: number;
        profitToman: number;
        activeSubs: number;
        onHoldSubs: number;
        expiredSubs: number;
        limitedSubs: number;
        disabledSubs: number;
        trialSubs: number;
      }
    >();
    const ensurePanel = (pk: string) => {
      let cur = panelStats.get(pk);
      if (!cur) {
        cur = {
          providerKey: pk,
          totalOrders: 0,
          completedOrders: 0,
          failedOrders: 0,
          revenueToman: 0,
          costToman: 0,
          discountsToman: 0,
          profitToman: 0,
          activeSubs: 0,
          onHoldSubs: 0,
          expiredSubs: 0,
          limitedSubs: 0,
          disabledSubs: 0,
          trialSubs: 0,
        };
        panelStats.set(pk, cur);
      }
      return cur;
    };

    const byPaymentMethod: Record<string, number> = { wallet: 0, card_to_card: 0, free: 0 };
    const byOrderType: Record<string, number> = { purchase: 0, renew: 0, trial: 0 };
    const topProductsMap = new Map<number, { productId: number; name: string; ordersCount: number; revenueToman: number }>();

    let windowRevenue = 0;
    let windowCost = 0;
    let windowDiscounts = 0;
    let windowOrders = 0;

    for (const o of allOrders) {
      if (excludeAdmins && adminIdSet.has(o.userId)) continue;
      const inWindow = startMs === 0 || (o.completedAt ?? o.createdAt) >= startMs;
      const ps = ensurePanel(o.providerKey);
      if (o.orderType !== 'trial' && inWindow) {
        ps.totalOrders += 1;
        if (o.status === 'completed') ps.completedOrders += 1;
        if (o.status === 'paid_provisioning_failed') ps.failedOrders += 1;
      }
      if (o.status === 'completed' && o.orderType === 'trial') trialOnlyUsers.add(o.userId);
      if (o.status === 'completed' && (o.orderType === 'purchase' || o.orderType === 'renew') && o.paymentMethod !== 'free') {
        userPaidCount.set(o.userId, (userPaidCount.get(o.userId) ?? 0) + 1);
        userPaidSum.set(o.userId, (userPaidSum.get(o.userId) ?? 0) + o.amountToman);
        if (inWindow) {
          const rev = Number(o.amountToman) || 0;
          const variant = o.variantId ? (fullVarMap.get(o.variantId) ?? null) : null;
          const prod = o.productId
            ? (fullProdMap.get(o.productId) ?? null)
            : variant
              ? (fullProdMap.get(variant.productId) ?? null)
              : null;
          const cost = resolveEffectiveOrderCostToman({
            costTomanSnapshot: o.costTomanSnapshot,
            requestedGb: o.requestedGb ?? variant?.trafficGb ?? null,
            variant,
            product: prod,
            panel: panelMap.get(prod?.providerKey ?? o.providerKey) ?? null,
          });
          const disc = Number(o.discountToman) || 0;
          windowRevenue += rev;
          windowCost += cost;
          windowDiscounts += disc;
          windowOrders += 1;
          ps.revenueToman += rev;
          ps.costToman += cost;
          ps.discountsToman += disc;
          ps.profitToman += rev - cost;
          byPaymentMethod[o.paymentMethod] = (byPaymentMethod[o.paymentMethod] ?? 0) + rev;
          byOrderType[o.orderType] = (byOrderType[o.orderType] ?? 0) + 1;
          if (o.productId) {
            const pe = topProductsMap.get(o.productId) ?? {
              productId: o.productId,
              name: productNameMap.get(o.productId) ?? `#${o.productId}`,
              ordersCount: 0,
              revenueToman: 0,
            };
            pe.ordersCount += 1;
            pe.revenueToman += rev;
            topProductsMap.set(o.productId, pe);
          }
          const b = buckets.get(toTehranDay(o.completedAt ?? o.createdAt));
          if (b) {
            b.revenueToman += rev;
            b.costToman += cost;
            b.profitToman += rev - cost;
            b.discountsToman += disc;
            b.ordersCount += 1;
          }
        }
      } else if (o.status === 'completed' && o.orderType === 'trial' && inWindow) {
        byOrderType.trial = (byOrderType.trial ?? 0) + 1;
      }
    }

    const activeSubUsersSet = new Set<number>();
    for (const s of allSubs) {
      if (s.supersededBySubscriptionId !== null) continue;
      const ps = ensurePanel(s.providerKey);
      if (s.isTrial === 1) {
        ps.trialSubs += 1;
      } else {
        const isLocallyExpired = s.cachedExpiresAt !== null && s.cachedExpiresAt <= now;
        if (
          s.cachedStatus === 'expired' ||
          (isLocallyExpired && (s.cachedStatus === 'active' || s.cachedStatus === 'on_hold' || !s.cachedStatus))
        ) {
          ps.expiredSubs += 1;
        } else if (s.cachedStatus === 'active' || !s.cachedStatus) {
          ps.activeSubs += 1;
          activeSubUsersSet.add(s.userId);
        } else if (s.cachedStatus === 'on_hold') {
          ps.onHoldSubs += 1;
          activeSubUsersSet.add(s.userId);
        } else if (s.cachedStatus === 'limited') {
          ps.limitedSubs += 1;
        } else if (s.cachedStatus === 'disabled') {
          ps.disabledSubs += 1;
        }
      }
    }

    let rejectedReceiptsCount = 0;
    let rejectedReceiptsToman = 0;
    let provisionalPendingCount = 0;
    let provisionalPendingToman = 0;
    for (const r of allReceipts) {
      if (excludeAdmins && adminIdSet.has(r.userId)) continue;
      if (r.status === 'pending' && r.instantProvisioned === 1) {
        provisionalPendingCount += 1;
        provisionalPendingToman += r.amountToman;
      }
      const inRcptWin = startMs === 0 || (r.reviewedAt ?? r.createdAt) >= startMs;
      const b = buckets.get(toTehranDay(r.reviewedAt ?? r.createdAt));
      if (r.status === 'approved') {
        if (b) b.approvedReceiptsCount += 1;
        if (r.purpose === 'wallet_topup' && b) b.topupsToman += r.approvedAmountToman ?? r.amountToman;
      } else if (r.status === 'rejected') {
        if (b) b.rejectedReceiptsCount += 1;
        if (inRcptWin) {
          rejectedReceiptsCount += 1;
          rejectedReceiptsToman += r.amountToman;
        }
      }
    }

    let windowCommissions = 0;
    let fraudClawbackToman = 0;
    const commEarnedByUser = new Map<number, number>();
    for (const tx of allWalletTx) {
      if (tx.type === 'fraud_clawback' && (startMs === 0 || tx.createdAt >= startMs)) {
        fraudClawbackToman += Math.abs(tx.amountToman);
      }
      if (tx.type !== 'referral_commission') continue;
      commEarnedByUser.set(tx.userId, (commEarnedByUser.get(tx.userId) ?? 0) + tx.amountToman);
      if (startMs === 0 || tx.createdAt >= startMs) {
        windowCommissions += tx.amountToman;
        const b = buckets.get(toTehranDay(tx.createdAt));
        if (b) {
          b.commissionsToman += tx.amountToman;
          b.profitToman -= tx.amountToman;
        }
      }
    }

    const repeatBuyersCount = Array.from(userPaidCount.values()).filter((c) => c >= 2).length;
    const payingUsersCount = userPaidCount.size;

    return {
      window,
      excludeAdmins,
      dailySeries: Array.from(buckets.values()),
      userAnalytics: {
        totalUsers: allUsers.length,
        newUsers7d,
        newUsers30d,
        payingUsersCount,
        repeatBuyersCount,
        trialOnlyUsersCount: Array.from(trialOnlyUsers).filter((u) => !userPaidCount.has(u)).length,
        activeSubUsersCount: activeSubUsersSet.size,
        bannedUsers,
        botBlockedUsers,
        conversionRatePct: allUsers.length > 0 ? Math.round((payingUsersCount * 1000) / allUsers.length) / 10 : 0,
        totalWalletLiabilityToman,
        adminWalletLiabilityToman,
        allUsersWalletLiabilityToman,
        topSpenders: Array.from(userPaidSum.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([uid, spent]) => ({
            userId: uid,
            username: userMap.get(uid)?.username ?? null,
            firstName: userMap.get(uid)?.firstName ?? null,
            ordersCount: userPaidCount.get(uid) ?? 0,
            spentToman: spent,
          })),
        topReferrers: Array.from(invitedByMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([uid, invitedCount]) => ({
            userId: uid,
            username: userMap.get(uid)?.username ?? null,
            invitedCount,
            commissionToman: commEarnedByUser.get(uid) ?? 0,
          })),
      },
      financialAnalytics: {
        ordersCount: windowOrders,
        grossRevenueToman: windowRevenue,
        estimatedCostToman: windowCost,
        zeroCostVariantsCount,
        promoDiscountsToman: windowDiscounts,
        referralCommissionsToman: windowCommissions,
        netProfitToman: windowRevenue - windowCost - windowCommissions,
        marginPercent:
          windowRevenue > 0
            ? Math.round(((windowRevenue - windowCost - windowCommissions) * 1000) / windowRevenue) / 10
            : 0,
        provisionalPendingCount,
        provisionalPendingToman,
        rejectedReceiptsCount,
        rejectedReceiptsToman,
        fraudClawbackToman,
        byPaymentMethod,
        byOrderType,
        topProducts: Array.from(topProductsMap.values()).sort((a, b) => b.revenueToman - a.revenueToman).slice(0, 10),
      },
      panelAnalytics: Array.from(panelStats.values()).map((p) => ({
        ...p,
        successRatePct: p.totalOrders > 0 ? Math.round((p.completedOrders * 1000) / p.totalOrders) / 10 : 100,
      })),
    };
  }

  async getDatabaseAnalytics() {
    const [tablesRes, indexesRes] = await Promise.all([
      this.db.$raw
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name ASC`,
        )
        .all<{ name: string }>(),
      this.db.$raw
        .prepare(
          `SELECT tbl_name, name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY tbl_name, name`,
        )
        .all<{ tbl_name: string; name: string }>(),
    ]);

    const idxMap = new Map<string, string[]>();
    for (const idx of indexesRes.results ?? []) {
      const list = idxMap.get(idx.tbl_name) ?? [];
      list.push(idx.name);
      idxMap.set(idx.tbl_name, list);
    }

    const tableNames = (tablesRes.results ?? []).map((t) => t.name);
    const counts = await Promise.all(
      tableNames.map(async (name) => {
        const safeIdent = `"${name.replace(/"/g, '""')}"`;
        const row = await this.db.$raw
          .prepare(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`)
          .first<{ cnt: number }>()
          .catch(() => ({ cnt: 0 }));
        const idxList = idxMap.get(name) ?? [];
        return {
          name,
          rowCount: Number(row?.cnt ?? 0),
          indexCount: idxList.length,
          indexes: idxList,
        };
      }),
    );

    const metaDb = await this.db.$raw.prepare(`SELECT 1 AS ok`).run();
    const totalRows = counts.reduce((s, t) => s + t.rowCount, 0);

    return {
      journalMode: 'Cloudflare D1',
      pageCount: 0,
      pageSize: 4096,
      freelistCount: 0,
      dbFileBytes: Number((metaDb.meta as { size_after?: number })?.size_after ?? 0),
      walFileBytes: 0,
      totalTables: counts.length,
      totalIndexes: (indexesRes.results ?? []).length,
      totalRows,
      tables: counts,
    };
  }
}
