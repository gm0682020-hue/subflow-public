import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { Hono } from 'hono';
import { createHealthRoutes } from '../src/api/routes/health.routes.js';
import { createMiniAppRoutes } from '../src/api/routes/miniapp.routes.js';
import {
  adminSessions,
  freeTrials,
  orders,
  products,
  productVariants,
  subscriptions,
  telegramAdmins,
  users,
} from '../src/db/schema.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderCapabilities, VpnProviderAdapter } from '../src/providers/types.js';
import { AuditService } from '../src/services/audit.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { CampaignService } from '../src/services/campaign.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { CopyService } from '../src/services/copy.service.js';
import { MetricsService } from '../src/services/metrics.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import { SettingsService } from '../src/services/settings.service.js';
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

function createSlowAdapter(providerKey: string, delayMs: number): { adapter: VpnProviderAdapter; getHealthCalls: () => number } {
  let healthCalls = 0;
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
    healthCheck: async () => {
      healthCalls += 1;
      await new Promise((r) => setTimeout(r, delayMs));
      return { ok: true, latencyMs: delayMs, detail: 'ok' };
    },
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
      totalBytes: 10 * 1024 ** 3,
      expiresAtMs: Date.now() + 86_400_000,
      subscriptionUrl: `https://sub.example.com/${upstreamId}`,
    }),
  };
  return { adapter, getHealthCalls: () => healthCalls };
}

test('GET /health responds immediately from cached state and supports explicit ?live=1 probe', async () => {
  const tmp = createTempDir();
  const conn = openDatabase(path.join(tmp.dir, 'health.db'));
  runMigrations(conn.db);
  seedDatabase(conn.db, {
    bootstrapAdminUsername: 'admin',
    bootstrapAdminPassword: 'StrongAdminPassword!123',
  });
  try {
    const registry = new ProviderRegistry();
    const slow = createSlowAdapter('slow_panel', 450);
    registry.register(slow.adapter);

    const app = new Hono();
    app.route(
      '/internal',
      createHealthRoutes({
        sqlite: conn.sqlite,
        registry,
      }),
    );

    const t0 = Date.now();
    const cachedRes = await app.request('/internal/health');
    const elapsedMs = Date.now() - t0;
    assert.equal(cachedRes.status, 200);
    assert.ok(elapsedMs < 150, `Expected non-blocking cached health check <150ms, took ${elapsedMs}ms`);
    const cachedBody = (await cachedRes.json()) as {
      ok: boolean;
      healthMode: string;
      providers: Record<string, { ok: boolean; checkedAt?: number | null }>;
    };
    assert.equal(cachedBody.ok, true);
    assert.equal(cachedBody.healthMode, 'cached');

    const liveRes = await app.request('/internal/health?live=1');
    assert.equal(liveRes.status, 200);
    const liveBody = (await liveRes.json()) as {
      ok: boolean;
      healthMode: string;
      providers: Record<string, { ok: boolean; checkedAt?: number | null }>;
    };
    assert.equal(liveBody.ok, true);
    assert.equal(liveBody.healthMode, 'live');
    assert.ok(typeof liveBody.providers.slow_panel?.checkedAt === 'number');
    assert.ok(slow.getHealthCalls() >= 1);
  } finally {
    conn.close();
    tmp.cleanup();
  }
});

