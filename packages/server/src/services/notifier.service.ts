import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { InputFile, InlineKeyboard, type Bot } from 'grammy';
import { scrubSecretString } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { orders } from '../db/schema.js';
import type { ChannelService } from './channel.service.js';
import type { ReceiptService } from './receipt.service.js';
import type { SettingsService } from './settings.service.js';
import type { SubscriptionService } from './subscription.service.js';
import type { TelegramAdminService } from './telegram-admin.service.js';
import type { UserService } from './user.service.js';

export function formatToman(amount: number): string {
  return new Intl.NumberFormat('fa-IR').format(amount);
}

export class NotifierService {
  private channelService?: ChannelService;
  private telegramAdminService?: TelegramAdminService;
  private db?: AppDatabase;

  constructor(
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
    private readonly userService: UserService,
    private readonly receiptService: ReceiptService,
    private readonly subscriptionService: SubscriptionService,
  ) {}

  attachChannelService(channelService: ChannelService): void {
    this.channelService = channelService;
  }

  attachTelegramAdminService(telegramAdminService: TelegramAdminService): void {
    this.telegramAdminService = telegramAdminService;
  }

  attachDb(db: AppDatabase): void {
    this.db = db;
  }

  private claimDeliveryLock(orderId?: number | null): boolean {
    if (!this.db || !orderId) return true;
    const now = Date.now();
    const staleCutoff = now - 60_000;
    const res = this.db
      .update(orders)
      .set({ deliveryClaimedAt: now, updatedAt: now })
      .where(
        and(
          eq(orders.id, orderId),
          isNull(orders.deliveredToUserAt),
          or(isNull(orders.deliveryClaimedAt), lt(orders.deliveryClaimedAt, staleCutoff)),
        ),
      )
      .run();
    return res.changes > 0;
  }

  private releaseDeliveryLock(orderId?: number | null): void {
    if (!this.db || !orderId) return;
    this.db
      .update(orders)
      .set({ deliveryClaimedAt: null, updatedAt: Date.now() })
      .where(and(eq(orders.id, orderId), isNull(orders.deliveredToUserAt)))
      .run();
  }

  private markOrderDelivered(orderId?: number | null): void {
    if (!this.db || !orderId) return;
    const now = Date.now();
    this.db
      .update(orders)
      .set({ deliveredToUserAt: now, deliveryClaimedAt: now, updatedAt: now })
      .where(eq(orders.id, orderId))
      .run();
  }

  private getAlertChatTargets(): Array<string | number> {
    const base = this.channelService
      ? this.channelService.getAlertTargets().allChatIds
      : (() => {
          const all = this.settingsService.getAll();
          const out: Array<string | number> = [];
          const seen = new Set<string>();
          if (all.admin_alerts_channel.enabled && all.admin_alerts_channel.chatId.trim()) {
            const id = all.admin_alerts_channel.chatId.trim();
            seen.add(id);
            out.push(id);
          }
          for (const id of all.admin_notify_chat_ids) {
            if (!seen.has(String(id))) {
              seen.add(String(id));
              out.push(id);
            }
          }
          return out;
        })();

    const out = [...base];
    const seen = new Set(out.map((x) => String(x)));
    if (this.telegramAdminService) {
      for (const id of this.telegramAdminService.listActiveAlertTelegramIds()) {
        if (!seen.has(String(id))) {
          seen.add(String(id));
          out.push(id);
        }
      }
    }
    return out;
  }

  async notifyUserText(userId: number, text: string): Promise<void> {
    try {
      await this.bot.api.sendMessage(userId, text, { parse_mode: 'HTML' });
    } catch {
      // Non-fatal if user blocked bot
    }
  }

  async sendSystemAlert(htmlText: string): Promise<void> {
    const safeHtml = scrubSecretString(htmlText);
    const targets = this.getAlertChatTargets();
    for (const chatId of targets) {
      try {
        await this.bot.api.sendMessage(chatId, safeHtml, { parse_mode: 'HTML' });
      } catch {
        // Ignore single destination failure
      }
    }
  }

