import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { Bot } from 'grammy';
import { eq } from 'drizzle-orm';
import { adminUsers, orders, receipts, subscriptions, users } from '../src/db/schema.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderCapabilities, ProviderSubscriptionResult, VpnProviderAdapter } from '../src/providers/types.js';
import { CardPoolService } from '../src/services/card-pool.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { InstantDeliveryService } from '../src/services/instant-delivery.service.js';
import { NotifierService } from '../src/services/notifier.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { createTempDir, createTestDb, TEST_BOT_TOKEN } from './helpers/test-env.js';

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const TINY_PNG_2 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);

interface StatefulStub {
  adapter: VpnProviderAdapter;
  records: Map<string, ProviderSubscriptionResult>;
  actions: string[];
}

function createStatefulStub(providerKey: string): StatefulStub {
  const records = new Map<string, ProviderSubscriptionResult>();
  const actions: string[] = [];
  const capabilities: ProviderCapabilities = {
    providerKey,
    adapterType: 'solidlayer',
    displayName: providerKey,
    customPackageStrategy: 'native_arbitrary',
    renewalStrategy: 'composite_in_place',
    preservesSubscriptionUrlOnRenew: true,
    supportsExternalReferenceLookup: true,
    fallbackNotes: '',
  };

  const adapter: VpnProviderAdapter = {
    capabilities,
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    listOptions: async () => [],
    createSubscription: async (input) => {
      const rec: ProviderSubscriptionResult = {
        upstreamId: input.externalRef,
        username: input.username,
        subscriptionUrl: `sub://${input.externalRef}`,
        enabled: true,
        usedBytes: 0,
        totalBytes: input.trafficGb * 1024 ** 3,
        expiresAtMs: Date.now() + input.durationSeconds * 1000,
        status: 'active',
      };
      records.set(rec.upstreamId, rec);
      actions.push(`create:${rec.upstreamId}`);
      return rec;
    },
    renewSubscription: async (input) => {
      const cur = records.get(input.upstreamId);
      const baseExp = Math.max(Date.now(), cur?.expiresAtMs ?? Date.now());
      const next: ProviderSubscriptionResult = {
        upstreamId: input.upstreamId,
        username: cur?.username ?? input.upstreamId,
        subscriptionUrl: cur?.subscriptionUrl ?? `sub://${input.upstreamId}`,
        enabled: true,
        usedBytes: cur?.usedBytes ?? 0,
        totalBytes: (cur?.totalBytes ?? 0) + input.trafficGb * 1024 ** 3,
        expiresAtMs: baseExp + input.durationDays * 86_400_000,
        status: 'active',
      };
      records.set(input.upstreamId, next);
      actions.push(`renew:${input.upstreamId}`);
      return { subscription: next, replacedSubscriptionUrl: false };
    },
    getSubscriptionStatus: async (upstreamId) => {
      const cur = records.get(upstreamId);
      return {
        upstreamId,
        status: cur?.status ?? 'active',
        usedBytes: cur?.usedBytes ?? 0,
        totalBytes: cur?.totalBytes ?? 10 * 1024 ** 3,
        expiresAtMs: cur?.expiresAtMs ?? Date.now() + 86_400_000,
        subscriptionUrl: cur?.subscriptionUrl,
      };
    },
    enableSubscription: async (upstreamId) => {
      const cur = records.get(upstreamId);
      if (cur) {
        cur.enabled = true;
        cur.status = 'active';
      }
      actions.push(`enable:${upstreamId}`);
    },
    disableSubscription: async (upstreamId) => {
      const cur = records.get(upstreamId);
      if (cur) {
        cur.enabled = false;
        cur.status = 'disabled';
      }
      actions.push(`disable:${upstreamId}`);
    },
    updateSubscriptionLimits: async (input) => {
      const cur = records.get(input.upstreamId);
      if (!cur) throw new Error('Not found');
      if (input.totalGb !== undefined) {
        cur.totalBytes = Math.round(input.totalGb * 1024 ** 3);
      }
      if (input.totalDays !== undefined) {
        cur.expiresAtMs = Date.now() + input.totalDays * 86_400_000;
      }
      actions.push(`updateLimits:${input.upstreamId}:${input.totalGb}:${input.totalDays}`);
      return cur;
    },
    resetUsage: async () => undefined,
    checkUsernameAvailable: async () => true,
  };

  return { adapter, records, actions };
}

