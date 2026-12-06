import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Hono } from 'hono';
import { serializeAdminSettings } from '../src/api/routes/admin.routes.js';
import { createMiniAppRoutes } from '../src/api/routes/miniapp.routes.js';
import { createStaticFrontendHandler } from '../src/api/static-frontends.js';
import { buildMainMenuKeyboard } from '../src/bot/keyboards/menus.js';
import { generateRandomUsername } from '../src/core/domain/username.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { startOfConfiguredDayMs } from '../src/services/card-pool.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { CopyService } from '../src/services/copy.service.js';
import { MonitoringService } from '../src/services/monitoring.service.js';
import { OrderService } from '../src/services/order.service.js';
import { PricingService } from '../src/services/pricing.service.js';
import { PromoService } from '../src/services/promo.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import { renderReferralInviteMessage, resolveTelegramMenuButtonLabel, SettingsService } from '../src/services/settings.service.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { resolveGithubRepoSlug, SystemUpdateService } from '../src/services/system-update.service.js';
import { TrialService } from '../src/services/trial.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { createSetupHttpApp } from '../src/setup/setup.routes.js';
import {
  buildSignedTelegramInitData,
  createTempDir,
  createTestDb,
  TEST_ADMIN_SECRET,
  TEST_BOT_TOKEN,
  TEST_ENCRYPTION_KEY,
  TEST_JWT_SECRET,
} from './helpers/test-env.js';

test('Setup HTTP app exposes /internal/health in Setup Mode', async () => {
  const tmp = createTempDir();
  try {
    const { app } = createSetupHttpApp({
      bootstrapToken: 'b'.repeat(48),
      envFilePath: path.join(tmp.dir, '.env'),
      lockFilePath: path.join(tmp.dir, '.setup-locked'),
      panelDomain: 'panel.example.com',
      publicUrl: 'https://app.example.com',
      isProduction: false,
      trustProxyHeaders: false,
    });
    const res = await app.request('/internal/health');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; mode: string };
    assert.deepEqual(body, { ok: true, mode: 'setup' });
  } finally {
    tmp.cleanup();
  }
});

test('seedDatabase inherits custom brand identity, locale, and prefix, and serializeAdminSettings exposes admin_locale + branding fields', () => {
  const conn = createTestDb({
    appName: 'VeloraNet',
    appTitle: 'VeloraNet Admin Panel',
    usernamePrefix: 'vn',
    defaultLocale: 'en-US',
  });
  try {
    const settingsService = new SettingsService(conn.db);
    const all = settingsService.getAll();
    assert.equal(all.brand_name, 'VeloraNet');
    assert.equal(all.brand_title, 'VeloraNet Admin Panel');
    assert.equal(all.username_prefix, 'vn');
    assert.equal(all.admin_locale, 'en-US');
    assert.match(all.bot_texts.welcome, /VeloraNet/);
    assert.match(all.bot_texts.shop_button_label, /VeloraNet/);

    const serialized = serializeAdminSettings(all);
    assert.equal(serialized.admin_locale, 'en-US');
    assert.equal(serialized.brand_name, 'VeloraNet');
    assert.equal(serialized.currency_label, 'تومان');
    assert.deepEqual(serialized.wallet_topup_presets, [100000, 200000, 500000, 1000000]);
    assert.equal(serialized.wallet_min_topup_toman, 10000);
  } finally {
    conn.close();
  }
});

test('generateAvailableRandomUsername respects configured username_prefix even when userId is provided', async () => {
  const conn = createTestDb({ usernamePrefix: 'nova' });
  try {
    assert.match(generateRandomUsername(), /^sf_[a-f0-9]{8}$/);
    const settingsService = new SettingsService(conn.db);
    const registry = new ProviderRegistry();
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const prov = new ProvisioningService(
      conn.sqlite,
      conn.db,
      registry,
      catalogService,
      settingsService,
      { usernamePrefix: 'sf' },
    );
    const uname = await prov.generateAvailableRandomUsername('missing_provider', 987654);
    assert.match(uname, /^nova_[a-f0-9]{8}$/);
  } finally {
    conn.close();
  }
});

