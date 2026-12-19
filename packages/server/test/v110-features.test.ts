import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { Bot } from 'grammy';
import { openDatabase } from '../src/db/index.js';
import { auditLogs, freeTrials, users, walletTransactions } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderCapabilities, VpnProviderAdapter } from '../src/providers/types.js';
import {
  applyPendingRestoreIfPresent,
  BackupRestoreError,
  BackupRestoreService,
} from '../src/services/backup-restore.service.js';
import { CatalogService } from '../src/services/catalog.service.js';
import { ChannelService } from '../src/services/channel.service.js';
import { NotifierService } from '../src/services/notifier.service.js';
import { OrderService } from '../src/services/order.service.js';
import { ProvisioningService } from '../src/services/provisioning.service.js';
import { ReceiptService } from '../src/services/receipt.service.js';
import {
  buildWalletConfirmMessageText,
  getCurrencyLabel,
  resolvePrePurchaseNotice,
  SettingsService,
  shouldConfirmWalletCheckout,
} from '../src/services/settings.service.js';
import {
  extractTrafficMultiplier,
  parseSubscriptionPayload,
  summarizeParsedConfigs,
} from '../src/services/subscription-config-inspector.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { TrialService } from '../src/services/trial.service.js';
import {
  describeIncomingUpdate,
  installTelegramOutgoingLogger,
  runWithMessageKind,
  UserMessageService,
} from '../src/services/user-message.service.js';
import { UserService } from '../src/services/user.service.js';
import { WalletService } from '../src/services/wallet.service.js';
import { createTempDir, createTestDb, TEST_BOT_TOKEN } from './helpers/test-env.js';

function createStubAdapter(providerKey: string): VpnProviderAdapter {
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
  return {
    capabilities,
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    listOptions: async () => [],
    createSubscription: async (input) => ({
      upstreamId: input.externalRef,
      username: input.username,
      subscriptionUrl: `sub://${input.externalRef}`,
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
        subscriptionUrl: `sub://${input.upstreamId}`,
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
      totalBytes: 1024 ** 3,
      expiresAtMs: Date.now() + 86_400_000,
    }),
    enableSubscription: async () => undefined,
    disableSubscription: async () => undefined,
    resetUsage: async () => undefined,
    checkUsernameAvailable: async () => true,
  };
}