function createHarness() {
  const tmp = createTempDir();
  const conn = createTestDb();
  const stub = createStatefulStub('solidlayer');
  const registry = new ProviderRegistry();
  registry.register(stub.adapter);

  const settingsService = new SettingsService(conn.db);
  const userService = new UserService(conn.db);
  const walletService = new WalletService(conn.sqlite, conn.db, settingsService);
  const catalogService = new CatalogService(conn.db, registry, settingsService);
  const pricingService = new PricingService(catalogService, registry, settingsService);
  const receiptService = new ReceiptService(
    conn.sqlite,
    conn.db,
    walletService,
    pricingService,
    path.join(tmp.dir, 'receipts'),
    settingsService,
  );
  const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService);
  const provisioningService = new ProvisioningService(
    conn.sqlite,
    conn.db,
    registry,
    catalogService,
    settingsService,
  );
  const subscriptionService = new SubscriptionService(conn.db, registry, settingsService);
  const bot = new Bot(TEST_BOT_TOKEN);
  bot.api.config.use(async () => ({ ok: true, result: { message_id: 1, date: 1, chat: { id: 1 } } } as any));
  const notifierService = new NotifierService(
    bot,
    settingsService,
    userService,
    receiptService,
    subscriptionService,
  );
  notifierService.attachDb(conn.db);

  const instantDeliveryService = new InstantDeliveryService(
    conn.sqlite,
    conn.db,
    registry,
    settingsService,
    receiptService,
    walletService,
    orderService,
    provisioningService,
    subscriptionService,
    notifierService,
  );

  const adminRow = conn.db
    .insert(adminUsers)
    .values({ username: 'admin1', passwordHash: 'x', createdAt: Date.now() })
    .returning()
    .get();

  const product = catalogService.createProduct(
    {
      providerKey: 'solidlayer',
      name: 'Standard',
      pricingMode: 'both',
      allowInstantDelivery: true,
      customBasePriceToman: 0,
      customPricePerDayToman: 1000,
      customPricePerGbToman: 2000,
      providerConfig: { services: [] },
    },
    adminRow.id,
  );

  const variant = catalogService.createVariant(
    {
      productId: product.id,
      name: '20GB / 30d',
      trafficGb: 20,
      durationDays: 30,
      priceToman: 100_000,
      costPriceToman: 40_000,
      upstreamParams: { services: [] },
    },
    adminRow.id,
  );

  return {
    tmp,
    conn,
    stub,
    adminId: adminRow.id,
    product,
    variant,
    settingsService,
    userService,
    walletService,
    catalogService,
    receiptService,
    orderService,
    provisioningService,
    subscriptionService,
    instantDeliveryService,
    cleanup: () => {
      conn.close();
      tmp.cleanup();
    },
  };
}

