import { Hono } from 'hono';
import type { AppServices } from '../bot/types.js';
import { logger } from '../core/logging/logger.js';
import type { CopyService } from '../services/copy.service.js';
import type { MetricsService } from '../services/metrics.service.js';
import {
  createRequestIdMiddleware,
  type RequestIdEnv,
} from './middleware/request-id.js';
import { createAdminRoutes } from './routes/admin.routes.js';
import { createHealthRoutes } from './routes/health.routes.js';
import { createMiniAppRoutes } from './routes/miniapp.routes.js';
import { createWebhookRoutes } from './routes/webhook.routes.js';
import { createStaticFrontendHandler } from './static-frontends.js';

export function createHttpApp(opts: {
  services: AppServices;
  copyService: CopyService;
  metricsService: MetricsService;
  webhookPathSecret: string;
  webhookHeaderSecret: string;
  miniappDomain?: string;
  panelDomain: string;
  isProduction: boolean;
  allowExternalHealthProbe?: boolean;
  trustProxyHeaders?: boolean;
  serveStaticFrontends?: 'auto' | 'true' | 'false';
  backupDir?: string;
  backupStatusFile?: string;
}): Hono<RequestIdEnv> {
  const app = new Hono<RequestIdEnv>();

  app.use('*', createRequestIdMiddleware());

  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store, private');
    }
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.onError((err, c) => {
    const reqId = c.get('reqId');
    logger.error(
      'http',
      'Unhandled HTTP exception',
      { path: c.req.path, method: c.req.method, err },
      reqId,
    );
    return c.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
          requestId: reqId,
        },
      },
      500,
    );
  });

  app.route(
    '/internal',
    createHealthRoutes({
      sqlite: opts.services.sqlite,
      registry: opts.services.registry,
      settingsService: opts.services.settingsService,
      channelService: opts.services.channelService,
      allowExternalHealthProbe: opts.allowExternalHealthProbe,
    }),
  );

  app.route(
    '/wh',
    createWebhookRoutes(opts.services.bot, {
      pathSecret: opts.webhookPathSecret,
      headerSecret: opts.webhookHeaderSecret,
    }),
  );

  app.route(
    '/api/miniapp',
    createMiniAppRoutes({
      ...opts.services,
      copyService: opts.copyService,
      trustProxyHeaders: opts.trustProxyHeaders,
    }),
  );

  app.route(
    '/api/admin',
    createAdminRoutes({
      ...opts.services,
      copyService: opts.copyService,
      metricsService: opts.metricsService,
      panelDomain: opts.panelDomain,
      isProduction: opts.isProduction,
      trustProxyHeaders: opts.trustProxyHeaders,
      backupDir: opts.backupDir,
      backupStatusFile: opts.backupStatusFile,
    }),
  );

  const staticHandler = createStaticFrontendHandler({
    mode: opts.serveStaticFrontends ?? 'auto',
    miniappDomain: opts.miniappDomain,
    panelDomain: opts.panelDomain,
  });

  app.notFound((c) => {
    const res = staticHandler(c);
    if (res) return res;
    return c.body(null, 404);
  });
  return app;
}