test('Subscription config inspector detects PasarGuard 1.7x tunnel multipliers and base 1x configs cleanly', () => {
  assert.equal(extractTrafficMultiplier('🇳🇱 | NL > 𝗧𝘂𝗻 [1](x1.7)'), 1.7);
  assert.equal(extractTrafficMultiplier('🇫🇮 | FI > 𝐅𝐚𝐬𝐭𝐥𝐲1 (x1)'), 1);
  assert.equal(extractTrafficMultiplier('🇩🇪 Frankfurt'), 1);

  // PasarGuard-style Happ JSON array payload (with loopback dummy info entries + base + 1.7x tunnels)
  const happJson = JSON.stringify([
    {
      remarks: '👤 user_1 ⚡️ 12.9.7',
      outbounds: [{ protocol: 'shadowsocks', settings: { servers: [{ address: '127.0.0.1', port: 1 }] } }],
    },
    {
      remarks: '⏳ 29d 🌐 19.9 GB ',
      outbounds: [{ protocol: 'shadowsocks', settings: { servers: [{ address: '127.0.0.1', port: 2 }] } }],
    },
    { remarks: '🇫🇮 | FI > 𝐅𝐚𝐬𝐭𝐥𝐲1 (x1)', outbounds: [{ protocol: 'vless' }] },
    { remarks: '🇩🇪 | DE >𝐅𝐚𝐬𝐭𝐥𝐲1 (x1)', outbounds: [{ protocol: 'vless' }] },
    { remarks: '🇪🇸 | ES > 𝐑𝐞𝐚 (x1)', outbounds: [{ protocol: 'vless' }] },
    { remarks: '🇳🇱 | NL > 𝗧𝘂𝗻 [1](x1.7)', outbounds: [{ protocol: 'vless' }] },
    { remarks: '🇳🇱 | NL > 𝗧𝘂𝗻 [2](x1.7)', outbounds: [{ protocol: 'vless' }] },
    { remarks: '🇳🇱 | NL > 𝗧𝘂𝗻 [3](x1.7)', outbounds: [{ protocol: 'vless' }] },
  ]);

  const parsedPg = parseSubscriptionPayload(happJson);
  assert.equal(parsedPg.length, 6);
  const summaryPg = summarizeParsedConfigs(parsedPg);
  assert.equal(summaryPg.baseCount, 3);
  assert.equal(summaryPg.multiplierGroups.length, 1);
  assert.equal(summaryPg.multiplierGroups[0]!.multiplier, 1.7);
  assert.equal(summaryPg.multiplierGroups[0]!.extraPercent, 70);
  assert.equal(summaryPg.multiplierGroups[0]!.count, 3);
  assert.ok(summaryPg.multiplierGroups[0]!.labels[0]!.includes('[1..3]'));
  assert.ok(summaryPg.noticeHtml?.includes('۷۰') || summaryPg.noticeHtml?.includes('70'));
  assert.equal(summaryPg.noticeHtml?.includes('Fastly1'), false);
  assert.equal(summaryPg.noticeHtml?.includes('NL > Tun'), false);

  // Custom concise multiplier template or disabling notice via empty string
  const customTplSummary = summarizeParsedConfigs(parsedPg, null, 'ضریب {multiplier}x (+{percent}%)');
  assert.equal(customTplSummary.noticeText, 'ضریب 1.7x (+70%)');
  const suppressedSummary = summarizeParsedConfigs(parsedPg, null, '');
  assert.equal(suppressedSummary.noticeText, null);

  // Base64-encoded plain URI subscription without multipliers (SolidLayer / standard)
  const plainUris = [
    'vless://uuid@h1:443#%F0%9F%91%A4%20nd_1',
    'vless://uuid@h1:443#%F0%9F%94%8B%2020%20GB',
    'vless://uuid@lu:443#%F0%9F%87%B1%F0%9F%87%BA%20Luxembourg',
    'vless://uuid@de:443#%F0%9F%87%A9%F0%9F%87%AA%20Frankfurt',
  ].join('\n');
  const b64 = Buffer.from(plainUris, 'utf8').toString('base64');
  const parsedSl = parseSubscriptionPayload(b64);
  assert.equal(parsedSl.length, 2);
  const summarySl = summarizeParsedConfigs(parsedSl);
  assert.equal(summarySl.baseCount, 2);
  assert.equal(summarySl.multiplierGroups.length, 0);
  assert.equal(summarySl.noticeText, null);

  const summarySlCustom = summarizeParsedConfigs(parsedSl, 'یادداشت سفارشی پنل');
  assert.equal(summarySlCustom.noticeText, 'ℹ️ یادداشت سفارشی پنل');
});