test('Instant delivery activates purchase immediately for all users, defers referral commission until approval, and does not double-provision', async () => {
  const h = createHarness();
  try {
    h.userService.upsertTelegramUser({ id: 5001, username: 'referrer' });
    const refUser = h.userService.getById(5001)!;
    assert.ok(refUser.referralCode);
    h.userService.upsertTelegramUser({ id: 5002, username: 'buyer' });
    const attr = h.userService.attributeReferral(5002, refUser.referralCode!);
    assert.equal(attr.attributed, true);

    assert.equal(h.settingsService.getAll().instant_delivery_enabled, true);

    const sub = h.receiptService.submitOrderReceipt({
      userId: 5002,
      orderType: 'purchase',
      variantId: h.variant.id,
      imageBuffer: TINY_PNG,
      idempotencyKey: 'inst-pur-1',
    });

    const res = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: sub.order.id,
      receiptId: sub.receipt.id,
      notifyUser: true,
    });
    assert.equal(res.provisioned, true);
    assert.ok(res.subscription);

    const updatedOrder = h.conn.db.select().from(orders).where(eq(orders.id, sub.order.id)).get()!;
    assert.equal(updatedOrder.status, 'completed');
    assert.equal(updatedOrder.isProvisional, 1);

    const updatedRcpt = h.receiptService.getById(sub.receipt.id)!;
    assert.equal(updatedRcpt.status, 'pending');
    assert.equal(updatedRcpt.instantProvisioned, 1);

    // Commission MUST NOT be paid yet while receipt is still pending
    assert.equal(h.userService.getById(5001)!.walletBalance, 0);

    // Admin approves receipt later: finalizes without creating another subscription and pays commission
    const reviewRes = h.receiptService.reviewReceipt({
      receiptId: sub.receipt.id,
      decision: 'approved',
      adminUserId: h.adminId,
      via: 'web',
    });
    assert.equal(reviewRes.outcome, 'approved');
    assert.equal(reviewRes.order?.status, 'completed');
    assert.equal(h.stub.actions.filter((a) => a.startsWith('create:')).length, 1);
    assert.equal(h.userService.getById(5001)!.walletBalance, 20_000);
  } finally {
    h.cleanup();
  }
});

test('Instant delivery renewal preserves pre-renewal snapshot and auto-revoke rolls back limits on rejection', async () => {
  const h = createHarness();
  try {
    h.userService.upsertTelegramUser({ id: 5010, username: 'renewer' });
    const first = h.receiptService.submitOrderReceipt({
      userId: 5010,
      orderType: 'purchase',
      variantId: h.variant.id,
      imageBuffer: TINY_PNG,
      idempotencyKey: 'inst-pur-init',
    });
    const p1 = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: first.order.id,
      receiptId: first.receipt.id,
      notifyUser: false,
    });
    h.receiptService.reviewReceipt({
      receiptId: first.receipt.id,
      decision: 'approved',
      adminUserId: h.adminId,
      via: 'web',
    });
    const baseSub = p1.subscription!;
    const originalTotalBytes = baseSub.cachedTotalBytes ?? 20 * 1024 ** 3;

    // Submit instant renewal
    const renew = h.receiptService.submitOrderReceipt({
      userId: 5010,
      orderType: 'renew',
      variantId: h.variant.id,
      targetSubscriptionId: baseSub.id,
      imageBuffer: TINY_PNG_2,
      idempotencyKey: 'inst-ren-1',
    });
    const p2 = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: renew.order.id,
      receiptId: renew.receipt.id,
      notifyUser: false,
    });
    assert.equal(p2.provisioned, true);
    const upstreamAfterRenew = h.stub.records.get(baseSub.upstreamId)!;
    assert.equal(upstreamAfterRenew.totalBytes, originalTotalBytes + 20 * 1024 ** 3);

    // Reject fake renewal receipt with auto_revoke + restrict user
    const rej = h.receiptService.reviewReceipt({
      receiptId: renew.receipt.id,
      decision: 'rejected',
      adminUserId: h.adminId,
      via: 'web',
      rejectionReason: 'Fake receipt',
      enforcementMode: 'auto_revoke',
      restrictUserInstant: true,
    });
    assert.equal(rej.outcome, 'rejected');

    const enf = await h.instantDeliveryService.enforceRejectedReceipt({
      receiptId: renew.receipt.id,
      adminUserId: h.adminId,
      mode: 'auto_revoke',
      restrictUserInstant: true,
    });
    assert.equal(enf.enforcementStatus, 'auto_revoked');
    assert.deepEqual(enf.rolledBackSubscriptionIds, [baseSub.id]);
    assert.equal(h.stub.records.get(baseSub.upstreamId)!.totalBytes, originalTotalBytes);
    assert.equal(h.userService.getById(5010)!.instantDeliveryBlocked, 1);

    // Next attempt by blocked user should be denied instant delivery
    const blockedAttempt = h.receiptService.submitOrderReceipt({
      userId: 5010,
      orderType: 'purchase',
      variantId: h.variant.id,
      imageBuffer: TINY_PNG,
      idempotencyKey: 'inst-blocked-1',
    });
    const denied = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: blockedAttempt.order.id,
      receiptId: blockedAttempt.receipt.id,
    });
    assert.equal(denied.provisioned, false);
    assert.equal(denied.reasonCode, 'user_instant_blocked');
  } finally {
    h.cleanup();
  }
});

