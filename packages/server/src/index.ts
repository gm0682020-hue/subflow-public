import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createHttpApp } from './api/app.js';
import { bindBotHandlers, createTelegramBot, createTelegramDispatcher } from './bot/bot.js';
import type { AppServices } from './bot/types.js';
import {
  isAppConfigured,
  loadDotEnvIfPresent,
  loadEnv,
  loadSetupEnv,
  parseAdminIdsList,
  resolveBackupPaths,
  type AppEnv,
} from './config/env.js';
import { logger, setSystemLogSink } from './core/logging/logger.js';
import { randomHexToken } from './core/security/crypto.js';
import { openDatabase } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { hasAnyAdminUser, scrubEnvKeysIfWritable, seedDatabase } from './db/seed.js';
import { ProviderRegistry } from './providers/registry.js';
import { AppDeliveryService } from './services/app-delivery.service.js';
import { AssuranceService } from './services/assurance.service.js';
import { AuditService } from './services/audit.service.js';
import { AuthService } from './services/auth.service.js';
import {
  applyPendingRestoreIfPresent,
  BackupRestoreService,
} from './services/backup-restore.service.js';
import { CampaignService } from './services/campaign.service.js';
import { CardPoolService } from './services/card-pool.service.js';
import { CatalogService } from './services/catalog.service.js';
import { ChannelService } from './services/channel.service.js';
import { CopyService } from './services/copy.service.js';
import { GuideService } from './services/guide.service.js';
import { InstantDeliveryService } from './services/instant-delivery.service.js';
import { MetricsService } from './services/metrics.service.js';
import { MonitoringService } from './services/monitoring.service.js';
import { NotifierService } from './services/notifier.service.js';
import { OrderService } from './services/order.service.js';
import { PanelManagerService } from './services/panel.service.js';
import { PricingService } from './services/pricing.service.js';
import { PromoBannerService } from './services/promo-banner.service.js';
import { PromoService } from './services/promo.service.js';
import { ProvisioningService } from './services/provisioning.service.js';
import { ReceiptArchiveService } from './services/receipt-archive.service.js';
import { ReceiptService } from './services/receipt.service.js';
import { resolveTelegramMenuButtonLabel, SettingsService } from './services/settings.service.js';
import { SubscriptionService } from './services/subscription.service.js';
import { SystemLogService } from './services/system-log.service.js';
import { SystemUpdateService } from './services/system-update.service.js';
import { TelegramAdminService } from './services/telegram-admin.service.js';
import { TrialService } from './services/trial.service.js';
import {
  installTelegramOutgoingLogger,
  runWithMessageKind,
  UserMessageService,
} from './services/user-message.service.js';
import { UserService } from './services/user.service.js';
import { WalletService } from './services/wallet.service.js';
import { createSetupHttpApp } from './setup/setup.routes.js';

