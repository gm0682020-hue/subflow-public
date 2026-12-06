import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { AppError } from '../src/core/domain/errors.js';
import { freeTrials, orders, promoRedemptions, subscriptions } from '../src/db/schema.js';
import { PasarGuardAdapter } from '../src/providers/pasargad/adapter.js';
import type { IPasarGuardClient } from '../src/providers/pasargad/client.js';
import { SanaeiAdapter } from '../src/providers/sanaei/adapter.js';
import type { ISanaeiClient } from '../src/providers/sanaei/client.js';
import { SolidLayerAdapter } from '../src/providers/solidlayer/adapter.js';
import type { ISolidLayerClient } from '../src/providers/solidlayer/client.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderCapabilities, VpnProviderAdapter } from '../src/providers/types.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { TrialService } from '../src/services/trial.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { createTestDb } from './helpers/test-env.js';

function createStubAdapter(
  providerKey: string,
  overrides: Partial<VpnProviderAdapter> = {},
): VpnProviderAdapter {
  const capabilities: ProviderCapabilities = {
    providerKey,
    adapterType: 'solidlayer',
    displayName: providerKey,
    customPackageStrategy: 'native_arbitrary',
    renewalStrategy: 'native_in_place',
    preservesSubscriptionUrlOnRenew: true,
    supportsExternalReferenceLookup: true,
    fallbackNotes: '',
  };
  return {
    capabilities,
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    listOptions: async () => [],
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
    revokeSubscriptionLink: async (upstreamId) => ({
      upstreamId,
      status: 'active',
      usedBytes: 0,
      totalBytes: 50 * 1024 ** 3,
      expiresAtMs: Date.now() + 86_400_000,
      subscriptionUrl: `https://sub.example.com/reset/${upstreamId}`,
    }),
    ...overrides,
  };
}

