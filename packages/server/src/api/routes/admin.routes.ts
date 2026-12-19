import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { InputFile } from 'grammy';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { AppServices } from '../../bot/types.js';
import { formatCsvWithBom } from '../../core/csv.js';
import { AppError } from '../../core/domain/errors.js';
import { scrubSecretString } from '../../core/logging/logger.js';
import { createCardSchema } from '../../services/card-pool.service.js';
import { createProductSchema, createVariantSchema } from '../../services/catalog.service.js';
import type { CopyService } from '../../services/copy.service.js';
import type { MetricsService } from '../../services/metrics.service.js';
import { handlePaidOrderProvisionFailure } from '../../services/order-failure.js';
import {
  createProviderInstanceSchema,
  probeProviderInstanceSchema,
  updateProviderInstanceSchema,
} from '../../services/panel.service.js';
import { executePanelEndpointSchema } from '../../providers/custom-http/schemas.js';
import { SanaeiAdapter } from '../../providers/sanaei/adapter.js';
import {
  BackupRestoreError,
  BackupRestoreService,
} from '../../services/backup-restore.service.js';
import { VpsMigrationService } from '../../services/vps-migration.service.js';
import { updatePromoSchema } from '../../services/promo.service.js';
import {
  isValidBannerId,
  type BannerId,
} from '../../services/promo-banner.service.js';
import {
  channelConfigSchema,
  promoBannersConfigSchema,
  resolveTelegramMenuButtonLabel,
  runtimeSettingsSchema,
  type RuntimeSettings,
} from '../../services/settings.service.js';
import { registerTelegramWebhookAndMenu } from '../../services/telegram-setup.js';
import { runWithMessageKind } from '../../services/user-message.service.js';
import type { WalletTxCategory } from '../../services/wallet.service.js';
import {
  ADMIN_SESSION_COOKIE,
  LEGACY_ADMIN_SESSION_COOKIE,
  createAdminAuthMiddleware,
  getAdminSessionCookie,
  type AdminEnv,
} from '../middleware/admin-auth.js';
import { createAdminCsrfMiddleware } from '../middleware/csrf.js';
import { createSlidingRateLimiter, extractClientIp } from '../middleware/rate-limit.js';

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

const totpLoginSchema = z.object({
  challengeToken: z.string().min(10),
  code: z.string().min(4).max(32),
});

const totpConfirmSchema = z.object({
  code: z.string().min(6).max(12),
});

const totpDisableSchema = z.object({
  password: z.string().min(1),
  code: z.string().min(6).max(12),
});

const reviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  rejectionReason: z.string().max(300).optional(),
  approvedAmountToman: z.number().int().positive().optional(),
  enforcementMode: z.enum(['auto_revoke', 'manual_only']).optional(),
  restrictUserInstant: z.boolean().optional(),
});

const providerControlSchema = z.object({
  killSwitch: z.boolean().optional(),
  timeoutMs: z.number().int().min(3000).max(60000).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
});

const catalogQuoteSchema = z.object({
  variantId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  days: z.number().int().positive().optional(),
  gb: z.number().int().positive().optional(),
});

export function serializeAdminSettings(s: RuntimeSettings) {
  return {
    brand_name: s.brand_name,
    brand_title: s.brand_title,
    admin_locale: s.admin_locale,
    miniapp_hero_subtitle: s.miniapp_hero_subtitle,
    brand_accent_color: s.brand_accent_color,
    currency_label: s.currency_label,
    wallet_topup_presets: s.wallet_topup_presets,
    wallet_min_topup_toman: s.wallet_min_topup_toman,
    username_prefix: s.username_prefix,
    payment_card_number: s.payment_card_number,
    payment_card_holder: s.payment_card_holder,
    support_telegram: s.support_telegram,
    faq_items: s.faq_items,
    referral_enabled: s.referral_enabled,
    referral_commission_percent: s.referral_commission_percent,
    referral_commission_mode: s.referral_commission_mode,
    referral_min_receipt_toman: s.referral_min_receipt_toman,
    trial_provider_key: s.trial_provider_key,
    trial_provider_config: s.trial_provider_config,
    trial_instance_configs: s.trial_instance_configs,
    trial_volume_gb: s.trial_volume_gb,
    trial_duration_hours: s.trial_duration_hours,
    trial_max_total_per_user: s.trial_max_total_per_user,
    trial_provider_rules: s.trial_provider_rules,
    wallet_confirm_mode: s.wallet_confirm_mode,
    provider_pre_purchase_notices: s.provider_pre_purchase_notices,
    provider_delivery_notices: s.provider_delivery_notices,
    trial_upstream_config: s.trial_solidlayer_plan_config,
    trial_secondary_plan_config: s.trial_pasargad_plan_config,
    trial_enabled: s.trial_enabled,
    trial_policy_mode: s.trial_policy_mode,
    maintenance_mode_enabled: s.maintenance_mode_enabled,
    maintenance_message_fa: s.maintenance_message_fa,
    reminders_enabled: s.reminders_enabled,
    reminders_low_traffic_percent: s.reminders_low_traffic_percent,
    reminders_low_traffic_gb: s.reminders_low_traffic_gb,
    card_rotation_mode: s.card_rotation_mode,
    active_card_id: s.active_card_id,
    allow_zero_price: s.allow_zero_price,
    provider_controls: s.provider_controls,
    bot_texts: s.bot_texts,
    bot_button_emoji_ids: s.bot_button_emoji_ids,
    client_apps: s.happ_apps,
    connection_guides: s.connection_guides,
    admin_notify_chat_ids: s.admin_notify_chat_ids,
    receipt_archive_channel: s.receipt_archive_channel,
    admin_alerts_channel: s.admin_alerts_channel,
    forced_join_enabled: s.forced_join_enabled,
    forced_join_channel: s.forced_join_channel,
    payment_card_to_card_enabled: s.payment_card_to_card_enabled,
    payment_wallet_enabled: s.payment_wallet_enabled,
    instant_delivery_enabled: s.instant_delivery_enabled,
    instant_delivery_renew_enabled: s.instant_delivery_renew_enabled,
    instant_delivery_wallet_topup_enabled: s.instant_delivery_wallet_topup_enabled,
    instant_delivery_max_pending_per_user: s.instant_delivery_max_pending_per_user,
    instant_delivery_max_amount_toman: s.instant_delivery_max_amount_toman,
    instant_delivery_block_duplicates: s.instant_delivery_block_duplicates,
    instant_delivery_auto_restrict_on_reject: s.instant_delivery_auto_restrict_on_reject,
    reminders_low_hours: s.reminders_low_hours,
    referral_show_pending_notice: s.referral_show_pending_notice,
    promo_banners_config: s.promo_banners_config,
  };
}

