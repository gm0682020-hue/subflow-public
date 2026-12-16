import { desc, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  ADMIN_SESSION_COOKIE,
  LEGACY_ADMIN_SESSION_COOKIE,
} from '../../../server/src/api/middleware/admin-auth.js';
import { verifyAllowedOrigin } from '../../../server/src/api/middleware/csrf.js';
import { AppError } from '../../../server/src/core/domain/errors.js';
import {
  resolveEffectiveProductPricing,
  resolveEffectiveVariantPricing,
  resolvePanelPricingFromConfigJson,
  type PanelPricingDefaults,
} from '../../../server/src/core/domain/pricing.js';
import { timingSafeEqualsUtf8 } from '../../../server/src/core/security/crypto.js';
import { scrubSecretString } from '../../../server/src/core/logging/logger.js';
import {
  adminUsers,
  auditLogs,
  bankCards,
  products,
  productVariants,
  providerInstances,
  systemLogs,
  telegramAdmins,
} from '../../../server/src/db/schema.js';
import { executePanelEndpointSchema } from '../../../server/src/providers/custom-http/schemas.js';
import { CopyService } from '../../../server/src/services/copy.service.js';
import { runtimeSettingsSchema } from '../../../server/src/services/settings.service.js';
import { firstRow, type AppD1Database } from '../db/d1.js';
import { AuthError, CfAuthService } from '../services/cf-auth.service.js';
import { CfMetricsService } from '../services/cf-metrics.service.js';
import { callTelegramBotApi, computeSetupChecklistD1 } from '../services/cf-operations.js';
import type { CfPanelManagerService } from '../services/cf-panel.service.js';
import type { CfSettingsService } from '../services/cf-settings.service.js';
import type { AdminContextUser, WorkerEnv } from '../types/env.js';

export type CfAdminRouterEnv = {
  Bindings: WorkerEnv;
  Variables: {
    reqId: string;
    admin: AdminContextUser;
    adminToken: string;
  };
};

export interface CfAdminDeps {
  db: AppD1Database;
  env: WorkerEnv;
  settings: CfSettingsService;
  auth: CfAuthService;
  panelMgr: CfPanelManagerService;
  metrics: CfMetricsService;
  copy: CopyService;
  isProduction: boolean;
  panelDomain: string;
}

export function extractCfMeta(c: Context) {
  return {
    ipAddress: c.req.header('cf-connecting-ip') || c.req.header('x-real-ip') || undefined,
    userAgent: c.req.header('user-agent') || undefined,
  };
}

export function serializeAdminSettingsCf(s: ReturnType<CfSettingsService['getAll']>) {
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
    support_telegram: s.support_telegram,
    faq_items: s.faq_items,
    referral_enabled: s.referral_enabled,
    referral_commission_percent: s.referral_commission_percent,
    referral_commission_mode: s.referral_commission_mode,
    referral_min_receipt_toman: s.referral_min_receipt_toman,
    referral_show_pending_notice: s.referral_show_pending_notice,
    forced_join_enabled: s.forced_join_enabled,
    bot_texts: s.bot_texts,
    bot_button_emoji_ids: s.bot_button_emoji_ids,
    happ_apps: s.happ_apps,
    connection_guides: s.connection_guides,
    admin_notify_chat_ids: s.admin_notify_chat_ids,
    trial_enabled: s.trial_enabled,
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
    trial_solidlayer_plan_config: s.trial_solidlayer_plan_config,
    trial_pasargad_plan_config: s.trial_pasargad_plan_config,
    trial_secondary_plan_config: s.trial_pasargad_plan_config,
    payment_card_number: s.payment_card_number,
    payment_card_holder: s.payment_card_holder,
    card_rotation_mode: s.card_rotation_mode,
    client_apps: s.happ_apps,
    active_card_id: s.active_card_id,
    payment_card_to_card_enabled: s.payment_card_to_card_enabled,
    payment_wallet_enabled: s.payment_wallet_enabled,
    instant_delivery_enabled: s.instant_delivery_enabled,
    instant_delivery_renew_enabled: s.instant_delivery_renew_enabled,
    instant_delivery_wallet_topup_enabled: s.instant_delivery_wallet_topup_enabled,
    instant_delivery_max_pending_per_user: s.instant_delivery_max_pending_per_user,
    instant_delivery_max_amount_toman: s.instant_delivery_max_amount_toman,
    instant_delivery_block_duplicates: s.instant_delivery_block_duplicates,
    instant_delivery_auto_restrict_on_reject: s.instant_delivery_auto_restrict_on_reject,
    allow_zero_price: s.allow_zero_price,
    trial_policy_mode: s.trial_policy_mode,
    maintenance_mode_enabled: s.maintenance_mode_enabled,
    maintenance_message_fa: s.maintenance_message_fa,
    reminders_enabled: s.reminders_enabled,
    reminders_low_traffic_percent: s.reminders_low_traffic_percent,
    reminders_low_traffic_gb: s.reminders_low_traffic_gb,
    reminders_low_hours: s.reminders_low_hours,
    receipt_archive_channel: s.receipt_archive_channel,
    admin_alerts_channel: s.admin_alerts_channel,
    forced_join_channel: s.forced_join_channel,
    provider_controls: s.provider_controls,
  };
}

export function createCfAuthMiddleware(deps: CfAdminDeps) {
  return async (c: Context<CfAdminRouterEnv>, next: () => Promise<void>) => {
    const token = getCookie(c, ADMIN_SESSION_COOKIE) ?? getCookie(c, LEGACY_ADMIN_SESSION_COOKIE);
    if (!token) return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    const admin = await deps.auth.verifyAdminSession(token);
    if (!admin) return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    c.set('admin', admin);
    c.set('adminToken', token);
    await next();
  };
}

