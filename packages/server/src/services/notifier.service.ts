import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { InputFile, InlineKeyboard, type Bot } from 'grammy';
import { scrubSecretString } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { orders, products } from '../db/schema.js';
import type { SafeProviderUrlOptions } from '../providers/http-helpers.js';
import type { ChannelService } from './channel.service.js';
import type { ReceiptService } from './receipt.service.js';
import { getCurrencyLabel, renderCheckoutTemplate, type SettingsService } from './settings.service.js';
import {
  inspectSubscriptionConfigs,
  type SubscriptionConfigSummary,
} from './subscription-config-inspector.js';
import type { SubscriptionService } from './subscription.service.js';
import type { TelegramAdminService } from './telegram-admin.service.js';
import { runWithMessageKind, type OutgoingMessageKind } from './user-message.service.js';
import type { UserService } from './user.service.js';

export function formatToman(amount: number): string {
  return new Intl.NumberFormat('fa-IR').format(amount);
}

export class NotifierService {
  private channelService?: ChannelService;
  private telegramAdminService?: TelegramAdminService;
  private db?: AppDatabase;
  private urlPolicy?: SafeProviderUrlOptions;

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

  setUrlPolicy(urlPolicy: SafeProviderUrlOptions): void {
    this.urlPolicy = urlPolicy;
  }