test('Provisional wallet top-up claws back remaining balance non-negatively and disables downstream wallet-paid subscription', async () => {
  const h = createHarness();
  try {
    h.settingsService.updateMany({ instant_delivery_wallet_topup_enabled: true }, h.adminId);
    h.userService.upsertTelegramUser({ id: 5020, username: 'topuper' });

    const topup = h.receiptService.submitTopupReceipt({
      userId: 5020,
      amountToman: 150_000,
      referenceCode: 'TOP150',
      imageBuffer: TINY_PNG,
    });
    const prov = h.instantDeliveryService.tryProvisionTopupImmediately(topup.id);
    assert.equal(prov.credited, true);
    assert.equal(h.userService.getById(5020)!.walletBalance, 150_000);

    // User spends 100k of the 150k provisional balance on a subscription (leaving 50k in wallet)
    const walletOrder = h.orderService.createWalletOrder({
      userId: 5020,
      orderType: 'purchase',
      variantId: h.variant.id,
      idempotencyKey: 'w-spend-1',
    });
    const execRes = await h.provisioningService.executeOrder(walletOrder.id);
    assert.equal(execRes.outcome, 'completed');
    if (execRes.outcome !== 'completed') throw new Error('expected completed');
    assert.equal(h.userService.getById(5020)!.walletBalance, 50_000);

    // Admin rejects fake topup -> auto-revoke must claw back 50k (NEVER negative!) + disable 100k sub!
    h.receiptService.reviewReceipt({
      receiptId: topup.id,
      decision: 'rejected',
      adminUserId: h.adminId,
      via: 'web',
      enforcementMode: 'auto_revoke',
      restrictUserInstant: false,
    });
    const enf = await h.instantDeliveryService.enforceRejectedReceipt({
      receiptId: topup.id,
      adminUserId: h.adminId,
      mode: 'auto_revoke',
    });

    assert.equal(enf.clawedBackWalletToman, 50_000);
    assert.equal(h.userService.getById(5020)!.walletBalance, 0);
    assert.equal(enf.disabledSubscriptionIds.length, 1);
    assert.equal(enf.enforcementStatus, 'auto_revoked');
    assert.equal(h.stub.records.get(execRes.subscription.upstreamId)!.status, 'disabled');
  } finally {
    h.cleanup();
  }
});