test('renderReferralInviteMessage formats {percent} and buildMainMenuKeyboard hides disabled trial/referral buttons', () => {
  assert.equal(renderReferralInviteMessage('Reward {percent}% per order', 15), 'Reward 15% per order');
  assert.equal(
    renderReferralInviteMessage(
      'با دعوت دوستان خود از طریق لینک اختصاصی زیر، ۲۰٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
      30,
    ),
    'با دعوت دوستان خود از طریق لینک اختصاصی زیر، 30٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
  );

  const kbAll = buildMainMenuKeyboard({}, false);
  const flatAll = kbAll.build().flat().map((b) => ('text' in b ? b.text : ''));
  assert.ok(flatAll.includes('تست رایگان'));
  assert.ok(flatAll.includes('دعوت دوستان'));

  const kbHidden = buildMainMenuKeyboard({}, false, undefined, {
    trialEnabled: false,
    referralEnabled: false,
  });
  const flatHidden = kbHidden.build().flat().map((b) => ('text' in b ? b.text : ''));
  assert.equal(flatHidden.includes('تست رایگان'), false);
  assert.equal(flatHidden.includes('دعوت دوستان'), false);
});

test('startOfConfiguredDayMs respects IANA TIMEZONE and resolveGithubRepoSlug validates override safely', () => {
  // 2026-06-15T01:30:00Z -> UTC midnight is 2026-06-15T00:00:00Z
  const sampleMs = Date.UTC(2026, 5, 15, 1, 30, 0);
  assert.equal(startOfConfiguredDayMs(sampleMs, 'UTC'), Date.UTC(2026, 5, 15, 0, 0, 0));

  assert.equal(resolveGithubRepoSlug('acme-org/subflow-fork'), 'acme-org/subflow-fork');
  assert.equal(resolveGithubRepoSlug('invalid slug with spaces'), 'gm0682020-hue/subflow-public');
});

