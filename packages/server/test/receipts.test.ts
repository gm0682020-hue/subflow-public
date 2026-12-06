import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { AppError } from '../src/core/domain/errors.js';
import { orders, users } from '../src/db/schema.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { VpnProviderAdapter } from '../src/providers/types.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { createTempDir, createTestDb } from './helpers/test-env.js';

test('ReceiptService: enforces submitOrderReceipt idempotency, promo expectedAmountToman check, closed-order guard, banned referrer guard, and referrer customCommissionPercent', () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    const registry = new ProviderRegistry();
    registry.register({
      capabilities: {
        providerKey: 'solidlayer',
        adapterType: 'solidlayer',
        displayName: 'SolidLayer',
        customPackageStrategy: 'native_arbitrary',
        renewalStrategy: 'native_in_place',
        preservesSubscriptionUrlOnRenew: true,
        supportsExternalReferenceLookup: true,
        fallbackNotes: '',
      },
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      listOptions: async () => [],
      createSubscription: async () => ({
        upstreamId: 'u',
        username: 'u',
        subscriptionUrl: 'https://sub.example.com/u',
        enabled: true,
        usedBytes: 0,
        totalBytes: 1,
        expiresAtMs: null,
        status: 'active',
      }),
      renewSubscription: async () => ({
        subscription: {
          upstreamId: 'u',
          username: 'u',
          subscriptionUrl: 'https://sub.example.com/u',
          enabled: true,
          usedBytes: 0,
          totalBytes: 1,
          expiresAtMs: null,
          status: 'active',
        },
        replacedSubscriptionUrl: false,
      }),
      getSubscriptionStatus: async () => ({
        upstreamId: 'u',
        status: 'active',
        usedBytes: 0,
        totalBytes: 1,
        expiresAtMs: null,
        subscriptionUrl: 'https://sub.example.com/u',
      }),
      enableSubscription: async () => {},
      disableSubscription: async () => {},
    } satisfies VpnProviderAdapter);
    const settingsService = new SettingsService(conn.db);
    settingsService.updateMany({ referral_enabled: true, referral_commission_percent: 10 }, 1);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const receiptService = new ReceiptService(
      conn.sqlite,
      conn.db,
      walletService,
      pricingService,
      tmp.dir,
      settingsService,
      promoService,
    );
    const userService = new UserService(conn.db);

    const referrer = userService.upsertTelegramUser({ id: 5001, username: 'ref_user' });
    const payer = userService.upsertTelegramUser({ id: 5002, username: 'payer_user' });
    conn.db.update(users).set({ customCommissionPercent: 35 }).where(eq(users.id, referrer.id)).run();
    // Set distinct customCommissionPercent on payer to verify it is NOT mistakenly applied to referrer!
    conn.db
      .update(users)
      .set({ referredByUserId: referrer.id, customCommissionPercent: 99 })
      .where(eq(users.id, payer.id))
      .run();

    const prod = catalogService.createProduct(
      { name: 'Standard', providerKey: 'solidlayer', pricingMode: 'fixed_variants', providerConfig: { services: [] } },
      1,
    );
    const variant = catalogService.createVariant(
      { productId: prod.id, name: '30d', trafficGb: 50, durationDays: 30, priceToman: 100_000 },
      1,
    );
    promoService.createPromoCode(
      { code: 'SAVE20', discountType: 'percent', discountValue: 20, maxUsesPerUser: 5 },
      1,
    );

    // 1. expectedAmountToman mismatch when promo applied must fail
    assert.throws(
      () =>
        receiptService.submitOrderReceipt({
          userId: payer.id,
          orderType: 'purchase',
          variantId: variant.id,
          promoCode: 'SAVE20',
          expectedAmountToman: 100_000,
          idempotencyKey: 'rcpt-stale-1',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'PRICE_CHANGED',
    );

    // 2. Duplicate submitOrderReceipt idempotencyKey returns existing order & receipt cleanly
    const first = receiptService.submitOrderReceipt({
      userId: payer.id,
      orderType: 'purchase',
      variantId: variant.id,
      promoCode: 'SAVE20',
      expectedAmountToman: 80_000,
      idempotencyKey: 'rcpt-idem-1',
    });
    const replay = receiptService.submitOrderReceipt({
      userId: payer.id,
      orderType: 'purchase',
      variantId: variant.id,
      promoCode: 'SAVE20',
      expectedAmountToman: 80_000,
      idempotencyKey: 'rcpt-idem-1',
    });
    assert.equal(replay.order.id, first.order.id);
    assert.equal(replay.receipt.id, first.receipt.id);

    // 3. Approve checks closed-order conflict error BEFORE crediting wallet or paying referral
    conn.db.update(orders).set({ status: 'rejected' }).where(eq(orders.id, first.order.id)).run();
    assert.throws(
      () =>
        receiptService.reviewReceipt({
          receiptId: first.receipt.id,
          decision: 'approved',
          adminUserId: 1,
          via: 'web',
        }),
      (err: unknown) => err instanceof AppError && err.code === 'ORDER_ALREADY_CLOSED' && err.status === 409,
    );
    assert.equal(walletService.getBalance(payer.id), 0);
    assert.equal(walletService.getBalance(referrer.id), 0);

    // 4. Approve valid order uses referrer.customCommissionPercent (35%), NOT payer (99%) nor default (10%)
    const second = receiptService.submitOrderReceipt({
      userId: payer.id,
      orderType: 'purchase',
      variantId: variant.id,
      expectedAmountToman: 100_000,
      idempotencyKey: 'rcpt-idem-2',
    });
    const okReview = receiptService.reviewReceipt({
      receiptId: second.receipt.id,
      decision: 'approved',
      adminUserId: 1,
      via: 'web',
    });
    assert.equal(okReview.outcome, 'approved');
    assert.equal(walletService.getBalance(referrer.id), 35_000);

    // 5. Banned referrer receives zero referral commission
    conn.db.update(users).set({ isBanned: 1 }).where(eq(users.id, referrer.id)).run();
    const topup = receiptService.submitTopupReceipt({
      userId: payer.id,
      amountToman: 100_000,
    });
    receiptService.reviewReceipt({
      receiptId: topup.id,
      decision: 'approved',
      adminUserId: 1,
      via: 'web',
    });
    assert.equal(walletService.getBalance(referrer.id), 35_000);
  } finally {
    tmp.cleanup();
    conn.close();
  }
});
