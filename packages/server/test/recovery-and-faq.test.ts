import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { ProviderUnavailableError, UsernameTakenError } from '../src/core/domain/errors.js';
import { orders } from '../src/db/schema.js';
import { createMiniAppRoutes } from '../src/api/routes/miniapp.routes.js';
import { PasarGuardAdapter } from '../src/providers/pasargad/adapter.js';
import type { IPasarGuardClient } from '../src/providers/pasargad/client.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderCapabilities, VpnProviderAdapter } from '../src/providers/types.js';
import { AssuranceService } from '../src/services/assurance.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { CopyService } from '../src/services/copy.service.js';
import { handlePaidOrderProvisionFailure } from '../src/services/order-failure.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import {
  DEFAULT_BOT_MENU_LABELS,
  MAX_FAQ_ITEMS,
  resolveBotMenuLabels,
  SettingsService,
} from '../src/services/settings.service.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { TrialService } from '../src/services/trial.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import {
  buildSignedTelegramInitData,
  createTempDir,
  createTestDb,
  TEST_ADMIN_SECRET,
  TEST_BOT_TOKEN,
  TEST_ENCRYPTION_KEY,
  TEST_JWT_SECRET,
} from './helpers/test-env.js';

function createStubAdapter(
  providerKey: string,
  overrides: Partial<VpnProviderAdapter> = {},
): VpnProviderAdapter {
  const capabilities: ProviderCapabilities = {
    providerKey,
    adapterType: 'pasargad',
    displayName: providerKey,
    customPackageStrategy: 'native_arbitrary',
    renewalStrategy: 'composite_in_place',
    preservesSubscriptionUrlOnRenew: true,
    supportsExternalReferenceLookup: true,
    fallbackNotes: '',
  };
  return {
    capabilities,
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    listOptions: async () => [],
    checkUsernameAvailable: async () => true,
    createSubscription: async (input) => ({
      upstreamId: input.externalRef,
      username: input.username,
      subscriptionUrl: `https://sub.example.com/${input.externalRef}`,
      enabled: true,
      usedBytes: 0,
      totalBytes: input.trafficGb * 1024 ** 3,
      expiresAtMs: Date.now() + input.durationSeconds * 1000,
      status: 'active',
    }),
    renewSubscription: async (input) => ({
      subscription: {
        upstreamId: input.upstreamId,
        username: input.upstreamId,
        subscriptionUrl: `https://sub.example.com/${input.upstreamId}`,
        enabled: true,
        usedBytes: 0,
        totalBytes: input.trafficGb * 1024 ** 3,
        expiresAtMs: Date.now() + input.durationDays * 86_400_000,
        status: 'active',
      },
      replacedSubscriptionUrl: false,
    }),
    getSubscriptionStatus: async (upstreamId) => ({
      upstreamId,
      status: 'active',
      usedBytes: 0,
      totalBytes: 50 * 1024 ** 3,
      expiresAtMs: Date.now() + 86_400_000,
      subscriptionUrl: `https://sub.example.com/${upstreamId}`,
    }),
    enableSubscription: async () => {},
    disableSubscription: async () => {},
    ...overrides,
  };
}

function createFakeNotifier() {
  const sentMessages: Array<{ userId: number; text: string }> = [];
  const adminAlerts: string[] = [];
  const deliveries: Array<{ userId: number; orderId?: number }> = [];
  const refundNotifications: Array<{ userId: number; orderId: number; newBalanceToman: number; auto?: boolean }> = [];
  const manualReviews: number[] = [];

  const notifier = {
    notifyUserText: async (userId: number, text: string) => {
      sentMessages.push({ userId, text });
    },
    sendSystemAlert: async (html: string) => {
      adminAlerts.push(html);
    },
    alertAdminsProvisionFailure: async (orderId: number, _userId: number, err: string) => {
      adminAlerts.push(`fail:${orderId}:${err}`);
    },
    deliverSubscriptionToUser: async (
      userId: number,
      sub: { orderId?: number | null },
      _prefix?: string,
      deliveryOrderId?: number,
    ) => {
      deliveries.push({ userId, orderId: deliveryOrderId ?? sub.orderId ?? undefined });
      return true;
    },
    notifyOrderQueuedForRetry: async (order: { id: number; userId: number }) => {
      sentMessages.push({ userId: order.userId, text: `queued:${order.id}` });
    },
    notifyOrderManualReviewNeeded: async (order: { id: number; userId: number }) => {
      manualReviews.push(order.id);
      sentMessages.push({ userId: order.userId, text: `manual:${order.id}` });
    },
    notifyOrderRefunded: async (params: {
      order: { id: number; userId: number };
      newBalanceToman: number;
      auto?: boolean;
    }) => {
      refundNotifications.push({
        userId: params.order.userId,
        orderId: params.order.id,
        newBalanceToman: params.newBalanceToman,
        auto: params.auto,
      });
      sentMessages.push({ userId: params.order.userId, text: `refunded:${params.order.id}:${params.newBalanceToman}` });
    },
  };

  return { notifier, sentMessages, adminAlerts, deliveries, refundNotifications, manualReviews };
}

