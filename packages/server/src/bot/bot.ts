import { Bot, InlineKeyboard } from 'grammy';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { SlidingWindowCounter } from '../api/middleware/rate-limit.js';
import { logger } from '../core/logging/logger.js';
import { describeIncomingUpdate } from '../services/user-message.service.js';
import { registerConversationAndMenuRouter } from './fsm.js';
import { registerAdminPanelHandlers, resolveTelegramAdminActor } from './handlers/admin-panel.js';
import { registerAdminReceiptHandlers } from './handlers/admin-receipts.js';
import { registerAppsHandlers } from './handlers/apps.js';
import { registerBuyHandlers } from './handlers/buy.js';
import { registerFaqHandlers } from './handlers/faq.js';
import { registerGuidesHandlers } from './handlers/guides.js';
import { registerRenewHandlers } from './handlers/renew.js';
import { registerStartHandler } from './handlers/start.js';
import { registerSubscriptionsHandlers } from './handlers/subscriptions.js';
import { registerTrialHandlers } from './handlers/trial.js';
import { registerWalletHandlers } from './handlers/wallet.js';
import type { AppServices } from './types.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface PolyfillAbortSignal {
  aborted?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export function createTelegramDispatcher(): Agent {
  return new Agent({
    keepAliveTimeout: 45_000,
    keepAliveMaxTimeout: 180_000,
    connections: 32,
    pipelining: 1,
    connect: { family: 4, timeout: 10_000 },
  });
}

function buildPooledFetch(dispatcher: Dispatcher) {
  return (url: unknown, init: Record<string, unknown> = {}) => {
    const {
      signal: rawSignal,
      agent: _ignoredAgent,
      compress: _ignoredCompress,
      ...rest
    } = init;

    let nativeSignal: AbortSignal | undefined;
    let cleanup: (() => void) | undefined;

    if (rawSignal instanceof AbortSignal) {
      nativeSignal = rawSignal;
    } else if (rawSignal && typeof rawSignal === 'object') {
      const poly = rawSignal as PolyfillAbortSignal;
      const controller = new AbortController();
      if (poly.aborted) {
        controller.abort();
      } else if (typeof poly.addEventListener === 'function') {
        const onAbort = () => controller.abort();
        poly.addEventListener('abort', onAbort);
        cleanup = () => poly.removeEventListener?.('abort', onAbort);
      }
      nativeSignal = controller.signal;
    }

    return undiciFetch(String(url), {
      ...(rest as Record<string, unknown>),
      ...(nativeSignal ? { signal: nativeSignal } : {}),
      dispatcher,
    } as Parameters<typeof undiciFetch>[1]).finally(() => {
      cleanup?.();
    }) as unknown as Promise<Awaited<ReturnType<typeof fetch>>>;
  };
}

export function createTelegramBot(botToken: string, dispatcher?: Dispatcher): Bot {
  const bot = new Bot(
    botToken,
    dispatcher
      ? {
          client: {
            fetch: buildPooledFetch(dispatcher) as unknown as NonNullable<
              ConstructorParameters<typeof Bot>[1]
            >['client'] extends infer C
              ? C extends { fetch?: infer F }
                ? F
                : never
              : never,
          },
        }
      : undefined,
  );
  bot.catch((err) => {
    logger.error('bot', 'Unhandled bot error', {
      error: err.error instanceof Error ? err.error.message : String(err.error),
    });
  });
  return bot;
}

