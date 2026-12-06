import { InlineKeyboard, type Bot } from 'grammy';
import { AppError } from '../../core/domain/errors.js';
import { calculateShortfallTopupToman } from '../../core/domain/pricing.js';
import { formatToman } from '../../services/notifier.service.js';
import { handlePaidOrderProvisionFailure } from '../../services/order-failure.js';
import type { ProvisionResult } from '../../services/provisioning.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function showRenewSubscriptions(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  if (cfg.maintenance_mode_enabled) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn(cfg.maintenance_message_fa, kb);
    return;
  }
  const subs = (await deps.subscriptionService.listUserSubscriptions(userId)).filter(
    (s) => !s.isTrial,
  );
  if (subs.length === 0) {
    await replyFn('اشتراک قابل تمدیدی ندارید. ابتدا از بخش «خرید اشتراک» اقدام کنید.');
    return;
  }

  const kb = new InlineKeyboard();
  for (const s of subs) {
    addStyledInlineButton(kb, `${s.label} (${s.upstreamId})`, `renew:sub:${s.id}`, 'primary');
    kb.row();
  }
  await replyFn('اشتراکی که می‌خواهید تمدید کنید را انتخاب نمایید:', kb);
}

async function renderRenewOptions(
  ctx: { editMessageText: (text: string, opts?: Record<string, unknown>) => Promise<unknown> },
  sub: { id: number; label: string; providerKey: string; productId: number | null },
  ack: boolean,
  deps: AppServices,
) {
  const catalog = deps.catalogService
    .listCatalog(true)
    .filter((p) => p.providerKey === sub.providerKey);

  const variants = catalog.flatMap((p) =>
    p.variants.map((v) => ({ ...v, productName: p.name })),
  );
  const customProducts = catalog.filter((p) => p.pricingMode !== 'fixed_variants');

  if (variants.length === 0 && customProducts.length === 0) {
    await safeEditMessageText(ctx, 'پلن فعالی برای تمدید روی این ارائه‌دهنده تعریف نشده است.');
    return;
  }

  const ackFlag = ack ? 1 : 0;
  const kb = new InlineKeyboard();
  for (const v of variants) {
    addStyledInlineButton(
      kb,
      `${v.productName} ${v.name} — ${v.trafficGb}G / ${v.durationDays}d (${formatToman(v.priceToman)} ت)`,
      `renew:var:${sub.id}:${v.id}:${ackFlag}`,
      'success',
    );
    kb.row();
  }
  for (const p of customProducts) {
    addStyledInlineButton(
      kb,
      `بسته دلخواه — ${p.name}`,
      `renew:custom:${sub.id}:${p.id}`,
      'primary',
    );
    kb.row();
  }
  await safeEditMessageText(ctx, `تمدید <b>${escapeHtml(sub.label)}</b>\nتعرفه جدید را انتخاب کنید:`, {
    parse_mode: 'HTML',
    reply_markup: kb,
  });
}

async function finalizeBotWalletRenew(
  userId: number,
  orderId: number,
  res: ProvisionResult,
  deps: AppServices,
): Promise<void> {
  if (res.outcome === 'completed') {
    await deps.notifierService.deliverSubscriptionToUser(
      userId,
      res.subscription,
      '✅ اشتراک شما با موفقیت تمدید شد.',
      res.order.id,
    );
    return;
  }
  if (res.outcome === 'failed') {
    await handlePaidOrderProvisionFailure(
      {
        orderService: deps.orderService,
        notifierService: deps.notifierService,
      },
      {
        order: res.order,
        failureKind: res.failureKind,
        reasonCode: res.reasonCode,
        error: res.error,
        source: 'bot_wallet',
        allowAutoRefund: true,
      },
    );
    return;
  }
  await deps.notifierService.alertAdminsProvisionFailure(orderId, userId, 'Not claimable');
}