  async deliverSubscriptionToUser(
    userId: number,
    subscription: { orderId?: number | null; label: string; subscriptionUrl: string },
    prefixText?: string,
    deliveryOrderId?: number,
  ): Promise<boolean> {
    const effectiveOrderId = deliveryOrderId ?? subscription.orderId ?? null;
    if (!this.claimDeliveryLock(effectiveOrderId)) {
      return false;
    }

    const caption = [
      prefixText ?? '✅ اشتراک شما با موفقیت فعال شد.',
      `<b>پلن:</b> ${this.escapeHtml(subscription.label)}`,
      '',
      '<b>لینک اشتراک:</b>',
      `<code>${this.escapeHtml(subscription.subscriptionUrl)}</code>`,
    ].join('\n');

    try {
      const qrPng = await this.subscriptionService.generateQrPngBuffer(
        subscription.subscriptionUrl,
      );
      await this.bot.api.sendPhoto(userId, new InputFile(qrPng, 'subscription-qr.png'), {
        caption,
        parse_mode: 'HTML',
      });
      this.markOrderDelivered(effectiveOrderId);
      return true;
    } catch (photoErr: unknown) {
      const photoMsg = photoErr instanceof Error ? photoErr.message : String(photoErr);
      if (/403|blocked|deactivated|chat not found/i.test(photoMsg)) {
        this.userService.markBotBlocked(userId);
        this.releaseDeliveryLock(effectiveOrderId);
        return false;
      }
      try {
        await this.bot.api.sendMessage(userId, caption, { parse_mode: 'HTML' });
        this.markOrderDelivered(effectiveOrderId);
        return true;
      } catch (msgErr: unknown) {
        const msg = msgErr instanceof Error ? msgErr.message : String(msgErr);
        if (/403|blocked|deactivated|chat not found/i.test(msg)) {
          this.userService.markBotBlocked(userId);
        }
        this.releaseDeliveryLock(effectiveOrderId);
        return false;
      }
    }
  }

  async sendAppFileToUser(userId: number, fileId: string, caption: string): Promise<void> {
    await this.bot.api.sendDocument(userId, fileId, { caption });
  }

  private getReceiptChannelTargets(): string[] {
    if (this.channelService) {
      return this.channelService.getReceiptChannelTargets().channelIds;
    }
    const all = this.settingsService.getAll();
    if (all.admin_alerts_channel.enabled && all.admin_alerts_channel.chatId.trim()) {
      return [all.admin_alerts_channel.chatId.trim()];
    }
    if (all.receipt_archive_channel.enabled && all.receipt_archive_channel.chatId.trim()) {
      return [all.receipt_archive_channel.chatId.trim()];
    }
    return [];
  }