export function bindBotHandlers(bot: Bot, deps: AppServices): void {
  const insertUpdateStmt = deps.sqlite.prepare(
    'INSERT OR IGNORE INTO processed_telegram_updates (update_id, processed_at) VALUES (?, ?)',
  );
  const deleteUpdateStmt = deps.sqlite.prepare(
    'DELETE FROM processed_telegram_updates WHERE update_id = ?',
  );
  const pruneUpdatesStmt = deps.sqlite.prepare(
    'DELETE FROM processed_telegram_updates WHERE processed_at < ?',
  );
  const perUserThrottle = new SlidingWindowCounter(10_000, 20);
  const throttleWarned = new SlidingWindowCounter(10_000, 1);
  let updatesHandled = 0;

  bot.use(async (ctx, next) => {
    const updateId = ctx.update?.update_id;
    if (typeof updateId === 'number') {
      const now = Date.now();
      const res = insertUpdateStmt.run(updateId, now);
      if (res.changes === 0) {
        logger.info('bot.dedup', 'Duplicate Telegram update skipped', { updateId });
        return;
      }
      updatesHandled += 1;
      if (updatesHandled % 200 === 0) {
        pruneUpdatesStmt.run(now - SEVEN_DAYS_MS);
      }
    }

    if (deps.userMessageService) {
      const inbound = describeIncomingUpdate(ctx);
      if (inbound) {
        deps.userMessageService.recordIncoming(inbound);
      }
    }

    const fromId = ctx.from?.id;
    const isAdminUser =
      typeof fromId === 'number' && resolveTelegramAdminActor(ctx.from, deps) !== null;
    if (typeof fromId === 'number' && !isAdminUser) {
      if (ctx.chat?.type === 'private') {
        const existingUser = deps.userService.getById(fromId);
        if (existingUser?.isBanned === 1) {
          const bannedMsg =
            deps.settingsService.getAll().bot_texts.banned_notice ||
            '⛔️ دسترسی شما به ربات توسط مدیریت مسدود شده است.';
          if (ctx.callbackQuery) {
            await ctx.answerCallbackQuery(bannedMsg).catch(() => {});
          } else if (ctx.message) {
            await ctx.reply(bannedMsg).catch(() => {});
          }
          return;
        }

        const cbData = ctx.callbackQuery?.data;
        const msgText = ctx.message?.text?.trim() ?? '';
        const skipForcedGate = cbData === 'forced_join:recheck' || msgText === '/cancel';
        if (!skipForcedGate && (ctx.message || ctx.callbackQuery)) {
          if (msgText.startsWith('/start')) {
            const parts = msgText.split(/\s+/);
            const startPayload = parts[1]?.trim() ?? '';
            const ensured = deps.userService.upsertTelegramUser({
              id: fromId,
              username: ctx.from?.username ?? null,
              firstName: ctx.from?.first_name ?? null,
              lastName: ctx.from?.last_name ?? null,
            });
            if (startPayload) {
              deps.userService.attributeReferral(ensured.id, startPayload);
            }
          }
          const fj = await deps.channelService.checkForcedJoinMembership(fromId);
          if (fj.required && !fj.isMember) {
            const cfg = deps.settingsService.getAll();
            const kb = new InlineKeyboard();
            if (fj.inviteUrl) {
              kb.url(cfg.bot_texts.forced_join_button || '📢 عضویت در کانال', fj.inviteUrl).row();
            }
            kb.text(cfg.bot_texts.forced_join_verify_button || '✅ عضو شدم / بررسی مجدد', 'forced_join:recheck');
            const gateText = cfg.bot_texts.forced_join_prompt ||
              '🔒 برای استفاده از خدمات ربات، لطفاً ابتدا در کانال رسمی ما عضو شوید و سپس دکمه بررسی را بزنید.';
            if (ctx.callbackQuery) {
              await ctx.answerCallbackQuery('ابتدا عضو کانال شوید.').catch(() => {});
            }
            await ctx.reply(gateText, { reply_markup: kb }).catch(() => {});
            return;
          }
        }
      }
      const userKey = `tg:${fromId}`;
      if (!perUserThrottle.hit(userKey)) {
        logger.warn('bot.throttle', 'Per-user bot throttle triggered', { fromId, updateId });
        if (ctx.callbackQuery) {
          await ctx.answerCallbackQuery('درخواست‌های شما بیش از حد مجاز است؛ کمی صبر کنید.').catch(() => {});
        } else if (throttleWarned.hit(userKey)) {
          await ctx.reply('تعداد درخواست‌های شما در لحظه زیاد است. لطفاً چند ثانیه صبر کنید.').catch(() => {});
        }
        return;
      }
    }

    const updateKind = ctx.callbackQuery ? 'callback_query' : ctx.message ? 'message' : 'other';
    logger.info('bot.update', 'Processing Telegram update', {
      updateId,
      updateKind,
      fromId,
    });
    try {
      await next();
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/403|bot was blocked|user is deactivated|chat not found/i.test(errMsg)) {
        if (typeof fromId === 'number') {
          deps.userService.markBotBlocked(fromId);
        }
        logger.warn('bot.handler', 'Bot blocked by user while replying', { updateId, fromId });
        return;
      }
      if (/message is not modified/i.test(errMsg)) {
        return;
      }
      if (typeof updateId === 'number') {
        try {
          deleteUpdateStmt.run(updateId);
        } catch {
          // Best-effort rollback so Telegram retries can reprocess failed updates
        }
      }
      logger.error('bot.handler', 'Bot update handler failed', {
        updateId,
        updateKind,
        fromId,
        err,
      });
      throw err;
    }
  });

  registerStartHandler(bot, deps);
  registerAdminReceiptHandlers(bot, deps);
  registerAdminPanelHandlers(bot, deps);
  registerBuyHandlers(bot, deps);
  registerRenewHandlers(bot, deps);
  registerWalletHandlers(bot, deps);
  registerSubscriptionsHandlers(bot, deps);
  registerTrialHandlers(bot, deps);
  registerAppsHandlers(bot, deps);
  registerGuidesHandlers(bot, deps);
  registerFaqHandlers(bot, deps);
  registerConversationAndMenuRouter(bot, deps);
}