test('Pre-purchase notices, wallet confirmation modes, and customizable service-intro copy work across Catalog and Settings', () => {
  const conn = createTestDb();
  try {
    const registry = new ProviderRegistry();
    registry.register(createStubAdapter('pasargad'));
    registry.register(createStubAdapter('solidlayer'));
    const settingsService = new SettingsService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);

    const pPasar = catalogService.createProduct(
      {
        providerKey: 'pasargad',
        name: 'مستقیم',
        prePurchaseMessageFa: 'این سرویس ۱ کاربر هم‌زمان دارد.',
      },
      1,
    );
    const pSolid = catalogService.createProduct({ providerKey: 'solidlayer', name: 'فول‌تانل' }, 1);
    assert.equal(catalogService.listCatalog(true).find((p) => p.id === pPasar.id)?.prePurchaseMessageFa, 'این سرویس ۱ کاربر هم‌زمان دارد.');

    settingsService.updateMany(
      {
        wallet_confirm_mode: 'when_notice_present',
        provider_pre_purchase_notices: {
          pasargad: 'شامل سرورهای ۱× و تونل با ضریب بالاتر.',
        },
      },
      1,
    );

    const cfg = settingsService.getAll();
    const fullProdPasar = catalogService.listCatalog(true).find((p) => p.id === pPasar.id)!;
    const fullProdSolid = catalogService.listCatalog(true).find((p) => p.id === pSolid.id)!;

    const noticePasar = resolvePrePurchaseNotice(cfg, { product: fullProdPasar });
    const noticeSolid = resolvePrePurchaseNotice(cfg, { product: fullProdSolid });
    assert.ok(noticePasar?.includes('۱ کاربر هم‌زمان'));
    assert.ok(noticePasar?.includes('ضریب بالاتر'));
    assert.equal(noticeSolid, null);

    // when_notice_present triggers confirmation only when resolved notice is non-empty
    assert.equal(shouldConfirmWalletCheckout(cfg, noticePasar), true);
    assert.equal(shouldConfirmWalletCheckout(cfg, noticeSolid), false);

    const confirmMsg = buildWalletConfirmMessageText(
      cfg,
      {
        product: 'مستقیم',
        gb: 50,
        days: 30,
        amount: '150,000',
        balance: '300,000',
        username: 'ali_2026',
      },
      noticePasar,
    );
    assert.ok(confirmMsg.includes('150,000'));
    assert.ok(confirmMsg.includes('ali_2026'));
    assert.ok(confirmMsg.includes('۱ کاربر هم‌زمان'));
  } finally {
    conn.close();
  }
});