function buildRuntimeApp(
  env: AppEnv,
  envFilePath?: string,
  callbacks?: { scheduleDatabaseSwap?: (stagedCleanDbPath: string) => void },
) {
  applyPendingRestoreIfPresent(env.DATABASE_PATH);
  const conn = openDatabase(env.DATABASE_PATH);
  runMigrations(conn.db);
  const adminIds = parseAdminIdsList(env.ADMIN_IDS);
  const seedOptions = {
    bootstrapAdminUsername: env.BOOTSTRAP_ADMIN_USERNAME || undefined,
    bootstrapAdminPassword: env.BOOTSTRAP_ADMIN_PASSWORD || undefined,
    bootstrapAdminTelegramId: env.BOOTSTRAP_ADMIN_TELEGRAM_ID,
    adminIds,
    supportContact: env.SUPPORT_CONTACT || undefined,
    appName: env.APP_NAME,
    appTitle: env.APP_TITLE,
    usernamePrefix: env.USERNAME_PREFIX,
    defaultLocale: env.DEFAULT_LOCALE,
  };
  seedDatabase(conn.db, seedOptions);
  if (env.BOOTSTRAP_ADMIN_PASSWORD) {
    scrubEnvKeysIfWritable(envFilePath, ['BOOTSTRAP_ADMIN_PASSWORD']);
    delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
  }
  const staleSetupToken = path.join(path.dirname(env.DATABASE_PATH), '.setup-token');
  if (fs.existsSync(staleSetupToken)) {
    try {
      fs.unlinkSync(staleSetupToken);
    } catch {
      // ignore if read-only
    }
  }

  const telegramDispatcher = createTelegramDispatcher();
  const bot = createTelegramBot(env.TELEGRAM_BOT_TOKEN, telegramDispatcher);
  const userMessageService = new UserMessageService(conn.db);
  installTelegramOutgoingLogger(bot, userMessageService);
  const settingsService = new SettingsService(conn.db, {
    receiptArchiveChannelId: env.RECEIPT_ARCHIVE_CHANNEL_ID,
    adminAlertChannelId: env.ADMIN_ALERT_CHANNEL_ID,
  });

  let notifierRef: NotifierService | null = null;
  const CIRCUIT_ALERT_COOLDOWN_MS = 30 * 60_000;
  const circuitAlertState = new Map<string, { lastOpenAlertAt: number; openAlertSent: boolean }>();
  const sendCircuitAlert = (msg: string) => {
    if (notifierRef) {
      void notifierRef.sendSystemAlert(msg);
    } else {
      const chatIds = settingsService.getAll().admin_notify_chat_ids;
      for (const chatId of chatIds) {
        void runWithMessageKind('system_notice', () =>
          bot.api.sendMessage(chatId, msg, { parse_mode: 'HTML' }),
        ).catch(() => {});
      }
    }
  };
  const registry = new ProviderRegistry({
    onCircuitStateChange: (snapshot) => {
      const safeKey = snapshot.providerKey.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const now = Date.now();
      const prev = circuitAlertState.get(snapshot.providerKey) ?? {
        lastOpenAlertAt: 0,
        openAlertSent: false,
      };
      if (snapshot.state === 'open') {
        if (now - prev.lastOpenAlertAt < CIRCUIT_ALERT_COOLDOWN_MS) {
          return;
        }
        circuitAlertState.set(snapshot.providerKey, {
          lastOpenAlertAt: now,
          openAlertSent: true,
        });
        sendCircuitAlert(
          `⚠️ مدار حفاظتی ارائه‌دهنده <b>${safeKey}</b> به دلیل خطاهای متوالی موقتاً باز شد.`,
        );
      } else if (snapshot.state === 'closed' && prev.openAlertSent) {
        circuitAlertState.set(snapshot.providerKey, {
          lastOpenAlertAt: prev.lastOpenAlertAt,
          openAlertSent: false,
        });
        sendCircuitAlert(
          `✅ اتصال ارائه‌دهنده <b>${safeKey}</b> مجدداً پایدار شد و مدار حفاظتی بسته شد.`,
        );
      }
    },
  });

  const panelManagerService = new PanelManagerService(
    conn.db,
    registry,
    settingsService,
    env.APP_ENCRYPTION_KEY,
    {
      allowLoopback: env.ALLOW_LOCAL_PANEL_LOOPBACK,
      blockedPorts: [env.PORT],
    },
  );
  panelManagerService.bootstrapFromEnv(env);
  panelManagerService.reloadAll();

  const systemLogService = new SystemLogService(conn.sqlite, conn.db);
  setSystemLogSink((entry) => systemLogService.writeEntry(entry));
  const auditService = new AuditService(conn.db);
  const telegramAdminService = new TelegramAdminService(conn.sqlite, conn.db);
  telegramAdminService.bootstrapFromLegacy([
    ...settingsService.getAll().admin_notify_chat_ids,
    ...adminIds,
  ]);
  const authService = new AuthService(conn.db, {
    botToken: env.TELEGRAM_BOT_TOKEN,
    miniappJwtSecret: env.MINIAPP_JWT_SECRET,
    adminSessionSecret: env.ADMIN_SESSION_SECRET,
    appEncryptionKey: env.APP_ENCRYPTION_KEY,
  });
  const userService = new UserService(conn.db);
  const cardPoolService = new CardPoolService(conn.sqlite, conn.db, settingsService);
  const catalogService = new CatalogService(conn.db, registry, settingsService);
  panelManagerService.onChanged(() => catalogService.invalidateCache());
  const pricingService = new PricingService(catalogService, registry, settingsService);
  registry.applyControls(settingsService.getAll().provider_controls ?? {});
  const walletService = new WalletService(conn.sqlite, conn.db);
  const promoService = new PromoService(conn.sqlite, conn.db, settingsService);
  const miniappUrl = env.PUBLIC_URL || `https://${env.MINIAPP_DOMAIN}`;
  const campaignService = new CampaignService(conn.db, bot, miniappUrl);
  const receiptService = new ReceiptService(
    conn.sqlite,
    conn.db,
    walletService,
    pricingService,
    env.RECEIPTS_DIR,
    settingsService,
    promoService,
  );
  const orderService = new OrderService(
    conn.sqlite,
    conn.db,
    walletService,
    pricingService,
    promoService,
  );
  const provisioningService = new ProvisioningService(
    conn.sqlite,
    conn.db,
    registry,
    catalogService,
    settingsService,
    { usernamePrefix: env.USERNAME_PREFIX },
  );
  const subscriptionService = new SubscriptionService(conn.db, registry, settingsService);
  const trialService = new TrialService(
    conn.sqlite,
    conn.db,
    settingsService,
    provisioningService,
  );
  const appDeliveryService = new AppDeliveryService(settingsService);
  const guideService = new GuideService(settingsService);
  const copyService = new CopyService(settingsService, {
    appName: env.APP_NAME,
    appTitle: env.APP_TITLE,
    defaultLocale: env.DEFAULT_LOCALE,
  });
  const metricsService = new MetricsService(conn.db);
  const { dataDir, backupDir, backupStatusFile } = resolveBackupPaths(env);
  const backupRestoreService = new BackupRestoreService(conn.sqlite, env.DATABASE_PATH, {
    backupDir,
    seedOptions,
    scheduleDatabaseSwap: callbacks?.scheduleDatabaseSwap,
  });
  const systemUpdateService = new SystemUpdateService({
    dataDir,
    envFilePath,
    auditService,
    githubRepo: env.UPDATE_GITHUB_REPO,
  });
  const monitoringService = new MonitoringService(
    conn.sqlite,
    conn.db,
    registry,
    bot,
    settingsService,
    process.cwd(),
    backupStatusFile,
  );
  const channelService = new ChannelService(bot, settingsService);
  const notifierService = new NotifierService(
    bot,
    settingsService,
    userService,
    receiptService,
    subscriptionService,
  );
  notifierService.attachChannelService(channelService);
  notifierService.attachTelegramAdminService(telegramAdminService);
  const promoBannerService = new PromoBannerService(
    dataDir,
    settingsService,
    bot,
    telegramAdminService,
  );
  notifierService.attachDb(conn.db);
  notifierService.setUrlPolicy({
    allowLoopback: env.ALLOW_LOCAL_PANEL_LOOPBACK,
    blockedPorts: [env.PORT],
  });
  notifierRef = notifierService;
  const assuranceService = new AssuranceService(
    conn.db,
    registry,
    settingsService,
    orderService,
    provisioningService,
    notifierService,
  );
  const receiptArchiveService = new ReceiptArchiveService(
    conn.db,
    bot,
    settingsService,
    receiptService,
    notifierService,
  );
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

  const recoveredCount = orderService.recoverStuckOrders(60_000);
  if (recoveredCount > 0) {
    logger.warn('boot', 'Recovered stuck provisioning orders', { count: recoveredCount });
  }
  const resumedCampaigns = campaignService.resumeInterruptedCampaigns();
  if (resumedCampaigns > 0) {
    logger.info('boot', 'Resumed interrupted campaigns', { count: resumedCampaigns });
  }

  const runMaintenanceSweep = () => {
    try {
      subscriptionService.markLocallyExpiredSubscriptions();
      authService.purgeExpiredSessions();
      systemLogService.prune();
      conn.sqlite.pragma('wal_checkpoint(PASSIVE)');
      conn.sqlite.pragma('optimize');
      if (!monitoringService.hasSnapshotForToday()) {
        void monitoringService.runAllChecks().catch((err) => {
          logger.warn('monitoring', 'Daily health snapshot failed', { err });
        });
      }
    } catch (err) {
      logger.warn('maintenance', 'Periodic maintenance sweep error', { err });
    }
  };
  runMaintenanceSweep();

  const reminderTimer = setInterval(() => {
    runMaintenanceSweep();
    void subscriptionService.runExpiryAndTrafficReminders(bot).catch((err) => {
      logger.error('reminders', 'Periodic expiry/traffic reminder error', { err });
    });
  }, 30 * 60_000);
  reminderTimer.unref();

  const assuranceTimer = setInterval(() => {
    void assuranceService.runCycle().catch((err) => {
      logger.error('assurance', 'Periodic provisioning assurance cycle error', { err });
    });
  }, 30_000);
  assuranceTimer.unref();

  const services: AppServices = {
    sqlite: conn.sqlite,
    registry,
    panelManagerService,
    authService,
    auditService,
    backupRestoreService,
    settingsService,
    cardPoolService,
    metricsService,
    monitoringService,
    channelService,
    systemLogService,
    systemUpdateService,
    telegramAdminService,
    promoBannerService,
    promoService,
    campaignService,
    userMessageService,
    userService,
    catalogService,
    pricingService,
    walletService,
    receiptService,
    receiptArchiveService,
    instantDeliveryService,
    orderService,
    provisioningService,
    assuranceService,
    subscriptionService,
    trialService,
    appDeliveryService,
    guideService,
    notifierService,
    miniappUrl,
    bot,
  };

  bindBotHandlers(bot, services);

  const app = createHttpApp({
    services,
    copyService,
    metricsService,
    webhookPathSecret: env.WEBHOOK_PATH_SECRET,
    webhookHeaderSecret: env.TELEGRAM_WEBHOOK_SECRET,
    miniappDomain: env.MINIAPP_DOMAIN,
    panelDomain: env.PANEL_DOMAIN,
    isProduction: env.NODE_ENV === 'production',
    trustProxyHeaders: env.TRUST_PROXY_HEADERS,
    serveStaticFrontends: env.SERVE_STATIC_FRONTENDS,
    backupDir,
    backupStatusFile,
  });

  if (env.TELEGRAM_BOT_TOKEN) {
    const initialSettings = settingsService.getAll();
    const shopMenuLabel = resolveTelegramMenuButtonLabel(initialSettings);
    if (env.NODE_ENV === 'production') {
      void bot.init().catch(() => {});
    }
    void bot.api
      .setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: shopMenuLabel,
          web_app: { url: miniappUrl },
        },
      })
      .catch(() => {});
  }

  return {
    app,
    close: () => {
      clearInterval(reminderTimer);
      clearInterval(assuranceTimer);
      setSystemLogSink(null);
      void telegramDispatcher.close().catch(() => {});
      try {
        conn.sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // Ignore checkpoint error during exit
      }
      conn.close();
    },
    providersCount: registry.listCapabilities().length,
  };
}

function parseEnvFileArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--env-file' || arg === '--target-env') {
      const next = argv[i + 1]?.trim();
      if (next) return next;
    } else if (arg.startsWith('--env-file=')) {
      const val = arg.slice('--env-file='.length).trim();
      if (val) return val;
    } else if (arg.startsWith('--target-env=')) {
      const val = arg.slice('--target-env='.length).trim();
      if (val) return val;
    }
  }
  return undefined;
}

function main(): void {
  dns.setDefaultResultOrder('ipv4first');
  const cliEnvFile = parseEnvFileArg(process.argv.slice(2));
  const envFilePath = path.resolve(cliEnvFile || process.env.ENV_FILE?.trim() || '.env');
  process.env.ENV_FILE = envFilePath;
  loadDotEnvIfPresent(envFilePath);

  const unlockSetup = process.argv.includes('--unlock-setup');
  const configured = isAppConfigured(process.env);
  let missingAdminInExistingDb = false;
  if (configured && !unlockSetup) {
    const candidateEnv = loadEnv(process.env);
    if (
      candidateEnv.DATABASE_PATH !== ':memory:' &&
      fs.existsSync(candidateEnv.DATABASE_PATH) &&
      !candidateEnv.BOOTSTRAP_ADMIN_PASSWORD
    ) {
      try {
        const probeConn = openDatabase(candidateEnv.DATABASE_PATH);
        try {
          missingAdminInExistingDb = !hasAnyAdminUser(probeConn.db);
        } finally {
          probeConn.close();
        }
      } catch {
        // Ignore if database has not been migrated yet
      }
    }
  }

  let activeFetch: (req: Request) => Response | Promise<Response>;
  let closeRuntime: (() => void) | null = null;
  let host: string;
  let port: number;
  let swapInProgress = false;

  const makeDatabaseSwapScheduler = (targetEnv: AppEnv) => {
    const scheduleDatabaseSwap = (stagedCleanDbPath: string): void => {
      if (swapInProgress) {
        throw new Error('Database restore swap is already in progress');
      }
      swapInProgress = true;
      const pendingPath = `${targetEnv.DATABASE_PATH}.pending-restore`;
      try {
        fs.renameSync(stagedCleanDbPath, pendingPath);
      } catch {
        fs.copyFileSync(stagedCleanDbPath, pendingPath);
        if (fs.existsSync(stagedCleanDbPath)) fs.unlinkSync(stagedCleanDbPath);
      }
      setTimeout(() => {
        try {
          closeRuntime?.();
          applyPendingRestoreIfPresent(targetEnv.DATABASE_PATH);
          const nextRuntime = buildRuntimeApp(targetEnv, envFilePath, { scheduleDatabaseSwap });
          closeRuntime = nextRuntime.close;
          activeFetch = (req) => nextRuntime.app.fetch(req);
          logger.info('backup', 'SQLite database restored, upgraded to latest build, and reloaded', {
            dbPath: targetEnv.DATABASE_PATH,
            providersCount: nextRuntime.providersCount,
          });
        } catch (err) {
          logger.error('backup', 'Fatal error reloading runtime after backup restore', { err });
          process.exit(1);
        } finally {
          swapInProgress = false;
        }
      }, 150);
    };
    return scheduleDatabaseSwap;
  };

  if (configured && !unlockSetup && !missingAdminInExistingDb) {
    const env = loadEnv(process.env);
    const runtime = buildRuntimeApp(env, envFilePath, {
      scheduleDatabaseSwap: makeDatabaseSwapScheduler(env),
    });
    activeFetch = (req) => runtime.app.fetch(req);
    closeRuntime = runtime.close;
    host = env.HOST;
    port = env.PORT;
    logger.info('boot', 'Server started in runtime mode', {
      appName: env.APP_NAME,
      host,
      port,
      nodeEnv: env.NODE_ENV,
      providersCount: runtime.providersCount,
    });
  } else {
    const setupEnv = loadSetupEnv(process.env);
    if (!setupEnv.ALLOW_SETUP_UI && !unlockSetup) {
      logger.error('boot', 'Missing required runtime configuration and ALLOW_SETUP_UI=false');
      process.exit(1);
    }
    const dbDir = path.dirname(setupEnv.DATABASE_PATH);
    const lockFilePath = path.join(dbDir, '.setup-locked');
    const tokenFilePath = path.join(dbDir, '.setup-token');
    if (unlockSetup && fs.existsSync(lockFilePath)) {
      fs.unlinkSync(lockFilePath);
    }

    const bootstrapToken =
      setupEnv.SETUP_BOOTSTRAP_TOKEN.trim().length >= 32
        ? setupEnv.SETUP_BOOTSTRAP_TOKEN.trim()
        : randomHexToken(32);

    fs.mkdirSync(dbDir, { recursive: true });
    fs.writeFileSync(tokenFilePath, `${bootstrapToken}\n`, { mode: 0o600, encoding: 'utf8' });

    const setupApp = createSetupHttpApp({
      bootstrapToken,
      envFilePath,
      lockFilePath,
      tokenFilePath,
      tokenTtlMs: 60 * 60_000,
      initialLocked: false,
      panelDomain: setupEnv.PANEL_DOMAIN,
      publicUrl: setupEnv.PUBLIC_URL,
      isProduction: setupEnv.NODE_ENV === 'production',
      trustProxyHeaders: setupEnv.TRUST_PROXY_HEADERS,
      allowLoopbackPanels: process.env.ALLOW_LOCAL_PANEL_LOOPBACK === 'true',
      blockedPorts: [setupEnv.PORT],
      onSetupCompleted: (nextEnv) => {
        const runtime = buildRuntimeApp(nextEnv, envFilePath, {
          scheduleDatabaseSwap: makeDatabaseSwapScheduler(nextEnv),
        });
        closeRuntime = runtime.close;
        activeFetch = (req) => runtime.app.fetch(req);
        logger.info('boot', 'Transitioned from Setup Mode to live runtime mode', {
          appName: nextEnv.APP_NAME,
          providersCount: runtime.providersCount,
        });
      },
    });

    activeFetch = (req) => setupApp.app.fetch(req);
    host = setupEnv.HOST;
    port = setupEnv.PORT;

    const displayBase =
      setupEnv.PUBLIC_URL || `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
    const setupUrl = setupEnv.PANEL_DOMAIN ? `https://${setupEnv.PANEL_DOMAIN}/setup` : `${displayBase}/setup`;
    if (setupEnv.NODE_ENV === 'production') {
      process.stdout.write(
        `\n[Setup Mode] Initial configuration required.\n  Open: ${setupUrl}\n  One-time token (60m TTL) stored in: ${tokenFilePath}\n\n`,
      );
    } else {
      process.stdout.write(
        `\n[Setup Mode] Initial configuration required.\n  Open: ${setupUrl}\n  Bootstrap Token (60m TTL): ${bootstrapToken}\n\n`,
      );
    }
    logger.info('boot', 'Server started in Setup Mode (/setup active, awaiting POST bootstrap token)', {
      host,
      port,
      nodeEnv: setupEnv.NODE_ENV,
      tokenFile: tokenFilePath,
    });
  }

  const server = serve({
    fetch: (req) => activeFetch(req),
    hostname: host,
    port,
  });

  const shutdown = (signal: string) => {
    logger.info('boot', 'Shutdown signal received', { signal });
    server.close(() => {
      closeRuntime?.();
      process.exit(0);
    });
    setTimeout(() => {
      closeRuntime?.();
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