  async inspectDeliveryNotice(subscription: {
    subscriptionUrl: string;
    providerKey?: string | null;
  }): Promise<SubscriptionConfigSummary> {
    const cfg = this.settingsService.getAll();
    const key = subscription.providerKey?.trim() || '';
    const customNoticeFa = key ? cfg.provider_delivery_notices?.[key] : undefined;
    return inspectSubscriptionConfigs(subscription.subscriptionUrl, {
      customNoticeFa,
      multiplierNoteTemplate: cfg.bot_texts.delivery_multiplier_note,
      urlPolicy: this.urlPolicy,
    });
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

  getProductDeliveryMessage(subscription: {
    orderId?: number | null;
    productId?: number | null;
  }): string | null {
    if (!this.db) return null;
    let productId = subscription.productId ?? null;
    if (!productId && subscription.orderId) {
      const ord = this.db
        .select({ productId: orders.productId })
        .from(orders)
        .where(eq(orders.id, subscription.orderId))
        .get();
      productId = ord?.productId ?? null;
    }
    if (!productId) return null;
    const prod = this.db
      .select({ deliveryMessageFa: products.deliveryMessageFa })
      .from(products)
      .where(eq(products.id, productId))
      .get();
    const trimmed = prod?.deliveryMessageFa?.trim();
    return trimmed ? trimmed : null;
  }

  async notifyUserText(
    userId: number,
    text: string,
    replyMarkup?: InlineKeyboard,
    kind: OutgoingMessageKind = 'system_notice',
  ): Promise<void> {
    try {
      await runWithMessageKind(kind, () =>
        this.bot.api.sendMessage(userId, text, {
          parse_mode: 'HTML',
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
      );
    } catch {
      // Non-fatal if user blocked bot
    }
  }

  async sendSystemAlert(htmlText: string, replyMarkup?: InlineKeyboard): Promise<void> {
    const safeHtml = scrubSecretString(htmlText);
    const targets = this.getAlertChatTargets();
    for (const chatId of targets) {
      try {
        await runWithMessageKind('system_notice', () =>
          this.bot.api.sendMessage(chatId, safeHtml, {
            parse_mode: 'HTML',
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          }),
        );
      } catch {
        // Ignore single destination failure
      }
    }
  }

  async deliverSubscriptionToUser(
    userId: number,
    subscription: {
      orderId?: number | null;
      productId?: number | null;
      label: string;
      subscriptionUrl: string;
      providerKey?: string | null;
      isTrial?: boolean | number;
    },
    prefixText?: string,
    deliveryOrderId?: number,
    bypassDeliveryLock = false,
  ): Promise<boolean> {
    const effectiveOrderId = bypassDeliveryLock ? null : (deliveryOrderId ?? subscription.orderId ?? null);
    if (!this.claimDeliveryLock(effectiveOrderId)) {
      return false;
    }

    const baseCaption = [
      prefixText ??
        (this.settingsService.getAll().bot_texts.delivery_default_caption ||
          '✅ اشتراک شما با موفقیت فعال شد.'),
      `<b>پلن:</b> ${this.escapeHtml(subscription.label)}`,
      '',
      '<b>لینک اشتراک:</b>',
      `<code>${this.escapeHtml(subscription.subscriptionUrl)}</code>`,
    ].join('\n');

    const configSummary = await this.inspectDeliveryNotice(subscription).catch(() => null);
    const noticeHtml = configSummary?.noticeHtml ?? null;
    const productDeliveryMsg = this.getProductDeliveryMessage({
      orderId: effectiveOrderId,
      productId: subscription.productId ?? null,
    });
    const combinedCaption = noticeHtml ? `${baseCaption}\n\n${noticeHtml}` : baseCaption;
    // Telegram enforces a strict 1024-character limit on photo captions; split cleanly when long.
    const fitsInCaption = combinedCaption.length <= 980;
    const photoCaption = fitsInCaption ? combinedCaption : baseCaption;

    const sendExtraMessages = async () => {
      if (noticeHtml && !fitsInCaption) {
        await this.notifyUserText(userId, noticeHtml, undefined, 'config_notice');
      }
      if (productDeliveryMsg) {
        await this.notifyUserText(
          userId,
          this.escapeHtml(productDeliveryMsg),
          undefined,
          'product_delivery',
        );
      }
    };

    const isTrialDelivery = Boolean(subscription.isTrial || prefixText?.includes('تست'));
    const deliveryKb = new InlineKeyboard()
      .text('📖 راهنمای اتصال', 'guides:menu')
      .text('📱 دانلود برنامه', 'apps:menu')
      .row()
      .text('📋 اشتراک‌های من', 'subs:cats');
    if (isTrialDelivery) {
      deliveryKb.text('🛒 خرید اشتراک کامل', 'nav:buy');
    } else if (this.settingsService.getAll().referral_enabled) {
      deliveryKb.text('🎁 دعوت دوستان', 'nav:referral');
    }

    try {
      const qrPng = await this.subscriptionService.generateQrPngBuffer(
        subscription.subscriptionUrl,
      );
      await runWithMessageKind('delivery', () =>
        this.bot.api.sendPhoto(userId, new InputFile(qrPng, 'subscription-qr.png'), {
          caption: photoCaption,
          parse_mode: 'HTML',
          reply_markup: deliveryKb,
        }),
      );
      await sendExtraMessages();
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
        await runWithMessageKind('delivery', () =>
          this.bot.api.sendMessage(userId, baseCaption, {
            parse_mode: 'HTML',
            reply_markup: deliveryKb,
          }),
        );
        if (noticeHtml) {
          await this.notifyUserText(userId, noticeHtml, undefined, 'config_notice');
        }
        if (productDeliveryMsg) {
          await this.notifyUserText(
            userId,
            this.escapeHtml(productDeliveryMsg),
            undefined,
            'product_delivery',
          );
        }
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
    await runWithMessageKind('app_file', () =>
      this.bot.api.sendDocument(userId, fileId, { caption }),
    );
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

    const dupInfo = this.receiptService.findDuplicateIndicators(receipt);
    const deliveryBadge =
      receipt.instantProvisioned === 1
        ? '⚡ تحویل آنی شده (فعال موقت · در انتظار تایید)'
        : '⏳ در انتظار بررسی و تایید پیش از تحویل';

    const caption = [
      `🧾 <b>رسید جدید #${receipt.id}</b>`,
      `<b>وضعیت تحویل:</b> ${deliveryBadge}`,
      ...(dupInfo.hasDuplicate
        ? [
            `🚨 <b>هشدار تکرار:</b> تصویر یا کد پیگیری با رسید قبلی (#${[...dupInfo.duplicateImageReceiptIds, ...dupInfo.duplicateRefReceiptIds].slice(0, 3).join(', #')}) مطابقت دارد!`,
          ]
        : []),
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
      .text('💰 اصلاح مبلغ', `rcpt:underpay:${receipt.id}`)
      .row()
      .text('🔍 آمار کاربر', `rcpt:uinfo:${receipt.id}`);

    const imagePath = this.receiptService.getReceiptImagePath(receipt.id);
    const recorded: Array<{ chatId: number; messageId: number; hasPhoto: boolean }> = [];

    for (const chatId of channelIds) {
      const numericId = Number(chatId);
      let delivered = false;
      if (receipt.telegramFileId) {
        try {
          const sent = await this.bot.api.sendPhoto(chatId, receipt.telegramFileId, {
            caption,
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: true });
          }
          delivered = true;
        } catch {
          // Fall through to local image path or document/message fallback
        }
      }
      if (!delivered && imagePath) {
        try {
          const sent = await this.bot.api.sendPhoto(chatId, new InputFile(imagePath), {
            caption,
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: true });
          }
          delivered = true;
        } catch {
          // Fall through to text alert
        }
      }
      if (!delivered) {
        try {
          const sent = await this.bot.api.sendMessage(chatId, caption, {
            parse_mode: 'HTML',
            reply_markup: kb,
          });
          if (Number.isSafeInteger(numericId)) {
            recorded.push({ chatId: numericId, messageId: sent.message_id, hasPhoto: false });
          }
        } catch {
          // Continue delivering to remaining channel targets
        }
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

  async notifyOrderQueuedForRetry(order: {
    id: number;
    userId: number;
    amountToman: number;
  }): Promise<void> {
    const currency = getCurrencyLabel(this.settingsService.getAll());
    const kb = new InlineKeyboard().text('💳 وضعیت کیف پول', 'wallet:view');
    const lines = [
      `⏳ <b>پرداخت سفارش #${order.id} ثبت شد</b>`,
      '',
      'سرور بالادستی موقتاً پاسخگو نیست یا در حال پردازش کند است؛ سیستم به‌طور خودکار هر چند ثانیه تلاش مجدد را انجام می‌دهد تا اشتراک برایتان ارسال شود.',
      ...(order.amountToman > 0
        ? [
            '',
            `💡 اگر ظرف چند دقیقه آینده اتصال برقرار نشود، مبلغ <b>${formatToman(order.amountToman)} ${this.escapeHtml(currency)}</b> به‌صورت خودکار به کیف‌پول شما برگردانده می‌شود و به شما اطلاع داده خواهد شد.`,
          ]
        : []),
    ];
    await this.notifyUserText(order.userId, lines.join('\n'), kb, 'order_retry');
  }

  async notifyOrderManualReviewNeeded(order: {
    id: number;
    userId: number;
  }): Promise<void> {
    const kb = new InlineKeyboard().text('💳 مشاهده کیف پول', 'wallet:view');
    const lines = [
      `🔍 <b>سفارش #${order.id} در حال بررسی فوری توسط پشتیبانی است</b>`,
      '',
      'در میانه عملیات تمدید اختلال ارتباطی با سرور رخ داده است. برای جلوگیری از تمدید تکراری یا خطا، تیم پشتیبانی وضعیت نهایی را بررسی و اشتراک یا مبلغ را برایتان اعمال می‌کند.',
    ];
    await this.notifyUserText(order.userId, lines.join('\n'), kb, 'manual_review');
  }

  async notifyOrderRefunded(params: {
    order: {
      id: number;
      userId: number;
      amountToman: number;
      orderType: string;
      productId?: number | null;
      desiredUsername?: string | null;
    };
    newBalanceToman: number;
    reason?: string | null;
    reasonCode?: string | null;
    auto?: boolean;
  }): Promise<void> {
    const { order, newBalanceToman, reason, reasonCode, auto } = params;
    const isUsernameConflict =
      reasonCode === 'username_taken' ||
      Boolean(reason && /UsernameTakenError|نام کاربری|already|duplicate|taken/i.test(reason));

    let friendlyReason =
      'به‌دلیل تکمیل نشدن فعال‌سازی خودکار روی سرور، امکان ساخت اشتراک این سفارش فراهم نشد.';
    if (isUsernameConflict && order.desiredUsername) {
      friendlyReason = `نام کاربری انتخابی شما (\u2066<code>${this.escapeHtml(order.desiredUsername)}</code>\u2069) روی سرور بالادستی از قبل پر بود (روی سرورهای اشتراکی ممکن است نام‌های کوتاه و عمومی توسط سایر کاربران ثبت شده باشد).`;
    } else if (isUsernameConflict) {
      friendlyReason = 'نام کاربری انتخاب‌شده در سرور بالادستی از قبل ثبت شده بود.';
    } else if (reason && /timeout|502|503|5xx|upstream_circuit_open|exhausted/i.test(reason)) {
      friendlyReason = 'سرور سرویس‌دهنده پس از چند بار تلاش خودکار پاسخگو نبود.';
    }

    const kb = new InlineKeyboard();
    if (order.orderType === 'purchase') {
      kb
        .text(
          '🛒 خرید مجدد با کیف پول',
          order.productId ? `buy:prod:${order.productId}` : 'nav:buy',
        )
        .row();
    } else if (order.orderType === 'renew') {
      kb.text('🔄 تلاش مجدد تمدید', 'nav:renew').row();
    }
    kb.text('💳 مشاهده کیف پول', 'wallet:view');

    const lines =
      order.amountToman > 0
        ? [
            `💳 <b>مبلغ سفارش #${order.id} به کیف‌پول شما برگردانده شد</b>`,
            '',
            `<b>دلیل:</b> ${friendlyReason}`,
            `<b>مبلغ بازگشت‌شده:</b> +${formatToman(order.amountToman)} ${this.escapeHtml(getCurrencyLabel(this.settingsService.getAll()))}`,
            `<b>موجودی فعلی کیف‌پول:</b> ${formatToman(newBalanceToman)} ${this.escapeHtml(getCurrencyLabel(this.settingsService.getAll()))}`,
            '',
            isUsernameConflict
              ? '✅ موجودی شما کاملاً حفظ شده است. همین الان می‌توانید بدون ارسال مجدد رسید، با انتخاب نام دیگر یا «🎲 نام تصادفی» و پرداخت از کیف‌پول سفارش جدید خود را در چند ثانیه ثبت کنید.'
              : `✅ وجه شما ${auto ? 'به‌صورت خودکار ' : ''}به کیف‌پول بازگشت داده شد و هر زمان می‌توانید بدون نیاز به واریز مجدد از موجودی کیف‌پول استفاده کنید.`,
          ]
        : [
            `⚠️ <b>سفارش #${order.id} لغو شد</b>`,
            '',
            `<b>دلیل:</b> ${friendlyReason}`,
          ];

    await this.notifyUserText(order.userId, lines.join('\n'), kb, 'refund');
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

    const kb = new InlineKeyboard()
      .text('🔁 تلاش مجدد', `tgadm:oretry:${orderId}`)
      .text('🎲 ریترای تصادفی', `tgadm:ord_rand:${orderId}`)
      .row()
      .text('♻️ عودت وجه به کیف‌پول', `tgadm:orefund:${orderId}`);

    await this.sendSystemAlert(text, kb);
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}