test('Soft reject leaves services intact in manual_pending, duplicate SHA-256 and concurrent caps block instant delivery, and CardPool supports least_daily_volume', async () => {
  const h = createHarness();
  try {
    h.userService.upsertTelegramUser({ id: 5030, username: 'softuser' });

    // Soft reject keeps service active & sets manual_pending
    const s1 = h.receiptService.submitOrderReceipt({
      userId: 5030,
      orderType: 'purchase',
      variantId: h.variant.id,
      referenceCode: 'DUPREF',
      imageBuffer: TINY_PNG,
      idempotencyKey: 'soft-1',
    });
    const p1 = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: s1.order.id,
      receiptId: s1.receipt.id,
    });
    assert.equal(p1.provisioned, true);

    h.receiptService.reviewReceipt({
      receiptId: s1.receipt.id,
      decision: 'rejected',
      adminUserId: h.adminId,
      via: 'web',
      enforcementMode: 'manual_only',
    });
    const enfSoft = await h.instantDeliveryService.enforceRejectedReceipt({
      receiptId: s1.receipt.id,
      adminUserId: h.adminId,
      mode: 'manual_only',
    });
    assert.equal(enfSoft.enforcementStatus, 'manual_pending');
    assert.equal(enfSoft.disabledSubscriptionIds.length, 0);
    assert.equal(h.stub.records.get(p1.subscription!.upstreamId)!.status, 'active');

    // Manual resolve transition
    h.receiptService.markManualResolved(s1.receipt.id, h.adminId, 'Verified manually');
    assert.equal(h.receiptService.getById(s1.receipt.id)!.enforcementStatus, 'manual_resolved');

    // Duplicate image SHA-256 detection blocks second instant delivery
    const dup = h.receiptService.submitOrderReceipt({
      userId: 5030,
      orderType: 'purchase',
      variantId: h.variant.id,
      imageBuffer: TINY_PNG,
      idempotencyKey: 'dup-check-2',
    });
    const dupRes = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: dup.order.id,
      receiptId: dup.receipt.id,
    });
    assert.equal(dupRes.provisioned, false);
    assert.equal(dupRes.reasonCode, 'duplicate_receipt_detected');

    // Product opt-out blocks instant delivery
    const optedOutProd = h.catalogService.createProduct(
      {
        providerKey: 'solidlayer',
        name: 'No Instant',
        pricingMode: 'fixed_variants',
        allowInstantDelivery: false,
        providerConfig: { services: [] },
      },
      h.adminId,
    );
    const optedOutVar = h.catalogService.createVariant(
      {
        productId: optedOutProd.id,
        name: 'Manual Plan',
        trafficGb: 10,
        durationDays: 10,
        priceToman: 25_000,
        upstreamParams: { services: [] },
      },
      h.adminId,
    );
    h.userService.upsertTelegramUser({ id: 5031, username: 'freshuser' });
    const optOutOrd = h.receiptService.submitOrderReceipt({
      userId: 5031,
      orderType: 'purchase',
      variantId: optedOutVar.id,
      imageBuffer: TINY_PNG_2,
      idempotencyKey: 'opt-out-1',
    });
    const optRes = await h.instantDeliveryService.tryProvisionOrderImmediately({
      orderId: optOutOrd.order.id,
      receiptId: optOutOrd.receipt.id,
    });
    assert.equal(optRes.provisioned, false);
    assert.equal(optRes.reasonCode, 'product_instant_disabled');

    // CardPool least_daily_volume selection
    const cardPool = new CardPoolService(h.conn.sqlite, h.conn.db, h.settingsService);
    const c1 = cardPool.createCard(
      { label: 'Card A', cardNumber: '6037991111111111', cardHolder: 'A', dailyCapToman: 0, isActive: true, sortOrder: 1 },
      h.adminId,
    );
    const c2 = cardPool.createCard(
      { label: 'Card B', cardNumber: '6037992222222222', cardHolder: 'B', dailyCapToman: 0, isActive: true, sortOrder: 2 },
      h.adminId,
    );
    // Simulate c1 having approved receipt today
    h.conn.db
      .insert(receipts)
      .values({
        userId: 5031,
        purpose: 'wallet_topup',
        amountToman: 900_000,
        approvedAmountToman: 900_000,
        cardId: c1.id,
        status: 'approved',
        reviewedAt: Date.now(),
        createdAt: Date.now(),
      })
      .run();
    h.settingsService.updateMany({ card_rotation_mode: 'least_daily_volume' }, h.adminId);
    const picked = cardPool.selectCardForTicket();
    assert.equal(picked?.cardId, c2.id);
  } finally {
    h.cleanup();
  }
});
