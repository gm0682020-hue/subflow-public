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
  | 'bot_reply'
  | 'user_inbound'
  | 'user_callback';

const messageKindStorage = new AsyncLocalStorage<OutgoingMessageKind>();

export function runWithMessageKind<T>(kind: OutgoingMessageKind, fn: () => T): T {
  return messageKindStorage.run(kind, fn);
}

const MAX_STORED_MESSAGE_CHARS = 2000;

const LOGGED_OUTGOING_METHODS = new Set([
  'sendMessage',
  'sendPhoto',
  'sendDocument',
  'sendVideo',
  'sendAnimation',
  'sendVoice',
  'sendAudio',
  'sendSticker',
  'copyMessage',
  'forwardMessage',
  'editMessageText',
  'editMessageCaption',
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
    return scrubSecretString(cleaned).slice(0, MAX_STORED_MESSAGE_CHARS);
  }
  return `[${method}]`;
}

export interface IncomingUpdateLike {
  from?: { id?: number } | null;
  chat?: { type?: string } | null;
  message?: {
    message_id?: number;
    text?: string;
    caption?: string;
    photo?: unknown[];
    document?: { file_name?: string; mime_type?: string };
    voice?: { duration?: number };
    audio?: { title?: string; file_name?: string };
    video?: { duration?: number };
    video_note?: { duration?: number };
    animation?: { file_name?: string };
    sticker?: { emoji?: string };
    contact?: { phone_number?: string; first_name?: string };
    location?: { latitude?: number; longitude?: number };
  } | null;
  callbackQuery?: {
    data?: string;
    message?: { message_id?: number; chat?: { type?: string } };
  } | null;
  myChatMember?: {
    chat?: { type?: string };
    new_chat_member?: { status?: string };
  } | null;
}

export function describeIncomingUpdate(ctx: IncomingUpdateLike): {
  userId: number;
  kind: 'user_inbound' | 'user_callback';
  method: string;
  text: string;
  telegramMessageId: number | null;
} | null {
  const fromId = ctx.from?.id;
  if (typeof fromId !== 'number' || !Number.isSafeInteger(fromId) || fromId <= 0) {
    return null;
  }

  const chatType =
    ctx.chat?.type ??
    ctx.callbackQuery?.message?.chat?.type ??
    ctx.myChatMember?.chat?.type ??
    null;
  if (chatType !== 'private') {
    return null;
  }

  if (ctx.callbackQuery) {
    const data = (ctx.callbackQuery.data ?? '').trim() || '(empty)';
    return {
      userId: fromId,
      kind: 'user_callback',
      method: 'callback_query',
      text: scrubSecretString(`[دکمه] ${data}`).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId:
        typeof ctx.callbackQuery.message?.message_id === 'number'
          ? ctx.callbackQuery.message.message_id
          : null,
    };
  }

  if (ctx.myChatMember?.new_chat_member?.status) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'my_chat_member',
      text: `[وضعیت ربات] ${ctx.myChatMember.new_chat_member.status}`,
      telegramMessageId: null,
    };
  }

  const msg = ctx.message;
  if (!msg) return null;
  const msgId = typeof msg.message_id === 'number' ? msg.message_id : null;
  const cap = msg.caption?.trim() ? ` ${msg.caption.trim()}` : '';

  if (typeof msg.text === 'string' && msg.text.trim()) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'message',
      text: scrubSecretString(msg.text.trim()).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId: msgId,
    };
  }
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'photo',
      text: scrubSecretString(`[عکس]${cap}`).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId: msgId,
    };
  }
  if (msg.document) {
    const name = msg.document.file_name || msg.document.mime_type || 'file';
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'document',
      text: scrubSecretString(`[فایل: ${name}]${cap}`).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId: msgId,
    };
  }
  if (msg.voice) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'voice',
      text: `[ویس]${cap}`,
      telegramMessageId: msgId,
    };
  }
  if (msg.video || msg.video_note) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: msg.video ? 'video' : 'video_note',
      text: scrubSecretString(`[ویدیو]${cap}`).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId: msgId,
    };
  }
  if (msg.audio) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'audio',
      text: scrubSecretString(`[صدا: ${msg.audio.title || msg.audio.file_name || 'audio'}]${cap}`).slice(
        0,
        MAX_STORED_MESSAGE_CHARS,
      ),
      telegramMessageId: msgId,
    };
  }
  if (msg.animation) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'animation',
      text: scrubSecretString(`[گیف]${cap}`).slice(0, MAX_STORED_MESSAGE_CHARS),
      telegramMessageId: msgId,
    };
  }
  if (msg.sticker) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'sticker',
      text: `[استیکر${msg.sticker.emoji ? ` ${msg.sticker.emoji}` : ''}]`,
      telegramMessageId: msgId,
    };
  }
  if (msg.contact) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'contact',
      text: `[مخاطب: ${msg.contact.first_name ?? ''}]`.trim(),
      telegramMessageId: msgId,
    };
  }
  if (msg.location) {
    return {
      userId: fromId,
      kind: 'user_inbound',
      method: 'location',
      text: '[موقعیت مکانی]',
      telegramMessageId: msgId,
    };
  }

  return {
    userId: fromId,
    kind: 'user_inbound',
    method: 'message',
    text: '[پیام دریافتی]',
    telegramMessageId: msgId,
  };
}

export class UserMessageService {
  constructor(private readonly db: AppDatabase) {}

  recordIncoming(input: {
    userId: number;
    kind: 'user_inbound' | 'user_callback';
    method: string;
    text: string;
    telegramMessageId?: number | null;
  }): void {
    this.recordOutgoing({
      userId: input.userId,
      kind: input.kind,
      method: input.method,
      text: input.text,
      deliveryStatus: 'sent',
      telegramMessageId: input.telegramMessageId ?? null,
    });
  }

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
      const safeText = scrubSecretString(input.text).slice(0, MAX_STORED_MESSAGE_CHARS) || '[empty]';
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
