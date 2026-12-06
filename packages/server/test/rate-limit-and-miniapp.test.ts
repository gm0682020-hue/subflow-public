import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono, type Context } from 'hono';
import { createMiniAppRoutes } from '../src/api/routes/miniapp.routes.js';
import { extractClientIp, SlidingWindowCounter } from '../src/api/middleware/rate-limit.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { AuditService } from '../src/services/audit.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { CopyService } from '../src/services/copy.service.js';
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

function fakeContext(headers: Record<string, string>, socketIp?: string): Context {
  const h = new Headers(headers);
  return {
    req: {
      header: (name: string) => h.get(name) ?? undefined,
    },
    env: socketIp ? { incoming: { socket: { remoteAddress: socketIp } } } : {},
  } as unknown as Context;
}

test('extractClientIp prefers X-Real-IP when proxy-trusted, ignores spoofed CF-Connecting-IP, and reads socket IP directly', () => {
  assert.equal(
    extractClientIp(
      fakeContext(
        {
          'x-real-ip': '203.0.113.10',
          'cf-connecting-ip': '198.51.100.77',
          'x-forwarded-for': '192.0.2.5',
        },
        '127.0.0.1',
      ),
      true,
    ),
    '203.0.113.10',
  );

  // Even without X-Real-IP, spoofed CF-Connecting-IP must not be trusted
  assert.equal(
    extractClientIp(
      fakeContext({ 'cf-connecting-ip': '198.51.100.77' }, '203.0.113.25'),
      true,
    ),
    '203.0.113.25',
  );

  // When proxy headers are untrusted, socket IP wins cleanly over spoofed proxy headers
  assert.equal(
    extractClientIp(
      fakeContext(
        {
          'x-real-ip': '203.0.113.10',
          'cf-connecting-ip': '198.51.100.77',
          'x-forwarded-for': '192.0.2.5',
        },
        '::ffff:192.0.2.88',
      ),
      false,
    ),
    '192.0.2.88',
  );
});

test('SlidingWindowCounter caps stored keys to bound memory without unbounded growth', () => {
  const counter = new SlidingWindowCounter(60_000, 5, 50);
  const now = 1_700_000_000_000;
  for (let i = 0; i < 200; i++) {
    assert.equal(counter.hit(`ip:${i}`, now), true);
  }
  const mapSize = (counter as unknown as { buckets: Map<string, unknown> }).buckets.size;
  assert.ok(mapSize <= 50, `Expected bounded key count <= 50, got ${mapSize}`);
});

test('Mini App /auth applies tg:<id> rate limit only AFTER verifying Telegram HMAC signature (prevents pre-auth DoS)', async () => {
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
        trustProxyHeaders: true,
      }),
    );

    const victimUser = { id: 555666777, username: 'victim', first_name: 'Victim' };
    const forgedInitData = buildSignedTelegramInitData(victimUser, { tamperHash: true });

    // Attacker spams 25 forged initData payloads naming victim user ID across different attacker IPs.
    for (let i = 0; i < 25; i++) {
      const res = await app.request('/api/miniapp/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': `198.51.100.${i + 10}`,
        },
        body: JSON.stringify({ initData: forgedInitData }),
      });
      assert.equal(res.status, 401);
    }

    // Victim's genuine HMAC-signed request must NOT be blocked by authUserCounter!
    const validInitData = buildSignedTelegramInitData(victimUser);
    const victimRes = await app.request('/api/miniapp/auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Real-IP': '203.0.113.200',
      },
      body: JSON.stringify({ initData: validInitData }),
    });
    assert.equal(victimRes.status, 200);
    const body = (await victimRes.json()) as { token?: string };
    assert.ok(body.token);
  } finally {
    tmp.cleanup();
    conn.close();
  }
});
