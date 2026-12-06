import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { AppError } from '../src/core/domain/errors.js';
import { freeTrials, orders, promoRedemptions, subscriptions } from '../src/db/schema.js';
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