export function registerRenewHandlers(bot: Bot, deps: AppServices): void {
  const inFlightRenewals = new Set<number>();

  bot.callbackQuery('nav:renew', async (ctx) => {
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    await showRenewSubscriptions(
      ctx.from.id,
      (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
      deps,
    );
  });

  bot.callbackQuery(/^renew:sub:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const preview = deps.subscriptionService.previewRenewal(subId, ctx.from.id);
    if (!preview) {
      await safeEditMessageText(ctx, 'اشتراک مورد نظر یافت نشد.');
      return;
    }

    if (preview.requiresWarningAcknowledgement) {
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, 'متوجه شدم، ادامه تمدید', `renew:ack:${preview.subscription.id}`, 'danger');
      await safeEditMessageText(
        ctx,
        `⚠️ <b>هشدار پیش از تمدید</b>\n\n${preview.warningMessage}`,
        { parse_mode: 'HTML', reply_markup: kb },
      );
      return;
    }

    await renderRenewOptions(ctx, preview.subscription, true, deps);
  });

  bot.callbackQuery(/^renew:ack:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const sub = deps.subscriptionService.getByIdForUser(subId, ctx.from.id);
    if (!sub || sub.isTrial === 1) {
      await safeEditMessageText(ctx, 'اشتراک مورد نظر یافت نشد.');
      return;
    }
    await renderRenewOptions(ctx, sub, true, deps);
  });

  bot.callbackQuery(/^renew:custom:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const productId = Number(ctx.match[2]);
    const sub = deps.subscriptionService.getByIdForUser(subId, ctx.from.id);
    const product = deps.catalogService.getProductById(productId);
    if (!sub || sub.isTrial === 1 || !product || !product.isActiveBool || product.providerKey !== sub.providerKey) {
      await safeEditMessageText(ctx, 'امکان تمدید دلخواه وجود ندارد.');
      return;
    }
    if (deps.registry.isKillSwitched(product.providerKey)) {
      await safeEditMessageText(ctx, 'این سرویس‌دهنده موقتاً توسط مدیریت متوقف شده است.');
      return;
    }

    deps.userService.setBotState(ctx.from.id, {
      flow: 'custom_days',
      orderType: 'renew',
      productId: product.id,
      targetSubscriptionId: sub.id,
    });
    await safeEditMessageText(
      ctx,
      `تمدید <b>${escapeHtml(sub.label)}</b> (${escapeHtml(product.name)})\nمدت اشتراک را به <b>روز</b> وارد کنید (از ${product.minDays} تا ${product.maxDays}، گام ${product.daysStep}):`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^renew:var:(\d+):(\d+)(?::(\d+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const variantId = Number(ctx.match[2]);
    const ack = ctx.match[3] === '1' ? 1 : 0;

    const sub = deps.subscriptionService.getByIdForUser(subId, ctx.from.id);
    const variant = deps.catalogService.getVariantById(variantId);
    if (!sub || sub.isTrial === 1 || !variant || !variant.isActiveBool || variant.providerKey !== sub.providerKey) {
      await safeEditMessageText(ctx, 'اطلاعات تمدید معتبر نیست.');
      return;
    }

    const balance = deps.walletService.getBalance(ctx.from.id);
    const kb = new InlineKeyboard();
    if (balance >= variant.priceToman) {
      addStyledInlineButton(
        kb,
        'تمدید با کیف پول (آنی)',
        `renew:pay:wallet:${sub.id}:${variant.id}:${variant.priceToman}:${ack}`,
        'success',
      );
      kb.row();
    } else {
      const shortfall = calculateShortfallTopupToman(variant.priceToman, balance);
      if (shortfall > 0) {
        addStyledInlineButton(
          kb,
          `شارژ کسری کیف پول (${formatToman(shortfall)} ت)`,
          `wallet:shortfall:${shortfall}`,
          'primary',
        );
        kb.row();
      }
    }
    addStyledInlineButton(
      kb,
      'تمدید کارت به کارت',
      `renew:pay:card:${sub.id}:${variant.id}:${variant.priceToman}:${ack}`,
      'primary',
    );

    const text = [
      `<b>تمدید اشتراک:</b> ${escapeHtml(sub.label)}`,
      `<b>تعرفه:</b> ${escapeHtml(variant.productName)} — ${escapeHtml(variant.name)}`,
      `<b>مبلغ:</b> ${formatToman(variant.priceToman)} تومان`,
      `<b>موجودی کیف پول:</b> ${formatToman(balance)} تومان`,
    ].join('\n');

    await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery(/^renew:pay:wallet:(\d+):(\d+)(?::(\d+):(\d+))?$/, async (ctx) => {
    const userId = ctx.from.id;
    if (inFlightRenewals.has(userId)) {
      await ctx.answerCallbackQuery('در حال پردازش تمدید قبلی هستید؛ کمی صبر کنید...');
      return;
    }
    inFlightRenewals.add(userId);
    await ctx.answerCallbackQuery('در حال تمدید...');
    const subId = Number(ctx.match[1]);
    const variantId = Number(ctx.match[2]);
    const expectedAmountToman = ctx.match[3] ? Number(ctx.match[3]) : undefined;
    const ack = ctx.match[4] === '1';
    const msgId = ctx.callbackQuery.message?.message_id;
    const stableKey = msgId
      ? `bot-renew:${userId}:msg:${msgId}:s:${subId}:v:${variantId}:a:${expectedAmountToman ?? ''}`
      : `bot-renew:${ctx.callbackQuery.id}`;
    try {
      const order = deps.orderService.createWalletOrder({
        userId,
        orderType: 'renew',
        variantId,
        expectedAmountToman,
        targetSubscriptionId: subId,
        renewalWarningAcknowledged: ack,
        idempotencyKey: stableKey,
      });
      await ctx.editMessageText(`⏳ سفارش تمدید #${order.id} ثبت شد. در حال بروزرسانی...`);
      const res = await deps.provisioningService.executeOrder(order.id);
      await finalizeBotWalletRenew(userId, order.id, res, deps);
    } catch (err) {
      await ctx.reply(err instanceof AppError ? err.message : 'خطا در تمدید');
    } finally {
      inFlightRenewals.delete(userId);
    }
  });

  bot.callbackQuery(/^renew:pay:card:(\d+):(\d+)(?::(\d+):(\d+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const variantId = Number(ctx.match[2]);
    const expectedAmountToman = ctx.match[3] ? Number(ctx.match[3]) : undefined;
    const ack = ctx.match[4] === '1';

    const sub = deps.subscriptionService.getByIdForUser(subId, ctx.from.id);
    if (!sub || sub.isTrial === 1) {
      await ctx.editMessageText('اطلاعات تمدید معتبر نیست.');
      return;
    }

    try {
      const quote = deps.pricingService.quoteOrder({ variantId, expectedAmountToman });
      if (quote.providerKey !== sub.providerKey) {
        await ctx.editMessageText('تعرفه انتخاب‌شده با سرویس این اشتراک همخوانی ندارد.');
        return;
      }
      const cfg = deps.settingsService.getAll();
      const pickedCard = deps.cardPoolService?.selectCardForTicket();
      const cardNumber = pickedCard?.cardNumber ?? cfg.payment_card_number;
      const cardHolder = pickedCard?.cardHolder ?? cfg.payment_card_holder;
      deps.userService.setBotState(ctx.from.id, {
        flow: 'order_receipt',
        orderType: 'renew',
        productId: quote.productId,
        variantId: quote.variantId ?? undefined,
        days: quote.days,
        gb: quote.gb,
        targetSubscriptionId: sub.id,
        amountToman: quote.amountToman,
        renewalWarningAcknowledged: ack,
        cardId: pickedCard?.cardId ?? null,
        cardNumberSnapshot: cardNumber,
        cardHolderSnapshot: cardHolder,
      });

      const msg = [
        cfg.bot_texts.card_instructions,
        '',
        `<b>مبلغ دقیق:</b> ${formatToman(quote.amountToman)} تومان`,
        `<b>شماره کارت:</b> <code>${escapeHtml(cardNumber)}</code>`,
        `<b>به نام:</b> ${escapeHtml(cardHolder)}`,
        '',
        'لطفاً <b>تصویر رسید پرداخت</b> را ارسال کنید (یا /cancel بزنید).',
      ].join('\n');

      await ctx.editMessageText(msg, { parse_mode: 'HTML' });
    } catch (err) {
      await ctx.editMessageText(err instanceof AppError ? err.message : 'اطلاعات تمدید معتبر نیست.');
    }
  });

  bot.callbackQuery(/^renew:cpay:(wallet|card):(\d+):(\d+):(\d+):(\d+):(\d+)$/, async (ctx) => {
    const userId = ctx.from.id;
    const mode = ctx.match[1];
    const productId = Number(ctx.match[2]);
    const subId = Number(ctx.match[3]);
    const days = Number(ctx.match[4]);
    const gb = Number(ctx.match[5]);
    const expectedAmountToman = Number(ctx.match[6]);

    if (mode === 'wallet') {
      if (inFlightRenewals.has(userId)) {
        await ctx.answerCallbackQuery('در حال پردازش تمدید قبلی هستید؛ کمی صبر کنید...');
        return;
      }
      inFlightRenewals.add(userId);
      await ctx.answerCallbackQuery('در حال تمدید...');
      const msgId = ctx.callbackQuery.message?.message_id;
      const stableKey = msgId
        ? `bot-crenew:${userId}:msg:${msgId}:s:${subId}:p:${productId}:d:${days}:g:${gb}:a:${expectedAmountToman}`
        : `bot-crenew:${ctx.callbackQuery.id}`;
      try {
        const order = deps.orderService.createWalletOrder({
          userId,
          orderType: 'renew',
          productId,
          days,
          gb,
          expectedAmountToman,
          targetSubscriptionId: subId,
          renewalWarningAcknowledged: true,
          idempotencyKey: stableKey,
        });
        await ctx.editMessageText(`⏳ سفارش تمدید #${order.id} ثبت شد. در حال بروزرسانی...`);
        const res = await deps.provisioningService.executeOrder(order.id);
        await finalizeBotWalletRenew(userId, order.id, res, deps);
      } catch (err) {
        await ctx.reply(err instanceof AppError ? err.message : 'خطا در تمدید');
      } finally {
        inFlightRenewals.delete(userId);
      }
      return;
    }

    await ctx.answerCallbackQuery();
    try {
      const sub = deps.subscriptionService.getByIdForUser(subId, userId);
      if (!sub || sub.isTrial === 1) {
        await ctx.editMessageText('اطلاعات تمدید معتبر نیست.');
        return;
      }
      const quote = deps.pricingService.quoteOrder({ productId, days, gb, expectedAmountToman });
      if (quote.providerKey !== sub.providerKey) {
        await ctx.editMessageText('تعرفه انتخاب‌شده با سرویس این اشتراک همخوانی ندارد.');
        return;
      }
      const cfg = deps.settingsService.getAll();
      const pickedCard = deps.cardPoolService?.selectCardForTicket();
      const cardNumber = pickedCard?.cardNumber ?? cfg.payment_card_number;
      const cardHolder = pickedCard?.cardHolder ?? cfg.payment_card_holder;
      deps.userService.setBotState(ctx.from.id, {
        flow: 'order_receipt',
        orderType: 'renew',
        productId,
        days,
        gb,
        targetSubscriptionId: subId,
        amountToman: quote.amountToman,
        renewalWarningAcknowledged: true,
        cardId: pickedCard?.cardId ?? null,
        cardNumberSnapshot: cardNumber,
        cardHolderSnapshot: cardHolder,
      });
      const msg = [
        cfg.bot_texts.card_instructions,
        '',
        `<b>مبلغ دقیق:</b> ${formatToman(quote.amountToman)} تومان`,
        `<b>شماره کارت:</b> <code>${escapeHtml(cardNumber)}</code>`,
        `<b>به نام:</b> ${escapeHtml(cardHolder)}`,
        '',
        'لطفاً <b>تصویر رسید پرداخت</b> را ارسال کنید (یا /cancel بزنید).',
      ].join('\n');
      await ctx.editMessageText(msg, { parse_mode: 'HTML' });
    } catch (err) {
      await ctx.editMessageText(err instanceof AppError ? err.message : 'اطلاعات تمدید معتبر نیست.');
    }
  });
}