test('UserMessageService + NotifierService capture outgoing individual messages & deliver optional product message', async () => {
  const conn = createTestDb();
  const tmp = createTempDir();
  try {
    const registry = new ProviderRegistry();
    registry.register(createStubAdapter('solidlayer'));
    const settingsService = new SettingsService(conn.db);
    const userService = new UserService(conn.db);
    const catalogService = new CatalogService(conn.db, registry, settingsService);
    const receiptService = new ReceiptService(conn.sqlite, conn.db, tmp.dir);
    const subscriptionService = new SubscriptionService(conn.db, registry, settingsService);
    const msgService = new UserMessageService(conn.db);

    const bot = new Bot(TEST_BOT_TOKEN);
    const sentPayloads: Array<{ method: string; chatId: number; text: string }> = [];
    // Register inner mock transport first, then outer logger transformer (matches production order).
    bot.api.config.use(async (_prev, method, payload, _signal) => {
      const rec = payload as Record<string, unknown>;
      const chatId = Number(rec.chat_id);
      if (chatId === 999999) {
        return { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } as any;
      }
      sentPayloads.push({
        method,
        chatId,
        text: String(rec.text ?? rec.caption ?? ''),
      });
      return { ok: true, result: { message_id: sentPayloads.length, chat: { id: chatId }, date: 1 } } as any;
    });
    installTelegramOutgoingLogger(bot, msgService);

    const notifier = new NotifierService(
      bot,
      settingsService,
      userService,
      receiptService,
      subscriptionService,
    );
    notifier.attachDb(conn.db);

    userService.upsertTelegramUser({ id: 7001, username: 'alice' });
    const prodWithMsg = catalogService.createProduct(
      {
        name: 'پکیج ویژه',
        providerKey: 'solidlayer',
        pricingMode: 'fixed_variants',
        deliveryMessageFa: 'این پیام اختصاصی محصول بلافاصله بعد از خرید ارسال می‌شود.',
        providerConfig: { services: [] },
      },
      1,
    );
    const prodNoMsg = catalogService.createProduct(
      {
        name: 'پکیج ساده',
        providerKey: 'solidlayer',
        pricingMode: 'fixed_variants',
        providerConfig: { services: [] },
      },
      1,
    );

    await notifier.deliverSubscriptionToUser(7001, {
      productId: prodWithMsg.id,
      label: 'پکیج ویژه',
      subscriptionUrl: 'sub://vip-user-1',
      providerKey: 'solidlayer',
    });
    await notifier.deliverSubscriptionToUser(7001, {
      productId: prodNoMsg.id,
      label: 'پکیج ساده',
      subscriptionUrl: 'sub://basic-user-2',
      providerKey: 'solidlayer',
    });

    // Channel/group targets (< 0) must NOT be saved in per-user message history
    await bot.api.sendMessage(-1001234567890, 'Channel alert');

    // Direct admin DM + failed send tracking
    await runWithMessageKind('admin_dm', () => bot.api.sendMessage(7001, 'سلام! پیام مستقیم مدیر'));
    await assert.rejects(() => bot.api.sendMessage(999999, 'Blocked check'));

    const aliceHistory = msgService.listByUser(7001, 20, 0);
    assert.equal(aliceHistory.total, 4); // 2 deliveries + 1 product_delivery + 1 admin_dm
    const kinds = aliceHistory.messages.map((m) => m.kind);
    assert.ok(kinds.includes('delivery'));
    assert.ok(kinds.includes('product_delivery'));
    assert.ok(kinds.includes('admin_dm'));
    const prodMsgRow = aliceHistory.messages.find((m) => m.kind === 'product_delivery');
    assert.match(prodMsgRow?.text ?? '', /این پیام اختصاصی محصول/);

    const blockedHistory = msgService.listByUser(999999, 20, 0);
    assert.equal(blockedHistory.total, 1);
    assert.equal(blockedHistory.messages[0]!.deliveryStatus, 'failed');
    assert.match(blockedHistory.messages[0]!.errorMessage ?? '', /403|blocked/i);

    // Inbound logging: /start, receipt photo, callback click, and group-chat ignore
    const startIn = describeIncomingUpdate({
      from: { id: 7001 },
      chat: { type: 'private' },
      message: { message_id: 101, text: '/start ref_42' },
    });
    assert.ok(startIn);
    msgService.recordIncoming(startIn);

    const photoIn = describeIncomingUpdate({
      from: { id: 7001 },
      chat: { type: 'private' },
      message: { message_id: 102, photo: [{}], caption: 'رسید پرداخت' },
    });
    assert.ok(photoIn);
    msgService.recordIncoming(photoIn);

    const cbIn = describeIncomingUpdate({
      from: { id: 7001 },
      callbackQuery: {
        data: 'nav:referral',
        message: { message_id: 103, chat: { type: 'private' } },
      },
    });
    assert.ok(cbIn);
    msgService.recordIncoming(cbIn);

    const groupIgnored = describeIncomingUpdate({
      from: { id: 7001 },
      chat: { type: 'supergroup' },
      message: { message_id: 104, text: 'hello group' },
    });
    assert.equal(groupIgnored, null);

    const aliceAfterInbound = msgService.listByUser(7001, 20, 0);
    assert.equal(aliceAfterInbound.total, 7); // 4 outgoing + 3 incoming
    assert.ok(aliceAfterInbound.messages.some((m) => m.kind === 'user_inbound' && m.text === '/start ref_42'));
    assert.ok(aliceAfterInbound.messages.some((m) => m.kind === 'user_inbound' && m.method === 'photo' && m.text.includes('رسید پرداخت')));
    assert.ok(aliceAfterInbound.messages.some((m) => m.kind === 'user_callback' && m.text.includes('nav:referral')));
  } finally {
    tmp.cleanup();
    conn.close();
  }
});