test('OrderService & PromoService: enforces same-provider non-superseded renewals, renewal promos, firstOrderOnly, and refund promo quota release', () => {
  const conn = createTestDb();
  try {
    const registry = new ProviderRegistry();
    registry.register(createStubAdapter('provider_a'));
    registry.register(createStubAdapter('provider_b'));

    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const userService = new UserService(conn.db);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);

    userService.upsertTelegramUser({ id: 1001, username: 'alice' });
    walletService.adminAdjustBalance({
      userId: 1001,
      deltaToman: 500_000,
      reason: 'seed',
      adminUserId: 1,
      idempotencyKey: 'seed-1001',
    });

    const prodA = catalogService.createProduct(
      { name: 'Plan A', providerKey: 'provider_a', pricingMode: 'fixed_variants', providerConfig: { services: [] } },
      1,
    );
    const varA = catalogService.createVariant(
      { productId: prodA.id, name: '30d', trafficGb: 50, durationDays: 30, priceToman: 100_000 },
      1,
    );
    const prodB = catalogService.createProduct(
      { name: 'Plan B', providerKey: 'provider_b', pricingMode: 'fixed_variants', providerConfig: { services: [] } },
      1,
    );
    const varB = catalogService.createVariant(
      { productId: prodB.id, name: '30d', trafficGb: 50, durationDays: 30, priceToman: 20_000 },
      1,
    );

    const subA = conn.db
      .insert(subscriptions)
      .values({
        userId: 1001,
        productId: prodA.id,
        variantId: varA.id,
        providerKey: 'provider_a',
        isTrial: 0,
        upstreamId: 'u_a_1',
        subscriptionUrl: 'https://sub.example.com/u_a_1',
        label: 'A1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning()
      .get();

    // 1. Cross-provider renewal arbitrage must throw 400 PROVIDER_MISMATCH
    assert.throws(
      () =>
        orderService.createWalletOrder({
          userId: 1001,
          orderType: 'renew',
          variantId: varB.id,
          targetSubscriptionId: subA.id,
          idempotencyKey: 'cross-prov-1',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'PROVIDER_MISMATCH' && err.status === 400,
    );

    // 2. Superseded subscription renewal must throw
    const subASuperseded = conn.db
      .insert(subscriptions)
      .values({
        userId: 1001,
        productId: prodA.id,
        variantId: varA.id,
        providerKey: 'provider_a',
        isTrial: 0,
        upstreamId: 'u_a_old',
        subscriptionUrl: 'https://sub.example.com/u_a_old',
        label: 'A-old',
        supersededBySubscriptionId: subA.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning()
      .get();

    assert.throws(
      () =>
        orderService.createWalletOrder({
          userId: 1001,
          orderType: 'renew',
          variantId: varA.id,
          targetSubscriptionId: subASuperseded.id,
          idempotencyKey: 'superseded-1',
        }),
      (err: unknown) => err instanceof AppError && err.status === 404,
    );

    // 3. Promo flow validation rejects omitted/wrong flow when appliesToFlow !== 'all'
    promoService.createPromoCode(
      {
        code: 'RENEW10',
        discountType: 'percent',
        discountValue: 10,
        appliesToFlow: 'renewal',
        maxUsesPerUser: 1,
        maxTotalUses: 5,
      },
      1,
    );
    assert.throws(
      () => promoService.evaluateForOrder({ code: 'RENEW10', userId: 1001, productId: prodA.id, originalAmountToman: 100_000 }),
      (err: unknown) => err instanceof AppError && err.code === 'PROMO_WRONG_FLOW',
    );
    assert.throws(
      () => promoService.evaluateForOrder({ code: 'RENEW10', userId: 1001, productId: prodA.id, originalAmountToman: 100_000, flow: 'new' }),
      (err: unknown) => err instanceof AppError && err.code === 'PROMO_WRONG_FLOW',
    );

    // Valid renewal with promo succeeds and consumes quota
    const renewOrd = orderService.createWalletOrder({
      userId: 1001,
      orderType: 'renew',
      variantId: varA.id,
      targetSubscriptionId: subA.id,
      promoCode: 'RENEW10',
      expectedAmountToman: 90_000,
      idempotencyKey: 'valid-renew-promo-1',
    });
    assert.equal(renewOrd.amountToman, 90_000);

    // Move order to failed & refund -> must release redeemed promo quota
    conn.db
      .update(orders)
      .set({ status: 'paid_provisioning_failed' })
      .where(eq(orders.id, renewOrd.id))
      .run();
    const refRes = orderService.refundFailedOrder(renewOrd.id, 1);
    assert.equal(refRes.outcome, 'refunded');

    const redemp = conn.db
      .select()
      .from(promoRedemptions)
      .where(eq(promoRedemptions.orderId, renewOrd.id))
      .get();
    assert.equal(redemp?.status, 'released');

    // User can now reuse RENEW10 since quota was restored!
    const evalRetry = promoService.evaluateForOrder({
      code: 'RENEW10',
      userId: 1001,
      productId: prodA.id,
      originalAmountToman: 100_000,
      flow: 'renewal',
    });
    assert.equal(evalRetry.finalAmountToman, 90_000);

    // 4. firstOrderOnly blocks when user already has an active pending/awaiting_receipt order
    promoService.createPromoCode(
      { code: 'FIRSTONLY', discountType: 'fixed_toman', discountValue: 5_000, firstOrderOnly: true },
      1,
    );
    userService.upsertTelegramUser({ id: 2002, username: 'bob' });
    conn.db
      .insert(orders)
      .values({
        userId: 2002,
        orderType: 'purchase',
        paymentMethod: 'card_to_card',
        providerKey: 'provider_a',
        productId: prodA.id,
        variantId: varA.id,
        amountToman: 100_000,
        status: 'awaiting_receipt',
        idempotencyKey: 'pending-bob-1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();

    assert.throws(
      () =>
        promoService.evaluateForOrder({
          code: 'FIRSTONLY',
          userId: 2002,
          productId: prodA.id,
          originalAmountToman: 100_000,
          flow: 'new',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'PROMO_FIRST_ORDER_ONLY',
    );
  } finally {
    conn.close();
  }
});

test('ProvisioningService: prevents double-renewal on retry when renewal already applied or ambiguous crash occurred', async () => {
  const conn = createTestDb();
  try {
    let renewCalls = 0;
    const baseExpire = Date.now() + 2 * 86_400_000;
    let liveExpire = baseExpire;
    const registry = new ProviderRegistry();
    registry.register(
      createStubAdapter('provider_a', {
        getSubscriptionStatus: async (upstreamId) => ({
          upstreamId,
          status: 'active',
          usedBytes: 0,
          totalBytes: 50 * 1024 ** 3,
          expiresAtMs: liveExpire,
          subscriptionUrl: `https://sub.example.com/${upstreamId}`,
        }),
        renewSubscription: async (input) => {
          renewCalls += 1;
          liveExpire = baseExpire + input.durationDays * 86_400_000;
          return {
            subscription: {
              upstreamId: input.upstreamId,
              username: input.upstreamId,
              subscriptionUrl: `https://sub.example.com/${input.upstreamId}`,
              enabled: true,
              usedBytes: 0,
              totalBytes: input.trafficGb * 1024 ** 3,
              expiresAtMs: liveExpire,
              status: 'active',
            },
            replacedSubscriptionUrl: false,
          };
        },
      }),
    );

    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const provisioning = new ProvisioningService(conn.sqlite, conn.db, registry, catalogService, settingsService);
    const userService = new UserService(conn.db);
    userService.upsertTelegramUser({ id: 3003, username: 'carol' });

    const prod = catalogService.createProduct(
      { name: 'Plan', providerKey: 'provider_a', pricingMode: 'fixed_variants', providerConfig: { services: [] } },
      1,
    );
    const variant = catalogService.createVariant(
      { productId: prod.id, name: '30d', trafficGb: 50, durationDays: 30, priceToman: 100_000 },
      1,
    );
    const sub = conn.db
      .insert(subscriptions)
      .values({
        userId: 3003,
        productId: prod.id,
        variantId: variant.id,
        providerKey: 'provider_a',
        isTrial: 0,
        upstreamId: 'u_carol',
        subscriptionUrl: 'https://sub.example.com/u_carol',
        label: 'Carol',
        cachedExpiresAt: baseExpire,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning()
      .get();

    // Case 1: Crash simulated AFTER upstream updated expiry + inFlightStartedAt checkpoint saved
    const crashedOrder = conn.db
      .insert(orders)
      .values({
        userId: 3003,
        orderType: 'renew',
        paymentMethod: 'wallet',
        providerKey: 'provider_a',
        productId: prod.id,
        variantId: variant.id,
        targetSubscriptionId: sub.id,
        requestedDays: 30,
        requestedGb: 50,
        amountToman: 100_000,
        status: 'paid_provisioning_failed',
        idempotencyKey: 'crash-recover-1',
        renewalCheckpointJson: JSON.stringify({
          inFlightStartedAt: Date.now() - 1000,
          preExpiresAtMs: baseExpire,
          preTotalBytes: 50 * 1024 ** 3,
          preUsedBytes: 100,
        }),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning()
      .get();

    // Simulate upstream panel had ALREADY processed +30d before local crash
    liveExpire = baseExpire + 30 * 86_400_000;
    const recovered = await provisioning.executeOrder(crashedOrder.id);
    assert.equal(recovered.outcome, 'completed');
    assert.equal(renewCalls, 0, 'Must NOT call renewSubscription twice when upstream already extended!');

    // Case 2: Ambiguous crash where upstream did NOT show extended expiry -> blocks blind retry cleanly
    liveExpire = baseExpire;
    const ambiguousOrder = conn.db
      .insert(orders)
      .values({
        userId: 3003,
        orderType: 'renew',
        paymentMethod: 'wallet',
        providerKey: 'provider_a',
        productId: prod.id,
        variantId: variant.id,
        targetSubscriptionId: sub.id,
        requestedDays: 30,
        requestedGb: 50,
        amountToman: 100_000,
        status: 'paid_provisioning_failed',
        idempotencyKey: 'crash-ambig-2',
        renewalCheckpointJson: JSON.stringify({
          inFlightStartedAt: Date.now() - 1000,
          preExpiresAtMs: baseExpire,
        }),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .returning()
      .get();

    const ambigRes = await provisioning.executeOrder(ambiguousOrder.id);
    assert.equal(ambigRes.outcome, 'failed');
    if (ambigRes.outcome === 'failed') {
      assert.match(ambigRes.error, /AmbiguousRenewalError/);
    }
    assert.equal(renewCalls, 0);
  } finally {
    conn.close();
  }
});

test('TrialService: ignores caller preferredProviderKey outside choose_product mode even if trial_provider_key is blank', async () => {
  const conn = createTestDb();
  try {
    const registry = new ProviderRegistry();
    registry.register(createStubAdapter('default_prov'));
    registry.register(createStubAdapter('other_prov'));

    const settingsService = new SettingsService(conn.db);
    settingsService.updateMany(
      { trial_policy_mode: 'fixed_provider', trial_provider_key: '' },
      1,
    );
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const provisioningService = new ProvisioningService(
      conn.sqlite,
      conn.db,
      registry,
      catalogService,
      settingsService,
    );
    const trialService = new TrialService(conn.sqlite, conn.db, settingsService, provisioningService);
    const userService = new UserService(conn.db);
    userService.upsertTelegramUser({ id: 4004, username: 'dave' });

    const res = await trialService.claimFreeTrial(4004, 'other_prov');
    assert.equal(res.outcome, 'completed');
    const row = conn.db.select().from(freeTrials).where(eq(freeTrials.userId, 4004)).get();
    assert.equal(row?.providerKey, 'default_prov');
  } finally {
    conn.close();
  }
});

test('SolidLayerAdapter: subtracts cumulative reset_usage from total_usage and preserves subscription_link on renew', async () => {
  const futureSec = Math.floor(Date.now() / 1000) + 15 * 86400;
  const gb = 1024 ** 3;
  let state = {
    id: 101,
    username: 'nd_renew_test',
    access_key: 'same_access_key_123',
    subscription_link: 'https://link.example.com/access/same_access_key_123#nd_renew_test',
    enabled: true,
    activated: true,
    total_usage: 20 * gb,
    reset_usage: null as number | null,
    limit_usage: 20 * gb,
    limit_expire: futureSec,
    services: [4],
  };

  const client: ISolidLayerClient = {
    healthCheck: async () => ({ ok: true }),
    listServices: async () => [],
    getSubscriptionByUsername: async () => state,
    createSubscription: async () => state,
    updateSubscription: async (patch) => {
      state = {
        ...state,
        enabled: patch.enabled ?? state.enabled,
        limit_usage: patch.limit_usage ?? state.limit_usage,
        limit_expire: patch.limit_expire ?? state.limit_expire,
        services: patch.services ?? state.services,
      };
      return state;
    },
    resetSubscriptionUsage: async () => {
      state = { ...state, reset_usage: state.total_usage };
      return state;
    },
    enableSubscription: async () => state,
    disableSubscription: async () => state,
    revokeSubscription: async () => state,
  };

  const adapter = new SolidLayerAdapter(client);
  const renewed = await adapter.renewSubscription({
    upstreamId: 'nd_renew_test',
    orderRef: 'nd_renew_1',
    trafficGb: 10,
    durationDays: 30,
    providerConfig: { services: [4] },
  });

  assert.equal(renewed.replacedSubscriptionUrl, false);
  assert.equal(renewed.subscription.subscriptionUrl, 'https://link.example.com/access/same_access_key_123#nd_renew_test');
  assert.equal(renewed.subscription.usedBytes, 0);
  assert.equal(renewed.subscription.totalBytes, 10 * gb);
  assert.equal(renewed.subscription.status, 'active');

  // Subsequent 4 GB consumption keeps cycle usage at 4 GB (24 GB - 20 GB reset_usage)
  state = { ...state, total_usage: 24 * gb };
  const live = await adapter.getSubscriptionStatus('nd_renew_test');
  assert.equal(live.usedBytes, 4 * gb);
  assert.equal(live.status, 'active');
});

test('SanaeiAdapter & PasarGuardAdapter: preserve subscription identity/link across renewal states', async () => {
  const updatedPatches: Array<Record<string, unknown>> = [];
  const sanaeiClient: ISanaeiClient = {
    listInbounds: async () => [],
    listInboundOptions: async () => [],
    getPanelSettings: async () => ({ subURI: 'https://sub.example.com/sub' } as any),
    getServerStatus: async () => ({ xray: { state: 'running', version: '1.8' } } as any),
    getClientByEmail: async (email) => ({
      client: {
        email,
        subId: 'fixedsubid123456',
        enable: false,
        totalGB: 10 * 1024 ** 3,
        expiryTime: Date.now() - 86_400_000,
        limitIp: 2,
        limitHwid: 0,
        reset: 0,
        group: '',
        flow: 'xtls-rprx-vision',
        comment: '',
      },
      inboundIds: [1],
    }),
    getClientTraffic: async (email) => ({
      email,
      up: 0,
      down: 0,
      total: 20 * 1024 ** 3,
      expiryTime: Date.now() + 30 * 86_400_000,
      enable: true,
      subId: 'fixedsubid123456',
    }),
    addClient: async () => undefined,
    updateClient: async (_email, patch) => {
      updatedPatches.push(patch);
    },
    resetClientTraffic: async () => undefined,
    getSubLinks: async () => [],
    getClientLinks: async () => [],
  };

  const sanaei = new SanaeiAdapter(sanaeiClient);
  const sanaeiRenewed = await sanaei.renewSubscription({
    upstreamId: 'client_a',
    orderRef: 'ord_1',
    trafficGb: 20,
    durationDays: 30,
    providerConfig: {},
  });
  assert.equal(sanaeiRenewed.replacedSubscriptionUrl, false);
  assert.equal(sanaeiRenewed.subscription.subscriptionUrl, 'https://sub.example.com/sub/fixedsubid123456');
  assert.equal('subId' in updatedPatches[0]!, false);

  const pgModifies: Array<Record<string, unknown>> = [];
  const pgClient: IPasarGuardClient = {
    getCurrentAdmin: async () => ({
      id: 1,
      username: 'op',
      status: 'active',
      total_users: 0,
      used_traffic: 0,
      is_disabled: false,
      is_limited: false,
    }),
    listGroupsSimple: async () => [],
    listUsers: async () => ({ users: [], total: 0 }),
    createUser: async () => { throw new Error('unused'); },
    getUserById: async (id) => ({
      id,
      username: 'pg_user',
      status: 'on_hold',
      used_traffic: 0,
      data_limit: 50 * 1024 ** 3,
      on_hold_expire_duration: 30 * 86400,
      subscription_url: 'https://pg.example.com/sub/token1',
    }),
    getUserByUsername: async () => null,
    modifyUserById: async (id, input) => {
      pgModifies.push(input as Record<string, unknown>);
      return {
        id,
        username: 'pg_user',
        status: input.status ?? 'on_hold',
        used_traffic: 0,
        data_limit: input.data_limit ?? 0,
        on_hold_expire_duration: input.on_hold_expire_duration ?? null,
        expire: input.expire ?? null,
        subscription_url: 'https://pg.example.com/sub/token1',
      };
    },
    resetUserUsageById: async () => ({
      id: 41657,
      username: 'pg_user',
      status: 'on_hold',
      used_traffic: 0,
      subscription_url: 'https://pg.example.com/sub/token1',
    }),
    setUserDisabledById: async () => { throw new Error('unused'); },
  };

  const pg = new PasarGuardAdapter(pgClient);
  const pgRenewed = await pg.renewSubscription({
    upstreamId: '41657',
    orderRef: 'ord_2',
    trafficGb: 20,
    durationDays: 30,
    providerConfig: { group_ids: [1] },
  });
  assert.equal(pgRenewed.replacedSubscriptionUrl, false);
  assert.equal(pgModifies[0]!.status, 'on_hold');
  assert.equal(pgModifies[0]!.on_hold_expire_duration, 60 * 86400);
});
