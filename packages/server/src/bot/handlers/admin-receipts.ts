import { InlineKeyboard, type Bot, type Context } from 'grammy';
import { AppError } from '../../core/domain/errors.js';
import { scrubSecretString } from '../../core/logging/logger.js';
import { handlePaidOrderProvisionFailure } from '../../services/order-failure.js';
import { getCurrencyLabel, renderCheckoutTemplate } from '../../services/settings.service.js';
import type { ResolvedTelegramAdmin } from '../../services/telegram-admin.service.js';
import type { AppServices } from '../types.js';
import { resolveTelegramAdminActor } from './admin-panel.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function verifyReceiptCallbackActor(
  ctx: Context,
  deps: AppServices,
  receiptId: number,
): ResolvedTelegramAdmin | null {
  if (!ctx.from || ctx.from.is_bot || ctx.from.id === 1087968824 || ctx.from.id === 136817688) {
    return null;
  }
  const admin = resolveTelegramAdminActor(ctx.from, deps);
  if (!admin) return null;

  const msg = ctx.callbackQuery?.message;
  if (msg) {
    const channelIds = deps.channelService.getReceiptChannelTargets().channelIds;
    const inChannel = channelIds.includes(String(msg.chat.id));
    const inRecordedMsg = deps.receiptService.hasAdminMessage(receiptId, msg.chat.id, msg.message_id);
    if (!inChannel && !inRecordedMsg) {
      return null;
    }
  }
  return admin;
}

export const PRESET_RECEIPT_REJECTION_REASONS = [
  'تصویر رسید ناخوانا یا ناقص است',
  'مبلغ واریزی با مبلغ فاکتور مغایرت دارد',
  'واریز در حساب بانکی تایید نشد',
  'رسید تکراری یا نامعتبر است',
] as const;

