import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { AppError } from '../../../server/src/core/domain/errors.js';
import {
  TABLE_INSERT_ORDER,
  splitSqlDumpStatements,
  sqlLiteral,
} from '../../../server/src/db/d1-bridge-core.js';
import {
  campaigns,
  orders,
  products,
  productVariants,
  promoCodes,
  receipts,
  subscriptions,
  telegramAdmins,
  users,
  walletTransactions,
} from '../../../server/src/db/schema.js';
import { firstRow } from '../db/d1.js';
import {
  getReceiptImpactSummaryD1,
  reviewReceiptD1,
  getUserFullDetailD1,
  syncSubscriptionD1,
} from '../services/cf-operations.js';
import { callTelegramBotApi } from '../services/cf-operations.js';
import { extractCfMeta, type CfAdminDeps, type CfAdminRouterEnv } from './admin-core.js';

export function mountCfDataAdminRoutes(router: Hono<CfAdminRouterEnv>, deps: CfAdminDeps) {
  // Overview KPIs, Comprehensive Financial Analytics & D1 Database Stats
  router.get('/metrics', async (c) => {
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    const metrics = await deps.metrics.getOverviewMetrics({ excludeAdmins });
    const failedOrdersRows = await deps.db
      .select({
        order: orders,
        username: users.username,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .where(eq(orders.status, 'paid_provisioning_failed'))
      .orderBy(desc(orders.createdAt))
      .limit(10);

    return c.json({
      metrics,
      failedOrders: failedOrdersRows,
      failedArchiveCount: 0,
    });
  });

  router.get('/metrics/pnl', async (c) => {
    const winRaw = c.req.query('window');
    const win = winRaw === 'today' || winRaw === '7d' || winRaw === '30d' || winRaw === 'all' ? winRaw : '30d';
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    const analytics = await deps.metrics.getComprehensiveAnalytics({ window: win, excludeAdmins });
    return c.json({
      pnl: {
        window: win,
        excludeAdmins,
        grossRevenueToman: analytics.financialAnalytics.grossRevenueToman,
        estimatedCostToman: analytics.financialAnalytics.estimatedCostToman,
        promoDiscountsToman: analytics.financialAnalytics.promoDiscountsToman,
        referralCommissionsToman: analytics.financialAnalytics.referralCommissionsToman,
        netMarginToman: analytics.financialAnalytics.netProfitToman,
        byProvider: analytics.panelAnalytics.map((p) => ({
          providerKey: p.providerKey,
          ordersCount: p.completedOrders,
          revenueToman: p.revenueToman,
          costToman: p.costToman,
          discountToman: p.discountsToman,
        })),
      },
    });
  });

  router.get('/analytics', async (c) => {
    const winRaw = c.req.query('window');
    const window = winRaw === 'today' || winRaw === '7d' || winRaw === 'all' ? winRaw : '30d';
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    return c.json({ analytics: await deps.metrics.getComprehensiveAnalytics({ window, excludeAdmins }) });
  });

  router.get('/system/database', async (c) => {
    return c.json({ database: await deps.metrics.getDatabaseAnalytics() });
  });

  router.get('/system/backups', async (c) => {
    const database = await deps.metrics.getDatabaseAnalytics();
    return c.json({
      backups: {
        backupDir: 'Cloudflare D1 Managed (Export / Time Travel)',
        lastBackup: null,
        files: [],
        permissionWarnings: [],
        database,
        runtimeMode: 'cloudflare_d1',
      },
    });
  });

  // Receipts & Instant Delivery Enforcement
  router.get('/receipts', async (c) => {
    const status = c.req.query('status');
    const instantFilter = c.req.query('instantFilter');
    const q = c.req.query('q')?.trim().toLowerCase() ?? '';
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 100)));

    const rows = await deps.db
      .select({
        receipt: receipts,
        username: users.username,
        firstName: users.firstName,
        walletBalance: users.walletBalance,
        instantDeliveryBlocked: users.instantDeliveryBlocked,
        orderType: orders.orderType,
        orderProviderKey: orders.providerKey,
        orderDays: orders.requestedDays,
        orderGb: orders.requestedGb,
        orderDesiredUsername: orders.desiredUsername,
        orderStatus: orders.status,
        orderIsProvisional: orders.isProvisional,
      })
      .from(receipts)
      .leftJoin(users, eq(receipts.userId, users.id))
      .leftJoin(orders, eq(receipts.orderId, orders.id))
      .orderBy(desc(receipts.createdAt), desc(receipts.id))
      .limit(300);

    const shaCounts = new Map<string, number>();
    const refCounts = new Map<string, number>();
    for (const r of rows) {
      if (r.receipt.imageSha256) shaCounts.set(r.receipt.imageSha256, (shaCounts.get(r.receipt.imageSha256) ?? 0) + 1);
      if (r.receipt.referenceCode) refCounts.set(r.receipt.referenceCode, (refCounts.get(r.receipt.referenceCode) ?? 0) + 1);
    }

    const filtered = rows
      .filter((r) => {
        if (instantFilter === 'instant_pending') return r.receipt.status === 'pending' && r.receipt.instantProvisioned === 1;
        if (instantFilter === 'manual_pending') return r.receipt.enforcementStatus === 'manual_pending';
        if (status === 'pending' || status === 'approved' || status === 'rejected') return r.receipt.status === status;
        return true;
      })
      .filter((r) => {
        if (!q) return true;
        return (
          String(r.receipt.id).includes(q) ||
          String(r.receipt.userId).includes(q) ||
          (r.username ?? '').toLowerCase().includes(q) ||
          (r.receipt.referenceCode ?? '').toLowerCase().includes(q)
        );
      })
      .slice(0, limit)
      .map((r) => ({
        ...r,
        duplicates: {
          duplicateImageReceiptIds: r.receipt.imageSha256 && (shaCounts.get(r.receipt.imageSha256) ?? 0) > 1 ? [1] : [],
          duplicateRefReceiptIds: r.receipt.referenceCode && (refCounts.get(r.receipt.referenceCode) ?? 0) > 1 ? [1] : [],
          hasDuplicate:
            Boolean(r.receipt.imageSha256 && (shaCounts.get(r.receipt.imageSha256) ?? 0) > 1) ||
            Boolean(r.receipt.referenceCode && (refCounts.get(r.receipt.referenceCode) ?? 0) > 1),
        },
      }));

    return c.json({
      receipts: filtered,
      counts: {
        pending: rows.filter((r) => r.receipt.status === 'pending').length,
        approved: rows.filter((r) => r.receipt.status === 'approved').length,
        rejected: rows.filter((r) => r.receipt.status === 'rejected').length,
        instantPending: rows.filter((r) => r.receipt.status === 'pending' && r.receipt.instantProvisioned === 1).length,
        manualPending: rows.filter((r) => r.receipt.enforcementStatus === 'manual_pending').length,
        all: rows.length,
      },
    });
  });

  router.get('/receipts/:id/impact', async (c) => {
    const id = Number(c.req.param('id'));
    const impact = await getReceiptImpactSummaryD1(deps.db, id);
    return impact ? c.json({ impact }) : c.json({ error: { code: 'NOT_FOUND', message: 'رسید یافت نشد.' } }, 404);
  });

  router.get('/receipts/:id/image', async (c) => {
    const id = Number(c.req.param('id'));
    const rcpt = firstRow(await deps.db.select().from(receipts).where(eq(receipts.id, id)));
    if (!rcpt?.imagePath) return c.body(null, 404);

    if (deps.env.RECEIPTS_R2) {
      const obj = await deps.env.RECEIPTS_R2.get(rcpt.imagePath);
      if (obj) {
        return new Response(await obj.arrayBuffer(), {
          headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'no-store' },
        });
      }
    }
    const blob = await deps.db.$raw
      .prepare(`SELECT mime_type, data_base64 FROM cf_receipt_blobs WHERE image_path = ?`)
      .bind(rcpt.imagePath)
      .first<{ mime_type: string; data_base64: string }>();
    if (!blob) return c.body(null, 404);
    const bytes = Uint8Array.from(atob(blob.data_base64), (ch) => ch.charCodeAt(0));
    return new Response(bytes, {
      headers: { 'Content-Type': blob.mime_type || 'image/png', 'Cache-Control': 'no-store' },
    });
  });

  router.post('/receipts/:id/review', async (c) => {
    const id = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => ({}))) as {
      decision?: 'approved' | 'rejected';
      rejectionReason?: string;
      approvedAmountToman?: number;
      enforcementMode?: 'auto_revoke' | 'manual_only';
      restrictUserInstant?: boolean;
    };
    if (body.decision !== 'approved' && body.decision !== 'rejected') {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'تصمیم بررسی نامعتبر است.' } }, 400);
    }
    try {
      await deps.panelMgr.reloadAll();
      return c.json(
        await reviewReceiptD1(
          deps.db,
          deps.panelMgr,
          id,
          c.get('admin').id,
          { ...body, decision: body.decision },
          extractCfMeta(c),
        ),
      );
    } catch (err) {
      if (err instanceof AppError) return c.json({ error: { code: err.code, message: err.message } }, err.status as 404 | 409);
      throw err;
    }
  });

  router.post('/receipts/batch-approve', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { receiptIds?: number[] };
    const ids = Array.isArray(body.receiptIds) ? body.receiptIds : [];
    let approved = 0;
    let failed = 0;
    for (const id of ids.slice(0, 100)) {
      try {
        await reviewReceiptD1(deps.db, deps.panelMgr, id, c.get('admin').id, { decision: 'approved' }, extractCfMeta(c));
        approved += 1;
      } catch {
        failed += 1;
      }
    }
    return c.json({ total: ids.length, approved, failed });
  });

  router.post('/receipts/:id/enforce', async (c) => {
    const id = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: 'auto_revoke' | 'manual_resolved';
      restrictUserInstant?: boolean;
      note?: string;
    };
    const rcpt = firstRow(await deps.db.select().from(receipts).where(eq(receipts.id, id)));
    if (!rcpt) return c.json({ error: { code: 'NOT_FOUND', message: 'رسید یافت نشد.' } }, 404);
    const now = Date.now();
    if (body.mode === 'manual_resolved') {
      const updated = await deps.db
        .update(receipts)
        .set({
          enforcementStatus: 'manual_resolved',
          enforcementSummaryJson: JSON.stringify({ mode: 'manual_resolved', note: body.note ?? null, resolvedAt: now }),
        })
        .where(eq(receipts.id, id))
        .returning();
      return c.json({ ok: true, receipt: updated[0] });
    }
    await deps.panelMgr.reloadAll();
    const res = await reviewReceiptD1(
      deps.db,
      deps.panelMgr,
      id,
      c.get('admin').id,
      { decision: 'rejected', enforcementMode: 'auto_revoke', restrictUserInstant: body.restrictUserInstant },
      extractCfMeta(c),
    );
    return c.json(res);
  });

  router.post('/receipts/:id/retry-archive', (c) => c.json({ attempted: 0, archived: 0, failed: 0 }));
  router.post('/receipts/retry-failed-archives', (c) => c.json({ attempted: 0, archived: 0, failed: 0 }));
  router.post('/receipts/archive-retry', (c) => c.json({ attempted: 0, archived: 0, failed: 0 }));

  // Orders
  router.get('/orders', async (c) => {
    const status = c.req.query('status')?.trim();
    const orderType = c.req.query('orderType')?.trim();
    const paymentMethod = c.req.query('paymentMethod')?.trim();
    const providerKey = c.req.query('providerKey')?.trim();
    const q = c.req.query('q')?.trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80)));

    const rows = await deps.db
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
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(300);

    const filtered = rows
      .filter((r) => (!status || r.order.status === status))
      .filter((r) => (!orderType || r.order.orderType === orderType))
      .filter((r) => (!paymentMethod || r.order.paymentMethod === paymentMethod))
      .filter((r) => (!providerKey || r.order.providerKey === providerKey))
      .filter((r) => {
        if (!q) return true;
        return (
          String(r.order.id).includes(q) ||
          String(r.order.userId).includes(q) ||
          (r.username ?? '').toLowerCase().includes(q)
        );
      });

    return c.json({
      orders: filtered.slice(0, limit),
      totalMatched: filtered.length,
    });
  });

  router.get('/orders/:id', async (c) => {
    const orderId = Number(c.req.param('id'));
    const ord = firstRow(await deps.db.select().from(orders).where(eq(orders.id, orderId)));
    if (!ord) return c.json({ error: { code: 'NOT_FOUND', message: 'سفارش یافت نشد.' } }, 404);
    const [u, sub, rcpt] = await Promise.all([
      deps.db.select().from(users).where(eq(users.id, ord.userId)),
      deps.db.select().from(subscriptions).where(eq(subscriptions.orderId, ord.id)),
      deps.db.select().from(receipts).where(eq(receipts.orderId, ord.id)),
    ]);
    return c.json({
      detail: {
        order: ord,
        user: firstRow(u),
        subscription: firstRow(sub),
        receipt: firstRow(rcpt),
      },
    });
  });

  router.post('/orders/assurance/run', async (c) => {
    const failed = await deps.db
      .select()
      .from(orders)
      .where(inArray(orders.status, ['paid_provisioning', 'paid_provisioning_failed']))
      .limit(20);
    await deps.panelMgr.reloadAll();
    let recovered = 0;
    let skippedUnhealthy = 0;
    for (const o of failed) {
      if (!deps.panelMgr.registry.has(o.providerKey)) {
        skippedUnhealthy += 1;
        continue;
      }
      try {
        const ad = deps.panelMgr.registry.get(o.providerKey);
        const ref = o.desiredUsername || `sf_${o.userId}_${o.id}`;
        const existing = await ad.getSubscriptionStatus(ref).catch(() => null);
        if (existing) {
          await deps.db.update(orders).set({ status: 'completed', completedAt: Date.now(), updatedAt: Date.now() }).where(eq(orders.id, o.id));
          recovered += 1;
        }
      } catch {
        skippedUnhealthy += 1;
      }
    }
    return c.json({ report: { stuckRecovered: 0, retried: failed.length, recovered, delivered: recovered, skippedUnhealthy, failed: 0 } });
  });

  router.post('/orders/:id/retry', async (c) => {
    const id = Number(c.req.param('id'));
    const ord = firstRow(await deps.db.select().from(orders).where(eq(orders.id, id)));
    if (!ord) return c.json({ error: { code: 'NOT_FOUND', message: 'سفارش یافت نشد.' } }, 404);
    await deps.panelMgr.reloadAll();
    if (!deps.panelMgr.registry.has(ord.providerKey)) {
      return c.json({ error: { code: 'PROVIDER_UNAVAILABLE', message: 'پنل متصل نیست.' } }, 503);
    }
    const ad = deps.panelMgr.registry.get(ord.providerKey);
    const ref = ord.desiredUsername || `sf_${ord.userId}_${ord.id}`;
    const existing = await ad.getSubscriptionStatus(ref).catch(() => null);
    if (existing) {
      await deps.db.update(orders).set({ status: 'completed', completedAt: Date.now(), updatedAt: Date.now() }).where(eq(orders.id, id));
      return c.json({ ok: true, recovered: true });
    }
    return c.json({ error: { code: 'NOT_PROVISIONED', message: 'اشتراک هنوز روی پنل ایجاد نشده؛ از VPS یا تحویل مجدد پیگیری کنید.' } }, 409);
  });

  router.post('/orders/:id/refund', async (c) => {
    const id = Number(c.req.param('id'));
    const ord = firstRow(await deps.db.select().from(orders).where(eq(orders.id, id)));
    if (!ord) return c.json({ error: { code: 'NOT_FOUND', message: 'سفارش یافت نشد.' } }, 404);
    if (ord.status === 'refunded') return c.json({ ok: true, alreadyRefunded: true });
    const u = firstRow(await deps.db.select().from(users).where(eq(users.id, ord.userId)));
    if (!u) return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
    const now = Date.now();
    const nextBal = u.walletBalance + ord.amountToman;
    await deps.db.$raw.batch([
      deps.db.$raw.prepare(`UPDATE users SET wallet_balance = ?, updated_at = ? WHERE id = ?`).bind(nextBal, now, u.id),
      deps.db.$raw
        .prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_toman, balance_after, idempotency_key, reference_type, reference_id, note, created_by_admin_id, created_at)
           VALUES (?, 'order_refund', ?, ?, ?, 'order', ?, ?, ?, ?)`,
        )
        .bind(u.id, ord.amountToman, nextBal, `cf:order:refund:${ord.id}`, ord.id, `بازپرداخت سفارش #${ord.id}`, c.get('admin').id, now),
      deps.db.$raw.prepare(`UPDATE orders SET status = 'refunded', updated_at = ? WHERE id = ?`).bind(now, ord.id),
    ]);
    return c.json({ ok: true, walletBalance: nextBal });
  });

  router.post('/orders/:id/dismiss', async (c) => {
    const id = Number(c.req.param('id'));
    await deps.db.update(orders).set({ status: 'rejected', updatedAt: Date.now() }).where(eq(orders.id, id));
    return c.json({ ok: true });
  });

  router.post('/orders/:id/resend', (c) => c.json({ sent: false }));

  // Transactions
  router.get('/transactions', async (c) => {
    const q = c.req.query('q')?.trim().toLowerCase() ?? '';
    const category = c.req.query('category');
    const typeFilter = c.req.query('type');
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80)));

    const rows = await deps.db
      .select({ tx: walletTransactions, username: users.username, firstName: users.firstName })
      .from(walletTransactions)
      .leftJoin(users, eq(walletTransactions.userId, users.id))
      .orderBy(desc(walletTransactions.createdAt), desc(walletTransactions.id))
      .limit(400);

    const depositTypes = new Set(['receipt_topup', 'admin_credit', 'referral_commission', 'order_refund']);
    const inAppTypes = new Set(['order_debit', 'admin_debit', 'fraud_clawback']);

    const filtered = rows.filter((r) => {
      if (category === 'deposits' && !depositTypes.has(r.tx.type)) return false;
      if (category === 'in_app' && !inAppTypes.has(r.tx.type)) return false;
      if (typeFilter && r.tx.type !== typeFilter) return false;
      if (q) {
        const hit =
          String(r.tx.id).includes(q) ||
          String(r.tx.userId).includes(q) ||
          (r.username ?? '').toLowerCase().includes(q) ||
          (r.tx.note ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const byTypeMap = new Map<string, { type: string; txCount: number; sumAmountToman: number; absAmountToman: number }>();
    let totalCreditsToman = 0;
    let totalDebitsToman = 0;
    let totalTopupsToman = 0;
    let totalCommissionsToman = 0;
    let totalRefundsToman = 0;
    let totalClawbacksToman = 0;

    for (const r of filtered) {
      const amt = r.tx.amountToman;
      if (amt > 0) totalCreditsToman += amt;
      else totalDebitsToman += Math.abs(amt);
      if (r.tx.type === 'receipt_topup') totalTopupsToman += amt;
      if (r.tx.type === 'referral_commission') totalCommissionsToman += amt;
      if (r.tx.type === 'order_refund') totalRefundsToman += amt;
      if (r.tx.type === 'fraud_clawback') totalClawbacksToman += Math.abs(amt);
      const b = byTypeMap.get(r.tx.type) ?? { type: r.tx.type, txCount: 0, sumAmountToman: 0, absAmountToman: 0 };
      b.txCount += 1;
      b.sumAmountToman += amt;
      b.absAmountToman += Math.abs(amt);
      byTypeMap.set(r.tx.type, b);
    }

    return c.json({
      transactions: filtered.slice(0, limit).map((r) => ({ ...r.tx, username: r.username, firstName: r.firstName })),
      summary: {
        totalCount: filtered.length,
        totalCreditsToman,
        totalDebitsToman,
        totalTopupsToman,
        totalCommissionsToman,
        totalRefundsToman,
        totalClawbacksToman,
        netFlowToman: totalCreditsToman - totalDebitsToman,
        byType: Array.from(byTypeMap.values()),
      },
    });
  });

  router.delete('/transactions/:id', async (c) => {
    const txId = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => ({}))) as { adjustBalance?: boolean };
    const tx = firstRow(await deps.db.select().from(walletTransactions).where(eq(walletTransactions.id, txId)));
    if (!tx) return c.json({ error: { code: 'NOT_FOUND', message: 'تراکنش یافت نشد' } }, 404);
    let balanceAfter: number | null = null;
    if (body.adjustBalance) {
      const u = firstRow(await deps.db.select().from(users).where(eq(users.id, tx.userId)));
      if (u) {
        balanceAfter = Math.max(0, u.walletBalance - tx.amountToman);
        await deps.db.update(users).set({ walletBalance: balanceAfter, updatedAt: Date.now() }).where(eq(users.id, u.id));
      }
    }
    await deps.db.delete(walletTransactions).where(eq(walletTransactions.id, txId));
    return c.json({ deleted: true, txId, balanceAfter });
  });

  // Users & 360 Drawer
  router.get('/users', async (c) => {
    const q = c.req.query('q')?.trim().toLowerCase() ?? '';
    const filter = c.req.query('filter') ?? 'all';
    const sortBy = c.req.query('sortBy') ?? 'createdAt';
    const sortDir = c.req.query('sortDir') === 'asc' ? 1 : -1;
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 100)));

    const [allUsers, allOrders, allSubs, allRcpts, allAdmins] = await Promise.all([
      deps.db.select().from(users),
      deps.db.select({ userId: orders.userId, amountToman: orders.amountToman, status: orders.status, orderType: orders.orderType, paymentMethod: orders.paymentMethod, providerKey: orders.providerKey }).from(orders),
      deps.db.select({ userId: subscriptions.userId, cachedStatus: subscriptions.cachedStatus, superseded: subscriptions.supersededBySubscriptionId }).from(subscriptions),
      deps.db.select({ userId: receipts.userId, status: receipts.status }).from(receipts),
      deps.db.select().from(telegramAdmins).where(eq(telegramAdmins.isActive, 1)),
    ]);

    const adminIds = new Set(allAdmins.map((a) => a.telegramUserId).filter(Boolean));
    const ordMap = new Map<number, { count: number; spent: number }>();
    for (const o of allOrders) {
      if (o.status === 'completed' && (o.orderType === 'purchase' || o.orderType === 'renew') && o.paymentMethod !== 'free') {
        const cur = ordMap.get(o.userId) ?? { count: 0, spent: 0 };
        cur.count += 1;
        cur.spent += o.amountToman;
        ordMap.set(o.userId, cur);
      }
    }
    const subMap = new Map<number, { total: number; active: number }>();
    for (const s of allSubs) {
      if (s.superseded !== null) continue;
      const cur = subMap.get(s.userId) ?? { total: 0, active: 0 };
      cur.total += 1;
      if (!s.cachedStatus || s.cachedStatus === 'active' || s.cachedStatus === 'on_hold') cur.active += 1;
      subMap.set(s.userId, cur);
    }
    const rcptMap = new Map<number, { pending: number; rejected: number }>();
    for (const r of allRcpts) {
      const cur = rcptMap.get(r.userId) ?? { pending: 0, rejected: 0 };
      if (r.status === 'pending') cur.pending += 1;
      if (r.status === 'rejected') cur.rejected += 1;
      rcptMap.set(r.userId, cur);
    }

    const enriched = allUsers
      .map((u) => {
        const om = ordMap.get(u.id) ?? { count: 0, spent: 0 };
        const sm = subMap.get(u.id) ?? { total: 0, active: 0 };
        const rm = rcptMap.get(u.id) ?? { pending: 0, rejected: 0 };
        return {
          ...u,
          ordersCount: om.count,
          totalSpentToman: om.spent,
          subscriptionsCount: sm.total,
          activeSubscriptionsCount: sm.active,
          pendingReceiptsCount: rm.pending,
          rejectedReceiptsCount: rm.rejected,
          isTelegramAdmin: adminIds.has(u.id),
        };
      })
      .filter((u) => {
        if (filter === 'banned' && u.isBanned !== 1) return false;
        if (filter === 'has_subs' && u.subscriptionsCount === 0) return false;
        if (filter === 'active_subs' && u.activeSubscriptionsCount === 0) return false;
        if (filter === 'tg_admins' && !u.isTelegramAdmin) return false;
        if (filter === 'instant_blocked' && u.instantDeliveryBlocked !== 1) return false;
        if (filter === 'has_pending_ticket' && u.pendingReceiptsCount === 0) return false;
        if (filter === 'has_rejected_receipt' && u.rejectedReceiptsCount === 0) return false;
        if (q) {
          return (
            String(u.id).includes(q) ||
            (u.username ?? '').toLowerCase().includes(q) ||
            (u.firstName ?? '').toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'walletBalance') return (a.walletBalance - b.walletBalance) * sortDir;
        if (sortBy === 'spent') return (a.totalSpentToman - b.totalSpentToman) * sortDir;
        if (sortBy === 'ordersCount') return (a.ordersCount - b.ordersCount) * sortDir;
        return (a.createdAt - b.createdAt) * sortDir;
      });

    return c.json({
      users: enriched.slice(0, limit),
      totalMatched: enriched.length,
      summary: {
        totalUsers: allUsers.length,
        bannedUsers: allUsers.filter((u) => u.isBanned === 1).length,
        activeSubUsers: allUsers.filter((u) => (subMap.get(u.id)?.active ?? 0) > 0).length,
        totalWalletToman: allUsers.reduce((s, u) => s + u.walletBalance, 0),
      },
    });
  });

  router.get('/users/:id', async (c) => {
    const uid = Number(c.req.param('id'));
    const detail = await getUserFullDetailD1(deps.db, uid);
    return detail ? c.json(detail) : c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
  });

  router.get('/users/:id/messages', async (c) => {
    const detail = await getUserFullDetailD1(deps.db, Number(c.req.param('id')));
    return c.json({ messages: detail?.messages ?? [], total: detail?.messages.length ?? 0 });
  });

  router.post('/users/:id/wallet', async (c) => {
    const uid = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => ({}))) as { deltaToman?: number; note?: string };
    const delta = Number(body.deltaToman ?? 0);
    if (!Number.isInteger(delta) || delta === 0) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مبلغ تغییر موجودی معتبر نیست.' } }, 400);
    }
    const u = firstRow(await deps.db.select().from(users).where(eq(users.id, uid)));
    if (!u) return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
    const nextBal = u.walletBalance + delta;
    if (nextBal < 0) return c.json({ error: { code: 'NEGATIVE_BALANCE', message: 'موجودی نمی‌تواند منفی شود.' } }, 400);
    const now = Date.now();
    await deps.db.$raw.batch([
      deps.db.$raw.prepare(`UPDATE users SET wallet_balance = ?, updated_at = ? WHERE id = ?`).bind(nextBal, now, uid),
      deps.db.$raw
        .prepare(
          `INSERT INTO wallet_transactions (user_id, type, amount_toman, balance_after, idempotency_key, reference_type, note, created_by_admin_id, created_at)
           VALUES (?, ?, ?, ?, ?, 'admin_adjust', ?, ?, ?)`,
        )
        .bind(uid, delta > 0 ? 'admin_credit' : 'admin_debit', delta, nextBal, `cf:wallet:${uid}:${now}`, body.note ?? 'تعدیل از پنل', c.get('admin').id, now),
    ]);
    return c.json({ ok: true, walletBalance: nextBal });
  });

  const updateTrust = async (c: Context<CfAdminRouterEnv>) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as { blocked?: boolean; note?: string | null };
    const now = Date.now();
    await deps.db
      .update(users)
      .set({
        instantDeliveryBlocked: b.blocked ? 1 : 0,
        ...(b.note !== undefined ? { instantTrustNote: b.note } : {}),
        updatedAt: now,
      })
      .where(eq(users.id, uid));
    return c.json({ user: { id: uid, instantDeliveryBlocked: b.blocked ? 1 : 0, instantTrustNote: b.note ?? null } });
  };
  router.post('/users/:id/trust', updateTrust);
  router.patch('/users/:id/instant-trust', updateTrust);

  router.post('/users/bulk', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      userIds?: number[];
      action?: 'ban' | 'unban' | 'wallet_adjust' | 'dm';
      reason?: string;
      deltaToman?: number;
      messageText?: string;
    };
    const ids = Array.isArray(b.userIds) ? b.userIds.slice(0, 100) : [];
    let succeeded = 0;
    let failed = 0;
    const errors: Array<{ userId: number; message: string }> = [];
    const now = Date.now();
    for (const uid of ids) {
      try {
        if (b.action === 'ban' || b.action === 'unban') {
          await deps.db.update(users).set({ isBanned: b.action === 'ban' ? 1 : 0, banReason: b.reason ?? null, updatedAt: now }).where(eq(users.id, uid));
        } else if (b.action === 'wallet_adjust' && Number.isInteger(b.deltaToman)) {
          const u = firstRow(await deps.db.select().from(users).where(eq(users.id, uid)));
          if (!u) throw new Error('User not found');
          const nextBal = u.walletBalance + Number(b.deltaToman);
          if (nextBal < 0) throw new Error('Negative balance');
          await deps.db.$raw.batch([
            deps.db.$raw.prepare(`UPDATE users SET wallet_balance = ?, updated_at = ? WHERE id = ?`).bind(nextBal, now, uid),
            deps.db.$raw
              .prepare(`INSERT INTO wallet_transactions (user_id, type, amount_toman, balance_after, idempotency_key, reference_type, note, created_by_admin_id, created_at) VALUES (?, ?, ?, ?, ?, 'bulk_adjust', ?, ?, ?)`)
              .bind(uid, Number(b.deltaToman) >= 0 ? 'admin_credit' : 'admin_debit', Number(b.deltaToman), nextBal, `cf:bulk:${uid}:${now}`, b.reason ?? 'تعدیل گروهی', c.get('admin').id, now),
          ]);
        } else if (b.action === 'dm' && b.messageText?.trim()) {
          const tg = await callTelegramBotApi(deps.env.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: uid, text: b.messageText.trim() });
          if (!tg.ok) throw new Error('Telegram delivery failed');
        }
        succeeded += 1;
      } catch (err) {
        failed += 1;
        errors.push({ userId: uid, message: err instanceof Error ? err.message : 'Failed' });
      }
    }
    return c.json({ total: ids.length, succeeded, failed, errors });
  });

  router.post('/users/:id/ban', async (c) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as { banned?: boolean; reason?: string };
    await deps.db
      .update(users)
      .set({ isBanned: b.banned ? 1 : 0, banReason: b.reason ?? null, updatedAt: Date.now() })
      .where(eq(users.id, uid));
    return c.json({ ok: true });
  });

  router.post('/users/:id/reset-trial', async (c) => {
    const uid = Number(c.req.param('id'));
    await deps.db.$raw
      .prepare(`UPDATE free_trials SET reset_at = ?, reset_by_admin_id = ? WHERE user_id = ? AND reset_at IS NULL`)
      .bind(Date.now(), c.get('admin').id, uid)
      .run();
    return c.json({ ok: true });
  });

  const saveUserNotes = async (c: Context<CfAdminRouterEnv>) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as { adminNotes?: string | null; notes?: string | null };
    const val = b.adminNotes !== undefined ? b.adminNotes : (b.notes ?? null);
    await deps.db.update(users).set({ adminNotes: val, updatedAt: Date.now() }).where(eq(users.id, uid));
    return c.json({ ok: true });
  };
  router.post('/users/:id/notes', saveUserNotes);
  router.patch('/users/:id/notes', saveUserNotes);

  const saveUserCommission = async (c: Context<CfAdminRouterEnv>) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as { customCommissionPercent?: number | null };
    await deps.db
      .update(users)
      .set({ customCommissionPercent: b.customCommissionPercent ?? null, updatedAt: Date.now() })
      .where(eq(users.id, uid));
    return c.json({ ok: true });
  };
  router.post('/users/:id/commission', saveUserCommission);
  router.patch('/users/:id/commission', saveUserCommission);

  router.post('/users/:id/gift-subscription', async (c) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as {
      productId?: number;
      trafficGb?: number;
      durationDays?: number;
      desiredUsername?: string;
      note?: string;
    };
    const u = firstRow(await deps.db.select().from(users).where(eq(users.id, uid)));
    const prod = firstRow(await deps.db.select().from(products).where(eq(products.id, Number(b.productId))));
    if (!u || !prod) return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یا محصول یافت نشد.' } }, 404);
    await deps.panelMgr.reloadAll();
    if (!deps.panelMgr.registry.has(prod.providerKey)) {
      return c.json({ error: { code: 'PROVIDER_UNAVAILABLE', message: 'پنل متصل نیست.' } }, 503);
    }
    const now = Date.now();
    const ordRows = await deps.db
      .insert(orders)
      .values({
        userId: uid,
        orderType: 'purchase',
        paymentMethod: 'free',
        providerKey: prod.providerKey,
        productId: prod.id,
        requestedDays: Number(b.durationDays ?? 30),
        requestedGb: Number(b.trafficGb ?? 20),
        desiredUsername: b.desiredUsername?.trim() || null,
        amountToman: 0,
        status: 'paid_provisioning',
        idempotencyKey: `cf:gift:${uid}:${now}`,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    const ord = ordRows[0]!;
    const ad = deps.panelMgr.registry.get(prod.providerKey);
    const trafficGb = Number(b.trafficGb ?? 20);
    const durationDays = Number(b.durationDays ?? 30);
    const giftRef = b.desiredUsername?.trim() || `sf_${uid}_${ord.id}`;
    const created = await ad.createSubscription({
      externalRef: giftRef,
      username: giftRef,
      trafficGb,
      durationSeconds: durationDays * 86_400,
      note: b.note || `Gift #${ord.id}`,
      telegramId: uid,
      providerConfig: JSON.parse(prod.providerConfigJson || '{}') as Record<string, unknown>,
    });
    const subRows = await deps.db
      .insert(subscriptions)
      .values({
        userId: uid,
        orderId: ord.id,
        productId: prod.id,
        providerKey: prod.providerKey,
        isTrial: 0,
        upstreamId: created.upstreamId,
        subscriptionUrl: created.subscriptionUrl,
        label: b.desiredUsername?.trim() || `${prod.name} (هدیه)`,
        cachedStatus: 'active',
        cachedUsedBytes: 0,
        cachedTotalBytes: Number(b.trafficGb ?? 20) * 1024 ** 3,
        cachedExpiresAt: now + Number(b.durationDays ?? 30) * 86_400_000,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await deps.db.update(orders).set({ status: 'completed', completedAt: now, updatedAt: now }).where(eq(orders.id, ord.id));
    return c.json({ order: { id: ord.id }, subscription: subRows[0] });
  });

  router.post('/users/:id/message', async (c) => {
    const uid = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as { text?: string };
    const text = String(b.text ?? '').trim();
    if (!text) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'متن پیام الزامی است.' } }, 400);
    const tg = await callTelegramBotApi(deps.env.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: uid, text });
    return c.json({ ok: tg.ok });
  });

  // Subscriptions
  router.get('/subscriptions', async (c) => {
    const q = c.req.query('q')?.trim().toLowerCase() ?? '';
    const statusFilter = c.req.query('status') ?? '';
    const providerFilter = c.req.query('providerKey') ?? '';
    const isTrialRaw = c.req.query('isTrial');
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80)));

    const rows = await deps.db
      .select({
        subscription: subscriptions,
        username: users.username,
        firstName: users.firstName,
        productName: products.name,
      })
      .from(subscriptions)
      .leftJoin(users, eq(subscriptions.userId, users.id))
      .leftJoin(products, eq(subscriptions.productId, products.id))
      .where(isNull(subscriptions.supersededBySubscriptionId))
      .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
      .limit(400);

    const byProviderMap = new Map<string, { providerKey: string; total: number; active: number; usedBytes: number; allocatedBytes: number }>();
    let active = 0;
    let onHold = 0;
    let expired = 0;
    let limited = 0;
    let disabled = 0;
    let trial = 0;
    let totalUsedBytes = 0;
    let totalAllocatedBytes = 0;

    for (const r of rows) {
      const s = r.subscription;
      const st = s.cachedStatus ?? 'active';
      if (st === 'active') active += 1;
      else if (st === 'on_hold') onHold += 1;
      else if (st === 'expired') expired += 1;
      else if (st === 'limited') limited += 1;
      else if (st === 'disabled') disabled += 1;
      if (s.isTrial === 1) trial += 1;
      totalUsedBytes += s.cachedUsedBytes ?? 0;
      totalAllocatedBytes += s.cachedTotalBytes ?? 0;
      const bp = byProviderMap.get(s.providerKey) ?? { providerKey: s.providerKey, total: 0, active: 0, usedBytes: 0, allocatedBytes: 0 };
      bp.total += 1;
      if (st === 'active' || st === 'on_hold') bp.active += 1;
      bp.usedBytes += s.cachedUsedBytes ?? 0;
      bp.allocatedBytes += s.cachedTotalBytes ?? 0;
      byProviderMap.set(s.providerKey, bp);
    }

    const filtered = rows.filter((r) => {
      if (statusFilter && (r.subscription.cachedStatus ?? 'active') !== statusFilter) return false;
      if (providerFilter && r.subscription.providerKey !== providerFilter) return false;
      if (isTrialRaw === 'true' && r.subscription.isTrial !== 1) return false;
      if (isTrialRaw === 'false' && r.subscription.isTrial !== 0) return false;
      if (q) {
        return (
          String(r.subscription.id).includes(q) ||
          r.subscription.upstreamId.toLowerCase().includes(q) ||
          r.subscription.label.toLowerCase().includes(q) ||
          (r.username ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    return c.json({
      subscriptions: filtered.slice(0, limit).map((r) => ({ ...r, productName: r.productName })),
      totalMatched: filtered.length,
      summary: {
        total: rows.length,
        active,
        onHold,
        expired,
        limited,
        disabled,
        trial,
        expiringSoon3d: 0,
        highUsage80: 0,
        totalUsedBytes,
        totalAllocatedBytes,
        byProvider: Array.from(byProviderMap.values()),
      },
    });
  });

  router.post('/subscriptions/:id/sync', async (c) => {
    await deps.panelMgr.reloadAll();
    const sub = await syncSubscriptionD1(deps.db, deps.panelMgr, Number(c.req.param('id')));
    return c.json({ subscription: sub });
  });

  router.post('/subscriptions/:id/toggle', async (c) => {
    const id = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: boolean };
    await deps.panelMgr.reloadAll();
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    if (deps.panelMgr.registry.has(sub.providerKey)) {
      const adapter = deps.panelMgr.registry.get(sub.providerKey);
      if (body.enabled) await adapter.enableSubscription(sub.upstreamId);
      else await adapter.disableSubscription(sub.upstreamId);
    }
    const rows = await deps.db
      .update(subscriptions)
      .set({ cachedStatus: body.enabled ? 'active' : 'disabled', updatedAt: Date.now() })
      .where(eq(subscriptions.id, id))
      .returning();
    return c.json({ subscription: rows[0] });
  });

  router.get('/subscriptions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
    return sub ? c.json({ subscription: sub }) : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد' } }, 404);
  });

  router.patch('/subscriptions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as {
      totalGb?: number;
      addGb?: number;
      totalDays?: number;
      addDays?: number;
      note?: string;
    };
    await deps.panelMgr.reloadAll();
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    const ad = deps.panelMgr.registry.has(sub.providerKey) ? deps.panelMgr.registry.get(sub.providerKey) : null;
    if (ad && typeof ad.updateSubscriptionLimits === 'function') {
      const updated = await ad.updateSubscriptionLimits({
        upstreamId: sub.upstreamId,
        totalGb: b.totalGb,
        addGb: b.addGb,
        totalDays: b.totalDays,
        addDays: b.addDays,
        note: b.note,
      });
      const rows = await deps.db
        .update(subscriptions)
        .set({
          cachedTotalBytes: updated.totalBytes ?? sub.cachedTotalBytes,
          cachedExpiresAt: updated.expiresAtMs ?? sub.cachedExpiresAt,
          updatedAt: Date.now(),
        })
        .where(eq(subscriptions.id, id))
        .returning();
      return c.json({ subscription: rows[0] });
    }
    return c.json({ error: { code: 'UNSUPPORTED', message: 'این هسته پنل ویرایش مستقیم حجم/زمان را پشتیبانی نمی‌کند.' } }, 400);
  });

  router.post('/subscriptions/:id/reset-usage', async (c) => {
    const id = Number(c.req.param('id'));
    await deps.panelMgr.reloadAll();
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    if (deps.panelMgr.registry.has(sub.providerKey)) {
      await deps.panelMgr.registry.get(sub.providerKey).resetUsage(sub.upstreamId);
    }
    const rows = await deps.db
      .update(subscriptions)
      .set({ cachedUsedBytes: 0, updatedAt: Date.now() })
      .where(eq(subscriptions.id, id))
      .returning();
    return c.json({ subscription: rows[0] });
  });

  router.post('/subscriptions/:id/reset-link', async (c) => {
    const id = Number(c.req.param('id'));
    await deps.panelMgr.reloadAll();
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    if (!deps.panelMgr.registry.has(sub.providerKey)) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'پنل متصل نیست' } }, 503);
    }
    const res = await deps.panelMgr.registry.get(sub.providerKey).revokeSubscriptionLink(sub.upstreamId);
    const rows = await deps.db
      .update(subscriptions)
      .set({ subscriptionUrl: res.subscriptionUrl, updatedAt: Date.now() })
      .where(eq(subscriptions.id, id))
      .returning();
    return c.json({ subscription: rows[0] });
  });

  router.post('/subscriptions/:id/resend', (c) => c.json({ sent: false }));

  router.post('/subscriptions/bulk', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { ids?: number[]; action?: string };
    const ids = Array.isArray(body.ids) ? body.ids : [];
    await deps.panelMgr.reloadAll();
    let succeeded = 0;
    let failed = 0;
    for (const id of ids.slice(0, 50)) {
      try {
        if (body.action === 'sync') await syncSubscriptionD1(deps.db, deps.panelMgr, id);
        else if (body.action === 'enable' || body.action === 'disable') {
          const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, id)));
          if (!sub) throw new Error('Not found');
          if (deps.panelMgr.registry.has(sub.providerKey)) {
            const ad = deps.panelMgr.registry.get(sub.providerKey);
            if (body.action === 'enable') await ad.enableSubscription(sub.upstreamId);
            else await ad.disableSubscription(sub.upstreamId);
          }
          await deps.db
            .update(subscriptions)
            .set({ cachedStatus: body.action === 'enable' ? 'active' : 'disabled', updatedAt: Date.now() })
            .where(eq(subscriptions.id, id));
        }
        succeeded += 1;
      } catch {
        failed += 1;
      }
    }
    return c.json({ total: ids.length, succeeded, failed, errors: [] });
  });

  router.post('/subscriptions/sync-all', async (c) => {
    await deps.panelMgr.reloadAll();
    const rows = await deps.db.select().from(subscriptions).where(isNull(subscriptions.supersededBySubscriptionId)).limit(50);
    let synced = 0;
    let failed = 0;
    for (const r of rows) {
      try {
        await syncSubscriptionD1(deps.db, deps.panelMgr, r.id);
        synced += 1;
      } catch {
        failed += 1;
      }
    }
    return c.json({ total: rows.length, synced, failed, errors: [] });
  });

  router.get('/subscriptions/:id/sanaei-details', async (c) => {
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, Number(c.req.param('id')))));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    const ad = await deps.panelMgr.getSanaeiAdapterByKey(sub.providerKey);
    const diag = await ad.getClientDiagnostics(sub.upstreamId);
    return c.json({ diagnostics: diag });
  });

  router.post('/subscriptions/:id/sanaei/clear-ips', async (c) => {
    const sub = firstRow(await deps.db.select().from(subscriptions).where(eq(subscriptions.id, Number(c.req.param('id')))));
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
    const ad = await deps.panelMgr.getSanaeiAdapterByKey(sub.providerKey);
    await ad.clearClientIps(sub.upstreamId);
    return c.json({ ok: true });
  });

  // Promos & Campaigns
  router.get('/promos', async (c) => {
    return c.json({ promos: await deps.db.select().from(promoCodes).orderBy(desc(promoCodes.id)) });
  });

  router.post('/promos', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = Date.now();
    const rows = await deps.db
      .insert(promoCodes)
      .values({
        code: String(b.code || '').trim().toUpperCase(),
        discountType: (b.discountType === 'fixed_toman' ? 'fixed_toman' : 'percent'),
        discountValue: Number(b.discountValue ?? 10),
        maxDiscountToman: Number(b.maxDiscountToman ?? 0),
        minOrderToman: Number(b.minOrderToman ?? 0),
        maxTotalUses: Number(b.maxTotalUses ?? 0),
        maxUsesPerUser: Number(b.maxUsesPerUser ?? 1),
        appliesToFlow: (b.appliesToFlow as 'all' | 'new' | 'renewal') ?? 'all',
        firstOrderOnly: b.firstOrderOnly ? 1 : 0,
        note: b.note ? String(b.note) : null,
        isActive: b.isActive === false ? 0 : 1,
        createdByAdminId: c.get('admin').id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return c.json({ promo: rows[0] }, 201);
  });

  const updatePromoHandler = async (c: Context<CfAdminRouterEnv>) => {
    const id = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rows = await deps.db
      .update(promoCodes)
      .set({
        ...(b.isActive !== undefined ? { isActive: b.isActive ? 1 : 0 } : {}),
        ...(b.discountValue !== undefined ? { discountValue: Number(b.discountValue) } : {}),
        ...(b.maxTotalUses !== undefined ? { maxTotalUses: Number(b.maxTotalUses) } : {}),
        ...(b.maxDiscountToman !== undefined ? { maxDiscountToman: Number(b.maxDiscountToman) } : {}),
        ...(b.minOrderToman !== undefined ? { minOrderToman: Number(b.minOrderToman) } : {}),
        ...(b.note !== undefined ? { note: b.note ? String(b.note) : null } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(promoCodes.id, id))
      .returning();
    return rows[0] ? c.json({ promo: rows[0] }) : c.json({ error: { code: 'NOT_FOUND', message: 'کد یافت نشد' } }, 404);
  };
  router.put('/promos/:id', updatePromoHandler);
  router.patch('/promos/:id', updatePromoHandler);

  router.delete('/promos/:id', async (c) => {
    await deps.db.delete(promoCodes).where(eq(promoCodes.id, Number(c.req.param('id'))));
    return c.json({ deleted: true });
  });

  router.get('/campaigns', async (c) => {
    const [list, allUsers] = await Promise.all([
      deps.db.select().from(campaigns).orderBy(desc(campaigns.id)).limit(50),
      deps.db.select({ id: users.id, isBanned: users.isBanned }).from(users),
    ]);
    return c.json({
      campaigns: list,
      targetCounts: { all: allUsers.filter((u) => u.isBanned === 0).length },
    });
  });

  router.post('/campaigns', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      messageText?: string;
      audience?: string;
      ctaType?: 'none' | 'shop' | 'url';
      ctaLabel?: string;
      ctaUrl?: string;
    };
    const msg = String(b.messageText ?? '').trim();
    if (!b.title?.trim() || !msg) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'عنوان و متن پیام کمپین الزامی است.' } }, 400);
    }
    const now = Date.now();
    const targets = await deps.db.select({ id: users.id, isBanned: users.isBanned }).from(users);
    const activeTargets = targets.filter((u) => u.isBanned === 0);
    const rows = await deps.db
      .insert(campaigns)
      .values({
        title: b.title.trim(),
        messageText: msg,
        audience: b.audience || 'all',
        ctaLabel: b.ctaLabel || null,
        ctaType: b.ctaType === 'shop' || b.ctaType === 'url' ? b.ctaType : 'none',
        ctaUrl: b.ctaUrl || null,
        status: deps.env.TELEGRAM_BOT_TOKEN ? 'completed' : 'draft',
        totalTargets: activeTargets.length,
        sentCount: 0,
        failedCount: 0,
        createdByAdminId: c.get('admin').id,
        createdAt: now,
        completedAt: deps.env.TELEGRAM_BOT_TOKEN ? now : null,
      })
      .returning();
    return c.json({ campaign: rows[0] }, 201);
  });

  router.get('/system/migration/status', async (c) => {
    const tblRes = await deps.db.$raw
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
      )
      .all<{ name: string }>();
    const names = (tblRes.results ?? []).map((r) => r.name);
    const tableCounts: Record<string, number> = {};
    let totalRows = 0;
    for (const name of names) {
      const cntRes = await deps.db.$raw.prepare(`SELECT COUNT(*) AS c FROM \`${name}\``).first<{ c: number }>();
      const cnt = Number(cntRes?.c ?? 0);
      tableCounts[name] = cnt;
      totalRows += cnt;
    }
    let receiptBlobsCount = 0;
    let receiptsBytes = 0;
    if (names.includes('cf_receipt_blobs')) {
      const blobMeta = await deps.db.$raw
        .prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM cf_receipt_blobs`)
        .first<{ c: number; total_bytes: number }>();
      receiptBlobsCount = Number(blobMeta?.c ?? 0);
      receiptsBytes = Number(blobMeta?.total_bytes ?? 0);
    }
    return c.json({
      runtime: 'cloudflare',
      totalRows,
      tableCounts,
      receiptBlobsCount,
      receiptsBytes,
      dbSizeBytes: 0,
      supportsDirectCloudflareSync: false,
    });
  });

  router.get('/system/migration/export-d1', async (c) => {
    const includeReceipts = c.req.query('includeReceipts') !== 'false';
    const masterRes = await deps.db.$raw
      .prepare(
        `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`,
      )
      .all<{ type: string; name: string; sql: string }>();
    const masterRows = masterRes.results ?? [];
    const tableNames = masterRows.filter((r) => r.type === 'table').map((r) => r.name);

    const orderedTables = [
      ...TABLE_INSERT_ORDER.filter((t) => tableNames.includes(t)),
      ...tableNames.filter(
        (t) =>
          !(TABLE_INSERT_ORDER as readonly string[]).includes(t) &&
          t !== 'cf_totp_challenges',
      ),
    ];

    const statements: string[] = [];
    for (const t of [...orderedTables].reverse()) {
      statements.push(`DROP TABLE IF EXISTS \`${t}\``);
    }
    statements.push('DROP TABLE IF EXISTS `cf_totp_challenges`');

    for (const m of masterRows) {
      statements.push(m.sql.replace(/;+$/, ''));
    }

    for (const table of orderedTables) {
      if (!includeReceipts && table === 'cf_receipt_blobs') continue;
      const infoRes = await deps.db.$raw.prepare(`PRAGMA table_info(\`${table}\`)`).all<{ name: string }>();
      const cols = (infoRes.results ?? []).map((col) => col.name);
      if (cols.length === 0) continue;

      const orderCol = cols.includes('id') ? 'ORDER BY id ASC' : '';
      const dataRes = await deps.db.$raw.prepare(`SELECT * FROM \`${table}\` ${orderCol}`).all<Record<string, unknown>>();
      const rows = dataRes.results ?? [];
      if (rows.length === 0) continue;

      const colList = cols.map((col) => `\`${col}\``).join(', ');
      for (const row of rows) {
        const vals = cols.map((col) => sqlLiteral(row[col] ?? null)).join(', ');
        statements.push(`INSERT INTO \`${table}\` (${colList}) VALUES (${vals})`);
      }
    }

    const sqlText = `${statements.map((s) => `${s};`).join('\n')}\n`;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    return new Response(sqlText, {
      status: 200,
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': `attachment; filename="subflow-cf-export-${stamp}.sql"`,
        'Cache-Control': 'no-store',
      },
    });
  });

  router.post('/system/migration/import-d1', async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: { code: 'INVALID_FORM', message: 'فرمت ارسال فایل معتبر نیست.' } }, 400);
    }
    const uploaded = formData.get('file');
    if (!(uploaded instanceof File)) {
      return c.json({ error: { code: 'MISSING_FILE', message: 'فایل SQL انتخاب نشده است.' } }, 400);
    }
    if (uploaded.size > 4 * 1024 * 1024) {
      return c.json(
        {
          error: {
            code: 'FILE_TOO_LARGE',
            message: 'حجم فایل SQL از سقف ۴ مگابایت درخواست Worker بیشتر است؛ برای دیتابیس‌های بزرگ‌تر از دستور `npm run cf:db:to-d1 -- --apply` استفاده کنید.',
          },
        },
        413,
      );
    }
    const sqlText = await uploaded.text();
    const statements = splitSqlDumpStatements(sqlText).filter((s) => {
      const upper = s.trim().toUpperCase();
      if (upper === 'BEGIN' || upper === 'BEGIN TRANSACTION' || upper === 'COMMIT') return false;
      if (/\b_cf_KV\b|\bd1_migrations\b|^PRAGMA\b/i.test(s)) return false;
      return true;
    });
    if (statements.length === 0) {
      return c.json({ error: { code: 'EMPTY_SQL', message: 'فایل SQL خالی یا نامعتبر است.' } }, 400);
    }
    for (let i = 0; i < statements.length; i += 40) {
      const chunk = statements.slice(i, i + 40).map((s) => deps.db.$raw.prepare(s));
      await deps.db.$raw.batch(chunk);
    }
    return c.json({
      ok: true,
      sourceType: 'upload',
      sourceName: uploaded.name || 'cf-import.sql',
      statementsApplied: statements.length,
      swapScheduled: false,
    });
  });

  // Unused SQL import silence
  void sql;
}
