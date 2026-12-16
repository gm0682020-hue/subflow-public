import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { and, count, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/index.js';
import {
  resolveEffectiveOrderCostToman,
  resolveEffectiveVariantPricing,
  resolvePanelPricingFromConfigJson,
} from '../core/domain/pricing.js';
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
} from '../db/schema.js';

export interface ProviderMetricSummary {
  providerKey: string;
  completedOrders: number;
  revenueToman: number;
  activeSubscriptions: number;
}

export interface RevenueBreakdown {
  grossRevenueToman: number;
  customerRevenueToman: number;
  adminRevenueToman: number;
  walletOrderRevenueToman: number;
  directReceiptRevenueToman: number;
  walletTopupApprovedToman: number;
  todayRevenueToman: number;
  monthRevenueToman: number;
  adminUsersCount: number;
}

export interface AdminMetrics {
  totalUsers: number;
  activeSubscriptions: number;
  totalRevenueToman: number;
  pendingReceipts: number;
  provisionalPendingCount: number;
  provisionalPendingToman: number;
  manualPendingCount: number;
  rejectedReceipts7d: number;
  totalReviewedReceipts7d: number;
  expiringSoon24hCount: number;
  highUsage85Count: number;
  totalWalletLiabilityToman: number;
  payingUsersCount: number;
  averagePurchasePerPayingUserToman: number;
  excludedAdminPurchases: boolean;
  revenueBreakdown: RevenueBreakdown;
  perProvider: ProviderMetricSummary[];
}

export class MetricsService {
  constructor(private readonly db: AppDatabase) {}

  private getActiveAdminUserIds(): number[] {
    const adminRows = this.db
      .select({
        telegramUserId: telegramAdmins.telegramUserId,
        username: telegramAdmins.username,
      })
      .from(telegramAdmins)
      .where(eq(telegramAdmins.isActive, 1))
      .all();

    const idSet = new Set<number>();
    const unameSet = new Set<string>();
    for (const row of adminRows) {
      if (row.telegramUserId && row.telegramUserId > 0) {
        idSet.add(row.telegramUserId);
      }
      if (row.username) {
        unameSet.add(row.username.trim().toLowerCase());
      }
    }

    if (unameSet.size > 0) {
      const allUsers = this.db
        .select({ id: users.id, username: users.username })
        .from(users)
        .all();
      for (const u of allUsers) {
        if (u.username && unameSet.has(u.username.trim().toLowerCase())) {
          idSet.add(u.id);
        }
      }
    }

    return Array.from(idSet);
  }