test('TrialService supports configurable per-provider quotas, disable toggles, total caps, and custom specs', async () => {
  const conn = createTestDb();
  try {
    const registry = new ProviderRegistry();
    registry.register(createStubAdapter('solidlayer'));
    registry.register(createStubAdapter('pasargad'));
    const settingsService = new SettingsService(conn.db);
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

    const pSolid = catalogService.createProduct(
      { name: 'فول‌تانل', providerKey: 'solidlayer', pricingMode: 'fixed_variants', providerConfig: { services: [] } },
      1,
    );
    const pPasar = catalogService.createProduct(
      { name: 'مستقیم', providerKey: 'pasargad', pricingMode: 'fixed_variants', providerConfig: { group_ids: [1] } },
      1,
    );

    settingsService.updateMany(
      {
        trial_enabled: true,
        trial_policy_mode: 'choose_product',
        trial_volume_gb: 1,
        trial_duration_hours: 24,
        trial_max_total_per_user: 3,
        trial_provider_rules: {
          pasargad: { enabled: true, maxClaimsPerUser: 2, volumeGb: 2, durationHours: 12, displayLabel: 'تست مستقیم' },
          solidlayer: { enabled: true, maxClaimsPerUser: 1, volumeGb: 1, durationHours: 24, displayLabel: 'تست فول‌تانل' },
        },
      },
      1,
    );

    userService.upsertTelegramUser({ id: 8001, username: 'bob' });

    // Claim 1 & 2 on pasargad (allowed up to 2, 2GB / 12h)
    const r1 = await trialService.claimFreeTrial(8001, 'pasargad');
    const r2 = await trialService.claimFreeTrial(8001, 'pasargad');
    assert.equal(r1.outcome, 'completed');
    assert.equal(r2.outcome, 'completed');
    if (r1.outcome === 'completed') {
      assert.equal(r1.subscription.cachedTotalBytes, 2 * 1024 ** 3);
    }

    // 3rd claim on pasargad exceeds maxClaimsPerUser = 2
    const r3 = await trialService.claimFreeTrial(8001, 'pasargad');
    assert.equal(r3.outcome, 'already_claimed');

    // Can still claim 1 on solidlayer (total becomes 3 = trial_max_total_per_user)
    const r4 = await trialService.claimFreeTrial(8001, 'solidlayer');
    assert.equal(r4.outcome, 'completed');

    const opts = trialService.buildTrialOptionsForUser({
      userId: 8001,
      catalog: [pSolid, pPasar],
      registeredProviderKeys: ['solidlayer', 'pasargad'],
      isKillSwitched: () => false,
    });
    assert.equal(opts.length, 2);
    assert.equal(opts.every((o) => o.claimed && o.remainingClaims === 0), true);

    // Total active trial rows in DB = 3 across both providers
    const activeRows = conn.db
      .select()
      .from(freeTrials)
      .where(eq(freeTrials.userId, 8001))
      .all();
    assert.equal(activeRows.length, 3);

    // Disable pasargad via rule -> omitted from options and claim returns disabled
    settingsService.updateMany(
      {
        trial_max_total_per_user: 5,
        trial_provider_rules: {
          pasargad: { enabled: false, maxClaimsPerUser: 2, displayLabel: 'تست مستقیم' },
          solidlayer: { enabled: true, maxClaimsPerUser: 2, displayLabel: 'تست فول‌تانل' },
        },
      },
      1,
    );
    const disRes = await trialService.claimFreeTrial(8001, 'pasargad');
    assert.equal(disRes.outcome, 'disabled');
    const optsAfterDisable = trialService.buildTrialOptionsForUser({
      userId: 8001,
      catalog: [pSolid, pPasar],
      registeredProviderKeys: ['solidlayer', 'pasargad'],
      isKillSwitched: () => false,
    });
    assert.equal(optsAfterDisable.length, 1);
    assert.equal(optsAfterDisable[0]!.providerKey, 'solidlayer');
    assert.equal(optsAfterDisable[0]!.remainingClaims, 1);
  } finally {
    conn.close();
  }
});