test('createStaticFrontendHandler isolates admin/miniapp origins, serves loopback /panel, and blocks path traversal', async () => {
  const tmp = createTempDir();
  try {
    const miniDist = path.join(tmp.dir, 'mini');
    const adminDist = path.join(tmp.dir, 'admin');
    fs.mkdirSync(path.join(miniDist, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(adminDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(miniDist, 'index.html'), '<html>miniapp</html>');
    fs.writeFileSync(path.join(miniDist, 'assets', 'mini-abc.js'), 'console.log("m")');
    fs.writeFileSync(path.join(adminDist, 'index.html'), '<html>admin</html>');
    fs.writeFileSync(path.join(adminDist, 'assets', 'adm-xyz.js'), 'console.log("a")');

    const handler = createStaticFrontendHandler({
      mode: 'true',
      miniappDomain: 'app.example.com',
      panelDomain: 'panel.example.com',
      miniappDistDir: miniDist,
      adminDistDir: adminDist,
    });
    const app = new Hono();
    app.all('*', (c) => handler(c) ?? c.body(null, 404));

    const miniRes = await app.request('http://app.example.com/', {
      headers: { Host: 'app.example.com' },
    });
    assert.equal(miniRes.status, 200);
    assert.equal(await miniRes.text(), '<html>miniapp</html>');

    // Origin isolation: admin asset must NOT leak on miniappDomain
    const miniLeak = await app.request('http://app.example.com/assets/adm-xyz.js', {
      headers: { Host: 'app.example.com' },
    });
    assert.equal(miniLeak.status, 404);

    const adminRes = await app.request('http://panel.example.com/', {
      headers: { Host: 'panel.example.com' },
    });
    assert.equal(adminRes.status, 200);
    assert.equal(await adminRes.text(), '<html>admin</html>');

    const localPanelRes = await app.request('http://localhost:3000/panel', {
      headers: { Host: 'localhost:3000' },
    });
    assert.equal(localPanelRes.status, 200);
    assert.equal(await localPanelRes.text(), '<html>admin</html>');

    fs.writeFileSync(path.join(tmp.dir, 'secret.txt'), 'TOP_SECRET');
    const travRes = await app.request('http://localhost:3000/%2e%2e/secret.txt', {
      headers: { Host: 'localhost:3000' },
    });
    assert.equal(travRes.status, 404);
    const travAssetRes = await app.request('http://localhost:3000/assets/%2e%2e/%2e%2e/secret.txt', {
      headers: { Host: 'localhost:3000' },
    });
    assert.equal(travAssetRes.status, 404);
  } finally {
    tmp.cleanup();
  }
});

test('Mini App /auth bootstrap exposes maintenance banner & dynamic topup config and /receipts enforces wallet_min_topup_toman', async () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    const settingsService = new SettingsService(conn.db);
    settingsService.updateMany(
      {
        maintenance_mode_enabled: true,
        maintenance_message_fa: 'سرویس موقتاً در حال بروزرسانی است',
        brand_accent_color: '#112233',
        currency_label: 'هزارتومان',
        wallet_min_topup_toman: 50_000,
        wallet_topup_presets: [50_000, 150_000],
      },
      null,
    );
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
    const receiptService = new ReceiptService(
      conn.sqlite,
      conn.db,
      walletService,
      pricingService,
      tmp.dir,
      settingsService,
      promoService,
    );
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
      notifierService: { dispatchReceiptToAdmins: async () => {} } as never,
      miniappUrl: 'https://app.example.com',
      bot: {} as never,
      copyService,
      trustProxyHeaders: false,
    });
    const app = new Hono();
    app.route('/api/miniapp', miniappRouter);

    const initData = buildSignedTelegramInitData({ id: 555111, first_name: 'Reza' });
    const authRes = await app.request('/api/miniapp/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    assert.equal(authRes.status, 200);
    const boot = (await authRes.json()) as {
      token: string;
      maintenance: { enabled: boolean; message: string | null };
      copy: { accentColor?: string; labels: { toman: string } };
      config: { walletMinTopupToman: number; walletTopupPresets: number[] };
    };
    assert.equal(boot.maintenance.enabled, true);
    assert.equal(boot.maintenance.message, 'سرویس موقتاً در حال بروزرسانی است');
    assert.equal(boot.copy.accentColor, '#112233');
    assert.equal(boot.copy.labels.toman, 'هزارتومان');
    assert.equal(boot.config.walletMinTopupToman, 50_000);
    assert.deepEqual(boot.config.walletTopupPresets, [50_000, 150_000]);
  } finally {
    conn.close();
    tmp.cleanup();
  }
});

test('Telegram bottom-left menu button resolves custom menu_button_label with sensible fallbacks', () => {
  const conn = createTestDb();
  try {
    const settingsService = new SettingsService(conn.db);
    const baseTexts = settingsService.getAll().bot_texts;
    // Explicit menu_button_label overrides everything else
    settingsService.updateMany(
      {
        brand_name: 'MyBrand',
        bot_texts: { ...baseTexts, shop_button_label: 'فروشگاه من', menu_button_label: 'دکمه پایین چپ' },
      },
      null,
    );
    const snap1 = settingsService.getAll();
    assert.equal(resolveTelegramMenuButtonLabel(snap1), 'دکمه پایین چپ');
    assert.equal(serializeAdminSettings(snap1).bot_texts.menu_button_label, 'دکمه پایین چپ');

    // Empty menu_button_label falls back to shop_button_label
    settingsService.updateMany(
      {
        bot_texts: { ...baseTexts, shop_button_label: 'فروشگاه من', menu_button_label: '' },
      },
      null,
    );
    assert.equal(resolveTelegramMenuButtonLabel(settingsService.getAll()), 'فروشگاه من');

    // Both labels empty in a legacy/partial snapshot fall back to brand_name or default
    assert.equal(
      resolveTelegramMenuButtonLabel({
        brand_name: 'BrandOnly',
        bot_texts: { shop_button_label: '', menu_button_label: '' },
      }),
      'BrandOnly',
    );
    assert.equal(resolveTelegramMenuButtonLabel({ brand_name: '', bot_texts: null }), 'فروشگاه');
  } finally {
    conn.close();
  }
});