  getOverviewMetrics(options: { excludeAdmins?: boolean } = {}): AdminMetrics {
    const excludeAdmins = options.excludeAdmins === true;
    const adminIds = this.getActiveAdminUserIds();
    const now = Date.now();

    const userCountRow = this.db.select({ total: count() }).from(users).get();
    const activeSubsRow = this.db
      .select({ total: count() })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.isTrial, 0),
          isNull(subscriptions.supersededBySubscriptionId),
          sql`(${subscriptions.cachedStatus} IS NULL OR ${subscriptions.cachedStatus} = 'active' OR ${subscriptions.cachedStatus} = 'on_hold')`,
          sql`(${subscriptions.cachedExpiresAt} IS NULL OR ${subscriptions.cachedExpiresAt} > ${now})`,
        ),
      )
      .get();

    const pendingReceiptsRow = this.db
      .select({ total: count() })
      .from(receipts)
      .where(eq(receipts.status, 'pending'))
      .get();

    const provisionalPendingAgg = this.db
      .select({
        cnt: count(),
        sumToman: sql<number>`COALESCE(SUM(${receipts.amountToman}), 0)`,
      })
      .from(receipts)
      .where(and(eq(receipts.status, 'pending'), eq(receipts.instantProvisioned, 1)))
      .get();

    const manualPendingRow = this.db
      .select({ total: count() })
      .from(receipts)
      .where(eq(receipts.enforcementStatus, 'manual_pending'))
      .get();

    const d7 = now - 7 * 86_400_000;
    const reviewed7dAgg = this.db
      .select({
        rejectedCnt: sql<number>`COALESCE(SUM(CASE WHEN ${receipts.status} = 'rejected' THEN 1 ELSE 0 END), 0)`,
        totalCnt: count(),
      })
      .from(receipts)
      .where(and(inArray(receipts.status, ['approved', 'rejected']), sql`${receipts.reviewedAt} >= ${d7}`))
      .get();

    const h24Later = now + 24 * 3600_000;
    const riskSubsRows = this.db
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
      )
      .all();
    let expiringSoon24hCount = 0;
    let highUsage85Count = 0;
    for (const s of riskSubsRows) {
      if (s.cachedExpiresAt && s.cachedExpiresAt > now && s.cachedExpiresAt <= h24Later) {
        expiringSoon24hCount += 1;
      }
      if (s.cachedTotalBytes && s.cachedTotalBytes > 0 && s.cachedUsedBytes !== null) {
        if (s.cachedUsedBytes / s.cachedTotalBytes >= 0.85) {
          highUsage85Count += 1;
        }
      }
    }

    const totalWalletRow = this.db
      .select({ total: sql<number>`COALESCE(SUM(${users.walletBalance}), 0)` })
      .from(users)
      .get();

    const baseOrderConds = [
      eq(orders.status, 'completed'),
      inArray(orders.orderType, ['purchase', 'renew']),
      ne(orders.paymentMethod, 'free'),
    ];
    const filteredOrderConds =
      excludeAdmins && adminIds.length > 0
        ? [...baseOrderConds, notInArray(orders.userId, adminIds)]
        : baseOrderConds;

    const paidAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
        payingUsers: sql<number>`COUNT(DISTINCT ${orders.userId})`,
      })
      .from(orders)
      .where(and(...filteredOrderConds))
      .get();

    const grossAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...baseOrderConds))
      .get();

    const adminAgg =
      adminIds.length > 0
        ? this.db
            .select({
              revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
            })
            .from(orders)
            .where(and(...baseOrderConds, inArray(orders.userId, adminIds)))
            .get()
        : { revenue: 0 };

    const walletOrderAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...filteredOrderConds, eq(orders.paymentMethod, 'wallet')))
      .get();

    const directReceiptAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...filteredOrderConds, eq(orders.paymentMethod, 'card_to_card')))
      .get();

    const dayAgo = now - 86_400_000;
    const monthAgo = now - 30 * 86_400_000;

    const todayAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...filteredOrderConds, sql`${orders.createdAt} >= ${dayAgo}`))
      .get();

    const monthAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...filteredOrderConds, sql`${orders.createdAt} >= ${monthAgo}`))
      .get();

    const topupConds = [
      eq(receipts.status, 'approved'),
      eq(receipts.purpose, 'wallet_topup'),
      ...(excludeAdmins && adminIds.length > 0 ? [notInArray(receipts.userId, adminIds)] : []),
    ];
    const walletTopupAgg = this.db
      .select({
        revenue: sql<number>`COALESCE(SUM(COALESCE(${receipts.approvedAmountToman}, ${receipts.amountToman})), 0)`,
      })
      .from(receipts)
      .where(and(...topupConds))
      .get();

    const orderByProvider = this.db
      .select({
        providerKey: orders.providerKey,
        completedOrders: count(),
        revenueToman: sql<number>`COALESCE(SUM(${orders.amountToman}), 0)`,
      })
      .from(orders)
      .where(and(...filteredOrderConds))
      .groupBy(orders.providerKey)
      .all();

    const subsByProvider = this.db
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
      .groupBy(subscriptions.providerKey)
      .all();

    const providerKeys = new Set<string>([
      ...orderByProvider.map((r) => r.providerKey),
      ...subsByProvider.map((r) => r.providerKey),
    ]);
    const perProvider: ProviderMetricSummary[] = Array.from(providerKeys).map((providerKey) => {
      const ord = orderByProvider.find((o) => o.providerKey === providerKey);
      const sub = subsByProvider.find((s) => s.providerKey === providerKey);
      return {
        providerKey,
        completedOrders: ord?.completedOrders ?? 0,
        revenueToman: ord?.revenueToman ?? 0,
        activeSubscriptions: sub?.activeSubscriptions ?? 0,
      };
    });

    const revenue = paidAgg?.revenue ?? 0;
    const payingUsers = paidAgg?.payingUsers ?? 0;
    const avgPurchase = payingUsers > 0 ? Math.round(revenue / payingUsers) : 0;

    const grossRevenue = grossAgg?.revenue ?? 0;
    const adminRevenue = adminAgg?.revenue ?? 0;

    return {
      totalUsers: userCountRow?.total ?? 0,
      activeSubscriptions: activeSubsRow?.total ?? 0,
      totalRevenueToman: revenue,
      pendingReceipts: pendingReceiptsRow?.total ?? 0,
      provisionalPendingCount: Number(provisionalPendingAgg?.cnt ?? 0),
      provisionalPendingToman: Number(provisionalPendingAgg?.sumToman ?? 0),
      manualPendingCount: Number(manualPendingRow?.total ?? 0),
      rejectedReceipts7d: Number(reviewed7dAgg?.rejectedCnt ?? 0),
      totalReviewedReceipts7d: Number(reviewed7dAgg?.totalCnt ?? 0),
      expiringSoon24hCount,
      highUsage85Count,
      totalWalletLiabilityToman: Number(totalWalletRow?.total ?? 0),
      payingUsersCount: payingUsers,
      averagePurchasePerPayingUserToman: avgPurchase,
      excludedAdminPurchases: excludeAdmins,
      revenueBreakdown: {
        grossRevenueToman: grossRevenue,
        customerRevenueToman: Math.max(0, grossRevenue - adminRevenue),
        adminRevenueToman: adminRevenue,
        walletOrderRevenueToman: walletOrderAgg?.revenue ?? 0,
        directReceiptRevenueToman: directReceiptAgg?.revenue ?? 0,
        walletTopupApprovedToman: walletTopupAgg?.revenue ?? 0,
        todayRevenueToman: todayAgg?.revenue ?? 0,
        monthRevenueToman: monthAgg?.revenue ?? 0,
        adminUsersCount: adminIds.length,
      },
      perProvider,
    };
  }

  getFinancialPnl(window: 'today' | '7d' | '30d' | 'all' = '30d', excludeAdmins = false) {
    const now = Date.now();
    const startMs =
      window === 'today'
        ? now - 86_400_000
        : window === '7d'
          ? now - 7 * 86_400_000
          : window === '30d'
            ? now - 30 * 86_400_000
            : 0;
    const adminIds = excludeAdmins ? this.getActiveAdminUserIds() : [];

    const orderConds = [
      eq(orders.status, 'completed'),
      inArray(orders.orderType, ['purchase', 'renew']),
      ne(orders.paymentMethod, 'free'),
      ...(startMs > 0 ? [sql`${orders.completedAt} >= ${startMs}`] : []),
      ...(adminIds.length > 0 ? [notInArray(orders.userId, adminIds)] : []),
    ];

    const rows = this.db
      .select({
        providerKey: orders.providerKey,
        productId: orders.productId,
        variantId: orders.variantId,
        requestedGb: orders.requestedGb,
        amountToman: orders.amountToman,
        costTomanSnapshot: orders.costTomanSnapshot,
        discountToman: orders.discountToman,
      })
      .from(orders)
      .where(and(...orderConds))
      .all();

    const prodMap = new Map(this.db.select().from(products).all().map((p) => [p.id, p]));
    const varMap = new Map(this.db.select().from(productVariants).all().map((v) => [v.id, v]));
    const panelMap = new Map(
      this.db
        .select({ instanceKey: providerInstances.instanceKey, configJson: providerInstances.configJson })
        .from(providerInstances)
        .all()
        .map((r) => [r.instanceKey, resolvePanelPricingFromConfigJson(r.configJson)]),
    );

    let grossRevenueToman = 0;
    let estimatedCostToman = 0;
    let promoDiscountsToman = 0;
    const byProviderMap = new Map<
      string,
      { providerKey: string; ordersCount: number; revenueToman: number; costToman: number; discountToman: number }
    >();

    for (const r of rows) {
      const rev = Number(r.amountToman) || 0;
      const variant = r.variantId ? (varMap.get(r.variantId) ?? null) : null;
      const product =
        r.productId
          ? (prodMap.get(r.productId) ?? null)
          : variant
            ? (prodMap.get(variant.productId) ?? null)
            : null;
      const panel = panelMap.get(product?.providerKey ?? r.providerKey) ?? null;
      const cost = resolveEffectiveOrderCostToman({
        costTomanSnapshot: r.costTomanSnapshot,
        requestedGb: r.requestedGb ?? variant?.trafficGb ?? null,
        variant,
        product,
        panel,
      });
      const disc = Number(r.discountToman) || 0;
      grossRevenueToman += rev;
      estimatedCostToman += cost;
      promoDiscountsToman += disc;
      const cur = byProviderMap.get(r.providerKey) ?? {
        providerKey: r.providerKey,
        ordersCount: 0,
        revenueToman: 0,
        costToman: 0,
        discountToman: 0,
      };
      cur.ordersCount += 1;
      cur.revenueToman += rev;
      cur.costToman += cost;
      cur.discountToman += disc;
      byProviderMap.set(r.providerKey, cur);
    }

    const commConds = [
      eq(walletTransactions.type, 'referral_commission'),
      ...(startMs > 0 ? [sql`${walletTransactions.createdAt} >= ${startMs}`] : []),
    ];
    const commRow = this.db
      .select({
        total: sql<number>`COALESCE(SUM(${walletTransactions.amountToman}), 0)`,
      })
      .from(walletTransactions)
      .where(and(...commConds))
      .get();
    const referralCommissionsToman = Number(commRow?.total ?? 0);
    const netMarginToman = grossRevenueToman - estimatedCostToman - referralCommissionsToman;

    return {
      window,
      excludeAdmins,
      grossRevenueToman,
      estimatedCostToman,
      promoDiscountsToman,
      referralCommissionsToman,
      netMarginToman,
      byProvider: Array.from(byProviderMap.values()),
    };
  }

  getComprehensiveAnalytics(options: {
    window?: 'today' | '7d' | '30d' | 'all';
    excludeAdmins?: boolean;
  } = {}) {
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
    const seriesDays = window === 'today' ? 1 : window === '7d' ? 7 : window === '30d' ? 30 : 30;
    const activeAdminIds = this.getActiveAdminUserIds();
    const adminIdSet = new Set(excludeAdmins ? activeAdminIds : []);
    const allAdminIdSet = new Set(activeAdminIds);

    const toTehranDay = (ms: number) => new Date(ms + 210 * 60_000).toISOString().slice(0, 10);

    const allUsers = this.db.select().from(users).all();
    const allOrders = this.db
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
      .from(orders)
      .all();
    const allSubs = this.db.select().from(subscriptions).all();
    const allReceipts = this.db.select().from(receipts).all();
    const allWalletTx = this.db.select().from(walletTransactions).all();
    const allProductsList = this.db.select().from(products).all();
    const allVariantRows = this.db.select().from(productVariants).all();
    const panelMap = new Map(
      this.db
        .select({ instanceKey: providerInstances.instanceKey, configJson: providerInstances.configJson })
        .from(providerInstances)
        .all()
        .map((r) => [r.instanceKey, resolvePanelPricingFromConfigJson(r.configJson)]),
    );
    const fullProdMap = new Map(allProductsList.map((p) => [p.id, p]));
    const fullVarMap = new Map(allVariantRows.map((v) => [v.id, v]));
    const zeroCostVariantsCount = allVariantRows.filter((v) => {
      if (v.isActive !== 1) return false;
      const prod = fullProdMap.get(v.productId);
      if (!prod) return Number(v.costPriceToman) <= 0;
      const resolved = resolveEffectiveVariantPricing(v, prod, panelMap.get(prod.providerKey) ?? null);
      return resolved.costPriceToman <= 0;
    }).length;
    const productNameMap = new Map(allProductsList.map((p) => [p.id, p.name]));

    // Daily buckets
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
      if (!(excludeAdmins && isTgAdmin)) {
        totalWalletLiabilityToman += u.walletBalance;
      }
      if (u.referredByUserId) {
        invitedByMap.set(u.referredByUserId, (invitedByMap.get(u.referredByUserId) ?? 0) + 1);
      }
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

    const byPaymentMethod = { wallet: 0, card_to_card: 0, free: 0 };
    const byOrderType = { purchase: 0, renew: 0, trial: 0 };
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

      if (o.status === 'completed' && o.orderType === 'trial') {
        trialOnlyUsers.add(o.userId);
      }

      if (
        o.status === 'completed' &&
        (o.orderType === 'purchase' || o.orderType === 'renew') &&
        o.paymentMethod !== 'free'
      ) {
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
            const pEntry = topProductsMap.get(o.productId) ?? {
              productId: o.productId,
              name: productNameMap.get(o.productId) ?? `#${o.productId}`,
              ordersCount: 0,
              revenueToman: 0,
            };
            pEntry.ordersCount += 1;
            pEntry.revenueToman += rev;
            topProductsMap.set(o.productId, pEntry);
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
        byOrderType.trial += 1;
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
          (isLocallyExpired &&
            (s.cachedStatus === 'active' || s.cachedStatus === 'on_hold' || !s.cachedStatus))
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
        if (r.purpose === 'wallet_topup' && b) {
          b.topupsToman += r.approvedAmountToman ?? r.amountToman;
        }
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

    const repeatBuyers = Array.from(userPaidCount.values()).filter((c) => c >= 2).length;
    const payingUsersCount = userPaidCount.size;
    const topSpenders = Array.from(userPaidSum.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([uid, spent]) => ({
        userId: uid,
        username: userMap.get(uid)?.username ?? null,
        firstName: userMap.get(uid)?.firstName ?? null,
        ordersCount: userPaidCount.get(uid) ?? 0,
        spentToman: spent,
      }));
    const topReferrers = Array.from(invitedByMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([uid, invitedCount]) => ({
        userId: uid,
        username: userMap.get(uid)?.username ?? null,
        invitedCount,
        commissionToman: commEarnedByUser.get(uid) ?? 0,
      }));

    return {
      window,
      excludeAdmins,
      dailySeries: Array.from(buckets.values()),
      userAnalytics: {
        totalUsers: allUsers.length,
        newUsers7d,
        newUsers30d,
        payingUsersCount,
        repeatBuyersCount: repeatBuyers,
        trialOnlyUsersCount: Array.from(trialOnlyUsers).filter((u) => !userPaidCount.has(u)).length,
        activeSubUsersCount: activeSubUsersSet.size,
        bannedUsers,
        botBlockedUsers,
        conversionRatePct: allUsers.length > 0 ? Math.round((payingUsersCount * 1000) / allUsers.length) / 10 : 0,
        totalWalletLiabilityToman,
        adminWalletLiabilityToman,
        allUsersWalletLiabilityToman,
        topSpenders,
        topReferrers,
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
        successRatePct:
          p.totalOrders > 0 ? Math.round((p.completedOrders * 1000) / p.totalOrders) / 10 : 100,
      })),
    };
  }

  getDatabaseAnalytics(sqlite: Database.Database, dbPath?: string) {
    const pageCount = Number(sqlite.pragma('page_count', { simple: true }) ?? 0);
    const pageSize = Number(sqlite.pragma('page_size', { simple: true }) ?? 4096);
    const freelistCount = Number(sqlite.pragma('freelist_count', { simple: true }) ?? 0);
    const journalMode = String(sqlite.pragma('journal_mode', { simple: true }) ?? '');

    let dbFileBytes = pageCount * pageSize;
    let walFileBytes = 0;
    if (dbPath && dbPath !== ':memory:') {
      try {
        if (fs.existsSync(dbPath)) dbFileBytes = fs.statSync(dbPath).size;
        if (fs.existsSync(`${dbPath}-wal`)) walFileBytes = fs.statSync(`${dbPath}-wal`).size;
      } catch {
        // ignore stat errors
      }
    }

    const masterTables = sqlite
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`,
      )
      .all() as Array<{ name: string }>;

    const masterIndexes = sqlite
      .prepare(
        `SELECT tbl_name, name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY tbl_name, name`,
      )
      .all() as Array<{ tbl_name: string; name: string }>;

    const idxCountMap = new Map<string, string[]>();
    for (const idx of masterIndexes) {
      const list = idxCountMap.get(idx.tbl_name) ?? [];
      list.push(idx.name);
      idxCountMap.set(idx.tbl_name, list);
    }

    const tables = masterTables.map((t) => {
      const safeIdent = `"${t.name.replace(/"/g, '""')}"`;
      const row = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`).get() as { cnt: number };
      const idxList = idxCountMap.get(t.name) ?? [];
      return {
        name: t.name,
        rowCount: Number(row?.cnt ?? 0),
        indexCount: idxList.length,
        indexes: idxList,
      };
    });

    const totalRows = tables.reduce((s, t) => s + t.rowCount, 0);

    return {
      journalMode,
      pageCount,
      pageSize,
      freelistCount,
      dbFileBytes,
      walFileBytes,
      totalTables: tables.length,
      totalIndexes: masterIndexes.length,
      totalRows,
      tables,
    };
  }

  getBackupDiagnostics(
    sqlite: Database.Database,
    dbPath?: string,
    opts?: { backupDir?: string; backupStatusFile?: string },
  ) {
    const dbAnalytic = this.getDatabaseAnalytics(sqlite, dbPath);
    const configuredDir = opts?.backupDir?.trim() || process.env.BACKUP_DIR?.trim() || '';
    const candidateDirs = Array.from(
      new Set([
        ...(configuredDir ? [configuredDir] : []),
        ...(dbPath && dbPath !== ':memory:' ? [path.join(path.dirname(dbPath), 'backups')] : []),
        path.resolve('data', 'backups'),
      ]),
    ).filter((d) => fs.existsSync(d));
    const backupDir = candidateDirs[0] ?? null;

    const files: Array<{
      name: string;
      category: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual';
      sizeBytes: number;
      modifiedAtMs: number;
      restorable: boolean;
    }> = [];
    const seenPaths = new Set<string>();
    const permissionWarnings: string[] = [];

    const scanDir = (
      dir: string,
      prefix: string,
      cat: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual',
    ) => {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isSymbolicLink()) continue;
          const full = path.join(dir, entry.name);
          if (seenPaths.has(full)) continue;
          seenPaths.add(full);
          if (entry.isDirectory()) {
            const subCat: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual' =
              entry.name.startsWith('pre-restore')
                ? 'pre-restore'
                : entry.name.startsWith('pre-')
                  ? 'pre-deploy'
                  : entry.name === 'manual'
                    ? 'manual'
                    : cat;
            scanDir(full, prefix ? `${prefix}/${entry.name}` : entry.name, subCat);
          } else if (
            entry.isFile() &&
            /\.(db|sqlite|sqlite3|gz|enc)$/i.test(entry.name) &&
            !/(\.pending-restore|-wal|-shm|-journal)$/i.test(entry.name)
          ) {
            try {
              const st = fs.statSync(full);
              const autoCat: 'scheduled' | 'pre-deploy' | 'pre-restore' | 'manual' =
                prefix.includes('pre-restore') || entry.name.includes('pre-restore')
                  ? 'pre-restore'
                  : prefix.includes('pre-') || entry.name.includes('pre-')
                    ? 'pre-deploy'
                    : cat;
              files.push({
                name: prefix ? `${prefix}/${entry.name}` : entry.name,
                category: autoCat,
                sizeBytes: st.size,
                modifiedAtMs: st.mtimeMs,
                restorable: !/\.enc$/i.test(entry.name) && st.size >= 100,
              });
            } catch {
              permissionWarnings.push(full);
            }
          }
        }
      } catch {
        permissionWarnings.push(dir);
      }
    };

    for (const dir of candidateDirs) {
      const basePrefix = '';
      const baseCat = 'scheduled' as const;
      scanDir(dir, basePrefix, baseCat);
    }
    files.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs);

    let lastStatus: Record<string, unknown> | null = null;
    const configuredStatus =
      opts?.backupStatusFile?.trim() || process.env.BACKUP_STATUS_FILE?.trim() || '';
    const statusCandidates = Array.from(
      new Set([
        ...(configuredStatus ? [configuredStatus] : []),
        ...(dbPath && dbPath !== ':memory:'
          ? [path.join(path.dirname(dbPath), 'last-backup.json')]
          : []),
        path.resolve('data', 'last-backup.json'),
      ]),
    );
    for (const sp of statusCandidates) {
      try {
        if (fs.existsSync(sp)) {
          lastStatus = JSON.parse(fs.readFileSync(sp, 'utf8')) as Record<string, unknown>;
          break;
        }
      } catch {
        // ignore parse errors
      }
    }

    return {
      backupDir,
      scannedDirs: candidateDirs,
      permissionWarnings,
      lastStatus,
      files: files.slice(0, 60),
      totalFiles: files.length,
      totalBackupBytes: files.reduce((s, f) => s + f.sizeBytes, 0),
      liveDatabase: {
        dbFileBytes: dbAnalytic.dbFileBytes,
        walFileBytes: dbAnalytic.walFileBytes,
        totalRows: dbAnalytic.totalRows,
        tables: dbAnalytic.tables.map((t) => ({ name: t.name, rowCount: t.rowCount })),
      },
    };
  }
}