test('WalletService splits deposits vs in_app categories and safely deletes transactions with audit trail', () => {
  const conn = createTestDb();
  try {
    const userService = new UserService(conn.db);
    const walletService = new WalletService(conn.sqlite, conn.db);
    userService.upsertTelegramUser({ id: 9001, username: 'carol' });

    const topup = walletService.applyTxMutation(conn.db, {
      userId: 9001,
      type: 'receipt_topup',
      referenceType: 'receipt',
      referenceId: 10,
      amountToman: 200_000,
      idempotencyKey: 'tx-topup-1',
    });
    assert.equal(topup.balanceAfter, 200_000);

    const debit = walletService.applyTxMutation(conn.db, {
      userId: 9001,
      type: 'order_debit',
      referenceType: 'order',
      referenceId: 50,
      amountToman: -75_000,
      idempotencyKey: 'tx-debit-1',
    });
    assert.equal(debit.balanceAfter, 125_000);

    const depositsOnly = walletService.listAdminTransactions({ category: 'deposits' });
    assert.equal(depositsOnly.transactions.length, 1);
    assert.equal(depositsOnly.transactions[0]!.type, 'receipt_topup');

    const inAppOnly = walletService.listAdminTransactions({ category: 'in_app' });
    assert.equal(inAppOnly.transactions.length, 1);
    assert.equal(inAppOnly.transactions[0]!.type, 'order_debit');

    // Deleting topup with adjustBalance=true when balance (125k) < 200k fails cleanly instead of negative balance
    assert.throws(() =>
      walletService.deleteTransaction(depositsOnly.transactions[0]!.id, 1, { adjustBalance: true }),
    );

    // Deleting in-app debit with adjustBalance=true restores +75,000 cleanly to 200,000
    const delDebit = walletService.deleteTransaction(inAppOnly.transactions[0]!.id, 1, {
      adjustBalance: true,
    });
    assert.equal(delDebit.outcome, 'deleted');
    assert.equal(walletService.getBalance(9001), 200_000);

    // Deleting topup without balance adjustment leaves balance intact and removes row cleanly
    const delTopup = walletService.deleteTransaction(depositsOnly.transactions[0]!.id, 1, {
      adjustBalance: false,
    });
    assert.equal(delTopup.outcome, 'deleted');
    assert.equal(walletService.getBalance(9001), 200_000);

    const remaining = conn.db
      .select()
      .from(walletTransactions)
      .where(eq(walletTransactions.userId, 9001))
      .all();
    assert.equal(remaining.length, 0);

    const auditRows = conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'wallet.tx_delete'))
      .all();
    assert.equal(auditRows.length, 2);
  } finally {
    conn.close();
  }
});