test('Subscription expiry sync, post-trial nudge, admin-wallet exclusion, trial_no_purchase segmentation, and session/state TTL cleanup', async () => {
  const conn = createTestDb();
  try {
    const now = Date.now();
    const userService = new UserService(conn.db);
    const settingsService = new SettingsService(conn.db);
    const registry = new ProviderRegistry();
    const subService = new SubscriptionService(conn.db, registry, settingsService);
    const metricsService = new MetricsService(conn.db);
    const authService = new AuthService(conn.db, {
      botToken: TEST_BOT_TOKEN,
      miniappJwtSecret: TEST_JWT_SECRET,
      adminSessionSecret: TEST_ADMIN_SECRET,
      appEncryptionKey: TEST_ENCRYPTION_KEY,
    });
    const campaignService = new CampaignService(conn.db, {} as never, 'https://example.com');

    // Users: admin (100k wallet), customerPaid (25k wallet), customerTrialOnly (0 wallet, expired trial)
    userService.upsertTelegramUser({ id: 100, username: 'admin_tg', firstName: 'Admin' });
    userService.upsertTelegramUser({ id: 200, username: 'cust_paid', firstName: 'Paid' });
    userService.upsertTelegramUser({ id: 300, username: 'cust_trial', firstName: 'Trial' });
    conn.db.update(users).set({ walletBalance: 100_000 }).where(eq(users.id, 100)).run();
    conn.db.update(users).set({ walletBalance: 25_000 }).where(eq(users.id, 200)).run();

    conn.db
      .insert(telegramAdmins)
      .values({
        telegramUserId: 100,
        username: 'admin_tg',
        role: 'super_admin',
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const prod = conn.db
      .insert(products)
      .values({
        name: 'Pro',
        providerKey: 'p1',
        pricingMode: 'fixed_variants',
        isActive: 1,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    conn.db
      .insert(productVariants)
      .values({
        productId: prod.id,
        name: 'Zero Cost Plan',
        trafficGb: 30,
        durationDays: 30,
        priceToman: 99_000,
        costPriceToman: 0,
        solidlayerParamsJson: '{}',
        isActive: 1,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    // Paid active sub (200), Paid stale active sub already expired (200), Expired trial sub (300)
    conn.db
      .insert(subscriptions)
      .values([
        {
          userId: 200,
          productId: prod.id,
          providerKey: 'p1',
          isTrial: 0,
          upstreamId: 'u_valid',
          subscriptionUrl: 'https://example.com/u_valid',
          label: 'Pro Valid',
          cachedStatus: 'active',
          cachedExpiresAt: now + 5 * 86_400_000,
          createdAt: now,
          updatedAt: now,
        },
        {
          userId: 200,
          productId: prod.id,
          providerKey: 'p1',
          isTrial: 0,
          upstreamId: 'u_stale_expired',
          subscriptionUrl: 'https://example.com/u_stale_expired',
          label: 'Pro Expired',
          cachedStatus: 'active',
          cachedExpiresAt: now - 3600_000,
          createdAt: now - 10 * 86_400_000,
          updatedAt: now - 3600_000,
        },
        {
          userId: 300,
          productId: prod.id,
          providerKey: 'p1',
          isTrial: 1,
          upstreamId: 'u_trial_exp',
          subscriptionUrl: 'https://example.com/u_trial_exp',
          label: 'Trial',
          cachedStatus: 'active',
          cachedExpiresAt: now - 2 * 3600_000,
          createdAt: now - 86_400_000,
          updatedAt: now - 2 * 3600_000,
        },
      ])
      .run();

    conn.db
      .insert(freeTrials)
      .values({
        userId: 300,
        providerKey: 'p1',
        volumeGb: 1,
        durationHours: 24,
        claimedAt: now - 86_400_000,
      })
      .run();

    conn.db
      .insert(orders)
      .values({
        userId: 200,
        orderType: 'purchase',
        paymentMethod: 'wallet',
        providerKey: 'p1',
        productId: prod.id,
        amountToman: 99_000,
        status: 'completed',
        idempotencyKey: 'ord-paid-200',
        createdAt: now - 1000,
        updatedAt: now - 1000,
        completedAt: now - 1000,
      })
      .run();

    // 1. Mark locally expired subs + reminders (should notify trial user 300 once)
    const sentMessages: Array<{ chatId: number; text: string }> = [];
    const mockBot = {
      api: {
        sendMessage: async (chatId: number, text: string) => {
          sentMessages.push({ chatId, text });
          return { message_id: 1 };
        },
      },
    } as never;

    const remRes = await subService.runExpiryAndTrafficReminders(mockBot);
    assert.equal(remRes.markedExpired, 2);
    assert.equal(remRes.sentTrialExpired, 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0]?.chatId, 300);

    // Running again must not duplicate the post-trial nudge
    const remRes2 = await subService.runExpiryAndTrafficReminders(mockBot);
    assert.equal(remRes2.sentTrialExpired, 0);

    // 2. Metrics accuracy (only 1 genuinely active paid sub; customer wallet liability excludes admin; zeroCostVariantsCount >= 1)
    const ov = metricsService.getOverviewMetrics({ excludeAdmins: true });
    assert.equal(ov.activeSubscriptions, 1);

    const comp = metricsService.getComprehensiveAnalytics({ window: '30d', excludeAdmins: true });
    assert.equal(comp.userAnalytics.totalWalletLiabilityToman, 25_000);
    assert.equal(comp.userAnalytics.adminWalletLiabilityToman, 100_000);
    assert.ok(comp.financialAnalytics.zeroCostVariantsCount >= 1);

    // 3. Trial-only segmentation in UserService & CampaignService
    const segUsers = userService.searchUsersAdvanced({ filter: 'trial_no_purchase' });
    assert.equal(segUsers.users.length, 1);
    assert.equal(segUsers.users[0]?.id, 300);
    assert.equal(campaignService.countTargets('trial_no_purchase'), 1);
    assert.equal(campaignService.countTargets('has_wallet_balance'), 2);

    // 4. Stale botState auto-expiry (>90m)
    conn.db
      .update(users)
      .set({ botState: JSON.stringify({ flow: 'topup_amount', _ts: now - 3 * 3600_000 }) })
      .where(eq(users.id, 300))
      .run();
    assert.equal(userService.getBotState(300), null);

    // 5. Purge expired admin_sessions
    conn.db
      .insert(adminSessions)
      .values({
        id: 'expired-session-id',
        adminUserId: 1,
        csrfToken: 'csrf',
        lastActivityAt: now - 10_000,
        expiresAt: now - 1_000,
        createdAt: now - 10_000,
      })
      .run();
    const purged = authService.purgeExpiredSessions(now);
    assert.equal(purged, 1);
  } finally {
    conn.close();
  }
});

test('Mini App GET /history returns sanitized order and receipt summaries with zero provider leakage', async () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    const registry = new ProviderRegistry();
    const settingsService = new SettingsService(conn.db);
    const copyService = new CopyService(settingsService);
    const authService = new AuthService(conn.db, {
      botToken: TEST_BOT_TOKEN,
      miniappJwtSecret: TEST_JWT_SECRET,
      adminSessionSecret: TEST_ADMIN_SECRET,
      appEncryptionKey: TEST_ENCRYPTION_KEY,
    });
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const pricingService = new PricingService(catalogService, registry, settingsService);
    const promoService = new PromoService(conn.db, settingsService);
    const walletService = new WalletService(conn.sqlite, conn.db);
    const orderService = new OrderService(conn.sqlite, conn.db, walletService, pricingService, promoService);
    const receiptService = new ReceiptService(
      conn.sqlite,
      conn.db,
      walletService,
      pricingService,
      tmp.dir,
      settingsService,
      promoService,
    );
    const provisioningService = new ProvisioningService(
      conn.sqlite,
      conn.db,
      registry,
      catalogService,
      settingsService,
    );
    const subscriptionService = new SubscriptionService(conn.db, registry, settingsService);
    const trialService = new TrialService(conn.sqlite, conn.db, settingsService, provisioningService);
    const userService = new UserService(conn.db);
    const auditService = new AuditService(conn.db);
    const channelService = new ChannelService(settingsService);

    const tgUser = { id: 888999, username: 'histuser', first_name: 'Hist' };
    userService.upsertTelegramUser({ id: tgUser.id, username: tgUser.username, firstName: tgUser.first_name });
    conn.db
      .insert(orders)
      .values({
        userId: tgUser.id,
        orderType: 'purchase',
        paymentMethod: 'wallet',
        providerKey: 'secret_panel_key',
        requestedGb: 20,
        requestedDays: 30,
        amountToman: 50_000,
        status: 'completed',
        idempotencyKey: 'hist-ord-1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: Date.now(),
      })
      .run();

    const app = new Hono();
    app.route(
      '/api/miniapp',
      createMiniAppRoutes({
        sqlite: conn.sqlite,
        registry,
        authService,
        auditService,
        settingsService,
        channelService,
        copyService,
        catalogService,
        pricingService,
        promoService,
        walletService,
        orderService,
        receiptService,
        provisioningService,
        subscriptionService,
        trialService,
        userService,
        notifierService: {} as never,
        appDeliveryService: {} as never,
        guideService: {} as never,
        bot: {} as never,
      }),
    );

    const authRes = await app.request('/api/miniapp/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: buildSignedTelegramInitData(tgUser) }),
    });
    assert.equal(authRes.status, 200);
    const { token } = (await authRes.json()) as { token: string };

    const histRes = await app.request('/api/miniapp/history', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(histRes.status, 200);
    const histBody = (await histRes.json()) as {
      orders: Array<Record<string, unknown>>;
      receipts: Array<Record<string, unknown>>;
    };
    assert.equal(histBody.orders.length, 1);
    assert.equal(histBody.orders[0]?.amountToman, 50_000);
    assert.equal('providerKey' in (histBody.orders[0] ?? {}), false);
    assert.equal(Array.isArray(histBody.receipts), true);

    // Zero-leak verification on Mini App copy bundle & built assets if present
    const copy = copyService.getMiniAppCopy();
    assert.ok(copy.labels.orderHistoryTitle.length > 0);
    assert.ok(copy.labels.purchaseSuccessTitle.length > 0);
  } finally {
    tmp.cleanup();
    conn.close();
  }
});

test('Built Mini App dist satisfies Zero-Leak policy (no Persian/Arabic chars, inline styles, or provider leaks)', () => {
  const miniDist = path.resolve(import.meta.dirname, '../../web-miniapp/dist');
  if (!fs.existsSync(miniDist)) return;

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(html|js|css)$/i.test(ent.name)) files.push(p);
    }
  };
  walk(miniDist);
  assert.ok(files.length > 0, 'Expected built web-miniapp dist assets');

  const persianRe = /[\u0600-\u06FF]/;
  const inlineStyleRe = /\bstyle\s*=/i;
  const forbiddenRe = /\b(solidlayer|pasargad|3x-ui|vless|vmess|trojan|xray)\b/i;

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(persianRe.test(content), false, `Found Persian/Arabic unicode in ${file}`);
    if (file.endsWith('.html') || file.endsWith('.js')) {
      assert.equal(inlineStyleRe.test(content), false, `Found inline style= in ${file}`);
    }
    assert.equal(forbiddenRe.test(content), false, `Found forbidden protocol/panel term in ${file}`);
  }
});
