import crypto from 'node:crypto';
import { InlineKeyboard, type Bot, type Context } from 'grammy';
import { AppError } from '../../core/domain/errors.js';
import { formatToman } from '../../services/notifier.service.js';
import {
  getCurrencyLabel,
  renderCheckoutTemplate,
  resolveBotMenuLabels,
  type BotMenuLabelsMap,
} from '../../services/settings.service.js';
import {
  ADMIN_MENU_LABEL,
  MENU_LABELS,
  buildMainMenuKeyboard,
  normalizePersianMenuText,
} from '../keyboards/menus.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';
import { resolveTelegramAdminActor } from './admin-panel.js';
import { showReferralView, showSupportView } from './support.js';

export function registerStartHandler(bot: Bot, deps: AppServices): void {
  bot.command('start', async (ctx) => {
    if (!ctx.from) return;
    const user = deps.userService.upsertTelegramUser({
      id: ctx.from.id,
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
    });

    if (user.isBanned === 1) {
      await ctx.reply(deps.settingsService.getAll().bot_texts.banned_notice || 'حساب کاربری شما مسدود شده است.');
      return;
    }

    const sendWelcomeForUser = async () => {
      const startPayload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
      if (startPayload) {
        deps.userService.attributeReferral(user.id, startPayload);
      }

      deps.userService.setBotState(user.id, null);
      const settings = deps.settingsService.getAll();
      const isAdmin = Boolean(resolveTelegramAdminActor(ctx.from, deps));
      const menuLabels = resolveBotMenuLabels(settings.bot_texts);
      const shopLabel =
        settings.bot_texts.shop_button_label?.trim() ||
        settings.brand_name?.trim() ||
        'فروشگاه SubFlow';

      await ctx.reply(settings.bot_texts.welcome, {
        reply_markup: buildMainMenuKeyboard(settings.bot_button_emoji_ids, isAdmin, menuLabels, {
          trialEnabled: settings.trial_enabled,
          referralEnabled: settings.referral_enabled,
        }),
      });

      await ctx.reply(
        settings.bot_texts.shop_prompt ||
          'برای دسترسی سریع به نسخه وب‌اپلیکیشن فروشگاه روی دکمه زیر بزنید:',
        {
          reply_markup: {
            inline_keyboard: [[{ text: shopLabel, web_app: { url: deps.miniappUrl } }]],
          },
        },
      );
    };

    await sendWelcomeForUser();
  });

  bot.callbackQuery('forced_join:recheck', async (ctx) => {
    const fj = await deps.channelService.checkForcedJoinMembership(ctx.from.id, { forceRefresh: true });
    if (fj.required && !fj.isMember) {
      await ctx.answerCallbackQuery({
        text: 'عضویت شما هنوز در کانال تایید نشده است. ابتدا عضو شوید.',
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery('✅ عضویت شما تایید شد.');
    deps.userService.upsertTelegramUser({
      id: ctx.from.id,
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
    });
    const settings = deps.settingsService.getAll();
    const isAdmin = Boolean(resolveTelegramAdminActor(ctx.from, deps));
    const menuLabels = resolveBotMenuLabels(settings.bot_texts);
    const shopLabel =
      settings.bot_texts.shop_button_label?.trim() ||
      settings.brand_name?.trim() ||
      'فروشگاه SubFlow';
    try {
      await ctx.deleteMessage();
    } catch {
      // Ignore if message cannot be deleted
    }
    await ctx.reply(settings.bot_texts.welcome, {
      reply_markup: buildMainMenuKeyboard(settings.bot_button_emoji_ids, isAdmin, menuLabels, {
        trialEnabled: settings.trial_enabled,
        referralEnabled: settings.referral_enabled,
      }),
    });
    await ctx.reply(
      settings.bot_texts.shop_prompt ||
        'برای دسترسی سریع به نسخه وب‌اپلیکیشن فروشگاه روی دکمه زیر بزنید:',
      {
        reply_markup: {
          inline_keyboard: [[{ text: shopLabel, web_app: { url: deps.miniappUrl } }]],
        },
      },
    );
  });

  bot.callbackQuery('nav:home', async (ctx) => {
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    await safeEditMessageText(ctx, 'لطفاً گزینه مورد نظر خود را از منوی پایین انتخاب کنید.');
  });

  bot.callbackQuery('nav:cancel', async (ctx) => {
    await ctx.answerCallbackQuery('عملیات لغو شد.');
    deps.userService.setBotState(ctx.from.id, null);
    await safeEditMessageText(ctx, 'عملیات فعلی لغو شد. می‌توانید از منوی پایین گزینه دیگری انتخاب کنید.');
  });

  bot.callbackQuery('nav:support', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSupportView(
      (txt, kb) => ctx.reply(txt, kb ? { reply_markup: kb } : undefined),
      deps,
    );
  });

  bot.callbackQuery('nav:referral', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showReferralView(
      ctx.from.id,
      (txt, kb) => ctx.reply(txt, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
      ctx.me?.username,
      (photo, caption, kb) =>
        ctx.replyWithPhoto(photo, { caption, parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
    );
  });

  bot.command('cancel', async (ctx) => {
    if (!ctx.from) return;
    deps.userService.setBotState(ctx.from.id, null);
    const settings = deps.settingsService.getAll();
    const isAdmin = Boolean(resolveTelegramAdminActor(ctx.from, deps));
    await ctx.reply('عملیات لغو شد.', {
      reply_markup: buildMainMenuKeyboard(
        settings.bot_button_emoji_ids,
        isAdmin,
        resolveBotMenuLabels(settings.bot_texts),
        {
          trialEnabled: settings.trial_enabled,
          referralEnabled: settings.referral_enabled,
        },
      ),
    });
  });

  bot.command('fileid', async (ctx) => {
    if (!ctx.from) return;
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) return;

    const target = ctx.message?.reply_to_message ?? ctx.message;
    const docId = target?.document?.file_id;
    const photoId = target?.photo?.at(-1)?.file_id;
    const found = docId ?? photoId;
    if (!found) {
      await ctx.reply('روی یک فایل یا تصویر با دستور /fileid ریپلای کنید.');
      return;
    }
    const safeFileId = found.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    await ctx.reply(`<code>${safeFileId}</code>`, { parse_mode: 'HTML' });
  });

  bot.command('chatid', async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) return;
    const forwardedChat =
      ctx.message?.forward_origin?.type === 'channel'
        ? ctx.message.forward_origin.chat
        : null;
    if (forwardedChat) {
      await ctx.reply(
        `شناسه کانال فورواردشده:\n<code>${forwardedChat.id}</code>`,
        { parse_mode: 'HTML' },
      );
      return;
    }
    await ctx.reply(`شناسه این گفتگو:\n<code>${ctx.chat.id}</code>`, { parse_mode: 'HTML' });
  });
}

async function downloadTelegramPhotoBestEffort(
  deps: AppServices,
  ctx: Context,
  fileId: string,
): Promise<Buffer | undefined> {
  try {
    const f = await ctx.api.getFile(fileId);
    if (!f.file_path || !deps.bot.token) return undefined;
    const url = `https://api.telegram.org/file/bot${deps.bot.token}/${f.file_path}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return undefined;
    const arr = await res.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > 5 * 1024 * 1024) return undefined;
    return Buffer.from(arr);
  } catch {
    return undefined;
  }
}

export async function processReceiptPhotoSubmission(
  ctx: Context,
  deps: AppServices,
  fileId: string,
  referenceCode?: string,
  preDownloadedBuffer?: Buffer,
): Promise<boolean> {
  if (!ctx.from) return false;
  const state = deps.userService.getBotState(ctx.from.id);
  if (!state || (state.flow !== 'topup_receipt' && state.flow !== 'order_receipt')) {
    return false;
  }

  const imageBuffer =
    preDownloadedBuffer ?? (await downloadTelegramPhotoBestEffort(deps, ctx, fileId));

  try {
    if (state.flow === 'topup_receipt') {
      const receipt = deps.receiptService.submitTopupReceipt({
        userId: ctx.from.id,
        amountToman: state.amountToman,
        referenceCode,
        imageBuffer,
        telegramFileId: fileId,
        cardId: state.cardId ?? null,
        cardNumberSnapshot: state.cardNumberSnapshot ?? null,
        cardHolderSnapshot: state.cardHolderSnapshot ?? null,
      });
      deps.userService.setBotState(ctx.from.id, null);
      const instantTopup = deps.instantDeliveryService?.tryProvisionTopupImmediately(receipt.id);
      const curCfg = deps.settingsService.getAll();
      const currency = getCurrencyLabel(curCfg);
      const summary = instantTopup?.credited
        ? renderCheckoutTemplate(
            curCfg.bot_texts.receipt_instant_topup_submitted ||
              '⚡ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت و اعتبار موقت در کیف پول شما اعمال شد (شماره رسید: #{receiptId}).\nرسید شما در صف بررسی نهایی ادمین است.',
            { amount: formatToman(state.amountToman), currency, receiptId: receipt.id },
          )
        : renderCheckoutTemplate(
            curCfg.bot_texts.receipt_pending_topup_submitted ||
              '✅ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت شد (شماره رسید: #{receiptId}).\nپس از بررسی ادمین به موجودی شما اضافه می‌شود.',
            { amount: formatToman(state.amountToman), currency, receiptId: receipt.id },
          );
      try {
        await ctx.replyWithPhoto(fileId, { caption: summary });
      } catch {
        await ctx.reply(summary);
      }
      await deps.notifierService.dispatchReceiptToAdmins(receipt.id);
      return true;
    }

    const { order, receipt } = deps.receiptService.submitOrderReceipt({
      userId: ctx.from.id,
      orderType: state.orderType,
      variantId: state.variantId,
      productId: state.productId,
      days: state.days,
      gb: state.gb,
      expectedAmountToman: state.amountToman,
      targetSubscriptionId: state.targetSubscriptionId,
      desiredUsername: state.desiredUsername,
      promoCode: state.promoCode,
      renewalWarningAcknowledged: state.renewalWarningAcknowledged,
      referenceCode,
      imageBuffer,
      telegramFileId: fileId,
      cardId: state.cardId ?? null,
      cardNumberSnapshot: state.cardNumberSnapshot ?? null,
      cardHolderSnapshot: state.cardHolderSnapshot ?? null,
      idempotencyKey: `bot-rcpt:${ctx.from.id}:${crypto.randomUUID()}`,
    });
    deps.userService.setBotState(ctx.from.id, null);
    const instantRes = await deps.instantDeliveryService?.tryProvisionOrderImmediately({
      orderId: order.id,
      receiptId: receipt.id,
      notifyUser: true,
    });
    const curCfg = deps.settingsService.getAll();
    const summary = instantRes?.provisioned
      ? renderCheckoutTemplate(
          curCfg.bot_texts.receipt_instant_order_submitted ||
            '⚡ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}) و تحویل آنی موقت انجام شد.\nرسید در صف بررسی ادمین قرار گرفت.',
          { orderId: order.id, receiptId: receipt.id },
        )
      : renderCheckoutTemplate(
          curCfg.bot_texts.receipt_pending_submitted ||
            '✅ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}).\nپس از تایید ادمین، اشتراک به صورت خودکار فعال و ارسال می‌شود.',
          { orderId: order.id, receiptId: receipt.id },
        );
    try {
      await ctx.replyWithPhoto(fileId, { caption: summary });
    } catch {
      await ctx.reply(summary);
    }
    await deps.notifierService.dispatchReceiptToAdmins(receipt.id);
    return true;
  } catch (err) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(
      kb,
      '⬅️ شروع مجدد',
      state.flow === 'topup_receipt' ? 'wallet:topup' : 'buy:back',
    );
    addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
    const message =
      err instanceof AppError
        ? `❌ ${err.message}`
        : '⚠️ خطا در ثبت رسید رخ داد. لطفاً دوباره تصویر رسید را ارسال کنید یا عملیات را لغو نمایید.';
    await ctx.reply(message, { reply_markup: kb });
    return true;
  }
}

export function isMainMenuLabel(text: string, customLabels?: BotMenuLabelsMap): boolean {
  const norm = normalizePersianMenuText(text);
  if (normalizePersianMenuText(ADMIN_MENU_LABEL) === norm) {
    return true;
  }
  const allValues = [
    ...Object.values(MENU_LABELS),
    ...(customLabels ? Object.values(customLabels) : []),
  ];
  return allValues.some((label) => normalizePersianMenuText(label) === norm);
}
