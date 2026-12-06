import { Hono } from 'hono';
import { webhookCallback, type Bot } from 'grammy';
import { logger } from '../../core/logging/logger.js';
import { timingSafeEqualsUtf8 } from '../../core/security/crypto.js';

export function createWebhookRoutes(
  bot: Bot,
  secrets: { pathSecret: string; headerSecret: string },
): Hono {
  const router = new Hono();
  const handleUpdate = webhookCallback(bot, 'hono', {
    timeoutMilliseconds: 25_000,
    onTimeout: () => {
      logger.warn(
        'bot.webhook',
        'Webhook handler exceeded timeout; returning HTTP 200 to prevent Telegram retry storm',
      );
    },
  });

  router.post('/:secret', async (c) => {
    const pathParam = c.req.param('secret');
    const headerToken = c.req.header('x-telegram-bot-api-secret-token') ?? '';

    if (
      !timingSafeEqualsUtf8(pathParam, secrets.pathSecret) ||
      !timingSafeEqualsUtf8(headerToken, secrets.headerSecret)
    ) {
      return c.body(null, 404);
    }

    return handleUpdate(c);
  });

  router.all('*', (c) => c.body(null, 404));
  return router;
}