export function createCfCsrfMiddleware(deps: CfAdminDeps, requireSessionCsrf: boolean) {
  const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  return async (c: Context<CfAdminRouterEnv>, next: () => Promise<void>) => {
    if (mutating.has(c.req.method.toUpperCase())) {
      if (c.req.header('x-requested-with') !== 'fetch') {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403);
      }
      const reqHost = new URL(c.req.url).host;
      const originOk = verifyAllowedOrigin(c.req.header('origin'), c.req.header('referer'), {
        panelDomain: deps.panelDomain || reqHost,
        isProduction: deps.isProduction,
        extraAllowedOrigins: [`https://${reqHost}`, `http://${reqHost}`],
      });
      if (!originOk) return c.json({ error: { code: 'INVALID_ORIGIN', message: 'Invalid origin' } }, 403);
      if (requireSessionCsrf) {
        const admin = c.get('admin');
        const hdr = c.req.header('x-csrf-token') ?? '';
        if (!admin || !hdr || !timingSafeEqualsUtf8(hdr, admin.csrfToken)) {
          return c.json({ error: { code: 'INVALID_CSRF', message: 'Invalid CSRF token' } }, 403);
        }
      }
    }
    await next();
  };
}

export function mountCfCoreAdminRoutes(router: Hono<CfAdminRouterEnv>, deps: CfAdminDeps) {
  const requireAuth = createCfAuthMiddleware(deps);
  const csrfPreAuth = createCfCsrfMiddleware(deps, false);
  const csrfFull = createCfCsrfMiddleware(deps, true);

  const setSessionCookie = (c: Context, rawToken: string) => {
    const isHttps = c.req.url.startsWith('https://');
    setCookie(c, ADMIN_SESSION_COOKIE, rawToken, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'Strict',
      path: '/',
      maxAge: 43200,
    });
  };
  const clearCookies = (c: Context) => {
    deleteCookie(c, ADMIN_SESSION_COOKIE, { path: '/' });
    deleteCookie(c, LEGACY_ADMIN_SESSION_COOKIE, { path: '/' });
  };

  router.get('/session-status', async (c) => {
    const token = getCookie(c, ADMIN_SESSION_COOKIE) ?? getCookie(c, LEGACY_ADMIN_SESSION_COOKIE);
    if (!token) return c.json({ authenticated: false });
    const admin = await deps.auth.verifyAdminSession(token);
    if (!admin) return c.json({ authenticated: false });
    await deps.settings.load();
    return c.json({
      authenticated: true,
      admin: { id: admin.id, username: admin.username, totpEnabled: admin.totpEnabled },
      csrfToken: admin.csrfToken,
      uiCopy: deps.copy.getAdminCopy(),
      appVersion: '1.2.1-cf',
    });
  });

  router.get('/ui-copy', async (c) => {
    await deps.settings.load();
    return c.json({
      uiCopy: deps.copy.getAdminCopy(),
      appVersion: '1.2.1-cf',
    });
  });

  router.post('/login', csrfPreAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ username: z.string().min(1), password: z.string().min(1) }).safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_CREDENTIALS', message: 'نام کاربری یا رمز عبور نادرست است.' } }, 400);
    }
    const outcome = await deps.auth.startAdminLogin(parsed.data.username, parsed.data.password, extractCfMeta(c));
    if (outcome.outcome === 'locked') {
      return c.json(
        { error: { code: 'ACCOUNT_LOCKED', message: 'تعداد تلاش ناموفق زیاد است. حساب موقتاً قفل شد.', lockedUntilMs: outcome.lockedUntilMs } },
        423,
      );
    }
    if (outcome.outcome === 'invalid_credentials') {
      return c.json({ error: { code: 'INVALID_CREDENTIALS', message: 'نام کاربری یا رمز عبور نادرست است.' } }, 401);
    }
    if (outcome.outcome === 'totp_required') {
      return c.json({ totpRequired: true, challengeToken: outcome.challengeToken });
    }
    setSessionCookie(c, outcome.rawToken);
    return c.json({ totpRequired: false, admin: outcome.admin, csrfToken: outcome.csrfToken, expiresAt: outcome.expiresAt });
  });

  router.post('/login/totp', csrfPreAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ challengeToken: z.string().min(16), code: z.string().min(4).max(32) }).safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_TOTP_REQUEST', message: 'کد تایید دو مرحله‌ای نامعتبر است.' } }, 400);
    }
    const outcome = await deps.auth.completeTotpLogin(parsed.data.challengeToken, parsed.data.code, extractCfMeta(c));
    if (outcome.outcome === 'invalid_or_expired') {
      return c.json({ error: { code: 'INVALID_TOTP', message: 'کد تایید یا توکن چالش نامعتبر یا منقضی شده است.' } }, 401);
    }
    setSessionCookie(c, outcome.rawToken);
    return c.json({ admin: outcome.admin, csrfToken: outcome.csrfToken, expiresAt: outcome.expiresAt });
  });

  router.post('/logout', csrfPreAuth, async (c) => {
    const tok = getCookie(c, ADMIN_SESSION_COOKIE) ?? getCookie(c, LEGACY_ADMIN_SESSION_COOKIE);
    if (tok) await deps.auth.revokeSession(tok);
    clearCookies(c);
    return c.json({ ok: true });
  });

  router.use('*', requireAuth);
  router.use('*', csrfFull);

  router.get('/me', (c) => {
    const a = c.get('admin');
    return c.json({ admin: { id: a.id, username: a.username, totpEnabled: a.totpEnabled }, csrfToken: a.csrfToken });
  });

  router.post('/logout-all', async (c) => {
    const a = c.get('admin');
    const revokedCount = await deps.auth.revokeAllSessionsForAdmin(a.id);
    clearCookies(c);
    return c.json({ ok: true, revokedCount });
  });

  router.get('/sessions', async (c) => {
    const tok = getCookie(c, ADMIN_SESSION_COOKIE) ?? getCookie(c, LEGACY_ADMIN_SESSION_COOKIE);
    return c.json({ sessions: await deps.auth.listActiveSessions(c.get('admin').id, tok) });
  });

  router.delete('/sessions/:id', async (c) => {
    const ok = await deps.auth.revokeSessionByPrefix(c.get('admin').id, c.req.param('id'));
    return ok ? c.json({ revoked: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'نشست یافت نشد.' } }, 404);
  });

  router.get('/security/login-attempts', async (c) => {
    const limit = Number(c.req.query('limit') ?? 50);
    return c.json({ attempts: await deps.auth.listRecentLoginAttempts(limit) });
  });

  router.post('/security/totp/setup', async (c) => {
    return c.json(await deps.auth.setupTotp(c.get('admin').id));
  });

  router.post('/security/totp/enable', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ code: z.string().min(6).max(12) }).safeParse(body);
    if (!parsed.success) return c.json({ error: { code: 'INVALID_CODE', message: 'کد تایید باید ۶ رقم باشد.' } }, 400);
    try {
      const res = await deps.auth.enableTotp(c.get('admin').id, parsed.data.code, extractCfMeta(c));
      return c.json({ enabled: true, recoveryCodes: res.recoveryCodes });
    } catch (err) {
      return c.json({ error: { code: 'TOTP_ENABLE_FAILED', message: err instanceof AuthError ? err.message : 'Failed' } }, 400);
    }
  });

  router.post('/security/totp/disable', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ password: z.string().min(1), code: z.string().min(6).max(12) }).safeParse(body);
    if (!parsed.success) return c.json({ error: { code: 'INVALID_INPUT', message: 'رمز عبور و کد دو مرحله‌ای الزامی است.' } }, 400);
    try {
      await deps.auth.disableTotp(c.get('admin').id, parsed.data.password, parsed.data.code, extractCfMeta(c));
      clearCookies(c);
      return c.json({ disabled: true });
    } catch (err) {
      return c.json({ error: { code: 'TOTP_DISABLE_FAILED', message: err instanceof AuthError ? err.message : 'Failed' } }, 400);
    }
  });

  router.post('/security/change-password', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(10).max(128) }).safeParse(body);
    if (!parsed.success) return c.json({ error: { code: 'INVALID_PASSWORD', message: 'رمز عبور جدید حداقل ۱۰ کاراکتر باشد.' } }, 400);
    try {
      await deps.auth.changePassword(c.get('admin').id, parsed.data.currentPassword, parsed.data.newPassword, extractCfMeta(c));
      clearCookies(c);
      return c.json({ changed: true });
    } catch (err) {
      return c.json({ error: { code: 'PASSWORD_CHANGE_FAILED', message: err instanceof AuthError ? err.message : 'Failed' } }, 400);
    }
  });

  // Panels & Providers
  router.get('/providers', async (c) => {
    await deps.panelMgr.reloadAll();
    const capabilities = deps.panelMgr.registry.listCapabilities();
    const controls = (await deps.settings.load()).provider_controls;
    const isQuick = c.req.query('quick') === '1';

    if (isQuick) {
      return c.json({
        providers: capabilities,
        health: deps.panelMgr.registry.getCachedHealthReport(),
        options: Object.fromEntries(capabilities.map((cap) => [cap.providerKey, []])),
        resellerStats: Object.fromEntries(capabilities.map((cap) => [cap.providerKey, null])),
        extendedTelemetry: Object.fromEntries(capabilities.map((cap) => [cap.providerKey, null])),
        controls,
      });
    }

    const race = <T>(p: Promise<T>, ms: number, fb: T): Promise<T> =>
      Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fb), ms))]);
    const options: Record<string, Array<{ id: number | string; name: string }>> = {};
    const resellerStats: Record<string, unknown> = {};
    const extendedTelemetry: Record<string, unknown> = {};
    const health = await race(
      deps.panelMgr.registry.healthCheckAll(),
      4000,
      deps.panelMgr.registry.getCachedHealthReport(),
    );
    await Promise.all(
      capabilities.map(async (cap) => {
        const prov = deps.panelMgr.registry.get(cap.providerKey);
        const [opts, stats, tel] = await Promise.all([
          race(prov.listOptions().catch(() => []), 3500, []),
          race(prov.getResellerStats().catch(() => null), 3500, null),
          race(prov.getExtendedTelemetry().catch(() => null), 3500, null),
        ]);
        options[cap.providerKey] = opts;
        resellerStats[cap.providerKey] = stats;
        extendedTelemetry[cap.providerKey] = tel;
      }),
    );
    return c.json({ providers: capabilities, health, options, resellerStats, extendedTelemetry, controls });
  });

  router.get('/panels', async (c) => c.json({ panels: await deps.panelMgr.listInstances() }));

  router.post('/panels', async (c) => {
    const body = await c.req.json().catch(() => null);
    try {
      const panel = await deps.panelMgr.createInstance(body, c.get('admin').id, extractCfMeta(c));
      return c.json({ panel }, 201);
    } catch (err) {
      if (err instanceof AppError) return c.json({ error: { code: err.code, message: err.message } }, err.status as 400 | 409);
      return c.json({ error: { code: 'PANEL_CREATE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'Failed' } }, 400);
    }
  });

  router.post('/panels/probe', async (c) => {
    const body = await c.req.json().catch(() => null);
    try {
      return c.json({ result: await deps.panelMgr.probeUnsavedConfig(body) });
    } catch (err) {
      return c.json({ error: { code: 'PANEL_PROBE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'Probe failed' } }, 400);
    }
  });

  router.put('/panels/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    const updated = await deps.panelMgr.updateInstance(id, body, c.get('admin').id, extractCfMeta(c));
    return updated ? c.json({ panel: updated }) : c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
  });

  router.delete('/panels/:id', async (c) => {
    const id = Number(c.req.param('id'));
    try {
      const ok = await deps.panelMgr.deleteInstance(id, c.get('admin').id, extractCfMeta(c));
      return ok ? c.json({ deleted: true }) : c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
    } catch (err) {
      return c.json({ error: { code: 'DELETE_FAILED', message: err instanceof Error ? err.message : 'Conflict' } }, 409);
    }
  });

  router.post('/panels/:id/apply-pricing', async (c) => {
    const id = Number(c.req.param('id'));
    const panelRow = firstRow(
      await deps.db.select().from(providerInstances).where(eq(providerInstances.id, id)),
    );
    if (!panelRow) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'پنل یافت نشد.' } }, 404);
    }
    const b = (await c.req.json().catch(() => ({}))) as { applyPrice?: boolean; applyCost?: boolean };
    const applyPrice = b.applyPrice !== false;
    const applyCost = b.applyCost !== false;
    const panelDefaults = resolvePanelPricingFromConfigJson(panelRow.configJson);
    const now = Date.now();
    const targetProducts = await deps.db
      .select()
      .from(products)
      .where(eq(products.providerKey, panelRow.instanceKey));

    let updatedProducts = 0;
    let updatedVariants = 0;
    for (const p of targetProducts) {
      const prodPatch: Record<string, unknown> = { updatedAt: now };
      let prodChanged = false;
      if (applyPrice && p.usePanelPricing !== 1) {
        prodPatch.usePanelPricing = 1;
        prodChanged = true;
      }
      if (applyCost && p.costMode !== 'inherit_panel') {
        prodPatch.costMode = 'inherit_panel';
        prodChanged = true;
      }
      if (prodChanged) {
        await deps.db.update(products).set(prodPatch).where(eq(products.id, p.id));
        updatedProducts += 1;
      }
      const vars = await deps.db.select().from(productVariants).where(eq(productVariants.productId, p.id));
      for (const v of vars) {
        const varPatch: Record<string, unknown> = { updatedAt: now };
        let varChanged = false;
        if (applyPrice) {
          const formulaPrice =
            p.customBasePriceToman +
            v.durationDays * p.customPricePerDayToman +
            v.trafficGb * panelDefaults.defaultPricePerGbToman;
          if (v.inheritPrice !== 1 || v.priceToman !== formulaPrice) {
            varPatch.inheritPrice = 1;
            varPatch.priceToman = formulaPrice;
            varChanged = true;
          }
        }
        if (applyCost && v.inheritCost !== 1) {
          varPatch.inheritCost = 1;
          varChanged = true;
        }
        if (varChanged) {
          await deps.db.update(productVariants).set(varPatch).where(eq(productVariants.id, v.id));
          updatedVariants += 1;
        }
      }
    }
    return c.json({ ok: true, result: { providerKey: panelRow.instanceKey, updatedProducts, updatedVariants } });
  });

  router.post('/panels/:id/test', async (c) => {
    const id = Number(c.req.param('id'));
    try {
      return c.json({ result: await deps.panelMgr.testSavedInstance(id) });
    } catch (err) {
      return c.json({ error: { code: 'PANEL_TEST_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'Failed' } }, 502);
    }
  });

  router.post('/panels/:id/execute-endpoint', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    const parsed = executePanelEndpointSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'درخواست نامعتبر است.' } }, 400);
    try {
      const result = await deps.panelMgr.executeInstanceEndpoint(id, parsed.data);
      return c.json({ result });
    } catch (err) {
      return c.json({ error: { code: 'EXECUTE_FAILED', message: err instanceof Error ? scrubSecretString(err.message) : 'Failed' } }, 502);
    }
  });

  router.post('/panels/:id/sanaei/restart-core', async (c) => {
    const id = Number(c.req.param('id'));
    const adapter = await deps.panelMgr.getSanaeiAdapterById(id);
    await adapter.restartXray();
    return c.json({ ok: true });
  });

  router.post('/panels/:id/sanaei/backup-tg', async (c) => {
    const id = Number(c.req.param('id'));
    const adapter = await deps.panelMgr.getSanaeiAdapterById(id);
    await adapter.backupToTelegram();
    return c.json({ ok: true });
  });

  router.post('/providers/:key/control', async (c) => {
    const key = c.req.param('key');
    await deps.panelMgr.reloadAll();
    if (!deps.panelMgr.registry.has(key)) return c.json({ error: { code: 'UNKNOWN_PROVIDER', message: 'یافت نشد.' } }, 404);
    const body = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        killSwitch: z.boolean().optional(),
        timeoutMs: z.number().int().min(3000).max(60000).optional(),
        maxRetries: z.number().int().min(0).max(5).optional(),
      })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'مقادیر نامعتبر است.' } }, 400);
    const cfg = await deps.settings.load();
    const prev = cfg.provider_controls[key] ?? { killSwitch: false, timeoutMs: 15000, maxRetries: 2 };
    const nextControl = {
      killSwitch: parsed.data.killSwitch ?? prev.killSwitch,
      timeoutMs: parsed.data.timeoutMs ?? prev.timeoutMs,
      maxRetries: parsed.data.maxRetries ?? prev.maxRetries,
    };
    const updated = await deps.settings.updateMany(
      { provider_controls: { ...cfg.provider_controls, [key]: nextControl } },
      c.get('admin').id,
      extractCfMeta(c),
    );
    deps.panelMgr.registry.applyControls(updated.provider_controls);
    return c.json({ providerKey: key, control: nextControl, health: deps.panelMgr.registry.getCachedHealthReport(), controls: updated.provider_controls });
  });

  router.get('/upstream/health', async (c) => {
    await deps.panelMgr.reloadAll();
    const health = await deps.panelMgr.registry.healthCheckAll();
    return c.json({ ok: Object.values(health).every((h) => h.ok), providers: health });
  });

  // Catalog & Pricing
  router.get('/catalog', async (c) => {
    const [prods, vars, panelRows] = await Promise.all([
      deps.db.select().from(products).orderBy(products.sortOrder, products.id),
      deps.db.select().from(productVariants).orderBy(productVariants.sortOrder, productVariants.id),
      deps.db.select().from(providerInstances),
    ]);
    const panelPricing: Record<
      string,
      { displayName: string; defaultPricePerGbToman: number; defaultCostPerGbToman: number }
    > = {};
    const panelDefaultsMap = new Map<string, PanelPricingDefaults>();
    for (const r of panelRows) {
      const def = resolvePanelPricingFromConfigJson(r.configJson);
      panelDefaultsMap.set(r.instanceKey, def);
      panelPricing[r.instanceKey] = {
        displayName: r.displayName,
        defaultPricePerGbToman: def.defaultPricePerGbToman,
        defaultCostPerGbToman: def.defaultCostPerGbToman,
      };
    }

    return c.json({
      panelPricing,
      products: prods.map((p) => {
        let providerConfig: Record<string, unknown> = {};
        try {
          providerConfig = JSON.parse(p.providerConfigJson || '{}') as Record<string, unknown>;
        } catch {
          providerConfig = {};
        }
        const pd = panelDefaultsMap.get(p.providerKey);
        const rp = resolveEffectiveProductPricing(p, pd);
        return {
          ...p,
          customPricePerGbToman: rp.effectiveCustomPricePerGbToman,
          ownCustomPricePerGbToman: rp.ownCustomPricePerGbToman,
          usePanelPricing: rp.usePanelPricing,
          costMode: rp.costMode,
          effectiveCostPerGbToman: rp.effectiveCostPerGbToman,
          effectiveCostFixedToman: rp.effectiveCostFixedToman,
          panelDefaultPricePerGbToman: rp.panelDefaultPricePerGbToman,
          panelDefaultCostPerGbToman: rp.panelDefaultCostPerGbToman,
          allowInstantDelivery: p.allowInstantDelivery !== 0,
          isActive: p.isActive === 1,
          providerConfig,
          variants: vars
            .filter((v) => v.productId === p.id)
            .map((v) => {
              let upstreamParams: Record<string, unknown> = {};
              try {
                upstreamParams = JSON.parse(v.solidlayerParamsJson || '{}') as Record<string, unknown>;
              } catch {
                upstreamParams = {};
              }
              const rv = resolveEffectiveVariantPricing(v, p, pd);
              return {
                ...v,
                priceToman: rv.priceToman,
                rawPriceToman: rv.rawPriceToman,
                inheritPrice: rv.inheritPrice,
                costPriceToman: rv.costPriceToman,
                rawCostPriceToman: rv.rawCostPriceToman,
                inheritCost: rv.inheritCost,
                isActive: v.isActive === 1,
                upstreamParams,
              };
            }),
        };
      }),
    });
  });

  router.post('/products', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = Date.now();
    const rows = await deps.db
      .insert(products)
      .values({
        name: String(b.name || 'New Service'),
        description: String(b.description ?? ''),
        prePurchaseMessageFa: b.prePurchaseMessageFa ? String(b.prePurchaseMessageFa) : null,
        deliveryMessageFa: b.deliveryMessageFa ? String(b.deliveryMessageFa) : null,
        providerKey: String(b.providerKey || 'solidlayer'),
        pricingMode: (b.pricingMode as 'fixed_variants' | 'custom_builder' | 'both') ?? 'fixed_variants',
        minDays: Number(b.minDays ?? 1),
        maxDays: Number(b.maxDays ?? 180),
        daysStep: Number(b.daysStep ?? 1),
        minGb: Number(b.minGb ?? 1),
        maxGb: Number(b.maxGb ?? 1000),
        gbStep: Number(b.gbStep ?? 1),
        customBasePriceToman: Number(b.customBasePriceToman ?? 0),
        customPricePerDayToman: Number(b.customPricePerDayToman ?? 0),
        customPricePerGbToman: Number(b.customPricePerGbToman ?? 0),
        usePanelPricing: b.usePanelPricing ? 1 : 0,
        costMode: b.costMode === 'per_gb' || b.costMode === 'fixed' ? b.costMode : 'inherit_panel',
        costPricePerGbToman: Number(b.costPricePerGbToman ?? 0),
        costPriceToman: Number(b.costPriceToman ?? 0),
        providerConfigJson: JSON.stringify(b.providerConfig ?? {}),
        allowInstantDelivery: b.allowInstantDelivery === false ? 0 : 1,
        sortOrder: Number(b.sortOrder ?? 0),
        isActive: b.isActive === false ? 0 : 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return c.json({ product: rows[0] }, 201);
  });

  router.put('/products/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    for (const k of [
      'name', 'description', 'prePurchaseMessageFa', 'deliveryMessageFa', 'providerKey',
      'pricingMode', 'minDays', 'maxDays', 'daysStep', 'minGb', 'maxGb', 'gbStep',
      'customBasePriceToman', 'customPricePerDayToman', 'customPricePerGbToman',
      'costMode', 'costPricePerGbToman', 'costPriceToman', 'sortOrder',
    ]) {
      if (k in b) patch[k] = b[k];
    }
    if ('usePanelPricing' in b) patch.usePanelPricing = b.usePanelPricing ? 1 : 0;
    if ('providerConfig' in b) patch.providerConfigJson = JSON.stringify(b.providerConfig ?? {});
    if ('isActive' in b) patch.isActive = b.isActive ? 1 : 0;
    if ('allowInstantDelivery' in b) patch.allowInstantDelivery = b.allowInstantDelivery ? 1 : 0;
    const rows = await deps.db.update(products).set(patch).where(eq(products.id, id)).returning();
    return rows[0] ? c.json({ product: rows[0] }) : c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
  });

  router.delete('/products/:id', async (c) => {
    const id = Number(c.req.param('id'));
    await deps.db.delete(products).where(eq(products.id, id));
    return c.json({ deleted: true });
  });

  router.post('/variants', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = Date.now();
    const productId = Number(b.productId);
    const parentProd = firstRow(await deps.db.select().from(products).where(eq(products.id, productId)));
    const panelRow = parentProd
      ? firstRow(await deps.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, parentProd.providerKey)))
      : null;
    const inheritPrice = Boolean(b.inheritPrice);
    const inheritCost = b.inheritCost === undefined ? true : Boolean(b.inheritCost);
    const trafficGb = Number(b.trafficGb ?? 10);
    const durationDays = Number(b.durationDays ?? 30);
    let priceToman = Number(b.priceToman ?? 0);
    if (inheritPrice && parentProd) {
      priceToman = resolveEffectiveVariantPricing(
        { trafficGb, durationDays, priceToman, inheritPrice: true, inheritCost },
        parentProd,
        resolvePanelPricingFromConfigJson(panelRow?.configJson),
      ).priceToman;
    }
    const rows = await deps.db
      .insert(productVariants)
      .values({
        productId,
        name: String(b.name || 'Plan'),
        trafficGb,
        durationDays,
        priceToman,
        costPriceToman: Number(b.costPriceToman ?? 0),
        inheritPrice: inheritPrice ? 1 : 0,
        inheritCost: inheritCost ? 1 : 0,
        solidlayerParamsJson: JSON.stringify(b.upstreamParams ?? b.solidlayerParams ?? {}),
        sortOrder: Number(b.sortOrder ?? 0),
        isActive: b.isActive === false ? 0 : 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return c.json({ variant: rows[0] }, 201);
  });

  router.put('/variants/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    for (const k of ['name', 'trafficGb', 'durationDays', 'priceToman', 'costPriceToman', 'sortOrder']) {
      if (k in b) patch[k] = b[k];
    }
    if ('inheritPrice' in b) patch.inheritPrice = b.inheritPrice ? 1 : 0;
    if ('inheritCost' in b) patch.inheritCost = b.inheritCost ? 1 : 0;
    if ('upstreamParams' in b || 'solidlayerParams' in b) {
      patch.solidlayerParamsJson = JSON.stringify(b.upstreamParams ?? b.solidlayerParams ?? {});
    }
    if ('isActive' in b) patch.isActive = b.isActive ? 1 : 0;
    const rows = await deps.db.update(productVariants).set(patch).where(eq(productVariants.id, id)).returning();
    return rows[0] ? c.json({ variant: rows[0] }) : c.json({ error: { code: 'NOT_FOUND', message: 'یافت نشد' } }, 404);
  });

  router.delete('/variants/:id', async (c) => {
    const id = Number(c.req.param('id'));
    await deps.db.delete(productVariants).where(eq(productVariants.id, id));
    return c.json({ deleted: true });
  });

  router.post('/pricing/quote', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { variantId?: number; productId?: number; days?: number; gb?: number };
    if (b.variantId) {
      const v = firstRow(await deps.db.select().from(productVariants).where(eq(productVariants.id, b.variantId)));
      if (!v) return c.json({ error: { code: 'NOT_FOUND', message: 'پلن یافت نشد' } }, 404);
      const p = firstRow(await deps.db.select().from(products).where(eq(products.id, v.productId)));
      const panelRow = p
        ? firstRow(await deps.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, p.providerKey)))
        : null;
      const rv = p
        ? resolveEffectiveVariantPricing(v, p, resolvePanelPricingFromConfigJson(panelRow?.configJson))
        : { priceToman: v.priceToman };
      return c.json({ quote: { providerKey: p?.providerKey ?? 'solidlayer', productId: v.productId, days: v.durationDays, gb: v.trafficGb, amountToman: rv.priceToman, trafficGb: v.trafficGb, durationDays: v.durationDays } });
    }
    const p = firstRow(await deps.db.select().from(products).where(eq(products.id, Number(b.productId))));
    if (!p) return c.json({ error: { code: 'NOT_FOUND', message: 'محصول یافت نشد' } }, 404);
    const panelRow = firstRow(await deps.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, p.providerKey)));
    const rp = resolveEffectiveProductPricing(p, resolvePanelPricingFromConfigJson(panelRow?.configJson));
    const days = Number(b.days ?? p.minDays);
    const gb = Number(b.gb ?? p.minGb);
    const amountToman = p.customBasePriceToman + days * p.customPricePerDayToman + gb * rp.effectiveCustomPricePerGbToman;
    return c.json({ quote: { providerKey: p.providerKey, productId: p.id, days, gb, amountToman, trafficGb: gb, durationDays: days } });
  });

  router.post('/catalog/quote', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { variantId?: number; productId?: number; days?: number; gb?: number };
    if (b.variantId) {
      const v = firstRow(await deps.db.select().from(productVariants).where(eq(productVariants.id, b.variantId)));
      if (!v) return c.json({ error: { code: 'NOT_FOUND', message: 'پلن یافت نشد' } }, 404);
      const p = firstRow(await deps.db.select().from(products).where(eq(products.id, v.productId)));
      const panelRow = p
        ? firstRow(await deps.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, p.providerKey)))
        : null;
      const rv = p
        ? resolveEffectiveVariantPricing(v, p, resolvePanelPricingFromConfigJson(panelRow?.configJson))
        : { priceToman: v.priceToman };
      return c.json({ quote: { providerKey: p?.providerKey ?? 'solidlayer', productId: v.productId, days: v.durationDays, gb: v.trafficGb, amountToman: rv.priceToman } });
    }
    const p = firstRow(await deps.db.select().from(products).where(eq(products.id, Number(b.productId))));
    if (!p) return c.json({ error: { code: 'NOT_FOUND', message: 'محصول یافت نشد' } }, 404);
    const panelRow = firstRow(await deps.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, p.providerKey)));
    const rp = resolveEffectiveProductPricing(p, resolvePanelPricingFromConfigJson(panelRow?.configJson));
    const days = Number(b.days ?? p.minDays);
    const gb = Number(b.gb ?? p.minGb);
    const amountToman = p.customBasePriceToman + days * p.customPricePerDayToman + gb * rp.effectiveCustomPricePerGbToman;
    return c.json({ quote: { providerKey: p.providerKey, productId: p.id, days, gb, amountToman } });
  });

  router.post('/catalog/bulk-price', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      scopeType?: 'all' | 'provider' | 'product';
      providerKey?: string;
      productId?: number;
      multiplier?: number;
      roundStepToman?: number;
      applyToVariants?: boolean;
      applyToCustomRates?: boolean;
      previewOnly?: boolean;
    };
    const multiplier = Number(b.multiplier ?? 1);
    const roundStep = Math.max(1, Number(b.roundStepToman ?? 1000));
    if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 10) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'ضریب تغییر قیمت معتبر نیست.' } }, 400);
    }
    const roundPrice = (n: number) => Math.max(0, Math.round((n * multiplier) / roundStep) * roundStep);
    const allProds = await deps.db.select().from(products);
    const matchedProds = allProds.filter((p) => {
      if (b.scopeType === 'provider' && b.providerKey) return p.providerKey === b.providerKey;
      if (b.scopeType === 'product' && b.productId) return p.id === b.productId;
      return true;
    });
    const prodMap = new Map(matchedProds.map((p) => [p.id, p]));
    const allVars = await deps.db.select().from(productVariants);
    const variantChanges: Array<{ id: number; productId: number; productName: string; name: string; beforePriceToman: number; afterPriceToman: number }> = [];
    const productRateChanges: Array<{ id: number; name: string; beforePerGb: number; afterPerGb: number; beforePerDay: number; afterPerDay: number; beforeBase: number; afterBase: number }> = [];
    const now = Date.now();

    if (b.applyToVariants !== false) {
      for (const v of allVars) {
        const prod = prodMap.get(v.productId);
        if (!prod || v.inheritPrice === 1) continue;
        const afterPriceToman = roundPrice(v.priceToman);
        variantChanges.push({
          id: v.id,
          productId: v.productId,
          productName: prod.name,
          name: v.name,
          beforePriceToman: v.priceToman,
          afterPriceToman,
        });
        if (!b.previewOnly && afterPriceToman !== v.priceToman) {
          await deps.db.update(productVariants).set({ priceToman: afterPriceToman, updatedAt: now }).where(eq(productVariants.id, v.id));
        }
      }
    }
    if (b.applyToCustomRates !== false) {
      for (const p of matchedProds) {
        if (p.pricingMode === 'fixed_variants' || p.usePanelPricing === 1) continue;
        const afterPerGb = roundPrice(p.customPricePerGbToman);
        const afterPerDay = roundPrice(p.customPricePerDayToman);
        const afterBase = roundPrice(p.customBasePriceToman);
        productRateChanges.push({
          id: p.id,
          name: p.name,
          beforePerGb: p.customPricePerGbToman,
          afterPerGb,
          beforePerDay: p.customPricePerDayToman,
          afterPerDay,
          beforeBase: p.customBasePriceToman,
          afterBase,
        });
        if (!b.previewOnly) {
          await deps.db
            .update(products)
            .set({ customPricePerGbToman: afterPerGb, customPricePerDayToman: afterPerDay, customBasePriceToman: afterBase, updatedAt: now })
            .where(eq(products.id, p.id));
        }
      }
    }
    return c.json({
      result: {
        previewOnly: Boolean(b.previewOnly),
        multiplier,
        roundStepToman: roundStep,
        variantChanges,
        productRateChanges,
      },
    });
  });

  // Cards, Settings, Channels, Telegram Admins, Setup Checklist
  router.get('/cards', async (c) => {
    const cards = await deps.db.select().from(bankCards).orderBy(bankCards.sortOrder, bankCards.id);
    return c.json({ cards });
  });

  router.post('/cards', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = Date.now();
    const rows = await deps.db
      .insert(bankCards)
      .values({
        label: String(b.label ?? ''),
        cardNumber: String(b.cardNumber ?? '').replace(/\s+/g, ''),
        cardHolder: String(b.cardHolder ?? ''),
        dailyCapToman: Number(b.dailyCapToman ?? 0),
        isActive: b.isActive === false ? 0 : 1,
        sortOrder: Number(b.sortOrder ?? 0),
        lastAssignedAt: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return c.json({ card: rows[0] }, 201);
  });

  router.put('/cards/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rows = await deps.db
      .update(bankCards)
      .set({
        ...(b.label !== undefined ? { label: String(b.label) } : {}),
        ...(b.cardNumber !== undefined ? { cardNumber: String(b.cardNumber).replace(/\s+/g, '') } : {}),
        ...(b.cardHolder !== undefined ? { cardHolder: String(b.cardHolder) } : {}),
        ...(b.dailyCapToman !== undefined ? { dailyCapToman: Number(b.dailyCapToman) } : {}),
        ...(b.sortOrder !== undefined ? { sortOrder: Number(b.sortOrder) } : {}),
        ...(b.isActive !== undefined ? { isActive: b.isActive ? 1 : 0 } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(bankCards.id, id))
      .returning();
    return rows[0] ? c.json({ card: rows[0] }) : c.json({ error: { code: 'NOT_FOUND', message: 'کارت یافت نشد' } }, 404);
  });

  router.delete('/cards/:id', async (c) => {
    await deps.db.delete(bankCards).where(eq(bankCards.id, Number(c.req.param('id'))));
    return c.json({ deleted: true });
  });

  router.get('/telegram-admins', async (c) => {
    const admins = await deps.db.select().from(telegramAdmins).orderBy(telegramAdmins.id);
    return c.json({ admins });
  });

  router.post('/telegram-admins', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { target?: string; role?: 'admin' | 'super_admin' };
    const target = String(b.target ?? '').trim();
    if (!target) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'شناسه یا نام کاربری تلگرام الزامی است.' } }, 400);
    const now = Date.now();
    const isNum = /^\d+$/.test(target);
    const tgId = isNum ? Number(target) : null;
    const uname = !isNum ? target.replace(/^@/, '').toLowerCase() : null;
    const role = b.role === 'super_admin' ? 'super_admin' : 'admin';

    const existing = tgId
      ? firstRow(await deps.db.select().from(telegramAdmins).where(eq(telegramAdmins.telegramUserId, tgId)))
      : uname
        ? firstRow(await deps.db.select().from(telegramAdmins).where(eq(telegramAdmins.username, uname)))
        : null;

    if (existing) {
      const rows = await deps.db
        .update(telegramAdmins)
        .set({ isActive: 1, role, updatedAt: now })
        .where(eq(telegramAdmins.id, existing.id))
        .returning();
      return c.json({ admin: rows[0] });
    }
    const rows = await deps.db
      .insert(telegramAdmins)
      .values({ telegramUserId: tgId, username: uname, role, isActive: 1, addedBy: c.get('admin').username, createdAt: now, updatedAt: now })
      .returning();
    return c.json({ admin: rows[0] }, 201);
  });

  router.delete('/telegram-admins/:id', async (c) => {
    await deps.db.delete(telegramAdmins).where(eq(telegramAdmins.id, Number(c.req.param('id'))));
    return c.json({ deleted: true });
  });

  router.get('/settings', async (c) => {
    return c.json({ settings: serializeAdminSettingsCf(await deps.settings.load()) });
  });

  router.put('/settings', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = runtimeSettingsSchema.partial().safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_SETTINGS', message: parsed.error.issues[0]?.message ?? 'تنظیمات نامعتبر است.' } }, 400);
    }
    const updated = await deps.settings.updateMany(parsed.data, c.get('admin').id, extractCfMeta(c));
    deps.panelMgr.registry.applyControls(updated.provider_controls);
    return c.json({ settings: serializeAdminSettingsCf(updated) });
  });

  router.post('/channels/:kind/verify', async (c) => {
    const kind = c.req.param('kind') as 'archive' | 'alerts' | 'forced_join';
    const body = (await c.req.json().catch(() => ({}))) as { chatId?: string };
    const chatId = String(body.chatId ?? '').trim();
    if (!chatId) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'شناسه کانال الزامی است.' } }, 400);
    const tgRes = await callTelegramBotApi(deps.env.TELEGRAM_BOT_TOKEN, 'getChat', { chat_id: chatId });
    const now = Date.now();
    const cur = await deps.settings.getChannelConfig(kind);
    const nextChannel = {
      ...cur,
      chatId,
      verified: tgRes.ok,
      verifiedAt: tgRes.ok ? now : null,
      chatTitle: tgRes.ok ? String((tgRes.result as { title?: string })?.title ?? chatId) : null,
      lastError: tgRes.ok ? null : tgRes.description ?? 'بررسی ناموفق بود',
    };
    await deps.settings.saveChannelConfig(kind, nextChannel, c.get('admin').id, 'channel.verify', extractCfMeta(c));
    return c.json({ ok: tgRes.ok, channel: nextChannel, message: tgRes.ok ? 'کانال با موفقیت تایید شد.' : (nextChannel.lastError ?? 'خطا') });
  });

  router.get('/telegram/status', async (c) => {
    if (!deps.env.TELEGRAM_BOT_TOKEN?.trim()) {
      return c.json({
        botUsername: null,
        botId: null,
        webhookUrl: '',
        pendingUpdateCount: 0,
        lastErrorDate: null,
        lastErrorMessage: 'حالت استیجینگ/پنل کلادفلر (ربات متصل به تلگرام نیست)',
        maxConnections: null,
        ipAddress: null,
      });
    }
    const [me, wh] = await Promise.all([
      callTelegramBotApi(deps.env.TELEGRAM_BOT_TOKEN, 'getMe'),
      callTelegramBotApi(deps.env.TELEGRAM_BOT_TOKEN, 'getWebhookInfo'),
    ]);
    const meObj = (me.result as { id?: number; username?: string } | undefined) ?? {};
    const whObj = (wh.result as { url?: string; pending_update_count?: number; last_error_date?: number; last_error_message?: string; max_connections?: number; ip_address?: string } | undefined) ?? {};
    return c.json({
      botUsername: meObj.username ?? null,
      botId: meObj.id ?? null,
      webhookUrl: whObj.url ?? '',
      pendingUpdateCount: whObj.pending_update_count ?? 0,
      lastErrorDate: whObj.last_error_date ?? null,
      lastErrorMessage: whObj.last_error_message ?? null,
      maxConnections: whObj.max_connections ?? null,
      ipAddress: whObj.ip_address ?? null,
    });
  });

  router.post('/telegram/webhook/sync', async (c) => {
    return c.json({ ok: true, skipped: true, detail: 'در این پیش‌نمایش کلادفلر وب‌هوک تلگرام تغییر داده نشد تا ربات سرور زنده اختلال نبیند.' });
  });

  router.post('/telegram/test-alert', async (c) => {
    return c.json({ deliveredChats: 0, alertsChannelDelivered: false });
  });

  router.get('/setup-checklist', async (c) => {
    const origin = new URL(c.req.url).origin;
    const checklist = await computeSetupChecklistD1(deps.db, deps.settings, {
      brandName: deps.env.APP_NAME || 'SubFlow',
      brandTitle: deps.env.APP_TITLE || 'پنل مدیریت SubFlow',
      usernamePrefix: deps.env.USERNAME_PREFIX || '',
      domainUrl: deps.env.PUBLIC_URL || origin,
    });
    return c.json({ checklist });
  });

  router.get('/audit-logs', async (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)));
    const action = c.req.query('action')?.trim();
    const base = deps.db.select().from(auditLogs);
    const logs = action
      ? await base.where(eq(auditLogs.action, action)).orderBy(desc(auditLogs.id)).limit(limit)
      : await base.orderBy(desc(auditLogs.id)).limit(limit);
    return c.json({ logs });
  });

  router.get('/system-logs', async (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)));
    const level = c.req.query('level')?.trim();
    const q = c.req.query('q')?.trim().toLowerCase();
    const rows = await deps.db.select().from(systemLogs).orderBy(desc(systemLogs.id)).limit(limit);
    const filtered = rows.filter(
      (r) => (!level || r.level === level) && (!q || r.message.toLowerCase().includes(q) || r.module.toLowerCase().includes(q)),
    );
    return c.json({
      logs: filtered,
      counts: {
        info: rows.filter((r) => r.level === 'info').length,
        warn: rows.filter((r) => r.level === 'warn').length,
        error: rows.filter((r) => r.level === 'error').length,
      },
    });
  });

  router.get('/monitoring', async (c) => {
    return c.json({
      latestSnapshots: [],
      incidents: [],
      lastBackup: { status: 'cloudflare_d1', note: 'Use d1-to-sqlite.mjs or Cloudflare D1 Time Travel' },
    });
  });

  router.post('/monitoring/run', async (c) => {
    await deps.panelMgr.reloadAll();
    const health = await deps.panelMgr.registry.healthCheckAll();
    return c.json({ ok: true, providers: health, latestSnapshots: [], incidents: [] });
  });

  router.get('/system/updates', (c) => {
    return c.json({
      updates: {
        currentVersion: '1.2.1',
        latestVersion: '1.2.1',
        updateAvailable: false,
        checkedAtMs: Date.now(),
        installMethod: 'cloudflare_worker',
        canOneClickUpdate: false,
        manualHint: 'برای آپدیت روی کلادفلر از اسکریپت deploy-cloudflare.mjs استفاده کنید.',
      },
    });
  });

  router.post('/system/backup', async (c) => {
    const row = await deps.db.$raw.prepare('SELECT COUNT(*) AS cnt FROM users').first<{ cnt: number }>();
    return c.json({
      ok: true,
      sizeBytes: 0,
      integrity: row ? 'ok (D1)' : 'ok',
      archivedToChannel: false,
    });
  });

  router.post('/system/updates/apply', (c) => {
    return c.json({ started: false, message: 'ارتقای نسخه ورکر از طریق اجرای deploy-cloudflare.mjs انجام می‌شود.' });
  });
}