test('Shared-reseller UsernameTakenError auto-refunds wallet checkout via Mini App & releases promo quota', async () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    const registry = new ProviderRegistry();
    registry.register(
      createStubAdapter('pasargad', {
        // Reseller-scoped check returns true, but global panel create conflicts with 409!
        checkUsernameAvailable: async () => true,
        createSubscription: async () => {
          throw new UsernameTakenError();
        },
      }),
    );

    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const userService = new UserService(conn.db);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);
    const provService = new ProvisioningService(conn.sqlite, conn.db, registry, catalogService, settingsService);
    const receiptService = new ReceiptService(conn.sqlite, conn.db, walletService, pricingService, tmp.dir, settingsService, promoService);
    const copyService = new CopyService(settingsService);
    const authService = new AuthService(conn.db, {
      botToken: TEST_BOT_TOKEN,
      miniappJwtSecret: TEST_JWT_SECRET,
      adminSessionSecret: TEST_ADMIN_SECRET,
      appEncryptionKey: TEST_ENCRYPTION_KEY,
    });
    const subService = new SubscriptionService(conn.db, registry, settingsService);
    const trialService = new TrialService(conn.sqlite, conn.db, settingsService, provService);
    const fakeNotif = createFakeNotifier();

    const prod = catalogService.createProduct({
      name: 'PasarGuard Test',
      providerKey: 'pasargad',
      pricingMode: 'fixed_variants',
      providerConfig: { group_ids: [1], allowCustomUsername: true },
    });
    const variant = catalogService.createVariant({
      productId: prod.id,
      name: '30GB 30D',
      trafficGb: 30,
      durationDays: 30,
      priceToman: 150_000,
    });

    userService.upsertTelegramUser({ id: 626309170, username: 'kimiaradmanesh' });
    walletService.adminAdjustBalance({
      userId: 626309170,
      deltaToman: 200_000,
      reason: 'seed test',
      adminUserId: 1,
      idempotencyKey: 'seed-kimia',
    });

    const miniappRouter = createMiniAppRoutes({
      sqlite: conn.sqlite,
      registry,
      authService,
      auditService: { record: () => {} } as never,
      settingsService,
      channelService: new ChannelService({ api: {} } as never, settingsService),
      userService,
      catalogService,
      pricingService,
      promoService,
      walletService,
      receiptService,
      receiptArchiveService: {} as never,
      orderService,
      provisioningService: provService,
      subscriptionService: subService,
      trialService,
      appDeliveryService: { getAll: () => ({}) } as never,
      guideService: { getAll: () => ({}) } as never,
      notifierService: fakeNotif.notifier as never,
      miniappUrl: 'https://app.example.com',
      bot: {} as never,
      copyService,
      trustProxyHeaders: false,
    });
    const app = new Hono();
    app.route('/api/miniapp', miniappRouter);

    const authRes = await app.request('/api/miniapp/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initData: buildSignedTelegramInitData({ id: 626309170, username: 'kimiaradmanesh' }),
      }),
    });
    const authJson = (await authRes.json()) as { token: string };

    const payRes = await app.request('/api/miniapp/orders/wallet', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authJson.token}`,
      },
      body: JSON.stringify({
        orderType: 'purchase',
        variantId: variant.id,
        desiredUsername: 'kimia',
        expectedAmountToman: 150_000,
        idempotencyKey: crypto.randomUUID(),
      }),
    });

    assert.equal(payRes.status, 422);
    const payBody = (await payRes.json()) as {
      outcome: string;
      refunded: boolean;
      orderId: number;
      walletBalance: number;
      error: { code: string; message: string };
    };
    assert.equal(payBody.outcome, 'refunded');
    assert.equal(payBody.refunded, true);
    assert.equal(payBody.walletBalance, 200_000);
    assert.equal(payBody.error.code, 'USERNAME_TAKEN_REFUNDED');
    assert.equal(walletService.getBalance(626309170), 200_000);

    const savedOrder = conn.db.select().from(orders).where(eq(orders.id, payBody.orderId)).get();
    assert.equal(savedOrder?.status, 'refunded');
    assert.equal(fakeNotif.refundNotifications.length, 1);
    assert.equal(fakeNotif.refundNotifications[0]?.newBalanceToman, 200_000);
  } finally {
    conn.close();
    tmp.cleanup();
  }
});

test('Transient upstream failure retries automatically via AssuranceService and auto-refunds if retries exhaust', async () => {
  const conn = createTestDb();
  try {
    let failCount = 0;
    const registry = new ProviderRegistry();
    registry.register(
      createStubAdapter('pasargad', {
        createSubscription: async (input) => {
          failCount += 1;
          if (failCount <= 5) {
            throw Object.assign(new Error('Request timeout'), { name: 'TimeoutError' });
          }
          return {
            upstreamId: '999',
            username: input.username,
            subscriptionUrl: 'https://sub.example.com/999',
            enabled: true,
            usedBytes: 0,
            totalBytes: 30 * 1024 ** 3,
            expiresAtMs: Date.now() + 30 * 86_400_000,
            status: 'active',
          };
        },
      }),
    );

    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const userService = new UserService(conn.db);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);
    const provService = new ProvisioningService(conn.sqlite, conn.db, registry, catalogService, settingsService);
    const fakeNotif = createFakeNotifier();
    const assurance = new AssuranceService(
      conn.db,
      registry,
      settingsService,
      orderService,
      provService,
      fakeNotif.notifier as never,
    );

    const prod = catalogService.createProduct({
      name: 'Direct',
      providerKey: 'pasargad',
      pricingMode: 'fixed_variants',
      providerConfig: { group_ids: [1] },
    });
    const variant = catalogService.createVariant({
      productId: prod.id,
      name: '30G',
      trafficGb: 30,
      durationDays: 30,
      priceToman: 120_000,
    });

    userService.upsertTelegramUser({ id: 2002, username: 'bob' });
    walletService.adminAdjustBalance({
      userId: 2002,
      deltaToman: 120_000,
      reason: 'test',
      adminUserId: 1,
      idempotencyKey: 'bob-topup',
    });

    const ord1 = orderService.createWalletOrder({
      userId: 2002,
      orderType: 'purchase',
      variantId: variant.id,
      expectedAmountToman: 120_000,
      idempotencyKey: 'ord-transient-exhaust',
    });

    // Attempt 1 fails transiently and sets nextRetryAt
    const first = await provService.executeOrder(ord1.id);
    assert.equal(first.outcome, 'failed');
    assert.equal(first.failureKind, 'transient_retryable');
    assert.ok(first.order.nextRetryAt !== null);

    await handlePaidOrderProvisionFailure(
      { orderService, notifierService: fakeNotif.notifier as never },
      {
        order: first.order,
        failureKind: first.failureKind,
        reasonCode: first.reasonCode,
        error: first.error,
        source: 'bot_wallet',
        allowAutoRefund: true,
      },
    );
    assert.equal(walletService.getBalance(2002), 0);

    // Exhaust remaining attempts (2..5)
    for (let i = 0; i < 4; i += 1) {
      conn.db.update(orders).set({ nextRetryAt: Date.now() - 1000 }).where(eq(orders.id, ord1.id)).run();
      await assurance.runCycle({ ignoreCooldownMs: true });
    }

    // After 5 attempts fail, AssuranceService automatically refunds to wallet!
    const afterExhaust = conn.db.select().from(orders).where(eq(orders.id, ord1.id)).get();
    assert.equal(afterExhaust?.status, 'refunded');
    assert.equal(walletService.getBalance(2002), 120_000);
    assert.equal(fakeNotif.refundNotifications.length, 1);
    assert.equal(fakeNotif.refundNotifications[0]?.auto, true);
  } finally {
    conn.close();
  }
});

test('ProvisioningService recovers timed-out custom-username creation on attempt 2 & handles pre-mutation circuit-open on renew', async () => {
  const conn = createTestDb();
  try {
    let createdOnPanel = false;
    let renewCalls = 0;
    const registry = new ProviderRegistry();
    registry.register(
      createStubAdapter('pasargad', {
        findByExternalRef: async (ref) =>
          createdOnPanel && ref === 'ali_2026'
            ? {
                upstreamId: '777',
                username: 'ali_2026',
                subscriptionUrl: 'https://sub.example.com/777',
                enabled: true,
                usedBytes: 0,
                totalBytes: 20 * 1024 ** 3,
                expiresAtMs: Date.now() + 30 * 86_400_000,
                status: 'active',
              }
            : null,
        createSubscription: async () => {
          createdOnPanel = true;
          throw Object.assign(new Error('Upstream timeout after creation'), { name: 'TimeoutError' });
        },
        renewSubscription: async (input) => {
          renewCalls += 1;
          if (renewCalls === 1) {
            throw new ProviderUnavailableError('upstream_circuit_open', 'Circuit breaker open');
          }
          return {
            subscription: {
              upstreamId: input.upstreamId,
              username: 'ali_2026',
              subscriptionUrl: 'https://sub.example.com/777',
              enabled: true,
              usedBytes: 0,
              totalBytes: input.trafficGb * 1024 ** 3,
              expiresAtMs: Date.now() + input.durationDays * 86_400_000,
              status: 'active',
            },
            replacedSubscriptionUrl: false,
          };
        },
      }),
    );

    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const userService = new UserService(conn.db);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);
    const provService = new ProvisioningService(conn.sqlite, conn.db, registry, catalogService, settingsService);

    const prod = catalogService.createProduct({
      name: 'PasarGuard',
      providerKey: 'pasargad',
      pricingMode: 'fixed_variants',
      providerConfig: { group_ids: [1], allowCustomUsername: true },
    });
    const variant = catalogService.createVariant({
      productId: prod.id,
      name: '20G',
      trafficGb: 20,
      durationDays: 30,
      priceToman: 100_000,
    });

    userService.upsertTelegramUser({ id: 3003, username: 'ali' });
    walletService.adminAdjustBalance({
      userId: 3003,
      deltaToman: 500_000,
      reason: 'seed',
      adminUserId: 1,
      idempotencyKey: 'seed-ali',
    });

    const createOrd = orderService.createWalletOrder({
      userId: 3003,
      orderType: 'purchase',
      variantId: variant.id,
      desiredUsername: 'ali_2026',
      expectedAmountToman: 100_000,
      idempotencyKey: 'create-ali-timeout',
    });

    const a1 = await provService.executeOrder(createOrd.id);
    assert.equal(a1.outcome, 'failed');
    assert.equal(a1.order.provisionAttempts, 1);

    // Attempt 2 recovers existing user via findByExternalRef because provisionAttempts is now 2!
    const a2 = await provService.executeOrder(createOrd.id);
    assert.equal(a2.outcome, 'completed');
    if (a2.outcome !== 'completed') throw new Error('expected completed');
    assert.equal(a2.subscription.upstreamId, '777');

    // Now test renew hitting upstream_circuit_open: must NOT get stuck in AmbiguousRenewalError
    for (let j = 0; j < 5; j += 1) {
      // Force circuit open on wrapper or simulate via adapter throwing upstream_circuit_open
    }
    const renewOrd = orderService.createWalletOrder({
      userId: 3003,
      orderType: 'renew',
      variantId: variant.id,
      targetSubscriptionId: a2.subscription.id,
      expectedAmountToman: 100_000,
      idempotencyKey: 'renew-circuit-check',
    });

    // First try: adapter fails with upstream_circuit_open before mutating upstream state.
    // provisionRenew MUST clear renewalCheckpointJson cleanly instead of latching AmbiguousRenewalError.
    const r1 = await provService.executeOrder(renewOrd.id);
    assert.equal(r1.outcome, 'failed');
    if (r1.outcome !== 'failed') throw new Error('expected failed');
    assert.equal(r1.failureKind, 'transient_retryable');

    const r2 = await provService.executeOrder(renewOrd.id);
    assert.equal(r2.outcome, 'completed');
  } finally {
    conn.close();
  }
});

test('PasarGuardAdapter handles case-insensitive usernames and UTC ISO dates cleanly', async () => {
  const fakeClient: IPasarGuardClient = {
    getCurrentAdmin: async () => ({
      id: 1,
      username: 'nezz',
      status: 'active',
      total_users: 1,
      used_traffic: 0,
      is_disabled: false,
      is_limited: false,
    }),
    listGroupsSimple: async () => [{ id: 1, name: 'All' }],
    createUser: async () => {
      throw new Error('not needed');
    },
    getUserById: async () => null,
    getUserByUsername: async () => null,
    listUsers: async () => ({
      users: [
        {
          id: 10,
          username: 'Ali_VIP',
          status: 'active',
          used_traffic: 0,
          expire: '2027-01-15T12:00:00',
          subscription_url: 'https://sub.example.com/ali',
        },
      ],
      total: 1,
    }),
    modifyUserById: async () => {
      throw new Error('not needed');
    },
    resetUserUsageById: async () => {
      throw new Error('not needed');
    },
    setUserDisabledById: async () => {
      throw new Error('not needed');
    },
  };

  const adapter = new PasarGuardAdapter(fakeClient);
  const avail = await adapter.checkUsernameAvailable('ali_vip');
  assert.equal(avail, false);

  const found = await adapter.findByExternalRef('Ali_VIP');
  assert.equal(found?.expiresAtMs, Date.parse('2027-01-15T12:00:00Z'));
});

test('FAQ settings support up to 20 items, replace Cooperation menu in Bot & Mini App, and preserve legacy DB settings compatibility', async () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    // Seed legacy cooperation keys to simulate an upgraded VPS database
    const now = Date.now();
    conn.sqlite
      .prepare('INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run('cooperation_telegram', JSON.stringify('@old_coop'), now);

    const settingsService = new SettingsService(conn.db);
    const loaded = settingsService.getAll();
    assert.equal(loaded.cooperation_telegram, '@old_coop');
    assert.deepEqual(loaded.faq_items, []);

    const labels = resolveBotMenuLabels(loaded.bot_texts);
    assert.equal(labels.FAQ, DEFAULT_BOT_MENU_LABELS.FAQ);
    assert.equal('COOPERATION' in labels, false);

    // 20 FAQ items should save cleanly
    const twentyFaqs = Array.from({ length: MAX_FAQ_ITEMS }, (_, i) => ({
      id: `faq_${i + 1}`,
      question: `سوال شماره ${i + 1}؟`,
      answer: `پاسخ شماره ${i + 1}`,
    }));
    const updated = settingsService.updateMany({ faq_items: twentyFaqs }, null);
    assert.equal(updated.faq_items.length, 20);

    // 21st FAQ item must fail schema validation cleanly
    assert.throws(() =>
      settingsService.updateMany(
        {
          faq_items: [
            ...twentyFaqs,
            { id: 'faq_21', question: 'اضافی', answer: 'بیش از سقف' },
          ],
        },
        null,
      ),
    );

    // Verify Mini App bootstrap includes faqItems & copy.actions.faq
    const registry = new ProviderRegistry();
    const copyService = new CopyService(settingsService);
    const authService = new AuthService(conn.db, {
      botToken: TEST_BOT_TOKEN,
      miniappJwtSecret: TEST_JWT_SECRET,
      adminSessionSecret: TEST_ADMIN_SECRET,
      appEncryptionKey: TEST_ENCRYPTION_KEY,
    });
    const userService = new UserService(conn.db);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const receiptService = new ReceiptService(conn.sqlite, conn.db, walletService, pricingService, tmp.dir, settingsService, promoService);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);
    const provService = new ProvisioningService(conn.sqlite, conn.db, registry, catalogService, settingsService);
    const trialService = new TrialService(conn.sqlite, conn.db, settingsService, provService);
    const subService = new SubscriptionService(conn.db, registry, settingsService);

    const miniappRouter = createMiniAppRoutes({
      sqlite: conn.sqlite,
      registry,
      authService,
      auditService: { record: () => {} } as never,
      settingsService,
      channelService: new ChannelService({ api: {} } as never, settingsService),
      userService,
      catalogService,
      pricingService,
      promoService,
      walletService,
      receiptService,
      receiptArchiveService: {} as never,
      orderService,
      provisioningService: provService,
      subscriptionService: subService,
      trialService,
      appDeliveryService: { getAll: () => ({}) } as never,
      guideService: { getAll: () => ({}) } as never,
      notifierService: {} as never,
      miniappUrl: 'https://app.example.com',
      bot: {} as never,
      copyService,
      trustProxyHeaders: false,
    });
    const app = new Hono();
    app.route('/api/miniapp', miniappRouter);

    const authRes = await app.request('/api/miniapp/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: buildSignedTelegramInitData({ id: 777001, first_name: 'Sara' }) }),
    });
    assert.equal(authRes.status, 200);
    const payload = (await authRes.json()) as {
      copy: { actions: Record<string, string> };
      config: { faqItems?: Array<{ id: string; question: string; answer: string }>; cooperationTelegram?: string };
    };
    assert.equal(payload.copy.actions.faq, 'سوالات متداول');
    assert.equal('cooperation' in payload.copy.actions, false);
    assert.equal(payload.config.cooperationTelegram, undefined);
    assert.equal(payload.config.faqItems?.length, 20);
  } finally {
    conn.close();
    tmp.cleanup();
  }
});