  async dispatchReceiptToAdmins(receiptId: number): Promise<void> {
    const receipt = this.receiptService.getById(receiptId);
    if (!receipt) return;

    const user = this.userService.getById(receipt.userId);
    const channelIds = this.getReceiptChannelTargets();
    if (channelIds.length === 0) return;

    const order =
      this.db && receipt.orderId
        ? this.db.select().from(orders).where(eq(orders.id, receipt.orderId)).get()
        : undefined;

    const purposeLabel =
      receipt.purpose === 'wallet_topup'
        ? 'شارژ کیف پول'
        : order?.orderType === 'renew'
          ? `تمدید اشتراک (سفارش #${receipt.orderId})`
          : receipt.orderId
            ? `خرید اشتراک (سفارش #${receipt.orderId})`
            : 'پرداخت سفارش اشتراک';
    const userDisplay = user?.username
      ? `@${this.escapeHtml(user.username)} (<code>${receipt.userId}</code>)`
      : `<code>${receipt.userId}</code>`;

    const orderLines: string[] = [];
    if (order) {
      if (order.providerKey) {
        orderLines.push(`<b>پنل:</b> <code>${this.escapeHtml(order.providerKey)}</code>`);
      }
      if (order.requestedGb || order.requestedDays) {
        const gbTxt = order.requestedGb ? `${order.requestedGb} GB` : '—';
        const daysTxt = order.requestedDays ? `${order.requestedDays} روز` : '—';
        orderLines.push(`<b>بسته:</b> ${gbTxt} / ${daysTxt}`);
      }
      if (order.desiredUsername) {
        orderLines.push(`<b>نام کاربری درخواستی:</b> <code>${this.escapeHtml(order.desiredUsername)}</code>`);
      }
    }

    const caption = [
      `🧾 <b>رسید جدید #${receipt.id}</b>`,
      `<b>نوع:</b> ${purposeLabel}`,
      `<b>کاربر:</b> ${userDisplay}`,
      `<b>موجودی کیف پول:</b> ${formatToman(user?.walletBalance ?? 0)} تومان`,
      `<b>مبلغ ثبت‌شده:</b> ${formatToman(receipt.amountToman)} تومان`,
      ...orderLines,
      ...(receipt.cardNumberSnapshot
        ? [`<b>کارت مقصد:</b> <code>${this.escapeHtml(receipt.cardNumberSnapshot)}</code>`]
        : []),
      ...(receipt.referenceCode
        ? [`<b>کد پیگیری:</b> <code>${this.escapeHtml(receipt.referenceCode)}</code>`]
        : []),
      '<b>وضعیت:</b> در انتظار بررسی در کانال مدیریت',
    ].join('\n');

    const kb = new InlineKeyboard()
      .text('✅ تایید', `rcpt:approve:${receipt.id}`)
      .success()
      .text('❌ رد', `rcpt:reject:${receipt.id}`)
      .danger()
      .row()
      .text('📝 رد با دلیل', `rcpt:rejectmenu:${receipt.id}`)
      .text('💰 اصلاح مبلغ', `rcpt:underpay:${receipt.id}`);

    const imagePath = this.receiptService.getReceiptImagePath(receipt.id);
    const recorded: Array<{ chatId: number; messageId: number; hasPhoto: boolean }> = [];

    for (const chatId of channelIds) {
      const numericId = Number(chatId);
      try {
        if (receipt.telegramFileId) {
          const sent = await this.bot.api.sendPhoto(chatId, receipt.telegramFileId, {
            caption,
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: true });
          }
        } else if (imagePath) {
          const sent = await this.bot.api.sendPhoto(chatId, new InputFile(imagePath), {
            caption,
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: true });
          }
        } else {
          const sent = await this.bot.api.sendMessage(chatId, caption, {
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: false });
          }
        }
      } catch {
        // Continue delivering to remaining channel targets
      }
    }

    this.receiptService.recordAdminMessages(receipt.id, recorded);
  }

  async syncReviewedReceiptMessages(
    adminMessages: Array<{ chatId: number; messageId: number; hasPhoto: number }>,
    receipt: {
      id: number;
      amountToman: number;
      approvedAmountToman?: number | null;
      userId: number;
      rejectionReason: string | null;
    },
    status: 'approved' | 'rejected',
    via: 'web' | 'telegram',
    reviewerLabel?: string,
  ): Promise<void> {
    const statusText = status === 'approved' ? '✅ تایید شد' : '❌ رد شد';
    const channelText = via === 'web' ? 'پنل وب' : 'تلگرام';
    const finalAmount =
      status === 'approved' && receipt.approvedAmountToman != null
        ? receipt.approvedAmountToman
        : receipt.amountToman;
    const amountLine =
      status === 'approved' &&
      receipt.approvedAmountToman != null &&
      receipt.approvedAmountToman !== receipt.amountToman
        ? `<b>مبلغ تاییدشده:</b> ${formatToman(finalAmount)} تومان (ثبت‌شده: ${formatToman(receipt.amountToman)})`
        : `<b>مبلغ:</b> ${formatToman(finalAmount)} تومان`;
    const body = [
      `🧾 <b>رسید #${receipt.id}</b> — ${statusText}`,
      amountLine,
      `<b>کاربر:</b> <code>${receipt.userId}</code>`,
      `<b>بستر بررسی:</b> ${channelText}`,
      ...(reviewerLabel ? [`<b>بررسی‌کننده:</b> ${this.escapeHtml(reviewerLabel)}`] : []),
      ...(receipt.rejectionReason
        ? [`<b>دلیل:</b> ${this.escapeHtml(receipt.rejectionReason)}`]
        : []),
    ].join('\n');

    for (const msg of adminMessages) {
      try {
        if (msg.hasPhoto === 1) {
          await this.bot.api.editMessageCaption(msg.chatId, msg.messageId, {
            caption: body,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
          });
        } else {
          await this.bot.api.editMessageText(msg.chatId, msg.messageId, body, {
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
          });
        }
      } catch {
        // Ignore already-modified / deleted messages
      }
    }
  }

  async alertAdminsProvisionFailure(orderId: number, userId: number, error: string): Promise<void> {
    const safeErr = scrubSecretString(error).slice(0, 300);
    const text = [
      `⚠️ <b>خطا در ساخت/تمدید اشتراک</b>`,
      `<b>سفارش:</b> #${orderId}`,
      `<b>کاربر:</b> <code>${userId}</code>`,
      `<b>خطا:</b> <code>${this.escapeHtml(safeErr)}</code>`,
      'برای تلاش مجدد یا بازگشت وجه به پنل مدیریت یا /admin مراجعه کنید.',
    ].join('\n');

    await this.sendSystemAlert(text);
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}