export async function executeTelegramReceiptDecision(
  ctx: Context,
  deps: AppServices,
  admin: ResolvedTelegramAdmin,
  params: {
    receiptId: number;
    decision: 'approved' | 'rejected';
    adminNote?: string;
    approvedAmountToman?: number;
    enforcementMode?: 'auto_revoke' | 'manual_only';
    restrictUserInstant?: boolean;
    answerCallback?: boolean;
  },
): Promise<{ ok: boolean; message: string }> {
  const effectiveEnforcement = params.enforcementMode ?? 'auto_revoke';
  const cfg = deps.settingsService.getAll();
  const shouldRestrict =
    params.decision === 'rejected' &&
    (params.restrictUserInstant ?? cfg.instant_delivery_auto_restrict_on_reject);

  let res: ReturnType<typeof deps.receiptService.reviewReceipt>;
  try {
    res = deps.receiptService.reviewReceipt({
      receiptId: params.receiptId,
      decision: params.decision,
      adminUserId: admin.adminUserId,
      rejectionReason: params.adminNote,
      approvedAmountToman: params.approvedAmountToman,
      enforcementMode: effectiveEnforcement,
      restrictUserInstant: shouldRestrict,
      via: 'telegram',
    });
  } catch (err) {
    const msg = err instanceof AppError ? err.message : 'خطا در بررسی رسید.';
    if (params.answerCallback) {
      await ctx.answerCallbackQuery({ text: msg, show_alert: true });
    }
    return { ok: false, message: msg };
  }

  if (res.outcome === 'already_processed') {
    if (!res.receipt) {
      if (params.answerCallback) {
        await ctx.answerCallbackQuery({ text: 'رسید پیدا نشد.', show_alert: true });
      }
      return { ok: false, message: 'رسید پیدا نشد.' };
    }
    if (params.answerCallback) {
      await ctx.answerCallbackQuery({ text: 'این رسید قبلاً بررسی شده است.', show_alert: true });
    }
    if (ctx.callbackQuery?.message) {
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
      } catch {
        // Ignore if already removed
      }
    }
    return { ok: false, message: 'این رسید قبلاً بررسی شده است.' };
  }

  if (params.answerCallback) {
    await ctx.answerCallbackQuery(params.decision === 'approved' ? 'رسید تایید شد' : 'رسید رد شد');
  }

  if (res.receipt) {
    const reviewerLabel =
      admin.displayName || (admin.username ? `@${admin.username}` : String(admin.telegramUserId));
    await deps.notifierService.syncReviewedReceiptMessages(
      res.adminMessages,
      res.receipt,
      params.decision,
      'telegram',
      reviewerLabel,
    );

    const rcCfg = deps.settingsService.getAll();
    const rcCurr = escapeHtml(getCurrencyLabel(rcCfg));
    if (res.underpaid && res.receipt.approvedAmountToman) {
      const shortfall = res.provisionalUnderpaidShortfallToman ?? 0;
      const msg =
        shortfall > 0
          ? `⚠️ رسید #${res.receipt.id} با مبلغ تعدیل‌شده <b>${res.receipt.approvedAmountToman.toLocaleString('fa-IR')} ${rcCurr}</b> تایید شد؛ به دلیل فعال بودن سرویس تحویل‌آنی، مبلغ موجود کسر و <b>${shortfall.toLocaleString('fa-IR')} ${rcCurr}</b> کسری برای پیگیری ثبت گردید.`
          : `💳 رسید #${res.receipt.id} با مبلغ تعدیل‌شده <b>${res.receipt.approvedAmountToman.toLocaleString('fa-IR')} ${rcCurr}</b> تایید و به کیف پول شما واریز شد (به دلیل کمتر بودن از مبلغ سفارش، سفارش ثبت نشد).`;
      await deps.notifierService.notifyUserText(res.receipt.userId, msg);
    } else if (params.decision === 'rejected') {
      let enforceMsg = '';
      if (deps.instantDeliveryService && res.receipt.instantProvisioned === 1) {
        const enf = await deps.instantDeliveryService.enforceRejectedReceipt({
          receiptId: res.receipt.id,
          adminUserId: admin.adminUserId,
          mode: effectiveEnforcement,
          restrictUserInstant: shouldRestrict,
          rejectionReason: params.adminNote,
        });
        if (enf.disabledSubscriptionIds.length > 0 || enf.rolledBackSubscriptionIds.length > 0) {
          enforceMsg = '\n⛔ سرویس موقت غیرفعال/برگردانده شد.';
        }
        if (enf.clawedBackWalletToman > 0) {
          enforceMsg += `\n💳 مبلغ ${enf.clawedBackWalletToman.toLocaleString('fa-IR')} ${rcCurr} اعتبار تاییدنشده از کیف پول کسر شد.`;
        }
      }
      const baseReject = renderCheckoutTemplate(
        rcCfg.bot_texts.receipt_rejected_default || '❌ رسید #{receiptId} رد شد.',
        { receiptId: res.receipt.id },
      );
      const reasonLine = params.adminNote ? `\nدلیل: ${escapeHtml(params.adminNote)}` : '';
      await deps.notifierService.notifyUserText(
        res.receipt.userId,
        `${escapeHtml(baseReject)}${reasonLine}${enforceMsg}`,
      );
    } else if (res.receipt.purpose === 'wallet_topup') {
      await deps.notifierService.notifyUserText(
        res.receipt.userId,
        escapeHtml(
          renderCheckoutTemplate(
            rcCfg.bot_texts.receipt_approved_topup ||
              '✅ رسید #{receiptId} تایید نهایی شد و کیف پول شما شارژ گردید.',
            { receiptId: res.receipt.id },
          ),
        ),
      );
    } else if (res.order && res.order.isProvisional === 1 && res.order.status === 'completed') {
      await deps.notifierService.notifyUserText(
        res.receipt.userId,
        escapeHtml(
          renderCheckoutTemplate(
            rcCfg.bot_texts.receipt_approved_instant_order ||
              '✅ رسید #{receiptId} تایید نهایی شد و سرویس شما به‌صورت قطعی فعال ماند.',
            { receiptId: res.receipt.id },
          ),
        ),
      );
    }

    void deps.receiptArchiveService.archiveReceipt(res.receipt.id);
  }

  if (res.order && res.order.status === 'paid_provisioning') {
    const prov = await deps.provisioningService.executeOrder(res.order.id);
    if (prov.outcome === 'completed') {
      const prefix =
        res.order.orderType === 'renew'
          ? cfg.bot_texts.renew_success || '✅ رسید تایید و اشتراک شما با موفقیت تمدید شد.'
          : cfg.bot_texts.delivery_default_caption || '✅ رسید تایید و اشتراک شما فعال شد.';
      await deps.notifierService.deliverSubscriptionToUser(
        res.order.userId,
        prov.subscription,
        prefix,
        res.order.id,
      );
    } else if (prov.outcome === 'failed') {
      await handlePaidOrderProvisionFailure(
        {
          orderService: deps.orderService,
          notifierService: deps.notifierService,
        },
        {
          order: prov.order,
          failureKind: prov.failureKind,
          reasonCode: prov.reasonCode,
          error: prov.error,
          source: 'telegram_receipt',
          allowAutoRefund: true,
        },
      );
    } else {
      await deps.notifierService.alertAdminsProvisionFailure(
        res.order.id,
        res.order.userId,
        'Not claimable',
      );
    }
  }

  return {
    ok: true,
    message: params.decision === 'approved' ? 'رسید تایید و پردازش شد.' : 'رسید رد شد.',
  };
}

