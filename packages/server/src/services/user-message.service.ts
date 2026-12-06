import { AsyncLocalStorage } from 'node:async_hooks';
import { count, desc, eq } from 'drizzle-orm';
import type { Bot } from 'grammy';
import { scrubSecretString } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { userMessages } from '../db/schema.js';

export type OutgoingMessageKind =
  | 'delivery'
  | 'config_notice'
  | 'product_delivery'
  | 'refund'
  | 'order_retry'
  | 'manual_review'
  | 'receipt'
  | 'reminder'
  | 'admin_dm'
  | 'campaign'
  | 'app_file'
  | 'system_notice'
  | 'bot_reply';

const messageKindStorage = new AsyncLocalStorage<OutgoingMessageKind>();

export function runWithMessageKind<T>(kind: OutgoingMessageKind, fn: () => T): T {
  return messageKindStorage.run(kind, fn);
}

const LOGGED_OUTGOING_METHODS = new Set([
  'sendMessage',
  'sendPhoto',
  'sendDocument',
  'sendVideo',
  'sendAnimation',
  'sendVoice',
  'sendAudio',
  'sendSticker',
]);

function normalizePositiveUserId(chatId: unknown): number | null {
  if (typeof chatId === 'number') {
    return Number.isSafeInteger(chatId) && chatId > 0 ? chatId : null;
  }
  if (typeof chatId === 'string') {
    const trimmed = chatId.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function toReadableMessageText(method: string, payload: Record<string, unknown>): string {
  const raw =
    typeof payload.text === 'string'
      ? payload.text
      : typeof payload.caption === 'string'
        ? payload.caption
        : '';
  const cleaned = raw
    .replace(/<\/?(?:b|strong|i|em|u|s|code|pre|blockquote)>/gi, '')
    .replace(/<a\s+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

  if (cleaned) {
    return scrubSecretString(cleaned).slice(0, 4000);
  }
  return `[${method}]`;
}

export class UserMessageService {
  constructor(private readonly db: AppDatabase) {}

  recordOutgoing(input: {
    userId: number;
    kind?: OutgoingMessageKind;
    method?: string;
    text: string;
    deliveryStatus?: 'sent' | 'failed';
    telegramMessageId?: number | null;
    errorMessage?: string | null;
  }): void {
    if (!Number.isSafeInteger(input.userId) || input.userId <= 0) return;
    try {
      const safeText = scrubSecretString(input.text).slice(0, 4000) || '[empty]';
      const safeErr = input.errorMessage
        ? scrubSecretString(input.errorMessage).slice(0, 400)
        : null;
      this.db
        .insert(userMessages)
        .values({
          userId: input.userId,
          kind: input.kind ?? 'bot_reply',
          method: (input.method ?? 'sendMessage').slice(0, 40),
          text: safeText,
          deliveryStatus: input.deliveryStatus ?? 'sent',
          telegramMessageId:
            typeof input.telegramMessageId === 'number' && Number.isInteger(input.telegramMessageId)
              ? input.telegramMessageId
              : null,
          errorMessage: safeErr,
          createdAt: Date.now(),
        })
        .run();
    } catch {
      // Never let audit logging break live Telegram message delivery
    }
  }

  listByUser(userId: number, limit = 50, offset = 0) {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    const messages = this.db
      .select()
      .from(userMessages)
      .where(eq(userMessages.userId, userId))
      .orderBy(desc(userMessages.createdAt), desc(userMessages.id))
      .limit(safeLimit)
      .offset(safeOffset)
      .all();
    const totalRow = this.db
      .select({ total: count() })
      .from(userMessages)
      .where(eq(userMessages.userId, userId))
      .get();
    return {
      messages,
      total: Number(totalRow?.total ?? 0),
    };
  }
}

/**
 * Installs a low-level grammy API transformer so every individual user message
 * sent by bot replies, NotifierService, campaigns, reminders, or admin DMs is logged once.
 */
export function installTelegramOutgoingLogger(bot: Bot, service: UserMessageService): void {
  bot.api.config.use(async (prev, method, payload, signal) => {
    const rec = payload as Record<string, unknown> | undefined;
    const userId = LOGGED_OUTGOING_METHODS.has(method)
      ? normalizePositiveUserId(rec?.chat_id)
      : null;

    if (!userId || !rec) {
      return prev(method, payload, signal);
    }

    const kind = messageKindStorage.getStore() ?? 'bot_reply';
    const text = toReadableMessageText(method, rec);

    try {
      const res = await prev(method, payload, signal);
      if (res && typeof res === 'object' && 'ok' in res) {
        if (res.ok) {
          const msgObj = (res as { result?: { message_id?: unknown } }).result;
          const messageId =
            typeof msgObj?.message_id === 'number' ? msgObj.message_id : null;
          service.recordOutgoing({
            userId,
            kind,
            method,
            text,
            deliveryStatus: 'sent',
            telegramMessageId: messageId,
          });
        } else {
          const descStr = String((res as { description?: unknown }).description ?? 'Telegram API error');
          service.recordOutgoing({
            userId,
            kind,
            method,
            text,
            deliveryStatus: 'failed',
            errorMessage: descStr,
          });
        }
      }
      return res;
    } catch (err) {
      service.recordOutgoing({
        userId,
        kind,
        method,
        text,
        deliveryStatus: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  });
}