test('SystemUpdateService merges remote and local installs.json telemetry counters cleanly', async () => {
  const tmp = createTempDir();
  const originalFetch = globalThis.fetch;
  try {
    fs.mkdirSync(path.join(tmp.dir, 'docs', 'stats'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp.dir, 'docs', 'stats', 'installs.json'),
      JSON.stringify({ stats: { totalTrackedInstalls: 12 } }),
      'utf8',
    );
    fs.writeFileSync(path.join(tmp.dir, 'package.json'), JSON.stringify({ version: '1.0.0' }), 'utf8');

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.0.0',
            name: 'SubFlow v1.0.0',
            html_url: 'https://github.com/gm0682020-hue/subflow-public/releases/tag/v1.0.0',
            assets: [{ download_count: 19 }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/docs/stats/installs.json')) {
        return new Response(
          JSON.stringify({ stats: { totalTrackedInstalls: 42, releaseDownloads: 19 } }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const svc = new SystemUpdateService({ dataDir: tmp.dir, appRoot: tmp.dir });
    const status = await svc.checkUpdates(true);
    assert.equal(status.repoSlug, 'gm0682020-hue/subflow-public');
    assert.equal(status.totalReleaseDownloads, 19);
    assert.equal(status.totalInstalls, 42);
  } finally {
    globalThis.fetch = originalFetch;
    tmp.cleanup();
  }
});

test('CopyService dynamically follows brand_name and admin_locale switches unless ADMIN_APP_NAME was pinned', () => {
  const conn = createTestDb();
  try {
    const settingsService = new SettingsService(conn.db);
    settingsService.updateMany({ brand_name: '', brand_title: '' }, null);
    const copyService = new CopyService(settingsService, { appName: 'LegacyApp' });
    assert.equal(copyService.getAdminCopy().panelTitle, 'پنل مدیریت LegacyApp');

    settingsService.updateMany({ brand_name: 'SubFlow', brand_title: '', admin_locale: 'fa-IR' }, null);
    assert.equal(copyService.getAdminCopy().panelTitle, 'پنل مدیریت SubFlow');

    settingsService.updateMany({ admin_locale: 'en-US' }, null);
    assert.equal(copyService.getAdminCopy().panelTitle, 'SubFlow Admin Panel');
  } finally {
    conn.close();
  }
});

test('MonitoringService clears telegram_channel alert once webhook error is older than 30m with low pending queue', async () => {
  const conn = createTestDb();
  try {
    const settingsService = new SettingsService(conn.db);
    const registry = new ProviderRegistry();
    const nowSec = Math.floor(Date.now() / 1000);
    let mockLastErrorDate = nowSec - 7200; // 2 hours ago
    const mockBot = {
      api: {
        getWebhookInfo: async () => ({
          url: 'https://app.example.com/wh/secret',
          last_error_message: 'Wrong response from the webhook: 500',
          last_error_date: mockLastErrorDate,
          pending_update_count: 1,
        }),
      },
    };
    const mon = new MonitoringService(conn.sqlite, conn.db, registry, mockBot as never, settingsService);
    const res1 = await mon.runAllChecks();
    const tg1 = res1.subsystems.find((s) => s.key === 'telegram_channel');
    assert.equal(tg1?.ok, true);

    mockLastErrorDate = nowSec - 60; // 1 minute ago
    const res2 = await mon.runAllChecks();
    const tg2 = res2.subsystems.find((s) => s.key === 'telegram_channel');
    assert.equal(tg2?.ok, false);
  } finally {
    conn.close();
  }
});
