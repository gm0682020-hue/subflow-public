import { Hono } from 'hono';
import { logger } from '../../server/src/core/logging/logger.js';
import { CopyService } from '../../server/src/services/copy.service.js';
import type { SettingsService } from '../../server/src/services/settings.service.js';
import { openD1, ensureCfExtraTables } from './db/d1.js';
import { mountCfCoreAdminRoutes, type CfAdminDeps, type CfAdminRouterEnv } from './routes/admin-core.js';
import { mountCfDataAdminRoutes } from './routes/admin-data.js';
import { CfAuthService } from './services/cf-auth.service.js';
import { CfMetricsService } from './services/cf-metrics.service.js';
import { CfPanelManagerService } from './services/cf-panel.service.js';
import { CfSettingsService } from './services/cf-settings.service.js';
import type { ExecutionContext, WorkerEnv } from './types/env.js';

function createWorkerApp(env: WorkerEnv, reqHost: string) {
  const db = openD1(env.DB);
  const settings = new CfSettingsService(db, {
    receiptArchiveChannelId: env.RECEIPT_ARCHIVE_CHANNEL_ID,
    adminAlertChannelId: env.ADMIN_ALERT_CHANNEL_ID,
  });

  const encKey = env.APP_ENCRYPTION_KEY || env.ADMIN_SESSION_SECRET || 'subflow_cf_default_enc_key_32chars';
  const sessionSecret = env.ADMIN_SESSION_SECRET || encKey;
  const jwtSecret = env.MINIAPP_JWT_SECRET || sessionSecret;

  const auth = new CfAuthService(db, {
    botToken: env.TELEGRAM_BOT_TOKEN || '000000:cf_preview_disabled',
    miniappJwtSecret: jwtSecret,
    adminSessionSecret: sessionSecret,
    appEncryptionKey: encKey,
  });

  const panelMgr = new CfPanelManagerService(db, settings, encKey);
  const metrics = new CfMetricsService(db);
  const copy = new CopyService(settings as unknown as SettingsService, {
    appName: env.APP_NAME || 'SubFlow',
    appTitle: env.APP_TITLE || 'پنل مدیریت SubFlow',
    defaultLocale: env.DEFAULT_LOCALE || 'fa-IR',
  });

  const isProd = (env.NODE_ENV || 'production') === 'production';
  const deps: CfAdminDeps = {
    db,
    env,
    settings,
    auth,
    panelMgr,
    metrics,
    copy,
    isProduction: isProd,
    panelDomain: env.PANEL_DOMAIN || reqHost,
  };

  const app = new Hono<{ Bindings: WorkerEnv; Variables: { reqId: string } }>();

  app.use('*', async (c, next) => {
    const reqId = crypto.randomUUID().slice(0, 12);
    c.set('reqId', reqId);
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store, private');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.onError((err, c) => {
    logger.error('cf-worker', 'Unhandled HTTP error', { path: c.req.path, err }, c.get('reqId'));
    return c.json(
      { error: { code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : 'Internal server error' } },
      500,
    );
  });

  // Public health check for Cloudflare Worker + D1
  app.get('/internal/health', async (c) => {
    try {
      await env.DB.prepare('SELECT 1 AS ok').first();
      return c.json({
        ok: true,
        runtime: 'cloudflare-workers',
        database: 'd1',
        version: '1.2.1',
        ts: Date.now(),
      });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : 'D1 check failed' }, 503);
    }
  });

  // Webhook placeholder when Telegram bot stays decoupled on VPS or preview mode
  app.all('/wh/*', (c) => {
    return c.json({
      ok: true,
      mode: 'cloudflare_panel_preview',
      message: 'Telegram bot webhook intentionally decoupled on this preview deployment.',
    });
  });

  // Minimal MiniApp info endpoints (public catalog & copy for '/' preview)
  app.get('/api/miniapp/public', async (c) => {
    const cfg = await settings.load();
    return c.json({
      copy: copy.getMiniAppCopy(),
      currencyLabel: cfg.currency_label || 'تومان',
      trialEnabled: cfg.trial_enabled,
      maintenanceMode: cfg.maintenance_mode_enabled,
      maintenanceMessage: cfg.maintenance_message_fa,
    });
  });

  const adminRouter = new Hono<CfAdminRouterEnv>();
  mountCfCoreAdminRoutes(adminRouter, deps);
  mountCfDataAdminRoutes(adminRouter, deps);
  app.route('/api/admin', adminRouter);

  // Static Frontend Routing via Cloudflare Workers Static Assets
  app.all('*', async (c) => {
    if (!env.ASSETS) {
      return c.text('Static assets binding not configured', 500);
    }
    const url = new URL(c.req.url);
    const reqPath = url.pathname;
    if (
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/wh/') ||
      reqPath.startsWith('/internal/') ||
      reqPath === '/panel-shell.html'
    ) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    }

    const panelHost = (env.PANEL_DOMAIN || '').trim().toLowerCase();
    const miniappHost = (env.MINIAPP_DOMAIN || '').trim().toLowerCase();
    const hostLower = url.hostname.toLowerCase();

    const isAdminRoute =
      (panelHost && hostLower === panelHost) ||
      (!miniappHost && (reqPath === '/panel' || reqPath.startsWith('/panel/')));

    if (reqPath.startsWith('/assets/')) {
      const assetRes = await env.ASSETS.fetch(c.req.raw);
      if (!assetRes.ok) return c.body(null, 404);
      const headers = new Headers(assetRes.headers);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'no-referrer');
      return new Response(assetRes.body, { status: assetRes.status, headers });
    }

    const targetShell = isAdminRoute ? '/panel-shell.html' : '/index.html';
    const shellUrl = new URL(targetShell, url.origin);
    const assetRes = await env.ASSETS.fetch(new Request(shellUrl.toString(), { method: 'GET' }));
    if (!assetRes.ok) {
      return c.body(null, 404);
    }

    const headers = new Headers(assetRes.headers);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store, private');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (isAdminRoute) {
      headers.set('X-Frame-Options', 'DENY');
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none';",
      );
    } else {
      const styleHash = env.MINIAPP_CSP_STYLE_HASH || "'sha256-xy6+D8q7uZc/d00IXc8EiFXh2VYQvTtOXb+cCgCRQL0='";
      headers.set(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self'; style-src 'self' ${styleHash}; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org;`,
      );
    }
    return new Response(c.req.method === 'HEAD' ? null : assetRes.body, { status: 200, headers });
  });

  return { app, db, settings, auth };
}

let bootInitialized = false;

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const reqUrl = new URL(request.url);
    const { app, db, settings, auth } = createWorkerApp(env, reqUrl.host);

    if (!bootInitialized) {
      await ensureCfExtraTables(env.DB);
      await settings.ensureSeededDefaults({
        appName: env.APP_NAME,
        appTitle: env.APP_TITLE,
        defaultLocale: env.DEFAULT_LOCALE,
        usernamePrefix: env.USERNAME_PREFIX,
        supportContact: env.SUPPORT_CONTACT,
      });
      if (env.BOOTSTRAP_ADMIN_USERNAME && env.BOOTSTRAP_ADMIN_PASSWORD) {
        await auth.ensureBootstrapAdmin(
          env.BOOTSTRAP_ADMIN_USERNAME,
          env.BOOTSTRAP_ADMIN_PASSWORD,
          env.BOOTSTRAP_ADMIN_TELEGRAM_ID ? Number(env.BOOTSTRAP_ADMIN_TELEGRAM_ID) : undefined,
        );
      }
      bootInitialized = true;
    }

    void db;
    void ctx;
    return app.fetch(request, env, ctx);
  },
};
