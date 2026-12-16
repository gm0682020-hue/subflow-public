import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { orders } from '../src/db/schema.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { MetricsService } from '../src/services/metrics.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PanelManagerService } from '../src/services/panel.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { SettingsService } from '../src/services/settings.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { createTestDb } from './helpers/test-env.js';

test('Panel-wide per-GB pricing, per-service cost overrides, inheritance, and P&L snapshot accounting', async () => {
  const ctx = createTestDb();
  try {
    const settingsService = new SettingsService(ctx.db);
    const registry = new ProviderRegistry();
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const panelMgr = new PanelManagerService(ctx.db, registry, settingsService, encKey, {
      allowLoopback: true,
    });
    const catalogService = new CatalogService(ctx.db, registry, settingsService);
    panelMgr.onChanged(() => catalogService.invalidateCache());
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const walletService = new WalletService(ctx.sqlite, ctx.db);
    const orderService = new OrderService(ctx.sqlite, ctx.db, walletService, pricingService);
    const userService = new UserService(ctx.db);
    const metricsService = new MetricsService(ctx.db);

    const panel = panelMgr.createInstance(
      {
        instanceKey: 'panel_a',
        adapterType: 'solidlayer',
        displayName: 'Panel A',
        baseUrl: 'https://panel-a.example.com',
        credentials: { apiKey: 'secret-key-123' },
        config: {
          defaultPricePerGbToman: 5000,
          defaultCostPerGbToman: 2000,
        },
      },
      1,
    );

    // 1. Product inheriting panel sell price and panel cost
    const prodInherit = catalogService.createProduct(
      {
        name: 'Inherit Service',
        providerKey: 'panel_a',
        pricingMode: 'both',
        usePanelPricing: true,
        costMode: 'inherit_panel',
        customBasePriceToman: 0,
        customPricePerDayToman: 0,
        customPricePerGbToman: 1000,
      },
      1,
    );

    const varInherit = catalogService.createVariant(
      {
        productId: prodInherit.id,
        name: '20 GB Auto',
        trafficGb: 20,
        durationDays: 30,
        priceToman: 0,
        costPriceToman: 0,
        inheritPrice: true,
        inheritCost: true,
      },
      1,
    );

    // 2. Product with custom per-GB cost override and custom selling rate
    const prodPerGbCost = catalogService.createProduct(
      {
        name: 'VIP Service',
        providerKey: 'panel_a',
        pricingMode: 'both',
        usePanelPricing: false,
        costMode: 'per_gb',
        costPricePerGbToman: 3500,
        customBasePriceToman: 10_000,
        customPricePerDayToman: 0,
        customPricePerGbToman: 8000,
      },
      1,
    );

    // 3. Product with fixed cost per order
    const prodFixedCost = catalogService.createProduct(
      {
        name: 'Fixed Cost Service',
        providerKey: 'panel_a',
        pricingMode: 'fixed_variants',
        usePanelPricing: false,
        costMode: 'fixed',
        costPriceToman: 25_000,
      },
      1,
    );
    const varFixed = catalogService.createVariant(
      {
        productId: prodFixedCost.id,
        name: '50 GB Fixed',
        trafficGb: 50,
        durationDays: 30,
        priceToman: 120_000,
        inheritPrice: false,
        inheritCost: true,
      },
      1,
    );

    let listed = catalogService.listCatalog(false);
    const p1View = listed.find((p) => p.id === prodInherit.id)!;
    assert.equal(p1View.customPricePerGbToman, 5000);
    assert.equal(p1View.effectiveCostPerGbToman, 2000);
    assert.equal(p1View.variants[0]!.priceToman, 100_000);
    assert.equal(p1View.variants[0]!.costPriceToman, 40_000);

    const p3View = listed.find((p) => p.id === prodFixedCost.id)!;
    assert.equal(p3View.variants[0]!.costPriceToman, 25_000);

    // Updating panel rates automatically updates inherited products/variants
    panelMgr.updateInstance(
      panel.id,
      {
        config: {
          defaultPricePerGbToman: 6000,
          defaultCostPerGbToman: 2500,
        },
      },
      1,
    );

    listed = catalogService.listCatalog(false);
    const p1Updated = listed.find((p) => p.id === prodInherit.id)!;
    assert.equal(p1Updated.customPricePerGbToman, 6000);
    assert.equal(p1Updated.variants[0]!.priceToman, 120_000);
    assert.equal(p1Updated.variants[0]!.costPriceToman, 50_000);

    // Bulk multiplier skips inherited variants/products
    const bulkRes = catalogService.bulkMultiplyPrices(
      {
        scopeType: 'provider',
        providerKey: 'panel_a',
        multiplier: 1.5,
        roundStepToman: 1000,
        applyToVariants: true,
        applyToCustomRates: true,
        previewOnly: true,
      },
      1,
    );
    assert.equal(bulkRes.variantChanges.some((v) => v.id === varInherit.id), false);
    assert.equal(bulkRes.variantChanges.some((v) => v.id === varFixed.id), true);
    assert.equal(bulkRes.productRateChanges.some((p) => p.id === prodInherit.id), false);
    assert.equal(bulkRes.productRateChanges.some((p) => p.id === prodPerGbCost.id), true);

    // Quote & purchase custom-builder order on VIP Service (10 GB, 30 days)
    // Sell = 10,000 + 10 * 8,000 = 90,000; Cost = 10 * 3,500 = 35,000
    const quoteCustom = pricingService.quoteOrder({ productId: prodPerGbCost.id, days: 30, gb: 10 });
    assert.equal(quoteCustom.amountToman, 90_000);
    assert.equal(quoteCustom.costToman, 35_000);

    const buyer = userService.upsertTelegramUser({ id: 50001, username: 'buyer1', firstName: 'Ali' });
    walletService.adminAdjustBalance({
      userId: buyer.id,
      deltaToman: 500_000,
      reason: 'test topup',
      adminUserId: 1,
      idempotencyKey: 'test-topup-1',
    });

    const orderCustom = orderService.createWalletOrder({
      userId: buyer.id,
      orderType: 'purchase',
      productId: prodPerGbCost.id,
      days: 30,
      gb: 10,
      idempotencyKey: 'test-custom-cost-1',
    });
    assert.equal(orderCustom.costTomanSnapshot, 35_000);

    const orderFixed = orderService.createWalletOrder({
      userId: buyer.id,
      orderType: 'purchase',
      variantId: varFixed.id,
      idempotencyKey: 'test-fixed-cost-1',
    });
    assert.equal(orderFixed.costTomanSnapshot, 25_000);

    const now = Date.now();
    ctx.db.update(orders).set({ status: 'completed', completedAt: now }).where(eq(orders.id, orderCustom.id)).run();
    ctx.db.update(orders).set({ status: 'completed', completedAt: now }).where(eq(orders.id, orderFixed.id)).run();

    const analytics = metricsService.getComprehensiveAnalytics({ window: '30d', excludeAdmins: false });
    assert.equal(analytics.financialAnalytics.grossRevenueToman, 210_000);
    assert.equal(analytics.financialAnalytics.estimatedCostToman, 60_000);
    assert.equal(analytics.financialAnalytics.netProfitToman, 150_000);

    // applyPanelPricingToCatalog converts manual service/variant into inherited mode
    const syncRes = catalogService.applyPanelPricingToCatalog('panel_a', { applyPrice: true, applyCost: true }, 1);
    assert.ok(syncRes.updatedProducts >= 1);
    const afterSync = catalogService.listCatalog(false).find((p) => p.id === prodFixedCost.id)!;
    assert.equal(afterSync.usePanelPricing, true);
    assert.equal(afterSync.costMode, 'inherit_panel');
    // 50 GB * 6,000 = 300,000; cost = 50 * 2,500 = 125,000
    assert.equal(afterSync.variants[0]!.priceToman, 300_000);
    assert.equal(afterSync.variants[0]!.costPriceToman, 125_000);
  } finally {
    ctx.close();
  }
});