test('BackupRestoreService validates backups, restores latest or manual .db.gz, and upgrades older schemas to latest build', async () => {
  const { dir, cleanup } = createTempDir('subflow-restore-');
  const liveDbPath = path.join(dir, 'app.db');
  const backupDir = path.join(dir, 'backups');
  const legacyDbPath = path.join(dir, 'legacy-src.db');
  fs.mkdirSync(backupDir, { recursive: true });

  // Build an older-schema SQLite backup simulating pre-0012 DB (with user + product + custom brand)
  const legacyConn = openDatabase(legacyDbPath);
  const { runMigrations } = await import('../src/db/migrate.js');
  runMigrations(legacyConn.db);
  const legacyUsers = new UserService(legacyConn.db);
  legacyUsers.upsertTelegramUser({ id: 777, username: 'restored_user', firstName: 'Restored' });
  legacyConn.sqlite.prepare('UPDATE users SET wallet_balance = 55000 WHERE id = 777').run();
  const legacyCatalog = new CatalogService(legacyConn.db);
  legacyCatalog.createProduct({ providerKey: 'solidlayer', name: 'Legacy Plan', pricingMode: 'fixed_variants' }, 1);
  legacyConn.sqlite.exec(`
    INSERT INTO settings (key, value_json, updated_at)
    VALUES ('brand_name', '"LegacyShop"', 1700000000000);
    INSERT INTO provider_instances (instance_key, adapter_type, display_name, base_url, credentials_enc, config_json, is_enabled, sort_order, created_at, updated_at)
    VALUES ('solidlayer', 'solidlayer', 'Solid', 'https://example.com', 'enc', '{}', 1, 0, 1700000000000, 1700000000000);
  `);
  // Revert 0012..0015 state inside legacy backup to verify auto-upgrade rebuilds missing schema + settings!
  legacyConn.sqlite.exec(`
    DROP TABLE IF EXISTS user_messages;
    DROP INDEX IF EXISTS idx_receipts_image_sha256;
    ALTER TABLE products DROP COLUMN delivery_message_fa;
    ALTER TABLE products DROP COLUMN pre_purchase_message_fa;
    ALTER TABLE products DROP COLUMN allow_instant_delivery;
    ALTER TABLE products DROP COLUMN use_panel_pricing;
    ALTER TABLE products DROP COLUMN cost_mode;
    ALTER TABLE products DROP COLUMN cost_price_per_gb_toman;
    ALTER TABLE products DROP COLUMN cost_price_toman;
    ALTER TABLE product_variants DROP COLUMN inherit_price;
    ALTER TABLE product_variants DROP COLUMN inherit_cost;
    ALTER TABLE users DROP COLUMN instant_delivery_blocked;
    ALTER TABLE users DROP COLUMN instant_trust_note;
    ALTER TABLE orders DROP COLUMN is_provisional;
    ALTER TABLE orders DROP COLUMN cost_toman_snapshot;
    ALTER TABLE receipts DROP COLUMN image_sha256;
    ALTER TABLE receipts DROP COLUMN instant_provisioned;
    ALTER TABLE receipts DROP COLUMN provisional_wallet_credit_toman;
    ALTER TABLE receipts DROP COLUMN enforcement_status;
    ALTER TABLE receipts DROP COLUMN enforcement_summary_json;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1796600000000;
  `);
  legacyConn.sqlite.pragma('wal_checkpoint(TRUNCATE)');
  legacyConn.sqlite.pragma('journal_mode = DELETE');
  legacyConn.close();

  const legacyBytes = fs.readFileSync(legacyDbPath);
  const legacyGz = zlib.gzipSync(legacyBytes);
  const scheduledBackupPath = path.join(backupDir, 'app-20261206-020000.db.gz');
  fs.writeFileSync(scheduledBackupPath, legacyGz);

  // Create real file-backed live DB for online backup snapshot + swap test
  const fileLiveConn = openDatabase(liveDbPath);
  runMigrations(fileLiveConn.db);
  const { seedDatabase } = await import('../src/db/seed.js');
  seedDatabase(fileLiveConn.db, { appName: 'LiveShop', usernamePrefix: 'live_' });
  const liveUsers = new UserService(fileLiveConn.db);
  liveUsers.upsertTelegramUser({ id: 999, username: 'live_only' });

  let swappedStagePath: string | null = null;
  const restoreService = new BackupRestoreService(fileLiveConn.sqlite, liveDbPath, {
    backupDir,
    seedOptions: { appName: 'LiveShop', usernamePrefix: 'live_' },
    scheduleDatabaseSwap: (stagePath) => {
      swappedStagePath = stagePath;
    },
  });

  try {
    // Reject non-SQLite uploads cleanly
    await assert.rejects(
      () =>
        restoreService.restoreFromUploadedBuffer({
          bytes: Buffer.from('not a sqlite file at all ' .repeat(10)),
          fileName: 'bad.db',
          adminUserId: null,
          meta: {},
        }),
      (err: unknown) => err instanceof BackupRestoreError && err.code === 'INVALID_SQLITE',
    );

    // Reject path traversal
    await assert.rejects(
      () =>
        restoreService.restoreFromNamedFile({
          fileName: '../secrets.db',
          adminUserId: null,
          meta: {},
        }),
      (err: unknown) => err instanceof BackupRestoreError && err.code === 'INVALID_BACKUP_NAME',
    );

    // Restore manual uploaded .db.gz from older schema -> auto-migrates to latest build!
    const uploadRes = await restoreService.restoreFromUploadedBuffer({
      bytes: legacyGz,
      fileName: 'manual-old-build.db.gz',
      adminUserId: null,
      meta: { ipAddress: '127.0.0.1' },
    });
    assert.equal(uploadRes.ok, true);
    assert.equal(uploadRes.sourceType, 'upload');
    assert.equal(uploadRes.rebuiltToLatestBuild, true);
    assert.equal(uploadRes.migrationsApplied >= 1, true);
    assert.equal(uploadRes.counts.users, 1);
    assert.ok(uploadRes.preRestoreBackupPath && fs.existsSync(uploadRes.preRestoreBackupPath));
    assert.ok(swappedStagePath && fs.existsSync(swappedStagePath));

    // Pre-restore file exists in pre-restore/, yet findLatestAutoBackup still selects scheduled app-*.db.gz
    const autoLatest = restoreService.findLatestAutoBackup();
    assert.equal(autoLatest?.name, 'app-20261206-020000.db.gz');

    // Simulate runtime atomic swap via .pending-restore + applyPendingRestoreIfPresent
    const pendingPath = `${liveDbPath}.pending-restore`;
    fs.renameSync(swappedStagePath, pendingPath);
    swappedStagePath = null;
    fileLiveConn.close();

    const applied = applyPendingRestoreIfPresent(liveDbPath);
    assert.equal(applied, true);

    const reopened = openDatabase(liveDbPath);
    try {
      const restoredUser = reopened.db.select().from(users).where(eq(users.id, 777)).get();
      assert.equal(restoredUser?.username, 'restored_user');
      assert.equal(restoredUser?.walletBalance, 55000);
      // Old live-only user is gone after restore
      assert.equal(reopened.db.select().from(users).where(eq(users.id, 999)).get(), undefined);
      // Schema rebuilt to latest build: user_messages table & delivery_message_fa column & new default settings exist
      const msgTable = reopened.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_messages'")
        .get() as { name: string } | undefined;
      assert.equal(msgTable?.name, 'user_messages');
      const rebuiltSettings = new SettingsService(reopened.db);
      assert.equal(rebuiltSettings.getAll().brand_name, 'LegacyShop');
      assert.equal(rebuiltSettings.getAll().trial_max_total_per_user, 0);

      // Test restoreFromLatest using latest server backup on disk
      const latestService = new BackupRestoreService(reopened.sqlite, liveDbPath, {
        backupDir,
        scheduleDatabaseSwap: (p) => {
          fs.unlinkSync(p);
        },
      });
      const latestRes = await latestService.restoreFromLatest({ adminUserId: null, meta: {} });
      assert.equal(latestRes.sourceType, 'latest');
      assert.equal(latestRes.sourceName, 'app-20261206-020000.db.gz');
      assert.equal(latestRes.rebuiltToLatestBuild, true);
    } finally {
      reopened.close();
    }
  } finally {
    try {
      fileLiveConn.close();
    } catch {
      // already closed after swap test
    }
    cleanup();
  }
});