function buildDefaultReceiptKeyboard(receiptId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ تایید', `rcpt:approve:${receiptId}`)
    .success()
    .text('❌ رد', `rcpt:reject:${receiptId}`)
    .danger()
    .row()
    .text('📝 رد با دلیل', `rcpt:rejectmenu:${receiptId}`)
    .text('💰 اصلاح مبلغ', `rcpt:underpay:${receiptId}`)
    .row()
    .text('🔍 آمار کاربر', `rcpt:uinfo:${receiptId}`);
}

export function registerAdminReceiptHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery(/^rcpt:uinfo:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const rcpt = deps.receiptService.getById(receiptId);
    if (!rcpt) {
      await ctx.answerCallbackQuery({ text: 'رسید یافت نشد.', show_alert: true });
      return;
    }
    const targetUser = deps.userService.getById(rcpt.userId);
    const userOrders = deps.orderService.listByUser(rcpt.userId, 50);
    const completedOrders = userOrders.filter((o) => o.status === 'completed' && o.orderType !== 'trial').length;
    const totalSpent = userOrders
      .filter((o) => o.status === 'completed' && o.paymentMethod !== 'free')
      .reduce((acc, o) => acc + o.amountToman, 0);
    const userReceipts = deps.receiptService.listByUser(rcpt.userId, 50);
    const approvedReceipts = userReceipts.filter((r) => r.status === 'approved').length;
    const subs = await deps.subscriptionService.listUserSubscriptions(rcpt.userId);
    const activeSubs = subs.filter((s) => s.status === 'active' || s.status === 'on_hold').length;

    const popup = [
      `👤 کاربر: ${rcpt.userId}${targetUser?.username ? ` (@${targetUser.username})` : ''}`,
      `سفارش موفق: ${completedOrders} (جمع ${totalSpent.toLocaleString('fa-IR')} ت)`,
      `رسیدهای تاییدشده: ${approvedReceipts} از ${userReceipts.length}`,
      `اشتراک فعال: ${activeSubs} از ${subs.length}`,
      `کیف پول: ${(targetUser?.walletBalance ?? 0).toLocaleString('fa-IR')} ت`,
    ].join('\n');
    await ctx.answerCallbackQuery({ text: popup.slice(0, 198), show_alert: true });
  });
  bot.callbackQuery(/^rcpt:(approve|reject):(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[2]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const action = ctx.match[1] === 'approve' ? 'approved' : 'rejected';
    await executeTelegramReceiptDecision(ctx, deps, admin, {
      receiptId,
      decision: action,
      answerCallback: true,
    });
  });

  bot.callbackQuery(/^rcpt:rejectmenu:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const kb = new InlineKeyboard();
    PRESET_RECEIPT_REJECTION_REASONS.forEach((reason, idx) => {
      kb.text(`❌ ${reason}`, `rcpt:rejpreset:${receiptId}:${idx}`).row();
    });
    kb.text('⚠️ فقط رد ثبتی (دستی)', `rcpt:rejectsoft:${receiptId}`).row();
    kb.text('✍️ دلیل دلخواه', `rcpt:rejcustom:${receiptId}`).text('⬅️ بازگشت', `rcpt:back:${receiptId}`);
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: kb });
      await ctx.answerCallbackQuery();
    } catch {
      if (ctx.callbackQuery?.message?.chat?.type === 'private') {
        await ctx.answerCallbackQuery();
        await ctx.reply(`دلیل رد رسید #${receiptId} را انتخاب کنید:`, { reply_markup: kb });
      } else {
        await ctx.answerCallbackQuery({
          text: 'امکان بروزرسانی دکمه‌های پیام کانال وجود ندارد.',
          show_alert: true,
        });
      }
    }
  });

  bot.callbackQuery(/^rcpt:rejectsoft:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await executeTelegramReceiptDecision(ctx, deps, admin, {
      receiptId,
      decision: 'rejected',
      enforcementMode: 'manual_only',
      restrictUserInstant: false,
      adminNote: 'رد ثبتی جهت بررسی دستی',
      answerCallback: true,
    });
  });

  bot.callbackQuery(/^rcpt:back:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: buildDefaultReceiptKeyboard(receiptId) });
    } catch {
      // Ignore if unchanged
    }
  });

  bot.callbackQuery(/^rcpt:rejpreset:(\d+):(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const idx = Number(ctx.match[2]);
    const reason = PRESET_RECEIPT_REJECTION_REASONS[idx];
    if (!reason) {
      await ctx.answerCallbackQuery({ text: 'گزینه نامعتبر است.', show_alert: true });
      return;
    }
    await executeTelegramReceiptDecision(ctx, deps, admin, {
      receiptId,
      decision: 'rejected',
      adminNote: reason,
      answerCallback: true,
    });
  });

  bot.callbackQuery(/^rcpt:rejcustom:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin || !ctx.from) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const receipt = deps.receiptService.getById(receiptId);
    if (!receipt || receipt.status !== 'pending') {
      await ctx.answerCallbackQuery({ text: 'این رسید دیگر در انتظار نیست.', show_alert: true });
      return;
    }
    const promptText = `📝 دلیل رد رسید <b>#${receiptId}</b> را بنویسید (برای لغو /cancel بزنید):`;
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'reject_receipt',
      targetId: receiptId,
    });
    const isPrivate = ctx.callbackQuery?.message?.chat?.type === 'private';
    if (isPrivate) {
      await ctx.answerCallbackQuery();
      await ctx.reply(promptText, { parse_mode: 'HTML' });
      return;
    }
    try {
      await ctx.api.sendMessage(ctx.from.id, promptText, { parse_mode: 'HTML' });
      await ctx.answerCallbackQuery({
        text: 'درخواست ثبت دلیل در گفت‌وگوی خصوصی با ربات ارسال شد.',
        show_alert: false,
      });
    } catch {
      deps.userService.setBotState(ctx.from.id, null);
      await ctx.answerCallbackQuery({
        text: 'ابتدا ربات را در چت خصوصی /start کنید و سپس دوباره این دکمه را بزنید.',
        show_alert: true,
      });
    }
  });

  bot.callbackQuery(/^rcpt:underpay:(\d+)$/, async (ctx) => {
    const receiptId = Number(ctx.match[1]);
    const admin = verifyReceiptCallbackActor(ctx, deps, receiptId);
    if (!admin || !ctx.from) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const receipt = deps.receiptService.getById(receiptId);
    if (!receipt) {
      await ctx.answerCallbackQuery({ text: 'رسید پیدا نشد.', show_alert: true });
      return;
    }
    if (receipt.status !== 'pending') {
      await ctx.answerCallbackQuery({ text: 'این رسید قبلاً بررسی شده است.', show_alert: true });
      return;
    }
    const promptText = `💰 مبلغ واقعی واریزشده برای رسید <b>#${receiptId}</b> را به تومان بنویسید (مبلغ ثبت‌شده: ${receipt.amountToman.toLocaleString('fa-IR')} تومان).\nدر صورت تایید، مبلغ به کیف پول کاربر اضافه می‌شود.\nبرای لغو /cancel بزنید.`;
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'underpay_receipt',
      targetId: receiptId,
    });
    const isPrivate = ctx.callbackQuery?.message?.chat?.type === 'private';
    if (isPrivate) {
      await ctx.answerCallbackQuery();
      await ctx.reply(promptText, { parse_mode: 'HTML' });
      return;
    }
    try {
      await ctx.api.sendMessage(ctx.from.id, promptText, { parse_mode: 'HTML' });
      await ctx.answerCallbackQuery({
        text: 'درخواست اصلاح مبلغ در گفت‌وگوی خصوصی با ربات ارسال شد.',
        show_alert: false,
      });
    } catch {
      deps.userService.setBotState(ctx.from.id, null);
      await ctx.answerCallbackQuery({
        text: 'ابتدا ربات را در چت خصوصی /start کنید و سپس دوباره این دکمه را بزنید.',
        show_alert: true,
      });
    }
  });
}