function parsePositiveId(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function escapeTelegramHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const banSchema = z.object({
  isBanned: z.boolean(),
  reason: z.string().max(300).nullable().optional(),
});

const walletAdjustSchema = z.object({
  deltaToman: z.number().int().refine((n) => n !== 0),
  reason: z.string().trim().max(300).optional(),
});

const telegramAdminCreateSchema = z.object({
  target: z.union([z.string().min(1).max(64), z.number().int().positive()]),
  role: z.enum(['super_admin', 'admin']).optional(),
});

const retryOrderBodySchema = z.object({
  desiredUsername: z.string().max(64).optional(),
});

function extractReqMeta(c: Context, trustProxyHeaders = true) {
  const ip = extractClientIp(c, trustProxyHeaders);
  return {
    ipAddress: ip !== 'unknown' ? ip : undefined,
    userAgent: c.req.header('user-agent') ?? undefined,
  };
}

export function createAdminRoutes(
  deps: AppServices & {
    copyService: CopyService;
    metricsService: MetricsService;
    panelDomain: string;
    isProduction: boolean;
    trustProxyHeaders?: boolean;
    backupDir?: string;
    backupStatusFile?: string;
  },
): Hono<AdminEnv> {
  const router = new Hono<AdminEnv>();
  const trustProxy = deps.trustProxyHeaders !== false;
  const loginLimiter = createSlidingRateLimiter({
    windowMs: 15 * 60_000,
    maxRequests: 10,
    keyFn: (c) => extractClientIp(c, trustProxy),
  });
  const requireAuth = createAdminAuthMiddleware(deps.authService);
  const csrfPreAuth = createAdminCsrfMiddleware({
    panelDomain: deps.panelDomain,
    isProduction: deps.isProduction,
    requireSessionCsrf: false,
  });
  const csrfFull = createAdminCsrfMiddleware({
    panelDomain: deps.panelDomain,
    isProduction: deps.isProduction,
    requireSessionCsrf: true,
  });

  const setSessionCookie = (c: Context, rawToken: string) => {
    setCookie(c, ADMIN_SESSION_COOKIE, rawToken, {
      httpOnly: true,
      secure: deps.isProduction,
      sameSite: 'Strict',
      path: '/',
      maxAge: 43200,
    });
  };

  const clearSessionCookies = (c: Context) => {
    deleteCookie(c, ADMIN_SESSION_COOKIE, { path: '/' });
    deleteCookie(c, LEGACY_ADMIN_SESSION_COOKIE, { path: '/' });
  };

  type ProvidersSnapshotPayload = {
    providers: ReturnType<typeof deps.registry.listCapabilities>;
    health: Record<string, { ok: boolean; latencyMs: number; detail?: string; recentErrors?: Array<{ ts: number; code: string; message: string }>; circuitState?: string }>;
    options: Record<string, Array<{ id: number | string; name: string }>>;
    resellerStats: Record<string, unknown>;
    extendedTelemetry: Record<string, unknown>;
    controls: ReturnType<typeof deps.settingsService.getAll>['provider_controls'];
  };
  let providersSnapshotCache: { ts: number; data: ProvidersSnapshotPayload } | null = null;
  const PROVIDERS_CACHE_TTL_MS = 25_000;
  const PROBE_RACE_MS = 3_500;
  const invalidateProvidersCache = () => {
    providersSnapshotCache = null;
  };
  const raceTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => {
    let timer: NodeJS.Timeout | null = null;
    return Promise.race([
      p.finally(() => {
        if (timer) clearTimeout(timer);
      }),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  };

  router.post('/login', loginLimiter, csrfPreAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_CREDENTIALS', message: 'نام کاربری یا رمز عبور نادرست است.' } }, 400);
    }

    const meta = extractReqMeta(c, trustProxy);
    const outcome = deps.authService.startAdminLogin(
      parsed.data.username,
      parsed.data.password,
      meta,
    );

    if (outcome.outcome === 'locked') {
      if (outcome.alertAdmin) {
        void deps.notifierService.sendSystemAlert(
          `🚨 <b>هشدار امنیتی پنل مدیریت</b>\nتلاش‌های ناموفق ورود متوالی از IP <code>${escapeTelegramHtml(meta.ipAddress ?? 'unknown')}</code> مسدود شد.`,
        );
      }
      return c.json(
        { error: { code: 'ACCOUNT_LOCKED', message: 'تعداد تلاش‌های ناموفق بیش از حد است؛ حساب موقتاً قفل شد.' } },
        429,
      );
    }

    if (outcome.outcome === 'invalid_credentials') {
      return c.json({ error: { code: 'INVALID_CREDENTIALS', message: 'نام کاربری یا رمز عبور نادرست است.' } }, 401);
    }

    if (outcome.outcome === 'totp_required') {
      return c.json({ totpRequired: true, challengeToken: outcome.challengeToken });
    }

    setSessionCookie(c, outcome.rawToken);
    return c.json({
      admin: outcome.admin,
      csrfToken: outcome.csrfToken,
      uiCopy: deps.copyService.getAdminCopy(),
      appVersion: deps.systemUpdateService?.getCurrentVersion() ?? '1.0.0',
    });
  });

  router.post('/login/totp', loginLimiter, csrfPreAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = totpLoginSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_TOTP', message: 'کد تایید دو مرحله‌ای نامعتبر است.' } }, 400);
    }

    const outcome = deps.authService.completeTotpLogin(
      parsed.data.challengeToken,
      parsed.data.code,
      extractReqMeta(c, trustProxy),
    );
    if (outcome.outcome !== 'authenticated') {
      return c.json({ error: { code: 'INVALID_TOTP', message: 'کد تایید دو مرحله‌ای نامعتبر است.' } }, 401);
    }

    setSessionCookie(c, outcome.rawToken);
    return c.json({
      admin: outcome.admin,
      csrfToken: outcome.csrfToken,
      uiCopy: deps.copyService.getAdminCopy(),
      appVersion: deps.systemUpdateService?.getCurrentVersion() ?? '1.0.0',
    });
  });

  router.get('/session-status', (c) => {
    const token = getAdminSessionCookie(c);
    const admin = token ? deps.authService.verifyAdminSession(token) : null;
    if (!admin) {
      return c.json({ authenticated: false });
    }
    return c.json({
      authenticated: true,
      admin: { id: admin.id, username: admin.username, totpEnabled: admin.totpEnabled },
      csrfToken: admin.csrfToken,
      uiCopy: deps.copyService.getAdminCopy(),
      appVersion: deps.systemUpdateService?.getCurrentVersion() ?? '1.0.0',
    });
  });

  router.use('/*', requireAuth, csrfFull);

  router.post('/logout', (c) => {
    deps.authService.revokeAdminSession(c.get('adminToken'));
    clearSessionCookies(c);
    return c.json({ ok: true });
  });

  router.post('/logout-all', (c) => {
    const admin = c.get('admin');
    const revokedCount = deps.authService.revokeAllAdminSessions(admin.id);
    clearSessionCookies(c);
    deps.auditService.record({
      adminUserId: admin.id,
      action: 'admin.logout_all',
      targetType: 'admin_user',
      targetId: String(admin.id),
      ...extractReqMeta(c, trustProxy),
      payload: { revokedCount },
    });
    return c.json({ ok: true, revokedCount });
  });

  router.get('/me', (c) => {
    const admin = c.get('admin');
    return c.json({
      admin: { id: admin.id, username: admin.username, totpEnabled: admin.totpEnabled },
      csrfToken: admin.csrfToken,
      uiCopy: deps.copyService.getAdminCopy(),
      appVersion: deps.systemUpdateService?.getCurrentVersion() ?? '1.0.0',
    });
  });

  router.post('/security/totp/setup', async (c) => {
    const admin = c.get('admin');
    const res = deps.authService.beginTotpEnrollment(admin.id, deps.panelDomain);
    const qrSvg = await QRCode.toString(res.otpauthUri, {
      type: 'svg',
      width: 220,
      margin: 1,
    });
    return c.json({ secretBase32: res.secretBase32, otpauthUri: res.otpauthUri, qrSvg });
  });

  router.post('/security/totp/enable', async (c) => {
    const admin = c.get('admin');
    const body = await c.req.json().catch(() => null);
    const parsed = totpConfirmSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_TOTP', message: 'فرمت کد تایید نامعتبر است.' } }, 400);
    }
    try {
      const res = deps.authService.confirmTotpEnrollment(
        admin.id,
        parsed.data.code,
        extractReqMeta(c, trustProxy),
      );
      return c.json({ enabled: true, recoveryCodes: res.recoveryCodes });
    } catch (err) {
      return c.json(
        {
          error: {
            code: err instanceof AppError ? err.code : 'INVALID_TOTP',
            message: err instanceof Error ? scrubSecretString(err.message) : 'کد نامعتبر است.',
          },
        },
        400,
      );
    }
  });

  router.post('/security/totp/disable', async (c) => {
    const admin = c.get('admin');
    const body = await c.req.json().catch(() => null);
    const parsed = totpDisableSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'رمز عبور یا کد دو مرحله‌ای نامعتبر است.' } }, 400);
    }
    try {
      deps.authService.disableTotp(
        admin.id,
        parsed.data.password,
        parsed.data.code,
        extractReqMeta(c, trustProxy),
      );
      clearSessionCookies(c);
      return c.json({ disabled: true });
    } catch (err) {
      return c.json(
        {
          error: {
            code: err instanceof AppError ? err.code : 'INVALID_TOTP',
            message: err instanceof Error ? scrubSecretString(err.message) : 'احراز هویت ناموفق بود.',
          },
        },
        400,
      );
    }
  });

  const changePasswordSchema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(10).max(200),
  });

  router.post('/security/change-password', async (c) => {
    const admin = c.get('admin');
    const body = await c.req.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'INVALID_PAYLOAD', message: 'رمز عبور فعلی یا رمز عبور جدید (حداقل ۱۰ کاراکتر) نامعتبر است.' } },
        400,
      );
    }
    try {
      deps.authService.changePassword(
        admin.id,
        parsed.data.currentPassword,
        parsed.data.newPassword,
        extractReqMeta(c, trustProxy),
      );
      clearSessionCookies(c);
      return c.json({ changed: true });
    } catch (err) {
      return c.json(
        {
          error: {
            code: err instanceof AppError ? err.code : 'PASSWORD_CHANGE_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'تغییر رمز عبور ناموفق بود.',
          },
        },
        400,
      );
    }
  });

  router.get('/security/login-attempts', (c) => {
    const limit = Number(c.req.query('limit') ?? 50);
    return c.json({
      attempts: deps.authService.listLoginAttempts(limit),
    });
  });

  router.get('/metrics', (c) => {
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    return c.json({
      metrics: deps.metricsService.getOverviewMetrics({ excludeAdmins }),
      failedOrders: deps.orderService.listFailedProvisioningOrders(),
      failedArchiveCount: deps.receiptService.countFailedArchives(),
    });
  });

  router.get('/metrics/pnl', (c) => {
    const rawWindow = c.req.query('window');
    const window =
      rawWindow === 'today' || rawWindow === '7d' || rawWindow === '30d' || rawWindow === 'all'
        ? rawWindow
        : '30d';
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    return c.json({ pnl: deps.metricsService.getFinancialPnl(window, excludeAdmins) });
  });

  router.get('/analytics', async (c) => {
    const rawWindow = c.req.query('window');
    const window =
      rawWindow === 'today' || rawWindow === '7d' || rawWindow === '30d' || rawWindow === 'all'
        ? rawWindow
        : '30d';
    const excludeAdmins = c.req.query('excludeAdmins') === 'true';
    const analytics = deps.metricsService.getComprehensiveAnalytics({ window, excludeAdmins });
    return c.json({ analytics });
  });

  router.get('/system/database', (c) => {
    const dbAnalytics = deps.metricsService.getDatabaseAnalytics(deps.sqlite, deps.sqlite.name);
    return c.json({ database: dbAnalytics });
  });

  router.get('/system/backups', (c) => {
    const backups = deps.metricsService.getBackupDiagnostics(deps.sqlite, deps.sqlite.name, {
      backupDir: deps.backupDir,
      backupStatusFile: deps.backupStatusFile,
    });
    const restoreSvc =
      deps.backupRestoreService ??
      new BackupRestoreService(deps.sqlite, deps.sqlite.name, { backupDir: deps.backupDir });
    const latest = restoreSvc.findLatestAutoBackup();
    return c.json({
      backups: {
        ...backups,
        latestRestorable: latest?.name ?? null,
      },
    });
  });

  router.get('/providers', async (c) => {
    const capabilities = deps.registry.listCapabilities();
    const controls = deps.settingsService.getAll().provider_controls;
    const isQuick = c.req.query('quick') === '1';
    const isFresh = c.req.query('fresh') === '1';

    if (isQuick) {
      if (providersSnapshotCache) {
        return c.json({
          ...providersSnapshotCache.data,
          providers: capabilities,
          controls,
        });
      }
      const quickHealth: ProvidersSnapshotPayload['health'] = {};
      const quickOptions: Record<string, Array<{ id: number | string; name: string }>> = {};
      const quickStats: Record<string, unknown> = {};
      const quickTelemetry: Record<string, unknown> = {};
      for (const cap of capabilities) {
        quickHealth[cap.providerKey] = { ok: false, latencyMs: 0 };
        quickOptions[cap.providerKey] = [];
        quickStats[cap.providerKey] = null;
        quickTelemetry[cap.providerKey] = null;
      }
      return c.json({
        providers: capabilities,
        health: quickHealth,
        options: quickOptions,
        resellerStats: quickStats,
        extendedTelemetry: quickTelemetry,
        controls,
      });
    }

    if (!isFresh && providersSnapshotCache && Date.now() - providersSnapshotCache.ts < PROVIDERS_CACHE_TTL_MS) {
      return c.json({
        ...providersSnapshotCache.data,
        providers: capabilities,
        controls,
      });
    }

    const healthPromise = raceTimeout(
      deps.registry.healthCheckAll(),
      PROBE_RACE_MS + 500,
      Object.fromEntries(
        capabilities.map((cap) => [cap.providerKey, { ok: false, latencyMs: PROBE_RACE_MS, detail: 'Timeout' }]),
      ) as Awaited<ReturnType<typeof deps.registry.healthCheckAll>>,
    );
    const options: Record<string, Array<{ id: number | string; name: string }>> = {};
    const resellerStats: Record<string, unknown> = {};
    const extendedTelemetry: Record<string, unknown> = {};
    const [health] = await Promise.all([
      healthPromise,
      ...capabilities.map(async (cap) => {
        const provider = deps.registry.get(cap.providerKey);
        const [opts, stats, tel] = await Promise.all([
          raceTimeout(provider.listOptions().catch(() => []), PROBE_RACE_MS, []),
          raceTimeout(provider.getResellerStats().catch(() => null), PROBE_RACE_MS, null),
          raceTimeout(provider.getExtendedTelemetry().catch(() => null), PROBE_RACE_MS, null),
        ]);
        options[cap.providerKey] = opts;
        resellerStats[cap.providerKey] = stats;
        extendedTelemetry[cap.providerKey] = tel;
      }),
    ]);
    const payload: ProvidersSnapshotPayload = {
      providers: capabilities,
      health,
      options,
      resellerStats,
      extendedTelemetry,
      controls,
    };
    providersSnapshotCache = { ts: Date.now(), data: payload };
    return c.json(payload);
  });

  router.get('/panels', (c) => {
    if (!deps.panelManagerService) {
      return c.json({ panels: [] });
    }
    return c.json({ panels: deps.panelManagerService.listInstances() });
  });

  router.post('/panels', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = deps.panelManagerService.getSchemas().create.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'اطلاعات پنل نامعتبر است.' } },
        400,
      );
    }
    try {
      const panel = deps.panelManagerService.createInstance(
        parsed.data,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      invalidateProvidersCache();
      deps.catalogService.invalidateCache();
      return c.json({ panel }, 201);
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 409);
      }
      return c.json(
        { error: { code: 'PANEL_CREATE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'ثبت پنل ناموفق بود.' } },
        400,
      );
    }
  });

  router.post('/panels/probe', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = deps.panelManagerService.getSchemas().probe.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'اطلاعات اتصال پنل برای تست نامعتبر است.',
          },
        },
        400,
      );
    }
    try {
      const result = await deps.panelManagerService.probeUnsavedConfig(parsed.data);
      return c.json({ result });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404 | 502);
      }
      return c.json(
        {
          error: {
            code: 'PANEL_PROBE_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'تست اتصال پنل ناموفق بود.',
          },
        },
        502,
      );
    }
  });

  router.put('/panels/:id', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = deps.panelManagerService.getSchemas().update.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'اطلاعات ویرایش پنل نامعتبر است.' } },
        400,
      );
    }
    const updated = deps.panelManagerService.updateInstance(
      id,
      parsed.data,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    if (updated) {
      invalidateProvidersCache();
      deps.catalogService.invalidateCache();
    }
    return updated
      ? c.json({ panel: updated })
      : c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
  });

  router.post('/panels/:id/apply-pricing', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    const panel = deps.panelManagerService.listInstances().find((p) => p.id === id);
    if (!panel) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const applyPricingSchema = z.object({
      applyPrice: z.boolean().optional().default(true),
      applyCost: z.boolean().optional().default(true),
    });
    const parsed = applyPricingSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'پارامترهای اعمال قیمت پنل نامعتبر است.' } }, 400);
    }
    try {
      const result = deps.catalogService.applyPanelPricingToCatalog(
        panel.instanceKey,
        parsed.data,
        c.get('admin').id,
      );
      return c.json({ ok: true, result });
    } catch (err) {
      return c.json(
        { error: { code: 'APPLY_PRICING_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'اعمال نرخ پنل ناموفق بود.' } },
        400,
      );
    }
  });

  router.delete('/panels/:id', (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    try {
      const ok = deps.panelManagerService.deleteInstance(id, c.get('admin').id, extractReqMeta(c, trustProxy));
      if (ok) {
        invalidateProvidersCache();
        deps.catalogService.invalidateCache();
      }
      return ok ? c.json({ deleted: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 409);
      }
      return c.json({ error: { code: 'DELETE_FAILED', message: 'حذف پنل امکان‌پذیر نیست.' } }, 409);
    }
  });

  router.post('/panels/:id/test', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    try {
      const result = await deps.panelManagerService.testSavedInstance(id);
      return c.json({ result });
    } catch (err) {
      return c.json(
        { error: { code: 'PANEL_TEST_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'اتصال به پنل ناموفق بود.' } },
        502,
      );
    }
  });

  router.post('/panels/:id/execute-endpoint', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = executePanelEndpointSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'درخواست اندپوینت نامعتبر است.' } },
        400,
      );
    }
    try {
      const result = await deps.panelManagerService.executeInstanceEndpoint(id, parsed.data);
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'panel.execute_endpoint',
        targetType: 'provider_instance',
        targetId: String(id),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        payload: { method: parsed.data.method, path: parsed.data.path, status: result.status },
      });
      return c.json({ result });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404 | 502);
      }
      return c.json(
        {
          error: {
            code: 'ENDPOINT_EXECUTION_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'اجرای اندپوینت ناموفق بود.',
          },
        },
        502,
      );
    }
  });

  router.post('/panels/:id/sanaei/restart-core', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    try {
      const adapter = deps.panelManagerService.getSanaeiAdapterById(id);
      await adapter.restartXray();
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'panel.sanaei_restart_xray',
        targetType: 'provider_instance',
        targetId: String(id),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        {
          error: {
            code: 'XRAY_RESTART_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'راه‌اندازی مجدد هسته ناموفق بود.',
          },
        },
        502,
      );
    }
  });

  router.post('/panels/:id/sanaei/backup-tg', async (c) => {
    if (!deps.panelManagerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'مدیریت پنل در دسترس نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه پنل نامعتبر است.' } }, 400);
    try {
      const adapter = deps.panelManagerService.getSanaeiAdapterById(id);
      await adapter.backupToTelegram();
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'panel.sanaei_backup_tg',
        targetType: 'provider_instance',
        targetId: String(id),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        {
          error: {
            code: 'SANAEI_BACKUP_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'درخواست ارسال بکاپ پنل به ربات تلگرام ناموفق بود.',
          },
        },
        502,
      );
    }
  });

  router.post('/providers/:key/control', async (c) => {
    const providerKey = c.req.param('key');
    if (!deps.registry.has(providerKey)) {
      return c.json({ error: { code: 'UNKNOWN_PROVIDER', message: 'ارائه‌دهنده یافت نشد.' } }, 404);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = providerControlSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'مقادیر تایم‌اوت یا تلاش مجدد نامعتبر است.' } }, 400);
    }

    const currentControls = deps.settingsService.getAll().provider_controls;
    const prev = currentControls[providerKey] ?? {
      killSwitch: false,
      timeoutMs: 15_000,
      maxRetries: 2,
    };
    const nextControl = {
      killSwitch: parsed.data.killSwitch ?? prev.killSwitch,
      timeoutMs: parsed.data.timeoutMs ?? prev.timeoutMs,
      maxRetries: parsed.data.maxRetries ?? prev.maxRetries,
    };
    const nextControls = {
      ...currentControls,
      [providerKey]: nextControl,
    };
    const updated = deps.settingsService.updateMany(
      { provider_controls: nextControls },
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    deps.registry.applyControls(updated.provider_controls);
    invalidateProvidersCache();
    const health = await deps.registry.healthCheckAll();
    return c.json({
      providerKey,
      control: nextControl,
      health,
      controls: updated.provider_controls,
    });
  });

  router.get('/monitoring', (c) => {
    let lastBackup: Record<string, unknown> | null = null;
    const statusPaths = [
      ...(deps.backupStatusFile?.trim() ? [deps.backupStatusFile.trim()] : []),
      ...(process.env.BACKUP_STATUS_FILE?.trim() ? [process.env.BACKUP_STATUS_FILE.trim()] : []),
      ...(deps.sqlite.name && deps.sqlite.name !== ':memory:'
        ? [path.join(path.dirname(deps.sqlite.name), 'last-backup.json')]
        : []),
      path.resolve('data', 'last-backup.json'),
    ];
    for (const sp of statusPaths) {
      try {
        if (fs.existsSync(sp)) {
          lastBackup = JSON.parse(fs.readFileSync(sp, 'utf8')) as Record<string, unknown>;
          break;
        }
      } catch {
        // ignore invalid status file
      }
    }
    if (!deps.monitoringService) {
      return c.json({ latestSnapshots: [], incidents: [], lastBackup });
    }
    return c.json({ ...deps.monitoringService.getDashboard(), lastBackup });
  });

  router.post('/monitoring/run', async (c) => {
    if (!deps.monitoringService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس پایش در دسترس نیست.' } }, 503);
    }
    const result = await deps.monitoringService.runAllChecks();
    const dashboard = deps.monitoringService.getDashboard();
    return c.json({ ...result, ...dashboard });
  });

  router.get('/system/updates', async (c) => {
    if (!deps.systemUpdateService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس بررسی نسخه در دسترس نیست.' } }, 503);
    }
    const refresh = c.req.query('refresh') === '1';
    const updates = await deps.systemUpdateService.checkUpdates(refresh);
    return c.json({ updates });
  });

  router.post('/system/updates/apply', (c) => {
    if (!deps.systemUpdateService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس ارتقا در دسترس نیست.' } }, 503);
    }
    const outcome = deps.systemUpdateService.triggerUpdate(
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
      deps.settingsService.getAll().admin_locale,
    );
    return c.json(outcome);
  });

  router.get('/upstream/health', async (c) => {
    const health = await deps.registry.healthCheckAll();
    const ok = Object.values(health).every((h) => h.ok);
    return c.json({ ok, providers: health });
  });

  router.get('/audit-logs', (c) => {
    const limit = Number(c.req.query('limit') ?? 50);
    const offset = Number(c.req.query('offset') ?? 0);
    const action = c.req.query('action') || undefined;
    return c.json({ logs: deps.auditService.list({ limit, offset, action }) });
  });

  router.get('/system-logs', (c) => {
    if (!deps.systemLogService) {
      return c.json({ logs: [], counts: { info: 0, warn: 0, error: 0 } });
    }
    const levelParam = c.req.query('level');
    const level =
      levelParam === 'info' || levelParam === 'warn' || levelParam === 'error'
        ? levelParam
        : undefined;
    const moduleFilter = c.req.query('module') || undefined;
    const q = c.req.query('q') || undefined;
    const userIdRaw = c.req.query('userId');
    const userId = userIdRaw ? Number(userIdRaw) : undefined;
    const limit = Number(c.req.query('limit') ?? 100);
    const offset = Number(c.req.query('offset') ?? 0);
    return c.json({
      logs: deps.systemLogService.list({ level, module: moduleFilter, q, userId, limit, offset }),
      counts: deps.systemLogService.getSummaryCounts(),
    });
  });

  router.get('/telegram-admins', (c) => {
    if (!deps.telegramAdminService) {
      return c.json({ admins: [] });
    }
    return c.json({ admins: deps.telegramAdminService.listAdmins() });
  });

  router.post('/telegram-admins', async (c) => {
    if (!deps.telegramAdminService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس ادمین تلگرام فعال نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = telegramAdminCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'شناسه عددی یا یوزرنیم تلگرام معتبر نیست.' } }, 400);
    }
    try {
      const admin = deps.telegramAdminService.addOrUpdateAdmin({
        target: parsed.data.target,
        role: parsed.data.role,
        addedBy: `panel:${c.get('admin').username}`,
        actorAdminUserId: c.get('admin').id,
        meta: extractReqMeta(c, trustProxy),
      });
      return c.json({ admin }, 201);
    } catch (err) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? scrubSecretString(err.message) : 'خطا در ثبت ادمین تلگرام.' } },
        400,
      );
    }
  });

  router.delete('/telegram-admins/:id', (c) => {
    if (!deps.telegramAdminService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس ادمین تلگرام فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه ادمین نامعتبر است.' } }, 400);
    try {
      const ok = deps.telegramAdminService.removeAdmin(id, {
        actorAdminUserId: c.get('admin').id,
        meta: extractReqMeta(c, trustProxy),
      });
      return ok
        ? c.json({ deleted: true })
        : c.json({ error: { code: 'NOT_FOUND', message: 'ادمین تلگرام یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'CONFLICT', message: err instanceof Error ? scrubSecretString(err.message) : 'حذف امکان‌پذیر نیست.' } },
        409,
      );
    }
  });

  router.get('/telegram/status', async (c) => {
    try {
      const [me, wh] = await Promise.all([
        deps.bot.botInfo ? Promise.resolve(deps.bot.botInfo) : deps.bot.api.getMe().catch(() => null),
        deps.bot.api.getWebhookInfo().catch(() => null),
      ]);
      const rawWebhookUrl = wh?.url ?? '';
      const maskedWebhookUrl = rawWebhookUrl.replace(
        /(\/wh\/)([^/?#]+)/i,
        (_m, prefix: string, tok: string) =>
          tok.length > 6 ? `${prefix}••••${tok.slice(-4)}` : `${prefix}••••`,
      );
      return c.json({
        botUsername: me?.username ?? null,
        botId: me?.id ?? null,
        webhookUrl: maskedWebhookUrl,
        pendingUpdateCount: wh?.pending_update_count ?? 0,
        lastErrorDate: wh?.last_error_date ?? null,
        lastErrorMessage: wh?.last_error_message ? scrubSecretString(wh.last_error_message) : null,
        maxConnections: wh?.max_connections ?? null,
        ipAddress: wh?.ip_address ?? null,
      });
    } catch {
      return c.json(
        { error: { code: 'TELEGRAM_STATUS_FAILED', message: 'دریافت وضعیت ربات تلگرام ناموفق بود.' } },
        502,
      );
    }
  });

  router.post('/telegram/test-alert', async (c) => {
    const admin = c.get('admin');
    const result = await deps.notifierService.sendSystemAlert(
      `🔔 <b>اعلان آزمایشی مدیریت</b>\nارسال‌شده توسط ادمین: <code>${escapeTelegramHtml(admin.username)}</code>`,
    );
    return c.json(result);
  });

  // ── Promotional & Referral Banners Studio ──────────────────────────────────
  const sendBannerSchema = z.object({
    bannerId: z.string().trim().optional(),
    sendAll: z.boolean().optional(),
    caption: z.string().trim().max(900).optional(),
    buttonLabel: z.string().trim().max(64).optional(),
    chatId: z.number().int().positive().optional(),
  });

  router.get('/banners', (c) => {
    if (!deps.promoBannerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس بنرها در دسترس نیست.' } }, 503);
    }
    return c.json(deps.promoBannerService.getCatalog());
  });

  router.get('/banners/:id/image', (c) => {
    if (!deps.promoBannerService) {
      return c.body(null, 503);
    }
    const id = c.req.param('id').trim();
    if (!isValidBannerId(id)) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه بنر نامعتبر است.' } }, 400);
    }
    const asset = deps.promoBannerService.resolveAsset(id);
    if (!asset) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'تصویر بنر یافت نشد.' } }, 404);
    }
    const buf = fs.readFileSync(asset.filePath);
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': asset.contentType,
        'Content-Length': String(buf.byteLength),
        'Cache-Control': 'private, max-age=120',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  router.post('/banners/custom', async (c) => {
    if (!deps.promoBannerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس بنرها در دسترس نیست.' } }, 503);
    }
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!(file instanceof File)) {
      return c.json({ error: { code: 'MISSING_FILE', message: 'فایل تصویر بنر انتخاب نشده است.' } }, 400);
    }
    try {
      const buf = Buffer.from(await file.arrayBuffer());
      const saved = deps.promoBannerService.saveCustomBannerBuffer(buf);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'banner.custom.upload',
        targetType: 'settings',
        targetId: 'custom',
        ...extractReqMeta(c, trustProxy),
        payload: { sizeBytes: saved.sizeBytes, contentType: saved.contentType },
      });
      return c.json({ ok: true, sizeBytes: saved.sizeBytes, contentType: saved.contentType }, 201);
    } catch (err) {
      return c.json(
        { error: { code: 'UPLOAD_ERROR', message: err instanceof Error ? err.message : 'آپلود بنر ناموفق بود.' } },
        400,
      );
    }
  });

  router.delete('/banners/custom', (c) => {
    if (!deps.promoBannerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس بنرها در دسترس نیست.' } }, 503);
    }
    const removed = deps.promoBannerService.deleteCustomBanner();
    const cur = deps.settingsService.getAll().promo_banners_config;
    if (cur.activeBannerId === 'custom' || cur.referralBannerId === 'custom') {
      deps.settingsService.updateMany(
        {
          promo_banners_config: {
            ...cur,
            activeBannerId: cur.activeBannerId === 'custom' ? 'neon' : cur.activeBannerId,
            referralBannerId: cur.referralBannerId === 'custom' ? 'same' : cur.referralBannerId,
          },
        },
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
    }
    deps.auditService.record({
      adminUserId: c.get('admin').id,
      action: 'banner.custom.delete',
      targetType: 'settings',
      targetId: 'custom',
      ...extractReqMeta(c, trustProxy),
      payload: { removed },
    });
    return c.json({ ok: true, removed });
  });

  router.post('/banners/send', async (c) => {
    if (!deps.promoBannerService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس بنرها در دسترس نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = sendBannerSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'اطلاعات ارسال بنر نامعتبر است.' } }, 400);
    }
    const bannerId: BannerId | undefined =
      parsed.data.bannerId && isValidBannerId(parsed.data.bannerId)
        ? parsed.data.bannerId
        : undefined;
    if (!parsed.data.sendAll && parsed.data.bannerId && !bannerId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه بنر نامعتبر است.' } }, 400);
    }
    const result = await deps.promoBannerService.sendBannersToAdmins({
      bannerId,
      sendAll: parsed.data.sendAll === true,
      caption: parsed.data.caption,
      buttonLabel: parsed.data.buttonLabel,
      chatId: parsed.data.chatId,
    });
    deps.auditService.record({
      adminUserId: c.get('admin').id,
      action: parsed.data.sendAll ? 'banner.send_all' : 'banner.send',
      targetType: 'telegram',
      targetId: parsed.data.sendAll ? 'all' : (bannerId ?? 'active'),
      ...extractReqMeta(c, trustProxy),
      payload: {
        recipients: result.recipients.length,
        sentCount: result.sentCount,
        failedCount: result.failedCount,
      },
    });
    return c.json(result);
  });

  router.post('/telegram/register-webhook', async (c) => {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    const webhookPathSecret = process.env.WEBHOOK_PATH_SECRET?.trim() || '';
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || '';
    const miniappDomain = process.env.MINIAPP_DOMAIN?.trim() || '';
    const publicUrl = process.env.PUBLIC_URL?.trim() || deps.miniappUrl || '';
    const menuLabel = resolveTelegramMenuButtonLabel(deps.settingsService.getAll());

    const result = await registerTelegramWebhookAndMenu({
      botToken,
      miniappDomain,
      publicUrl,
      webhookPathSecret,
      webhookSecret,
      menuLabel,
    });
    const meta = extractReqMeta(c, trustProxy);
    deps.auditService.record({
      adminUserId: c.get('admin').id,
      action: 'telegram.register_webhook',
      targetType: 'telegram_bot',
      targetId: result.webhookUrl || 'webhook',
      ...meta,
      payload: { ok: result.ok, skipped: Boolean(result.skipped), detail: result.detail },
    });
    return c.json(result, result.ok || result.skipped ? 200 : 502);
  });

  router.get('/subscriptions', (c) => {
    const q = c.req.query('q') || undefined;
    const providerKey = c.req.query('providerKey') || undefined;
    const status = c.req.query('status') || undefined;
    const isTrialRaw = c.req.query('isTrial');
    const isTrial = isTrialRaw === 'true' ? true : isTrialRaw === 'false' ? false : undefined;
    const userIdRaw = Number(c.req.query('userId'));
    const userId = Number.isInteger(userIdRaw) && userIdRaw > 0 ? userIdRaw : undefined;
    const expHoursRaw = Number(c.req.query('expiryWindowHours'));
    const expiryWindowHours = Number.isFinite(expHoursRaw) && expHoursRaw > 0 ? expHoursRaw : undefined;
    const minUsageRaw = Number(c.req.query('minUsagePercent'));
    const minUsagePercent = Number.isFinite(minUsageRaw) && minUsageRaw > 0 ? minUsageRaw : undefined;
    const sortByRaw = c.req.query('sortBy');
    const sortBy =
      sortByRaw === 'usage_desc' || sortByRaw === 'expiry_asc' ? sortByRaw : 'newest';
    const limit = Number(c.req.query('limit') ?? 100);
    const offset = Number(c.req.query('offset') ?? 0);
    const listRes = deps.subscriptionService.queryAdminSubscriptions({
      q,
      providerKey,
      status,
      isTrial,
      userId,
      expiryWindowHours,
      minUsagePercent,
      sortBy,
      limit,
      offset,
    });
    return c.json({
      subscriptions: listRes.rows,
      totalMatched: listRes.totalMatched,
      summary: deps.subscriptionService.getAdminSummary(),
    });
  });

  const bulkSubSchema = z.object({
    ids: z.array(z.number().int().positive()).min(1).max(200),
    action: z.enum(['sync', 'enable', 'disable', 'adjust']),
    addDays: z.number().int().min(-365).max(3650).optional(),
    addGb: z.number().min(-1000).max(5000).optional(),
  });

  router.post('/subscriptions/bulk', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = bulkSubSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'پارامتر عملیات گروهی اشتراک‌ها نامعتبر است.' } }, 400);
    }
    const result = await deps.subscriptionService.bulkOperate(
      parsed.data,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return c.json(result);
  });

  router.post('/subscriptions/sync-all', async (c) => {
    try {
      const result = await deps.subscriptionService.syncAllActiveSubscriptions();
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: { code: 'SYNC_ALL_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'همگام‌سازی گروهی ناموفق بود.' } },
        500,
      );
    }
  });

  const updateSubLimitsSchema = z
    .object({
      totalGb: z.number().min(0).max(5000).optional(),
      addGb: z.number().min(-1000).max(5000).optional(),
      totalDays: z.number().int().min(0).max(3650).optional(),
      addDays: z.number().int().min(-365).max(3650).optional(),
      note: z.string().max(300).optional(),
    })
    .refine(
      (d) =>
        d.totalGb !== undefined ||
        d.addGb !== undefined ||
        d.totalDays !== undefined ||
        d.addDays !== undefined ||
        d.note !== undefined,
      { message: 'حداقل یک فیلد برای ویرایش باید مشخص شود.' },
    );

  router.patch('/subscriptions/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = updateSubLimitsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'INVALID_PAYLOAD', message: parsed.error.issues[0]?.message ?? 'اطلاعات ویرایش نامعتبر است.' } },
        400,
      );
    }
    try {
      const subId = parsePositiveId(c.req.param('id'));
      if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
      const sub = await deps.subscriptionService.updateSubscriptionLimits(
        subId,
        parsed.data,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return sub
        ? c.json({ subscription: sub })
        : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'UPDATE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'ویرایش اشتراک ناموفق بود.' } },
        422,
      );
    }
  });

  router.post('/subscriptions/:id/sync', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const sub = await deps.subscriptionService.syncSubscriptionById(subId);
      return sub
        ? c.json({ subscription: sub })
        : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'SYNC_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'همگام‌سازی ناموفق بود.' } },
        422,
      );
    }
  });

  router.post('/subscriptions/:id/toggle', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== 'boolean') {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'وضعیت فعال/غیرفعال نامعتبر است.' } }, 400);
    }
    try {
      const sub = await deps.subscriptionService.setSubscriptionEnabled(
        subId,
        body.enabled,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return sub
        ? c.json({ subscription: sub })
        : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'TOGGLE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'تغییر وضعیت ناموفق بود.' } },
        422,
      );
    }
  });

  router.post('/subscriptions/:id/reset-usage', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const sub = await deps.subscriptionService.resetSubscriptionUsage(
        subId,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return sub
        ? c.json({ subscription: sub })
        : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'RESET_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'ریست حجم ناموفق بود.' } },
        422,
      );
    }
  });

  router.post('/subscriptions/:id/reset-link', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const sub = await deps.subscriptionService.revokeSubscriptionLinkAdmin(
        subId,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return sub
        ? c.json({ subscription: sub })
        : c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'RESET_LINK_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'صدور لینک جدید ناموفق بود.' } },
        422,
      );
    }
  });

  router.post('/subscriptions/:id/resend', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    const sub = deps.subscriptionService.getById(subId);
    if (!sub) return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
    const sent = await deps.notifierService.deliverSubscriptionToUser(
      sub.userId,
      {
        orderId: sub.orderId,
        productId: sub.productId,
        label: sub.label,
        subscriptionUrl: sub.subscriptionUrl,
        providerKey: sub.providerKey,
        isTrial: sub.isTrial,
      },
      '📦 اطلاعات اشتراک شما توسط پشتیبانی ارسال شد:',
      undefined,
      true,
    );
    if (sent) {
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'subscription.resend',
        targetType: 'subscription',
        targetId: String(subId),
        ...meta,
      });
    }
    return c.json({ sent });
  });

  router.post('/subscriptions/:id/rollback-renewal', async (c) => {
    if (!deps.instantDeliveryService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تحویل آنی در دسترس نیست.' } }, 503);
    }
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const res = await deps.instantDeliveryService.rollbackSubscriptionLastRenewal(
        subId,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return c.json(res);
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404 | 409 | 422);
      }
      return c.json(
        { error: { code: 'ROLLBACK_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'بازگردانی تمدید ناموفق بود.' } },
        502,
      );
    }
  });

  router.get('/subscriptions/:id/qr', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    const sub = deps.subscriptionService.getById(subId);
    if (!sub || !sub.subscriptionUrl) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'لینک اشتراک یافت نشد.' } }, 404);
    }
    const png = await QRCode.toBuffer(sub.subscriptionUrl, { width: 320, margin: 2 });
    return new Response(new Uint8Array(png), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store, private',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  const resolveSanaeiSubAdapter = (subId: number) => {
    const sub = deps.subscriptionService.getById(subId);
    if (!sub) return null;
    if (deps.registry.has(sub.providerKey)) {
      const reg = deps.registry.get(sub.providerKey).unwrapAdapter();
      if (reg instanceof SanaeiAdapter) {
        return { sub, adapter: reg };
      }
      throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
    }
    if (deps.panelManagerService) {
      return { sub, adapter: deps.panelManagerService.getSanaeiAdapterByKey(sub.providerKey) };
    }
    throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
  };

  router.get('/subscriptions/:id/sanaei-details', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const resolved = resolveSanaeiSubAdapter(subId);
      if (!resolved) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
      }
      const diagnostics = await resolved.adapter.getClientDiagnostics(resolved.sub.upstreamId);
      if (!diagnostics) {
        return c.json({ error: { code: 'UPSTREAM_NOT_FOUND', message: 'کلاینت در پنل بالادست یافت نشد.' } }, 404);
      }
      return c.json({ diagnostics });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        { error: { code: 'DIAGNOSTICS_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'دریافت جزئیات کلاینت ناموفق بود.' } },
        502,
      );
    }
  });

  router.post('/subscriptions/:id/sanaei/clear-ips', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    try {
      const resolved = resolveSanaeiSubAdapter(subId);
      if (!resolved) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
      }
      await resolved.adapter.clearClientIps(resolved.sub.upstreamId);
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'subscription.sanaei_clear_ips',
        targetType: 'subscription',
        targetId: String(subId),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        payload: { providerKey: resolved.sub.providerKey, upstreamId: resolved.sub.upstreamId },
      });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        { error: { code: 'CLEAR_IPS_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'پاک‌سازی IPهای ثبت‌شده ناموفق بود.' } },
        502,
      );
    }
  });

  const blockHwidSchema = z.object({ blocked: z.boolean() });

  router.post('/subscriptions/:id/sanaei/hwids/:hwidId/block', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    const hwidId = c.req.param('hwidId')?.trim();
    if (!subId || !hwidId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک یا دستگاه نامعتبر است.' } }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = blockHwidSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'وضعیت مسدودیت دستگاه نامعتبر است.' } }, 400);
    }
    try {
      const resolved = resolveSanaeiSubAdapter(subId);
      if (!resolved) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
      }
      await resolved.adapter.setClientHwidBlocked(resolved.sub.upstreamId, hwidId, parsed.data.blocked);
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'subscription.sanaei_hwid_block',
        targetType: 'subscription',
        targetId: String(subId),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        payload: { hwidId, blocked: parsed.data.blocked },
      });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        { error: { code: 'HWID_BLOCK_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'تغییر وضعیت دستگاه ناموفق بود.' } },
        502,
      );
    }
  });

  router.delete('/subscriptions/:id/sanaei/hwids/:hwidId', async (c) => {
    const subId = parsePositiveId(c.req.param('id'));
    const hwidId = c.req.param('hwidId')?.trim();
    if (!subId || !hwidId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک یا دستگاه نامعتبر است.' } }, 400);
    }
    try {
      const resolved = resolveSanaeiSubAdapter(subId);
      if (!resolved) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک یافت نشد.' } }, 404);
      }
      await resolved.adapter.deleteClientHwid(resolved.sub.upstreamId, hwidId);
      const meta = extractReqMeta(c, trustProxy);
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'subscription.sanaei_hwid_delete',
        targetType: 'subscription',
        targetId: String(subId),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        payload: { hwidId },
      });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 404);
      }
      return c.json(
        { error: { code: 'HWID_DELETE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'حذف دستگاه ناموفق بود.' } },
        502,
      );
    }
  });

  router.get('/orders', (c) => {
    const status = c.req.query('status') || undefined;
    const orderType = c.req.query('orderType') || undefined;
    const paymentMethod = c.req.query('paymentMethod') || undefined;
    const providerKey = c.req.query('providerKey') || undefined;
    const userIdRaw = Number(c.req.query('userId'));
    const userId = Number.isInteger(userIdRaw) && userIdRaw > 0 ? userIdRaw : undefined;
    const q = c.req.query('q') || undefined;
    const limit = Number(c.req.query('limit') ?? 80);
    const offset = Number(c.req.query('offset') ?? 0);
    return c.json(
      deps.orderService.listAdminOrders({
        status,
        orderType,
        paymentMethod,
        providerKey,
        userId,
        q,
        limit,
        offset,
      }),
    );
  });

  router.get('/orders/:id', (c) => {
    const orderId = Number(c.req.param('id'));
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه سفارش نامعتبر است.' } }, 400);
    }
    const detail = deps.orderService.getAdminOrderDetail(orderId);
    return detail
      ? c.json({ detail })
      : c.json({ error: { code: 'NOT_FOUND', message: 'سفارش یافت نشد.' } }, 404);
  });

  router.post('/orders/:id/resend', async (c) => {
    const orderId = parsePositiveId(c.req.param('id'));
    if (!orderId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه سفارش نامعتبر است.' } }, 400);
    const detail = deps.orderService.getAdminOrderDetail(orderId);
    if (!detail || !detail.subscription || detail.order.status !== 'completed') {
      return c.json({ error: { code: 'NOT_DELIVERABLE', message: 'این سفارش قابل ارسال مجدد نیست.' } }, 409);
    }
    const sent = await deps.notifierService.deliverSubscriptionToUser(
      detail.order.userId,
      detail.subscription,
      detail.order.orderType === 'renew' ? '🔄 اطلاعات اشتراک تمدیدشده شما:' : undefined,
      detail.order.id,
      true,
    );
    return c.json({ sent });
  });

  router.post('/orders/:id/retry', async (c) => {
    const orderId = parsePositiveId(c.req.param('id'));
    if (!orderId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه سفارش نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsedBody = retryOrderBodySchema.safeParse(body ?? {});
    if (parsedBody.success && parsedBody.data.desiredUsername?.trim()) {
      try {
        deps.orderService.updateDesiredUsername(
          orderId,
          parsedBody.data.desiredUsername,
          c.get('admin').id,
          extractReqMeta(c, trustProxy),
        );
      } catch (err) {
        return c.json(
          { error: { code: 'INVALID_USERNAME', message: err instanceof Error ? scrubSecretString(err.message) : 'نام کاربری نامعتبر است.' } },
          400,
        );
      }
    }
    const res = await deps.provisioningService.executeOrder(orderId);
    if (res.outcome === 'completed') {
      await deps.notifierService.deliverSubscriptionToUser(
        res.order.userId,
        res.subscription,
        undefined,
        res.order.id,
      );
      return c.json({ outcome: 'completed', subscription: res.subscription });
    }
    if (res.outcome === 'not_claimable') {
      return c.json({ error: { code: 'NOT_RETRYABLE', message: 'این سفارش در وضعیت قابل تلاش مجدد نیست.' } }, 409);
    }
    return c.json({ outcome: 'failed', error: scrubSecretString(res.error) }, 422);
  });

  router.post('/orders/:id/refund', async (c) => {
    const admin = c.get('admin');
    const orderId = parsePositiveId(c.req.param('id'));
    if (!orderId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه سفارش نامعتبر است.' } }, 400);
    const res = deps.orderService.refundFailedOrder(orderId, admin.id, extractReqMeta(c, trustProxy));
    if (res.outcome === 'not_refundable') {
      return c.json({ error: { code: 'NOT_REFUNDABLE', message: 'این سفارش قابل بازگشت وجه نیست.' } }, 409);
    }
    await deps.notifierService.notifyOrderRefunded({
      order: res.order,
      newBalanceToman: res.walletBalanceAfter,
      reason: res.order.lastError,
      auto: false,
    });
    return c.json({ outcome: 'refunded', order: res.order, walletBalanceAfter: res.walletBalanceAfter });
  });

  router.get('/receipts', (c) => {
    const statusParam = c.req.query('status');
    const status =
      statusParam === 'pending' || statusParam === 'approved' || statusParam === 'rejected'
        ? statusParam
        : undefined;
    const instantFilterRaw = c.req.query('instantFilter');
    const instantFilter =
      instantFilterRaw === 'instant_pending' || instantFilterRaw === 'manual_pending'
        ? instantFilterRaw
        : undefined;
    const limit = Number(c.req.query('limit') ?? 100);
    const offset = Number(c.req.query('offset') ?? 0);
    const q = c.req.query('q') || undefined;
    const rows = deps.receiptService.listReceipts(status, limit, offset, q, { instantFilter });
    const enriched = rows.map((row) => ({
      ...row,
      duplicates: deps.receiptService.findDuplicateIndicators(row.receipt),
    }));
    return c.json({
      receipts: enriched,
      counts: deps.receiptService.countByStatus(),
    });
  });

  router.get('/receipts/:id/impact', (c) => {
    const receiptId = parsePositiveId(c.req.param('id'));
    if (!receiptId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه رسید نامعتبر است.' } }, 400);
    if (deps.instantDeliveryService) {
      const impact = deps.instantDeliveryService.computeReceiptImpact(receiptId);
      if (!impact) return c.json({ error: { code: 'NOT_FOUND', message: 'رسید یافت نشد.' } }, 404);
      return c.json({ impact });
    }
    const r = deps.receiptService.getById(receiptId);
    if (!r) return c.json({ error: { code: 'NOT_FOUND', message: 'رسید یافت نشد.' } }, 404);
    return c.json({
      impact: {
        receiptId: r.id,
        purpose: r.purpose,
        status: r.status,
        instantProvisioned: r.instantProvisioned === 1,
        provisionalWalletCreditToman: r.provisionalWalletCreditToman,
        userWalletBalance: deps.userService.getById(r.userId)?.walletBalance ?? 0,
        userInstantBlocked: false,
        enforcementStatus: r.enforcementStatus,
        duplicates: deps.receiptService.findDuplicateIndicators(r),
        linkedOrder: null,
        linkedSubscription: null,
        downstreamWalletOrders: [],
        savedEnforcement: null,
      },
    });
  });

  const enforceSchema = z.object({
    mode: z.enum(['auto_revoke', 'manual_resolved']),
    restrictUserInstant: z.boolean().optional(),
    note: z.string().max(300).optional(),
  });

  router.post('/receipts/:id/enforce', async (c) => {
    const receiptId = parsePositiveId(c.req.param('id'));
    if (!receiptId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه رسید نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = enforceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'درخواست اعمال وضعیت رسید نامعتبر است.' } }, 400);
    }
    const admin = c.get('admin');
    const meta = extractReqMeta(c, trustProxy);
    const existing = deps.receiptService.getById(receiptId);
    if (!existing) return c.json({ error: { code: 'NOT_FOUND', message: 'رسید یافت نشد.' } }, 404);
    if (existing.status !== 'rejected') {
      return c.json({ error: { code: 'NOT_REJECTED', message: 'فقط رسیدهای ردشده قابل اعمال جبران یا بستن دستی هستند.' } }, 409);
    }

    if (parsed.data.mode === 'manual_resolved') {
      deps.receiptService.markManualResolved(
        receiptId,
        admin.id,
        parsed.data.note,
        meta,
      );
      if (parsed.data.restrictUserInstant) {
        deps.userService.setInstantDeliveryBlocked(
          existing.userId,
          true,
          parsed.data.note || `Blocked on manual resolution of receipt #${receiptId}`,
          admin.id,
          meta,
        );
      }
      return c.json({
        ok: true,
        receipt: deps.receiptService.getById(receiptId),
      });
    }

    if (!deps.instantDeliveryService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تحویل آنی در دسترس نیست.' } }, 503);
    }
    const enforcement = await deps.instantDeliveryService.enforceRejectedReceipt({
      receiptId,
      adminUserId: admin.id,
      mode: 'auto_revoke',
      restrictUserInstant: parsed.data.restrictUserInstant,
      rejectionReason: parsed.data.note,
      meta,
    });
    return c.json({
      ok: true,
      enforcement,
      receipt: deps.receiptService.getById(receiptId),
    });
  });

  const batchApproveSchema = z.object({
    receiptIds: z.array(z.number().int().positive()).min(1).max(100),
  });

  router.post('/receipts/batch-approve', async (c) => {
    const admin = c.get('admin');
    const body = await c.req.json().catch(() => null);
    const parsed = batchApproveSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'لیست شناسه‌های رسید نامعتبر است.' } }, 400);
    }
    const meta = extractReqMeta(c, trustProxy);
    const uniqueIds = Array.from(new Set(parsed.data.receiptIds));
    let approved = 0;
    let skipped = 0;
    let failed = 0;
    const results: Array<{ receiptId: number; outcome: string; provisioningOutcome?: string }> = [];

    for (const receiptId of uniqueIds) {
      try {
        const res = deps.receiptService.reviewReceipt({
          receiptId,
          decision: 'approved',
          adminUserId: admin.id,
          via: 'web',
          ...meta,
        });
        if (res.outcome === 'already_processed' || !res.receipt) {
          skipped += 1;
          results.push({ receiptId, outcome: 'already_processed' });
          continue;
        }
        approved += 1;
        await deps.notifierService.syncReviewedReceiptMessages(
          res.adminMessages,
          res.receipt,
          'approved',
          'web',
          admin.username,
        );
        if (res.receipt.purpose === 'wallet_topup') {
          await deps.notifierService.notifyUserText(
            res.receipt.userId,
            `✅ رسید #${res.receipt.id} تایید نهایی شد و کیف پول شما شارژ گردید.`,
          );
        } else if (res.order && res.order.isProvisional === 1 && res.order.status === 'completed') {
          await deps.notifierService.notifyUserText(
            res.receipt.userId,
            `✅ رسید #${res.receipt.id} تایید نهایی شد و سرویس شما به‌صورت قطعی فعال ماند.`,
          );
        }
        let provisioningOutcome: string | undefined;
        if (res.order && res.order.status === 'paid_provisioning') {
          const prov = await deps.provisioningService.executeOrder(res.order.id);
          provisioningOutcome = prov.outcome;
          if (prov.outcome === 'completed') {
            await deps.notifierService.deliverSubscriptionToUser(
              res.order.userId,
              prov.subscription,
              res.order.orderType === 'renew'
                ? '✅ رسید تایید و اشتراک شما تمدید شد.'
                : '✅ رسید تایید و اشتراک شما فعال شد.',
              res.order.id,
            );
          } else if (prov.outcome === 'failed') {
            const failRes = await handlePaidOrderProvisionFailure(
              {
                orderService: deps.orderService,
                notifierService: deps.notifierService,
              },
              {
                order: prov.order,
                failureKind: prov.failureKind,
                reasonCode: prov.reasonCode,
                error: prov.error,
                source: 'web_receipt',
                allowAutoRefund: true,
              },
            );
            if (failRes.refunded) provisioningOutcome = 'refunded';
          }
        }
        void deps.receiptArchiveService.archiveReceipt(res.receipt.id);
        results.push({ receiptId, outcome: 'approved', provisioningOutcome });
      } catch {
        failed += 1;
        results.push({ receiptId, outcome: 'failed' });
      }
    }

    return c.json({
      total: uniqueIds.length,
      approved,
      skipped,
      failed,
      results,
    });
  });

  router.get('/receipts/:id/image', (c) => {
    const receiptId = parsePositiveId(c.req.param('id'));
    if (!receiptId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه رسید نامعتبر است.' } }, 400);
    const imgPath = deps.receiptService.getReceiptImagePath(receiptId);
    if (!imgPath) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'تصویر رسید یافت نشد.' } }, 404);
    }
    const buf = fs.readFileSync(imgPath);
    const ext = imgPath.endsWith('.png')
      ? 'image/png'
      : imgPath.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': ext,
        'Cache-Control': 'no-store, private',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  router.post('/receipts/:id/review', async (c) => {
    const admin = c.get('admin');
    const receiptId = parsePositiveId(c.req.param('id'));
    if (!receiptId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه رسید نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'داده‌های بررسی رسید نامعتبر است.' } }, 400);
    }

    const meta = extractReqMeta(c, trustProxy);
    const settings = deps.settingsService.getAll();
    const effectiveEnforcement = parsed.data.enforcementMode ?? 'auto_revoke';
    const shouldRestrict =
      parsed.data.decision === 'rejected'
        ? (parsed.data.restrictUserInstant ?? settings.instant_delivery_auto_restrict_on_reject)
        : false;

    let res: ReturnType<typeof deps.receiptService.reviewReceipt>;
    try {
      res = deps.receiptService.reviewReceipt({
        receiptId,
        decision: parsed.data.decision,
        adminUserId: admin.id,
        via: 'web',
        rejectionReason: parsed.data.rejectionReason,
        approvedAmountToman: parsed.data.approvedAmountToman,
        enforcementMode: effectiveEnforcement,
        restrictUserInstant: shouldRestrict,
        ...meta,
      });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json(
          { error: { code: err.code, message: err.message } },
          err.status as 400 | 401 | 403 | 404 | 409 | 422,
        );
      }
      throw err;
    }

    if (res.outcome === 'already_processed') {
      return c.json({ outcome: 'already_processed' }, 409);
    }

    let enforcement: Record<string, unknown> | undefined;
    if (res.receipt) {
      await deps.notifierService.syncReviewedReceiptMessages(
        res.adminMessages,
        res.receipt,
        res.receipt.status as 'approved' | 'rejected',
        'web',
        admin.username,
      );

      const admCfg = deps.settingsService.getAll();
      const admCurr = escapeTelegramHtml(admCfg.currency_label?.trim() || 'تومان');
      if (res.underpaid && res.receipt.approvedAmountToman) {
        const shortfall = res.provisionalUnderpaidShortfallToman ?? 0;
        const msg =
          shortfall > 0
            ? `⚠️ رسید #${res.receipt.id} با مبلغ تعدیل‌شده <b>${res.receipt.approvedAmountToman.toLocaleString('fa-IR')} ${admCurr}</b> تایید شد؛ به دلیل فعال بودن سرویس تحویل‌آنی، مبلغ موجود کسر و <b>${shortfall.toLocaleString('fa-IR')} ${admCurr}</b> کسری برای پیگیری ثبت گردید.`
            : `💳 رسید #${res.receipt.id} با مبلغ تعدیل‌شده <b>${res.receipt.approvedAmountToman.toLocaleString('fa-IR')} ${admCurr}</b> تایید و به کیف پول شما واریز شد (به دلیل کمتر بودن از مبلغ سفارش، سفارش ثبت نشد).`;
        await deps.notifierService.notifyUserText(res.receipt.userId, msg);
      } else if (parsed.data.decision === 'rejected') {
        let enforceMsg = '';
        if (deps.instantDeliveryService && res.receipt.instantProvisioned === 1) {
          const enf = await deps.instantDeliveryService.enforceRejectedReceipt({
            receiptId: res.receipt.id,
            adminUserId: admin.id,
            mode: effectiveEnforcement,
            restrictUserInstant: shouldRestrict,
            rejectionReason: parsed.data.rejectionReason,
            meta,
          });
          enforcement = enf as unknown as Record<string, unknown>;
          if (enf.disabledSubscriptionIds.length > 0 || enf.rolledBackSubscriptionIds.length > 0) {
            enforceMsg = '\n⛔ سرویس موقت غیرفعال/برگردانده شد.';
          }
          if (enf.clawedBackWalletToman > 0) {
            enforceMsg += `\n💳 مبلغ ${enf.clawedBackWalletToman.toLocaleString('fa-IR')} ${admCurr} اعتبار تاییدنشده از کیف پول کسر شد.`;
          }
        }
        const rawReject = (admCfg.bot_texts.receipt_rejected_default || '❌ رسید #{receiptId} رد شد.')
          .replace(/\{receiptId\}/g, String(res.receipt.id));
        await deps.notifierService.notifyUserText(
          res.receipt.userId,
          `${escapeTelegramHtml(rawReject)}${res.receipt.rejectionReason ? `\nدلیل: ${escapeTelegramHtml(res.receipt.rejectionReason)}` : ''}${enforceMsg}`,
        );
      } else if (res.receipt.purpose === 'wallet_topup') {
        const rawTopupOk = (
          admCfg.bot_texts.receipt_approved_topup ||
          '✅ رسید #{receiptId} تایید نهایی شد و کیف پول شما شارژ گردید.'
        ).replace(/\{receiptId\}/g, String(res.receipt.id));
        await deps.notifierService.notifyUserText(
          res.receipt.userId,
          escapeTelegramHtml(rawTopupOk),
        );
      } else if (res.order && res.order.isProvisional === 1 && res.order.status === 'completed') {
        const rawOrderOk = (
          admCfg.bot_texts.receipt_approved_instant_order ||
          '✅ رسید #{receiptId} تایید نهایی شد و سرویس شما به‌صورت قطعی فعال ماند.'
        ).replace(/\{receiptId\}/g, String(res.receipt.id));
        await deps.notifierService.notifyUserText(
          res.receipt.userId,
          escapeTelegramHtml(rawOrderOk),
        );
      }
    }

    let provisioningOutcome: string | undefined;
    if (res.order && res.order.status === 'paid_provisioning') {
      const prov = await deps.provisioningService.executeOrder(res.order.id);
      provisioningOutcome = prov.outcome;
      if (prov.outcome === 'completed') {
        await deps.notifierService.deliverSubscriptionToUser(
          res.order.userId,
          prov.subscription,
          res.order.orderType === 'renew'
            ? '✅ رسید تایید و اشتراک شما تمدید شد.'
            : '✅ رسید تایید و اشتراک شما فعال شد.',
          res.order.id,
        );
      } else if (prov.outcome === 'failed') {
        const failRes = await handlePaidOrderProvisionFailure(
          {
            orderService: deps.orderService,
            notifierService: deps.notifierService,
          },
          {
            order: prov.order,
            failureKind: prov.failureKind,
            reasonCode: prov.reasonCode,
            error: prov.error,
            source: 'web_receipt',
            allowAutoRefund: true,
          },
        );
        if (failRes.refunded) {
          provisioningOutcome = 'refunded';
        }
      } else {
        await deps.notifierService.alertAdminsProvisionFailure(
          res.order.id,
          res.order.userId,
          'Not claimable',
        );
      }
    }

    if (res.receipt) {
      void deps.receiptArchiveService.archiveReceipt(res.receipt.id);
    }

    return c.json({
      outcome: res.outcome,
      underpaid: res.underpaid,
      provisionalUnderpaidShortfallToman: res.provisionalUnderpaidShortfallToman ?? 0,
      receipt: deps.receiptService.getById(receiptId) ?? res.receipt,
      provisioningOutcome,
      enforcement,
    });
  });

  router.post('/catalog/quote', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = catalogQuoteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'مقادیر تایم‌اوت یا تلاش مجدد نامعتبر است.' } }, 400);
    }
    try {
      const quote = deps.pricingService.quoteOrder(parsed.data);
      return c.json({ quote });
    } catch (err) {
      const message = err instanceof AppError ? err.message : err instanceof Error ? scrubSecretString(err.message) : 'Invalid parameters';
      return c.json({ error: { code: 'QUOTE_ERROR', message } }, 400);
    }
  });

  router.get('/cards', (c) => {
    if (!deps.cardPoolService) {
      return c.json({ cards: [] });
    }
    return c.json({ cards: deps.cardPoolService.listCards() });
  });

  router.post('/cards', async (c) => {
    if (!deps.cardPoolService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'Card pool unavailable' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = createCardSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر تنظیمات نامعتبر است. فیلدهای عددی یا متن‌ها را بررسی کنید.' } }, 400);
    }
    const card = deps.cardPoolService.createCard(
      parsed.data,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return c.json({ card }, 201);
  });

  router.put('/cards/:id', async (c) => {
    if (!deps.cardPoolService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'Card pool unavailable' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کارت نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = createCardSchema.partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر تنظیمات نامعتبر است. فیلدهای عددی یا متن‌ها را بررسی کنید.' } }, 400);
    }
    const card = deps.cardPoolService.updateCard(
      id,
      parsed.data,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return card ? c.json({ card }) : c.json({ error: { code: 'NOT_FOUND', message: 'Card not found' } }, 404);
  });

  router.delete('/cards/:id', (c) => {
    if (!deps.cardPoolService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'Card pool unavailable' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کارت نامعتبر است.' } }, 400);
    const ok = deps.cardPoolService.deleteCard(id, c.get('admin').id, extractReqMeta(c, trustProxy));
    return ok ? c.json({ deleted: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'Card not found' } }, 404);
  });

  router.post('/receipts/retry-failed-archives', async (c) => {
    const result = await deps.receiptArchiveService.retryFailed({
      adminUserId: c.get('admin').id,
      meta: extractReqMeta(c, trustProxy),
    });
    return c.json(result);
  });

  router.post('/receipts/:id/retry-archive', async (c) => {
    const receiptId = parsePositiveId(c.req.param('id'));
    if (!receiptId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه رسید نامعتبر است.' } }, 400);
    const result = await deps.receiptArchiveService.retryFailed({
      receiptId,
      adminUserId: c.get('admin').id,
      meta: extractReqMeta(c, trustProxy),
    });
    return c.json(result);
  });

  router.get('/catalog', (c) => {
    const products = deps.catalogService.listCatalog(false).map((p) => ({
      ...p,
      variants: p.variants.map((v) => ({
        id: v.id,
        productId: v.productId,
        name: v.name,
        trafficGb: v.trafficGb,
        durationDays: v.durationDays,
        priceToman: v.priceToman,
        rawPriceToman: v.rawPriceToman,
        inheritPrice: v.inheritPrice,
        costPriceToman: v.costPriceToman,
        rawCostPriceToman: v.rawCostPriceToman,
        inheritCost: v.inheritCost,
        upstreamParams: v.solidlayerParams,
        sortOrder: v.sortOrder,
        isActive: v.isActive,
      })),
    }));
    const panelPricing = deps.panelManagerService?.getPanelPricingMap() ?? {};
    return c.json({ products, panelPricing });
  });

  router.post('/products', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createProductSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر محصول نامعتبر است. محدوده‌ها و فیلدهای الزامی را بررسی کنید.' } }, 400);
    }
    try {
      return c.json(
        { product: deps.catalogService.createProduct(parsed.data, c.get('admin').id) },
        201,
      );
    } catch (err) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? scrubSecretString(err.message) : 'اطلاعات محصول نامعتبر است.' } },
        400,
      );
    }
  });

  router.put('/products/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه محصول نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = createProductSchema.partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر ویرایش محصول نامعتبر است.' } }, 400);
    }
    try {
      const product = deps.catalogService.updateProduct(
        id,
        parsed.data,
        c.get('admin').id,
      );
      return product
        ? c.json({ product })
        : c.json({ error: { code: 'NOT_FOUND', message: 'محصول یافت نشد.' } }, 404);
    } catch (err) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? scrubSecretString(err.message) : 'اطلاعات محصول نامعتبر است.' } },
        400,
      );
    }
  });

  router.delete('/products/:id', (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه محصول نامعتبر است.' } }, 400);
    const ok = deps.catalogService.deleteProduct(
      id,
      c.get('admin').id,
    );
    return ok ? c.json({ ok: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'محصول یافت نشد.' } }, 404);
  });

  router.post('/variants', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && body.upstreamParams && !body.solidlayerParams) {
      body.solidlayerParams = body.upstreamParams;
    }
    const parsed = createVariantSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر تعرفه نامعتبر است (حجم، مدت و قیمت باید صحیح باشند).' } }, 400);
    }
    try {
      return c.json(
        { variant: deps.catalogService.createVariant(parsed.data, c.get('admin').id) },
        201,
      );
    } catch (err) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? scrubSecretString(err.message) : 'اطلاعات تعرفه نامعتبر است.' } },
        400,
      );
    }
  });

  router.put('/variants/:id', async (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه تعرفه نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && body.upstreamParams && !body.solidlayerParams) {
      body.solidlayerParams = body.upstreamParams;
    }
    const parsed = createVariantSchema.omit({ productId: true }).partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر ویرایش تعرفه نامعتبر است.' } }, 400);
    }
    const variant = deps.catalogService.updateVariant(
      id,
      parsed.data,
      c.get('admin').id,
    );
    return variant ? c.json({ variant }) : c.json({ error: { code: 'NOT_FOUND', message: 'تعرفه یافت نشد.' } }, 404);
  });

  router.delete('/variants/:id', (c) => {
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه تعرفه نامعتبر است.' } }, 400);
    const ok = deps.catalogService.deleteVariant(
      id,
      c.get('admin').id,
    );
    return ok ? c.json({ ok: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'تعرفه یافت نشد.' } }, 404);
  });

  const bulkPriceSchema = z.object({
    scopeType: z.enum(['all', 'provider', 'product']),
    providerKey: z.string().optional(),
    productId: z.number().int().positive().optional(),
    multiplier: z.number().positive().max(20),
    roundStepToman: z.number().int().min(1).max(1_000_000).default(1000),
    applyToVariants: z.boolean().default(true),
    applyToCustomRates: z.boolean().default(false),
    previewOnly: z.boolean().default(true),
  });

  router.post('/catalog/bulk-price', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = bulkPriceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'پارامترهای تغییر ضریبی قیمت نامعتبر است.' } }, 400);
    }
    try {
      const result = deps.catalogService.bulkMultiplyPrices(parsed.data, c.get('admin').id);
      return c.json({ result });
    } catch (err) {
      return c.json(
        { error: { code: 'BULK_PRICE_ERROR', message: err instanceof Error ? scrubSecretString(err.message) : 'خطا در محاسبه قیمت‌ها.' } },
        400,
      );
    }
  });

  router.get('/users', (c) => {
    const q = c.req.query('q');
    const filterRaw = c.req.query('filter');
    const filter =
      filterRaw === 'banned' ||
      filterRaw === 'has_subs' ||
      filterRaw === 'active_subs' ||
      filterRaw === 'tg_admins' ||
      filterRaw === 'bot_blocked' ||
      filterRaw === 'has_pending_ticket' ||
      filterRaw === 'zero_orders' ||
      filterRaw === 'trial_no_purchase' ||
      filterRaw === 'instant_blocked' ||
      filterRaw === 'has_rejected_receipt'
        ? filterRaw
        : 'all';
    const minBalanceRaw = c.req.query('minBalance');
    const minSpentRaw = c.req.query('minSpent');
    const sortByRaw = c.req.query('sortBy');
    const sortBy =
      sortByRaw === 'walletBalance' || sortByRaw === 'spent' || sortByRaw === 'ordersCount'
        ? sortByRaw
        : 'createdAt';
    const sortDir = c.req.query('sortDir') === 'asc' ? 'asc' : 'desc';
    const limit = Number(c.req.query('limit') ?? 100);
    const offset = Number(c.req.query('offset') ?? 0);
    const result = deps.userService.searchUsersAdvanced({
      q,
      filter,
      minBalance: minBalanceRaw !== undefined && minBalanceRaw !== '' ? Number(minBalanceRaw) : undefined,
      minSpent: minSpentRaw !== undefined && minSpentRaw !== '' ? Number(minSpentRaw) : undefined,
      providerKey: c.req.query('providerKey') || undefined,
      sortBy,
      sortDir,
      limit,
      offset,
    });
    return c.json(result);
  });

  const bulkUsersSchema = z.object({
    userIds: z.array(z.number().int().positive()).min(1).max(500),
    action: z.enum(['ban', 'unban', 'wallet_adjust', 'dm']),
    reason: z.string().max(240).optional(),
    deltaToman: z.number().int().refine((n) => n !== 0).optional(),
    messageText: z.string().min(1).max(4000).optional(),
  });

  router.post('/users/bulk', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = bulkUsersSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'اطلاعات عملیات گروهی کاربران نامعتبر است.' } }, 400);
    }
    const adminId = c.get('admin').id;
    const meta = extractReqMeta(c, trustProxy);
    const uniqueIds = Array.from(new Set(parsed.data.userIds));
    let succeeded = 0;
    let failed = 0;
    const errors: Array<{ userId: number; message: string }> = [];

    if (parsed.data.action === 'wallet_adjust') {
      if (!parsed.data.deltaToman || !parsed.data.reason?.trim()) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مبلغ تغییر و دلیل الزامی است.' } }, 400);
      }
      const batchKey = crypto.randomUUID();
      for (const uid of uniqueIds) {
        try {
          deps.walletService.adminAdjustBalance({
            userId: uid,
            deltaToman: parsed.data.deltaToman,
            reason: parsed.data.reason.trim(),
            adminUserId: adminId,
            idempotencyKey: `bulk-w:${batchKey}:${uid}`,
            ...meta,
          });
          succeeded += 1;
        } catch (err) {
          failed += 1;
          if (errors.length < 10) {
            errors.push({ userId: uid, message: err instanceof Error ? scrubSecretString(err.message) : 'Wallet adjust failed' });
          }
        }
      }
    } else if (parsed.data.action === 'ban' || parsed.data.action === 'unban') {
      const isBan = parsed.data.action === 'ban';
      for (const uid of uniqueIds) {
        try {
          deps.userService.setBanStatus(uid, isBan, parsed.data.reason?.trim() || null, adminId, meta);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          if (errors.length < 10) {
            errors.push({ userId: uid, message: err instanceof Error ? scrubSecretString(err.message) : 'Ban update failed' });
          }
        }
      }
    } else if (parsed.data.action === 'dm') {
      if (!parsed.data.messageText?.trim()) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'متن پیام الزامی است.' } }, 400);
      }
      const msgText = parsed.data.messageText.trim();
      for (const uid of uniqueIds) {
        try {
          await deps.notifierService.notifyUserText(uid, msgText);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          if (errors.length < 10) {
            errors.push({ userId: uid, message: err instanceof Error ? scrubSecretString(err.message) : 'DM failed' });
          }
        }
      }
      deps.auditService.record({
        adminUserId: adminId,
        action: 'user.bulk_dm',
        targetType: 'user',
        targetId: `${uniqueIds.length}`,
        ...meta,
        payload: { userCount: uniqueIds.length, succeeded, failed },
      });
    }

    return c.json({ total: uniqueIds.length, succeeded, failed, errors });
  });

  router.get('/users/:id', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const user = deps.userService.getById(userId);
    if (!user) return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
    const subscriptions = (await deps.subscriptionService.listUserSubscriptions(userId)).map((sub) => {
      const reg = deps.registry.has(sub.providerKey) ? deps.registry.get(sub.providerKey) : null;
      const adapterType = reg?.capabilities.adapterType ?? '';
      return {
        ...sub,
        canDisable: Boolean(reg),
        canResetUsage: Boolean(reg),
        canRevoke: Boolean(sub.supportsResetLink),
        canUpdateLimits: Boolean(reg),
        isSanaei: adapterType === 'sanaei',
      };
    });
    const transactions = deps.walletService.listTransactions(userId, 50, 0);
    const rawOrders = deps.orderService.listByUser(userId, 50);
    const orders = rawOrders.map((o) => {
      let canRollbackRenewal = false;
      if (o.orderType === 'renew' && o.status === 'completed' && o.renewalCheckpointJson) {
        try {
          const cp = JSON.parse(o.renewalCheckpointJson) as { targetSubId?: number; applied?: boolean; rolledBack?: boolean };
          canRollbackRenewal = Boolean(cp.applied && !cp.rolledBack && cp.targetSubId);
        } catch {
          canRollbackRenewal = false;
        }
      }
      return {
        ...o,
        canRollbackRenewal,
      };
    });
    const receipts = deps.receiptService.listByUser(userId, 50);
    const hasActiveTrial = deps.trialService.hasActiveClaim(userId);
    const msgPage = deps.userMessageService?.listByUser(userId, 50, 0) ?? {
      messages: [],
      total: 0,
    };
    const tgAdmins = deps.telegramAdminService?.listAdmins() ?? [];
    const telegramAdminRecord = tgAdmins.find((a) => a.telegramUserId === userId && a.isActive === 1) ?? null;
    const completedPaid = rawOrders.filter(
      (o) =>
        o.status === 'completed' &&
        (o.orderType === 'purchase' || o.orderType === 'renew') &&
        o.paymentMethod !== 'free',
    );
    const totalSpentToman = completedPaid.reduce((sum, o) => sum + o.amountToman, 0);
    return c.json({
      user,
      subscriptions,
      transactions,
      orders,
      receipts,
      telegramAdminRecord,
      stats: {
        completedPurchaseCount: completedPaid.length,
        totalSpentToman,
        averagePurchaseToman:
          completedPaid.length > 0 ? Math.round(totalSpentToman / completedPaid.length) : 0,
        approvedReceiptsCount: receipts.filter((r) => r.status === 'approved').length,
        rejectedReceiptsCount: receipts.filter((r) => r.status === 'rejected').length,
        pendingInstantCount: receipts.filter((r) => r.status === 'pending' && r.instantProvisioned === 1).length,
        manualPendingCount: receipts.filter((r) => r.enforcementStatus === 'manual_pending').length,
      },
      hasActiveTrial,
      messages: msgPage.messages,
      messagesTotal: msgPage.total,
    });
  });

  const instantTrustSchema = z.object({
    blocked: z.boolean(),
    note: z.string().max(300).nullable().optional(),
  });

  router.patch('/users/:id/instant-trust', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = instantTrustSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'مقادیر اعتماد تحویل آنی نامعتبر است.' } }, 400);
    }
    const updated = deps.userService.setInstantDeliveryBlocked(
      userId,
      parsed.data.blocked,
      parsed.data.note ?? null,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return updated
      ? c.json({ user: updated })
      : c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
  });

  router.get('/users/:id/messages', (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const user = deps.userService.getById(userId);
    if (!user) return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)));
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0));
    const page = deps.userMessageService?.listByUser(userId, limit, offset) ?? {
      messages: [],
      total: 0,
    };
    return c.json(page);
  });

  router.post('/users/:id/ban', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = banSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'داده‌های وضعیت مسدودیت نامعتبر است.' } }, 400);
    }
    const user = deps.userService.setBanStatus(
      userId,
      parsed.data.isBanned,
      parsed.data.reason ?? null,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return user ? c.json({ user }) : c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
  });

  router.post('/users/:id/wallet', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = walletAdjustSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: 'INVALID_PAYLOAD',
            message: 'مبلغ تغییر موجودی باید عدد صحیح غیرصفر (مثلاً 50000 یا -50000) باشد.',
          },
        },
        400,
      );
    }
    try {
      const res = deps.walletService.adminAdjustBalance({
        userId,
        deltaToman: parsed.data.deltaToman,
        reason: parsed.data.reason?.trim() || 'تعدیل دستی توسط ادمین',
        adminUserId: c.get('admin').id,
        idempotencyKey: `admin-adj:${c.get('admin').id}:${crypto.randomUUID()}`,
        ...extractReqMeta(c, trustProxy),
      });
      return c.json(res);
    } catch (err) {
      return c.json(
        {
          error: {
            code: 'WALLET_ADJUST_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'خطا در تغییر موجودی کیف پول.',
          },
        },
        400,
      );
    }
  });

  router.post('/users/:id/reset-trial', (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const resetCount = deps.trialService.resetEligibility(
      userId,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return c.json({ resetCount });
  });

  const giftSubSchema = z.object({
    productId: z.number().int().positive(),
    trafficGb: z.number().int().min(1).max(2000),
    durationDays: z.number().int().min(1).max(365),
    desiredUsername: z.string().trim().min(3).max(32).optional(),
    note: z.string().max(300).optional(),
    notifyUser: z.boolean().optional(),
  });

  router.post('/users/:id/gift-subscription', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = await c.req.json().catch(() => null);
    const parsed = giftSubSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'INVALID_PAYLOAD', message: parsed.error.issues[0]?.message ?? 'اطلاعات اشتراک هدیه نامعتبر است.' } },
        400,
      );
    }
    const product = deps.catalogService.getProductById(parsed.data.productId);
    if (!product) {
      return c.json({ error: { code: 'PRODUCT_NOT_FOUND', message: 'سرویس انتخاب‌شده یافت نشد.' } }, 404);
    }
    try {
      const order = deps.orderService.createAdminGiftOrder({
        userId,
        productId: product.id,
        providerKey: product.providerKey,
        requestedDays: parsed.data.durationDays,
        requestedGb: parsed.data.trafficGb,
        desiredUsername: parsed.data.desiredUsername ?? null,
        adminUserId: c.get('admin').id,
        note: parsed.data.note,
        meta: extractReqMeta(c, trustProxy),
      });
      const prov = await deps.provisioningService.executeOrder(order.id);
      if (prov.outcome === 'completed') {
        if (parsed.data.notifyUser !== false) {
          await deps.bot.api
            .sendMessage(
              userId,
              `🎁 یک اشتراک جدید توسط مدیریت برای شما فعال شد:\n\nسرویس: ${escapeTelegramHtml(product.name)}\nحجم: ${parsed.data.trafficGb} گیگابایت\nمدت: ${parsed.data.durationDays} روز\nشناسه: <code>${escapeTelegramHtml(prov.subscription.upstreamId)}</code>\nلینک اشتراک:\n<code>${escapeTelegramHtml(prov.subscription.subscriptionUrl)}</code>`,
              { parse_mode: 'HTML' },
            )
            .catch(() => {});
        }
        return c.json({ order: prov.order, subscription: prov.subscription }, 201);
      }
      return c.json(
        {
          error: {
            code: 'PROVISION_FAILED',
            message: prov.outcome === 'failed' ? scrubSecretString(prov.error) : 'ساخت اشتراک در پنل ناموفق بود.',
          },
          order: prov.outcome === 'failed' ? prov.order : order,
        },
        502,
      );
    } catch (err) {
      return c.json(
        { error: { code: 'GIFT_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'خطا در اعطای اشتراک.' } },
        400,
      );
    }
  });

  const directMessageSchema = z.object({
    text: z.string().trim().min(1).max(4000),
  });

  router.post('/users/:id/message', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const user = deps.userService.getById(userId);
    if (!user) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = directMessageSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'متن پیام نمی‌تواند خالی باشد.' } }, 400);
    }
    try {
      await runWithMessageKind('admin_dm', () =>
        deps.bot.api.sendMessage(userId, parsed.data.text),
      );
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'user.direct_message',
        targetType: 'user',
        targetId: String(userId),
        ...extractReqMeta(c, trustProxy),
        payload: { length: parsed.data.text.length },
      });
      return c.json({ ok: true });
    } catch (err) {
      return c.json(
        {
          error: {
            code: 'TELEGRAM_SEND_FAILED',
            message: err instanceof Error ? scrubSecretString(err.message) : 'ارسال پیام در تلگرام ناموفق بود.',
          },
        },
        502,
      );
    }
  });

  router.get('/setup-checklist', (c) => {
    const s = deps.settingsService.getAll();
    const panels = deps.panelManagerService ? deps.panelManagerService.listInstances() : [];
    const enabledPanels = panels.filter((p) => p.isEnabled);
    const catalog = deps.catalogService.listCatalog(false);
    const activeProducts = catalog.filter((p) => Boolean(p.isActive));
    const activeVariantsCount = activeProducts.reduce((acc, p) => acc + p.variants.length, 0);
    const cards = deps.cardPoolService ? deps.cardPoolService.listCards() : [];
    const activeCards = cards.filter((card) => card.isActive);
    const legacyCardConfigured = Boolean(s.payment_card_number.trim() && s.payment_card_holder.trim());
    const ui = deps.copyService.getAdminCopy();

    const identityConfigured = Boolean(
      (s.brand_name.trim() || process.env.APP_NAME?.trim()) &&
        (s.support_telegram.trim() || s.bot_texts.support_message.trim()),
    );
    const channelsVerified = Boolean(
      (s.receipt_archive_channel.verified && s.admin_alerts_channel.verified) ||
        s.admin_notify_chat_ids.length > 0,
    );
    const apisConfigured = enabledPanels.length > 0;
    const catalogConfigured = activeProducts.length > 0;
    const paymentsConfigured = activeCards.length > 0 || legacyCardConfigured;
    const trialRulesConfigured = Object.values(s.trial_provider_rules ?? {}).some(
      (r) => r.enabled !== false && (r.maxClaimsPerUser ?? 1) > 0,
    );
    const trialConfigured =
      !s.trial_enabled ||
      Boolean(s.trial_provider_key.trim() && (apisConfigured || deps.registry.has(s.trial_provider_key))) ||
      (s.trial_policy_mode === 'choose_product' && (catalogConfigured || trialRulesConfigured));

    const steps = [
      { key: 'identity', done: identityConfigured, targetSubtab: 'setup' },
      { key: 'apis', done: apisConfigured, targetSubtab: 'apis' },
      { key: 'catalog', done: catalogConfigured, targetSubtab: 'catalog' },
      { key: 'payments', done: paymentsConfigured, targetSubtab: 'cards' },
      { key: 'channels', done: channelsVerified, targetSubtab: 'channels' },
      { key: 'trial', done: trialConfigured, targetSubtab: 'trial' },
    ];
    const completedCount = steps.filter((st) => st.done).length;

    const activeVariants = activeProducts.flatMap((p) => p.variants.filter((v) => v.isActive));
    const zeroCostVariantsCount = activeVariants.filter((v) => v.costPriceToman <= 0).length;
    const brandNameTrim = s.brand_name.trim();
    const defaultBrandAdvisory =
      !brandNameTrim || brandNameTrim.toLowerCase() === 'shop' || brandNameTrim === 'SubFlow';
    const advisories = [
      {
        key: 'zero_cost_variants',
        active: zeroCostVariantsCount > 0,
        count: zeroCostVariantsCount,
        targetSubtab: 'catalog',
      },
      {
        key: 'default_brand_name',
        active: defaultBrandAdvisory,
        currentValue: brandNameTrim || null,
        targetSubtab: 'setup',
      },
    ];

    return c.json({
      checklist: {
        steps,
        completedCount,
        totalCount: steps.length,
        isReady: apisConfigured && catalogConfigured && paymentsConfigured,
        advisories,
        counts: {
          panelsCount: panels.length,
          enabledPanelsCount: enabledPanels.length,
          productsCount: activeProducts.length,
          variantsCount: activeVariantsCount,
          cardsCount: activeCards.length,
        },
        effectiveBrand: {
          brandName: s.brand_name.trim() || process.env.APP_NAME?.trim() || 'SubFlow',
          brandTitle: ui.panelTitle,
          usernamePrefix:
            s.username_prefix.trim() || process.env.USERNAME_PREFIX?.trim() || 'sf',
        },
      },
    });
  });

  router.get('/settings', (c) => {
    const s = deps.settingsService.getAll();
    return c.json({
      settings: serializeAdminSettings(s),
    });
  });

  router.post('/settings/channels/:kind/verify', async (c) => {
    const kind = c.req.param('kind');
    if (kind !== 'archive' && kind !== 'alerts' && kind !== 'forced_join') {
      return c.json({ error: { code: 'INVALID_CHANNEL_KIND', message: 'نوع کانال نامعتبر است.' } }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { chatId?: string } | null;
    const chatId = String(body?.chatId ?? '').trim();
    const res = await deps.channelService.verifyAndPersistChannel({
      kind,
      chatId,
      adminUserId: c.get('admin').id,
      meta: extractReqMeta(c, trustProxy),
    });
    return c.json(
      res.ok
        ? res
        : {
            ok: false,
            channel: res.channel,
            error: { code: 'CHANNEL_VERIFY_FAILED', message: res.message },
          },
      res.ok ? 200 : 422,
    );
  });

  router.put('/settings', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (body) {
      if (body.trial_upstream_config && !body.trial_solidlayer_plan_config) {
        body.trial_solidlayer_plan_config = body.trial_upstream_config;
        delete body.trial_upstream_config;
      }
      if (body.trial_secondary_plan_config && !body.trial_pasargad_plan_config) {
        body.trial_pasargad_plan_config = body.trial_secondary_plan_config;
        delete body.trial_secondary_plan_config;
      }
      if (body.client_apps && !body.happ_apps) {
        body.happ_apps = body.client_apps;
        delete body.client_apps;
      }
      if (body.receipt_archive_channel) {
        const curArchive = deps.settingsService.getAll().receipt_archive_channel;
        const incoming = body.receipt_archive_channel as Record<string, unknown>;
        const sameChat = String(incoming.chatId ?? '').trim() === curArchive.chatId.trim() && curArchive.chatId.trim() !== '';
        body.receipt_archive_channel = channelConfigSchema.parse({
          ...(sameChat ? curArchive : {}),
          ...incoming,
          lastError: sameChat && incoming.lastError === undefined ? curArchive.lastError : incoming.lastError ?? null,
        });
      }
      if (body.admin_alerts_channel) {
        const curAlerts = deps.settingsService.getAll().admin_alerts_channel;
        const incoming = body.admin_alerts_channel as Record<string, unknown>;
        const sameChat = String(incoming.chatId ?? '').trim() === curAlerts.chatId.trim() && curAlerts.chatId.trim() !== '';
        body.admin_alerts_channel = channelConfigSchema.parse({
          ...(sameChat ? curAlerts : {}),
          ...incoming,
          lastError: sameChat && incoming.lastError === undefined ? curAlerts.lastError : incoming.lastError ?? null,
        });
      }
      if (body.promo_banners_config && typeof body.promo_banners_config === 'object') {
        const curBanners = deps.settingsService.getAll().promo_banners_config;
        const incoming = body.promo_banners_config as Record<string, unknown>;
        const parsedBanners = promoBannersConfigSchema.safeParse({
          ...curBanners,
          ...incoming,
          bannerOverrides: {
            ...(curBanners.bannerOverrides ?? {}),
            ...((incoming.bannerOverrides && typeof incoming.bannerOverrides === 'object')
              ? (incoming.bannerOverrides as Record<string, unknown>)
              : {}),
          },
        });
        if (!parsedBanners.success) {
          return c.json({ error: { code: 'VALIDATION_ERROR', message: 'تنظیمات بنرها نامعتبر است.' } }, 400);
        }
        body.promo_banners_config = parsedBanners.data;
      }
      if (body.forced_join_channel) {
        const curForced = deps.settingsService.getAll().forced_join_channel;
        const incoming = body.forced_join_channel as Record<string, unknown>;
        const sameChat = String(incoming.chatId ?? '').trim() === curForced.chatId.trim() && curForced.chatId.trim() !== '';
        body.forced_join_channel = channelConfigSchema.parse({
          ...(sameChat ? curForced : {}),
          ...incoming,
          lastError: sameChat && incoming.lastError === undefined ? curForced.lastError : incoming.lastError ?? null,
        });
      }
    }
    const parsed = runtimeSettingsSchema.partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'مقادیر تنظیمات نامعتبر است. فیلدهای عددی یا متن‌ها را بررسی کنید.' } }, 400);
    }
    const updated = deps.settingsService.updateMany(
      parsed.data,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    if (parsed.data.provider_controls) {
      deps.registry.applyControls(updated.provider_controls);
    }
    if ((parsed.data.brand_name !== undefined || parsed.data.bot_texts !== undefined) && deps.miniappUrl) {
      const shopMenuLabel = resolveTelegramMenuButtonLabel(updated);
      try {
        await deps.bot.api.setChatMenuButton({
          menu_button: {
            type: 'web_app',
            text: shopMenuLabel,
            web_app: { url: deps.miniappUrl },
          },
        });
      } catch {
        // Non-fatal when Telegram API is unreachable in offline/dev setups
      }
    }
    return c.json({
      settings: serializeAdminSettings(updated),
    });
  });

  router.get('/promos', (c) => {
    if (!deps.promoService) {
      return c.json({ promos: [] });
    }
    return c.json({ promos: deps.promoService.listPromoCodes() });
  });

  router.post('/promos', async (c) => {
    if (!deps.promoService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تخفیف فعال نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    try {
      const promo = deps.promoService.createPromoCode(body, c.get('admin').id, extractReqMeta(c, trustProxy));
      return c.json({ promo }, 201);
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 409);
      }
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: err instanceof Error ? scrubSecretString(err.message) : 'مقادیر کد تخفیف نامعتبر است.',
          },
        },
        400,
      );
    }
  });

  router.get('/promos/:id/redemptions', (c) => {
    if (!deps.promoService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تخفیف فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کد تخفیف نامعتبر است.' } }, 400);
    return c.json({ redemptions: deps.promoService.listRedemptions(id, 100) });
  });

  router.patch('/promos/:id', async (c) => {
    if (!deps.promoService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تخفیف فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کد تخفیف نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'درخواست نامعتبر است.' } }, 400);
    }
    const parsed = updatePromoSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'مقادیر ویرایش کد تخفیف نامعتبر است.' } },
        400,
      );
    }
    try {
      const updated = deps.promoService.updatePromoCode(
        id,
        parsed.data,
        c.get('admin').id,
        extractReqMeta(c, trustProxy),
      );
      return updated ? c.json({ promo: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد.' } }, 404);
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 409);
      }
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'خطا در ویرایش کد تخفیف.' } }, 400);
    }
  });

  router.delete('/promos/:id', (c) => {
    if (!deps.promoService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس تخفیف فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کد تخفیف نامعتبر است.' } }, 400);
    const ok = deps.promoService.deletePromoCode(id, c.get('admin').id, extractReqMeta(c, trustProxy));
    return ok ? c.json({ deleted: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد.' } }, 404);
  });

  router.get('/campaigns', (c) => {
    if (!deps.campaignService) {
      return c.json({
        campaigns: [],
        targetCounts: {
          all: 0,
          active_subs: 0,
          no_orders: 0,
          trial_no_purchase: 0,
          has_wallet_balance: 0,
        },
      });
    }
    return c.json({
      campaigns: deps.campaignService.listCampaigns(30),
      targetCounts: {
        all: deps.campaignService.countTargets('all'),
        active_subs: deps.campaignService.countTargets('active_subs'),
        no_orders: deps.campaignService.countTargets('no_orders'),
        trial_no_purchase: deps.campaignService.countTargets('trial_no_purchase'),
        has_wallet_balance: deps.campaignService.countTargets('has_wallet_balance'),
        expiring_soon_3d: deps.campaignService.countTargets('expiring_soon_3d'),
        expired_subs: deps.campaignService.countTargets('expired_subs'),
      },
    });
  });

  const parseCampaignAudience = (raw: unknown) => {
    if (
      raw === 'active_subs' ||
      raw === 'no_orders' ||
      raw === 'trial_no_purchase' ||
      raw === 'has_wallet_balance' ||
      raw === 'expiring_soon_3d' ||
      raw === 'expired_subs'
    ) {
      return raw;
    }
    if (typeof raw === 'string' && /^product:\d+$/.test(raw)) {
      return raw as `product:${number}`;
    }
    return 'all' as const;
  };

  router.post('/campaigns/test', async (c) => {
    if (!deps.campaignService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس کمپین فعال نیست.' } }, 503);
    }
    const body = (await c.req.json().catch(() => null)) as {
      messageText?: unknown;
      ctaLabel?: unknown;
      ctaType?: unknown;
      ctaUrl?: unknown;
      telegramId?: unknown;
    } | null;
    const messageText = typeof body?.messageText === 'string' ? body.messageText.trim() : '';
    if (!messageText) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'متن پیام الزامی است.' } }, 400);
    }
    const ctaType =
      body?.ctaType === 'shop' || body?.ctaType === 'url' ? body.ctaType : 'none';
    const ctaLabel = typeof body?.ctaLabel === 'string' ? body.ctaLabel.trim() : '';
    const ctaUrl = typeof body?.ctaUrl === 'string' ? body.ctaUrl.trim() : '';

    const adminRow = deps.authService.getAdminById?.(c.get('admin').id) ?? null;
    const targetChatId =
      typeof body?.telegramId === 'number' && Number.isInteger(body.telegramId) && body.telegramId > 0
        ? body.telegramId
        : (adminRow?.telegramUserId ?? null);
    if (!targetChatId) {
      return c.json(
        { error: { code: 'NO_ADMIN_TG', message: 'شناسه تلگرام برای ارسال تست مشخص نیست.' } },
        400,
      );
    }
    await deps.campaignService.sendTestToAdmin(
      { messageText, ctaLabel: ctaLabel || undefined, ctaType, ctaUrl: ctaUrl || undefined },
      targetChatId,
    );
    return c.json({ ok: true, sentTo: targetChatId });
  });

  router.post('/campaigns/:id/pause', (c) => {
    if (!deps.campaignService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس کمپین فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کمپین نامعتبر است.' } }, 400);
    const updated = deps.campaignService.pauseCampaign(id, c.get('admin').id);
    return updated ? c.json({ campaign: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'کمپین در حال ارسال یافت نشد.' } }, 404);
  });

  router.post('/campaigns/:id/resume', (c) => {
    if (!deps.campaignService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس کمپین فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کمپین نامعتبر است.' } }, 400);
    const updated = deps.campaignService.resumeCampaign(id, c.get('admin').id);
    return updated ? c.json({ campaign: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'کمپین متوقف‌شده یافت نشد.' } }, 404);
  });

  router.post('/campaigns/:id/cancel', (c) => {
    if (!deps.campaignService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس کمپین فعال نیست.' } }, 503);
    }
    const id = parsePositiveId(c.req.param('id'));
    if (!id) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کمپین نامعتبر است.' } }, 400);
    const updated = deps.campaignService.cancelCampaign(id, c.get('admin').id);
    return updated ? c.json({ campaign: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'کمپین قابل لغو یافت نشد.' } }, 404);
  });

  router.post('/campaigns', async (c) => {
    if (!deps.campaignService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس کمپین فعال نیست.' } }, 503);
    }
    const body = (await c.req.json().catch(() => null)) as {
      title?: unknown;
      messageText?: unknown;
      audience?: unknown;
      ctaLabel?: unknown;
      ctaType?: unknown;
      ctaUrl?: unknown;
    } | null;
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const messageText = typeof body?.messageText === 'string' ? body.messageText.trim() : '';
    const audience = parseCampaignAudience(body?.audience);
    const ctaType =
      body?.ctaType === 'shop' || body?.ctaType === 'url' ? body.ctaType : 'none';
    const ctaLabel = typeof body?.ctaLabel === 'string' ? body.ctaLabel.trim() : '';
    const ctaUrl = typeof body?.ctaUrl === 'string' ? body.ctaUrl.trim() : '';

    if (!title || !messageText) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'عنوان و متن پیام کمپین الزامی است.' } },
        400,
      );
    }
    if (ctaType === 'url' && !/^https:\/\//i.test(ctaUrl)) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'لینک دکمه باید با https:// شروع شود.' } },
        400,
      );
    }

    const campaign = deps.campaignService.launchCampaign({
      title,
      messageText,
      audience,
      ctaLabel: ctaLabel || undefined,
      ctaType,
      ctaUrl: ctaUrl || undefined,
      adminUserId: c.get('admin').id,
      meta: extractReqMeta(c, trustProxy),
    });
    return c.json({ campaign }, 201);
  });

  // Stale awaiting_receipt tickets & admin dismiss
  router.get('/orders/awaiting-receipt', (c) => {
    return c.json({ orders: deps.orderService.listAwaitingReceiptOrders(100) });
  });

  router.post('/orders/assurance/run', async (c) => {
    if (!deps.assuranceService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سرویس اطمینان فعال نیست.' } }, 503);
    }
    const report = await deps.assuranceService.runCycle({ ignoreCooldownMs: true });
    deps.auditService.record({
      adminUserId: c.get('admin').id,
      action: 'order.assurance_manual_run',
      targetType: 'order',
      targetId: 'batch',
      ...extractReqMeta(c, trustProxy),
      payload: report as unknown as Record<string, unknown>,
    });
    return c.json({ report });
  });

  router.post('/orders/:id/dismiss', async (c) => {
    const orderId = parsePositiveId(c.req.param('id'));
    if (!orderId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه سفارش نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { reason?: unknown } | null;
    const reason = typeof body?.reason === 'string' && body.reason.trim()
      ? body.reason.trim()
      : 'لغو تیکت رهاشده توسط ادمین';
    const updated = deps.orderService.dismissStaleOrder(
      orderId,
      c.get('admin').id,
      reason,
      extractReqMeta(c, trustProxy),
    );
    return updated
      ? c.json({ order: updated })
      : c.json({ error: { code: 'NOT_FOUND', message: 'سفارش در انتظار رسید یافت نشد.' } }, 404);
  });

  // User notes & custom referral commission %
  router.patch('/users/:id/notes', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { adminNotes?: unknown } | null;
    const notes = typeof body?.adminNotes === 'string' ? body.adminNotes : null;
    const updated = deps.userService.updateAdminNotes(
      userId,
      notes,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return updated ? c.json({ user: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
  });

  router.patch('/users/:id/commission', async (c) => {
    const userId = parsePositiveId(c.req.param('id'));
    if (!userId) return c.json({ error: { code: 'INVALID_ID', message: 'شناسه کاربر نامعتبر است.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { customCommissionPercent?: unknown } | null;
    const raw = body?.customCommissionPercent;
    const pct =
      raw === null || raw === '' || raw === undefined
        ? null
        : typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100
          ? raw
          : NaN;
    if (Number.isNaN(pct)) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'درصد پورسانت باید بین ۰ تا ۱۰۰ باشد.' } }, 400);
    }
    const updated = deps.userService.setCustomCommissionPercent(
      userId,
      pct,
      c.get('admin').id,
      extractReqMeta(c, trustProxy),
    );
    return updated ? c.json({ user: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'کاربر یافت نشد.' } }, 404);
  });

  router.get('/transactions', (c) => {
    const q = c.req.query('q') || undefined;
    const categoryRaw = c.req.query('category');
    const category: WalletTxCategory =
      categoryRaw === 'deposits' || categoryRaw === 'in_app' ? categoryRaw : 'all';
    const type = (c.req.query('type') || undefined) as
      | 'receipt_topup'
      | 'order_debit'
      | 'order_refund'
      | 'admin_credit'
      | 'admin_debit'
      | 'referral_commission'
      | 'fraud_clawback'
      | undefined;
    const userIdRaw = Number(c.req.query('userId'));
    const userId = Number.isInteger(userIdRaw) && userIdRaw > 0 ? userIdRaw : undefined;
    const minAmountRaw = Number(c.req.query('minAmount'));
    const minAmount = Number.isFinite(minAmountRaw) && minAmountRaw > 0 ? minAmountRaw : undefined;
    const maxAmountRaw = Number(c.req.query('maxAmount'));
    const maxAmount = Number.isFinite(maxAmountRaw) && maxAmountRaw > 0 ? maxAmountRaw : undefined;
    const dateFromRaw = Number(c.req.query('dateFromMs'));
    const dateFromMs = Number.isFinite(dateFromRaw) && dateFromRaw > 0 ? dateFromRaw : undefined;
    const dateToRaw = Number(c.req.query('dateToMs'));
    const dateToMs = Number.isFinite(dateToRaw) && dateToRaw > 0 ? dateToRaw : undefined;
    const sortByRaw = c.req.query('sortBy');
    const sortBy =
      sortByRaw === 'amount_desc' || sortByRaw === 'amount_asc' ? sortByRaw : 'newest';
    const limit = Number(c.req.query('limit') ?? 80);
    const offset = Number(c.req.query('offset') ?? 0);
    return c.json(
      deps.walletService.listAdminTransactions({
        q,
        category,
        type,
        userId,
        minAmount,
        maxAmount,
        dateFromMs,
        dateToMs,
        sortBy,
        limit,
        offset,
      }),
    );
  });

  router.delete('/transactions/:id', async (c) => {
    const txId = parsePositiveId(c.req.param('id'));
    if (!txId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه تراکنش نامعتبر است.' } }, 400);
    }
    const body = (await c.req.json().catch(() => null)) as { adjustBalance?: unknown } | null;
    const adjustBalance =
      body?.adjustBalance === true || c.req.query('adjustBalance') === 'true';
    try {
      const res = deps.walletService.deleteTransaction(txId, c.get('admin').id, {
        adjustBalance,
        ...extractReqMeta(c, trustProxy),
      });
      if (res.outcome === 'not_found') {
        return c.json({ error: { code: 'NOT_FOUND', message: 'تراکنش مورد نظر یافت نشد.' } }, 404);
      }
      return c.json({
        deleted: true,
        txId,
        balanceAfter: res.balanceAfter,
      });
    } catch (err) {
      if (err instanceof AppError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 409);
      }
      throw err;
    }
  });

  // Bounded CSV exports with UTF-8 BOM & formula-injection escaping
  router.get('/export/users.csv', (c) => {
    const rows = deps.userService.search(undefined, 10000, 0, 'all');
    const csv = formatCsvWithBom(
      ['id', 'username', 'firstName', 'walletBalanceToman', 'isBanned', 'referralCode', 'referredByUserId', 'botBlockedAt', 'createdAt'],
      rows.map((u) => [
        u.id,
        u.username ?? '',
        u.firstName ?? '',
        u.walletBalance,
        u.isBanned,
        u.referralCode ?? '',
        u.referredByUserId ?? '',
        u.botBlockedAt ?? '',
        new Date(u.createdAt).toISOString(),
      ]),
    );
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="users-export.csv"',
      },
    });
  });

  router.get('/export/ledger.csv', (c) => {
    const rows = deps.sqlite
      .prepare(
        `SELECT id, user_id, type, amount_toman, balance_after, reference_type, reference_id, note, created_at
         FROM wallet_transactions ORDER BY id DESC LIMIT 10000`,
      )
      .all() as Array<Record<string, unknown>>;
    const csv = formatCsvWithBom(
      ['id', 'userId', 'type', 'amountToman', 'balanceAfter', 'referenceType', 'referenceId', 'note', 'createdAt'],
      rows.map((r) => [
        r.id,
        r.user_id,
        r.type,
        r.amount_toman,
        r.balance_after,
        r.reference_type ?? '',
        r.reference_id ?? '',
        r.note ?? '',
        new Date(Number(r.created_at)).toISOString(),
      ]),
    );
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="ledger-export.csv"',
      },
    });
  });

  // Active Admin Sessions management
  router.get('/sessions', (c) => {
    const rawToken = getAdminSessionCookie(c);
    return c.json({
      sessions: deps.authService.listActiveAdminSessions(c.get('admin').id, rawToken),
    });
  });

  router.delete('/sessions/:id', (c) => {
    const ok = deps.authService.revokeAdminSessionById(c.req.param('id'), c.get('admin').id);
    return ok ? c.json({ revoked: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'نشست یافت نشد.' } }, 404);
  });

  // On-demand SQLite online backup + integrity_check (+ optional push to Archive Channel)
  router.post('/system/backup', async (c) => {
    const mode = c.req.query('mode') === 'archive' ? 'archive' : 'verify';
    const tmpPath = path.join(os.tmpdir(), `subflow_backup_${Date.now()}.db`);
    try {
      await deps.sqlite.backup(tmpPath);
      const checkDb = new Database(tmpPath, { readonly: true });
      const checkRes = checkDb.pragma('integrity_check', { simple: true });
      checkDb.close();
      const stat = fs.statSync(tmpPath);
      if (checkRes !== 'ok') {
        throw new Error(`Backup integrity check failed: ${String(checkRes)}`);
      }
      let archivedToChannel = false;
      if (mode === 'archive') {
        const archiveCfg = deps.settingsService.getAll().receipt_archive_channel;
        if (archiveCfg.enabled && archiveCfg.chatId) {
          const buf = fs.readFileSync(tmpPath);
          await deps.bot.api.sendDocument(
            archiveCfg.chatId,
            new InputFile(buf, `subflow-backup-${new Date().toISOString().slice(0, 10)}.db`),
            { caption: `🗄 بکاپ آنلاین دیتابیس (${Math.round(stat.size / 1024)} KB) — integrity: ok` },
          );
          archivedToChannel = true;
        }
      }
      deps.auditService.record({
        adminUserId: c.get('admin').id,
        action: 'system.backup',
        targetType: 'database',
        targetId: mode,
        ...extractReqMeta(c, trustProxy),
        payload: { sizeBytes: stat.size, integrity: checkRes, archivedToChannel },
      });
      return c.json({ ok: true, sizeBytes: stat.size, integrity: checkRes, archivedToChannel });
    } finally {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    }
  });

  router.get('/system/backup/download', async (c) => {
    const tmpPath = path.join(os.tmpdir(), `subflow_dl_${Date.now()}.db`);
    try {
      await deps.sqlite.backup(tmpPath);
      const buf = fs.readFileSync(tmpPath);
      return new Response(buf, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="subflow-backup-${new Date().toISOString().slice(0, 10)}.db"`,
        },
      });
    } finally {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    }
  });

  const getBackupRestoreService = () =>
    deps.backupRestoreService ??
    new BackupRestoreService(deps.sqlite, deps.sqlite.name, { backupDir: deps.backupDir });

  router.post('/system/backups/restore-latest', async (c) => {
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getBackupRestoreService().restoreFromLatest({
        adminUserId: admin.id,
        meta,
      });
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.backup_restore',
        targetType: 'database',
        targetId: result.sourceName,
        ...meta,
        payload: {
          sourceType: result.sourceType,
          migrationsApplied: result.migrationsApplied,
          preRestoreBackupPath: result.preRestoreBackupPath,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  router.post('/system/backups/restore-file', async (c) => {
    const parsed = z
      .object({ fileName: z.string().trim().min(1).max(260) })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_INPUT', message: 'نام فایل بکاپ نامعتبر است.' } }, 400);
    }
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getBackupRestoreService().restoreFromNamedFile({
        fileName: parsed.data.fileName,
        adminUserId: admin.id,
        meta,
      });
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.backup_restore',
        targetType: 'database',
        targetId: result.sourceName,
        ...meta,
        payload: {
          sourceType: result.sourceType,
          migrationsApplied: result.migrationsApplied,
          preRestoreBackupPath: result.preRestoreBackupPath,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  router.post('/system/backups/restore-upload', async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: { code: 'INVALID_FORM', message: 'فرمت ارسال فایل معتبر نیست.' } }, 400);
    }
    const uploaded = formData.get('file');
    if (!(uploaded instanceof File)) {
      return c.json({ error: { code: 'MISSING_FILE', message: 'فایل بکاپ انتخاب نشده است.' } }, 400);
    }
    if (uploaded.size > 128 * 1024 * 1024) {
      return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'حجم فایل بکاپ از سقف ۱۲۸ مگابایت بیشتر است.' } }, 413);
    }
    const bytes = Buffer.from(await uploaded.arrayBuffer());
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getBackupRestoreService().restoreFromUploadedBuffer({
        bytes,
        fileName: uploaded.name || 'manual-backup.db',
        adminUserId: admin.id,
        meta,
      });
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.backup_restore',
        targetType: 'database',
        targetId: result.sourceName,
        ...meta,
        payload: {
          sourceType: result.sourceType,
          migrationsApplied: result.migrationsApplied,
          preRestoreBackupPath: result.preRestoreBackupPath,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  const getVpsMigrationService = () =>
    new VpsMigrationService(
      deps.sqlite,
      deps.sqlite.name,
      process.env.RECEIPTS_DIR || path.join(path.dirname(deps.sqlite.name), 'receipts'),
      deps.backupDir ?? path.join(path.dirname(deps.sqlite.name), 'backups'),
    );

  router.get('/system/migration/status', (c) => {
    return c.json(getVpsMigrationService().getStatus());
  });

  router.get('/system/migration/export-d1', async (c) => {
    const includeReceipts = c.req.query('includeReceipts') !== 'false';
    const exported = await getVpsMigrationService().exportD1Sql({ includeReceipts });
    return new Response(exported.sql, {
      status: 200,
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exported.fileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  });

  router.post('/system/migration/import-d1', async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: { code: 'INVALID_FORM', message: 'فرمت ارسال فایل معتبر نیست.' } }, 400);
    }
    const uploaded = formData.get('file');
    if (!(uploaded instanceof File)) {
      return c.json({ error: { code: 'MISSING_FILE', message: 'فایل SQL کلادفلر انتخاب نشده است.' } }, 400);
    }
    if (uploaded.size > 128 * 1024 * 1024) {
      return c.json({ error: { code: 'FILE_TOO_LARGE', message: 'حجم فایل از ۱۲۸ مگابایت بیشتر است.' } }, 413);
    }
    const bytes = Buffer.from(await uploaded.arrayBuffer());
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getVpsMigrationService().importD1Sql({
        bytes,
        fileName: uploaded.name || 'cf-export.sql',
        adminUserId: admin.id,
        meta,
      });
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.d1_import',
        targetType: 'database',
        targetId: result.sourceName,
        ...meta,
        payload: {
          extractedReceiptBlobs: result.extractedReceiptBlobs,
          migrationsApplied: result.migrationsApplied,
          preRestoreBackupPath: result.preRestoreBackupPath,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  const cfSyncSchema = z.object({
    accountId: z.string().trim().min(16).max(64),
    databaseId: z.string().trim().min(16).max(64),
    apiToken: z.string().trim().min(10).max(256),
    includeReceipts: z.boolean().optional(),
  });

  router.post('/system/migration/push-to-cloudflare', async (c) => {
    const parsed = cfSyncSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_INPUT', message: 'اطلاعات اتصال کلادفلر (Account ID / Database ID / API Token) معتبر نیست.' } }, 400);
    }
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getVpsMigrationService().pushToCloudflare(parsed.data);
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.push_to_cloudflare',
        targetType: 'cloudflare_d1',
        targetId: result.databaseId,
        ...meta,
        payload: {
          statementCount: result.statementCount,
          receiptBlobsCount: result.receiptBlobsCount,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  router.post('/system/migration/pull-from-cloudflare', async (c) => {
    const parsed = cfSyncSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_INPUT', message: 'اطلاعات اتصال کلادفلر (Account ID / Database ID / API Token) معتبر نیست.' } }, 400);
    }
    const meta = extractReqMeta(c, trustProxy);
    const admin = c.get('admin');
    try {
      const result = await getVpsMigrationService().pullFromCloudflare({
        ...parsed.data,
        adminUserId: admin.id,
        meta,
      });
      deps.auditService.record({
        adminUserId: admin.id,
        action: 'system.pull_from_cloudflare',
        targetType: 'cloudflare_d1',
        targetId: parsed.data.databaseId,
        ...meta,
        payload: {
          extractedReceiptBlobs: result.extractedReceiptBlobs,
          migrationsApplied: result.migrationsApplied,
          preRestoreBackupPath: result.preRestoreBackupPath,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupRestoreError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.statusCode);
      }
      throw err;
    }
  });

  return router;
}