test('ChannelService forced join membership check, cache invalidation, and extended bot_texts defaults', async () => {
  const conn = createTestDb();
  try {
    const settingsService = new SettingsService(conn.db);
    assert.equal(getCurrencyLabel(settingsService.getAll()), 'تومان');

    let mockStatus: 'left' | 'member' = 'left';
    let memberCalls = 0;
    const stubBot = {
      api: {
        getChatMember: async () => {
          memberCalls += 1;
          return { status: mockStatus };
        },
        getChat: async () => ({ id: -1001234, type: 'channel', title: 'News', username: 'subflow_ch' }),
      },
    } as unknown as Bot;

    const channelService = new ChannelService(stubBot, settingsService);
    const disabledCheck = await channelService.checkForcedJoinMembership(12345);
    assert.equal(disabledCheck.required, false);
    assert.equal(disabledCheck.isMember, true);

    settingsService.updateMany(
      {
        forced_join_enabled: true,
        forced_join_channel: {
          enabled: true,
          chatId: '@subflow_ch',
          verified: true,
          verifiedAt: Date.now(),
          chatTitle: 'SubFlow News',
          lastError: null,
        },
        currency_label: 'تومان ایران',
      },
      null as unknown as number,
    );

    const cfg = settingsService.getAll();
    assert.equal(getCurrencyLabel(cfg), 'تومان ایران');
    assert.ok(cfg.bot_texts.forced_join_prompt.length > 0);
    assert.ok(cfg.bot_texts.trial_intro.length > 0);
    assert.ok(cfg.bot_texts.reminder_expiry_24h.includes('{hours}'));

    const notJoined = await channelService.checkForcedJoinMembership(12345);
    assert.equal(notJoined.required, true);
    assert.equal(notJoined.isMember, false);
    assert.equal(notJoined.inviteUrl, 'https://t.me/subflow_ch');

    mockStatus = 'member';
    const joined = await channelService.checkForcedJoinMembership(12345);
    assert.equal(joined.isMember, true);
    const callsAfterJoin = memberCalls;
    await channelService.checkForcedJoinMembership(12345);
    assert.equal(memberCalls, callsAfterJoin);

    await channelService.checkForcedJoinMembership(12345, { forceRefresh: true });
    assert.equal(memberCalls, callsAfterJoin + 1);
  } finally {
    conn.close();
  }
});
