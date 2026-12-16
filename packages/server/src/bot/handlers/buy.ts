import { InlineKeyboard, type Bot } from 'grammy';
import { AppError, ProviderUnavailableError } from '../../core/domain/errors.js';
import { formatToman } from '../../services/notifier.service.js';
import { handlePaidOrderProvisionFailure } from '../../services/order-failure.js';
import type { ProvisionResult } from '../../services/provisioning.service.js';
import {
  buildWalletConfirmMessageText,
  getCurrencyLabel,
  renderCheckoutTemplate,
  resolvePrePurchaseNotice,
  shouldConfirmWalletCheckout,
} from '../../services/settings.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

export interface PurchaseCheckoutDraft {
  productId: number;
  variantId?: number;
  days: number;
  gb: number;
  amountToman: number;
  originalAmountToman?: number;
  discountToman?: number;
  promoCode?: string;
  desiredUsername?: string;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function renderPurchaseCheckoutSummary(
  userId: number,
  draft: PurchaseCheckoutDraft,
  replyOrEditFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const product = deps.catalogService.getProductById(draft.productId);
  if (!product || !product.isActiveBool) {
    await replyOrEditFn('سرویس انتخاب‌شده در دسترس نیست.', new InlineKeyboard());
    return;
  }

  const variant = draft.variantId ? deps.catalogService.getVariantById(draft.variantId) : null;
  const allowCustomUsername = product.providerConfig?.allowCustomUsername !== false;

  deps.userService.setBotState(userId, {
    flow: 'custom_username',
    orderType: 'purchase',
    productId: draft.productId,
    variantId: draft.variantId,
    days: draft.days,
    gb: draft.gb,
    amountToman: draft.amountToman,
    originalAmountToman: draft.originalAmountToman ?? draft.amountToman,
    discountToman: draft.discountToman ?? 0,
    promoCode: draft.promoCode,
    desiredUsername: draft.desiredUsername,
    awaitingText: false,
    awaitingPromoText: false,
  });

  const cfg = deps.settingsService.getAll();
  const currency = getCurrencyLabel(cfg);
  const walletEnabled = cfg.payment_wallet_enabled !== false;
  const cardEnabled = cfg.payment_card_to_card_enabled !== false;
  const balance = deps.walletService.getBalance(userId);
  const kb = new InlineKeyboard();
  if (walletEnabled && balance >= draft.amountToman) {
    addStyledInlineButton(
      kb,
      `✅ پرداخت با کیف پول (${formatToman(draft.amountToman)} ${currency})`,
      'buy:paychoice:wallet',
      'success',
    );
  } else if (cardEnabled) {
    addStyledInlineButton(
      kb,
      `💳 پرداخت (${formatToman(draft.amountToman)} ${currency})`,
      'buy:paychoice:card',
      'primary',
    );
  }
  kb.row();

  if (allowCustomUsername) {
    addStyledInlineButton(kb, '✍️ نام کاربری دلخواه', 'buy:uname:prompt', 'primary');
    addStyledInlineButton(kb, '🎲 نام تصادفی', 'buy:uname:random', 'primary');
    kb.row();
    if (draft.desiredUsername) {
      addStyledInlineButton(kb, '🗑 بازگشت به نام خودکار', 'buy:uname:clear', 'danger');
      kb.row();
    }
  }
  if (draft.promoCode) {
    addStyledInlineButton(kb, `🗑 حذف کد تخفیف (${draft.promoCode})`, 'buy:promo:clear', 'danger');
  } else {
    addStyledInlineButton(kb, '🎟 کد تخفیف دارم', 'buy:promo:prompt');
  }
  kb.row();
  addStyledInlineButton(kb, '⬅️ بازگشت', `buy:prod:${draft.productId}`);

  const title = variant
    ? `${escapeHtml(product.name)} — ${variant.trafficGb} گیگ ${variant.durationDays} روزه`
    : `${escapeHtml(product.name)} — بسته دلخواه`;

  const usernameLine = draft.desiredUsername
    ? `نام کاربری اشتراک: \u2066<code>${escapeHtml(draft.desiredUsername)}</code>\u2069`
    : 'نام کاربری اشتراک: تولید خودکار تصادفی';

  const breakdownLines: string[] = [];
  if (!variant) {
    const gbCost = draft.gb * product.customPricePerGbToman;
    const daysCost = draft.days * product.customPricePerDayToman;
    breakdownLines.push(
      '',
      '<b>📊 حسابرسی هزینه:</b>',
      `• حجم (${draft.gb} گیگ × ${formatToman(product.customPricePerGbToman)}): ${formatToman(gbCost)} تومان`,
      `• مدت (${draft.days} روز × ${formatToman(product.customPricePerDayToman)}): ${formatToman(daysCost)} تومان`,
    );
    if (product.customBasePriceToman > 0) {
      breakdownLines.push(`• پایه سرویس: ${formatToman(product.customBasePriceToman)} تومان`);
    }
  }

  const promoLines: string[] = [];
  if (draft.promoCode && (draft.discountToman ?? 0) > 0) {
    promoLines.push(
      `قیمت اصلی: ${formatToman(draft.originalAmountToman ?? draft.amountToman + (draft.discountToman ?? 0))} ${escapeHtml(currency)}`,
      `🎁 تخفیف (${escapeHtml(draft.promoCode)}): -${formatToman(draft.discountToman ?? 0)} ${escapeHtml(currency)}`,
    );
  }

  const preNotice = resolvePrePurchaseNotice(cfg, { product });
  const footer = cfg.bot_texts.checkout_summary_footer?.trim();

  const text = [
    `<b>${title}</b>`,
    `حجم: ${draft.gb} گیگابایت`,
    `مدت: ${draft.days} روز`,
    ...(allowCustomUsername ? [usernameLine] : []),
    ...breakdownLines,
    '',
    ...promoLines,
    `مبلغ قابل پرداخت: <b>${formatToman(draft.amountToman)} ${escapeHtml(currency)}</b>`,
    `موجودی کیف پول شما: ${formatToman(balance)} ${escapeHtml(currency)}`,
    ...(preNotice ? ['', `📌 <b>نکات پیش از خرید این سرویس:</b>`, escapeHtml(preNotice)] : []),
    ...(footer ? ['', escapeHtml(footer)] : []),
    ...(!walletEnabled && !cardEnabled
      ? ['', escapeHtml(cfg.bot_texts.payment_methods_disabled || '⛔ روش پرداخت فعالی تنظیم نشده است.')]
      : balance < draft.amountToman && cardEnabled
        ? ['', 'موجودی کیف پول برای پرداخت آنی کافی نیست؛ برای پرداخت دکمه «💳 پرداخت» را بزنید.']
        : []),
  ].join('\n');

  await replyOrEditFn(text, kb);
}

export async function showBuyProducts(
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  if (cfg.maintenance_mode_enabled) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn(escapeHtml(cfg.maintenance_message_fa), kb);
    return;
  }
  const catalog = deps.catalogService
    .listCatalog(true)
    .filter((p) => p.variants.length > 0 || p.pricingMode !== 'fixed_variants');

  if (catalog.length === 0) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('در حال حاضر پلن فعالی برای خرید ثبت نشده است.', kb);
    return;
  }

  const kb = new InlineKeyboard();
  for (const prod of catalog) {
    const suffix = deps.registry.isKillSwitched(prod.providerKey) ? ' (موقتاً متوقف)' : '';
    addStyledInlineButton(kb, `${prod.name}${suffix}`, `buy:prod:${prod.id}`, 'primary');
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  const chooseTitle = cfg.bot_texts.buy_choose_service_title?.trim() || 'سرویس مورد نظر خود را انتخاب کنید:';
  const chooseIntro = cfg.bot_texts.buy_choose_service_intro?.trim() || '';
  const body = chooseIntro
    ? `<b>${escapeHtml(chooseTitle)}</b>\n\n${escapeHtml(chooseIntro)}`
    : `<b>${escapeHtml(chooseTitle)}</b>`;
  await replyFn(body, kb);
}

async function executePurchaseCardPrompt(
  userId: number,
  draft: {
    productId: number;
    variantId?: number;
    days: number;
    gb: number;
    amountToman: number;
    desiredUsername?: string;
    promoCode?: string;
  },
  editFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const quote = deps.pricingService.quoteOrder({
    productId: draft.productId,
    variantId: draft.variantId,
    days: draft.days,
    gb: draft.gb,
    expectedAmountToman: draft.promoCode ? undefined : draft.amountToman,
  });
  const promoEval =
    draft.promoCode && deps.promoService
      ? deps.promoService.evaluateForOrder({
          code: draft.promoCode,
          userId,
          productId: quote.productId,
          originalAmountToman: quote.amountToman,
          flow: 'new',
        })
      : null;
  const finalPayAmount = promoEval ? promoEval.finalAmountToman : quote.amountToman;
  const cfg = deps.settingsService.getAll();
  const product = deps.catalogService.getProductById(quote.productId);
  const preNotice = resolvePrePurchaseNotice(cfg, { product, providerKey: quote.providerKey });
  const currency = getCurrencyLabel(cfg);
  if (cfg.payment_card_to_card_enabled === false) {
    deps.userService.setBotState(userId, null);
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت به پیش‌فاکتور', 'buy:back:preview');
    await editFn(
      cfg.bot_texts.payment_methods_disabled ||
        '⛔ در حال حاضر پرداخت کارت‌به‌کارت غیرفعال است. لطفاً با پشتیبانی تماس بگیرید.',
      kb,
    );
    return;
  }
  const pickedCard = deps.cardPoolService
    ? deps.cardPoolService.selectCardForTicket()
    : cfg.payment_card_number.trim()
      ? {
          cardId: null,
          cardNumber: cfg.payment_card_number.trim(),
          cardHolder: cfg.payment_card_holder.trim() || '—',
        }
      : null;

  deps.userService.setBotState(userId, {
    flow: 'order_receipt',
    orderType: 'purchase',
    productId: quote.productId,
    variantId: quote.variantId ?? undefined,
    days: quote.days,
    gb: quote.gb,
    desiredUsername: draft.desiredUsername,
    promoCode: promoEval?.code,
    amountToman: finalPayAmount,
    originalAmountToman: quote.amountToman,
    discountToman: promoEval?.discountToman ?? 0,
    cardId: pickedCard?.cardId ?? null,
    cardNumberSnapshot: pickedCard?.cardNumber ?? null,
    cardHolderSnapshot: pickedCard?.cardHolder ?? null,
  });

  const kb = new InlineKeyboard();
  if (!pickedCard) {
    const cleanSup = cfg.support_telegram.trim().replace(/^@/, '');
    if (cleanSup) {
      const url = /^\d+$/.test(cleanSup) ? `tg://user?id=${cleanSup}` : `https://t.me/${cleanSup}`;
      kb.url('💬 هماهنگی پرداخت با پشتیبانی', url).row();
    }
  }
  addStyledInlineButton(kb, '⬅️ بازگشت به پیش‌فاکتور', 'buy:back:preview');

  const msg = pickedCard
    ? [
        ...(preNotice ? [`📌 <b>نکات پیش از خرید:</b>`, escapeHtml(preNotice), ''] : []),
        escapeHtml(cfg.bot_texts.card_instructions),
        '',
        `<b>مبلغ دقیق:</b> ${formatToman(finalPayAmount)} ${escapeHtml(currency)}`,
        ...(draft.desiredUsername
          ? [`<b>نام کاربری اشتراک:</b> \u2066<code>${escapeHtml(draft.desiredUsername)}</code>\u2069`]
          : []),
        `<b>شماره کارت:</b> <code>${escapeHtml(pickedCard.cardNumber)}</code>`,
        `<b>به نام:</b> ${escapeHtml(pickedCard.cardHolder)}`,
        '',
        escapeHtml(cfg.bot_texts.card_submit_receipt_hint),
      ].join('\n')
    : [
        ...(preNotice ? [`📌 <b>نکات پیش از خرید:</b>`, escapeHtml(preNotice), ''] : []),
        `<b>مبلغ سفارش:</b> ${formatToman(finalPayAmount)} ${escapeHtml(currency)}`,
        ...(draft.desiredUsername
          ? [`<b>نام کاربری اشتراک:</b> \u2066<code>${escapeHtml(draft.desiredUsername)}</code>\u2069`]
          : []),
        '',
        '⚠️ در حال حاضر شماره کارت فعالی در سیستم ثبت نشده است.',
        'برای دریافت شماره کارت موقت با پشتیبانی هماهنگ کرده و سپس تصویر رسید را ارسال کنید.',
      ].join('\n');

  await editFn(msg, kb);
}

async function finalizeBotWalletPurchase(
  userId: number,
  orderId: number,
  res: ProvisionResult,
  deps: AppServices,
): Promise<void> {
  if (res.outcome === 'completed') {
    await deps.notifierService.deliverSubscriptionToUser(
      userId,
      res.subscription,
      undefined,
      orderId,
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

export function registerBuyHandlers(bot: Bot, deps: AppServices): void {
  const inFlightPurchases = new Set<number>();

  bot.callbackQuery('nav:buy', async (ctx) => {
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    await showBuyProducts(
      (text, kb) => ctx.reply(text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  bot.callbackQuery(/^buy:prod:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const productId = Number(ctx.match[1]);
    const product = deps.catalogService.listCatalog(true).find((p) => p.id === productId);
    if (!product) {
      await safeEditMessageText(ctx, 'این سرویس در دسترس نیست.');
      return;
    }
    if (deps.registry.isKillSwitched(product.providerKey)) {
      await safeEditMessageText(ctx, 'این سرویس‌دهنده موقتاً توسط مدیریت متوقف شده است.');
      return;
    }

    if (product.pricingMode === 'custom_builder' && product.variants.length === 0) {
      deps.userService.setBotState(ctx.from.id, {
        flow: 'custom_days',
        orderType: 'purchase',
        productId: product.id,
      });
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'buy:back');
      addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
      const stepHint = product.daysStep > 1 ? ` (ضریب ${product.daysStep})` : '';
      await safeEditMessageText(
        ctx,
        `<b>${escapeHtml(product.name)}</b>\nمدت اشتراک را به <b>روز</b> وارد کنید (از ${product.minDays} تا ${product.maxDays}${stepHint}):`,
        { parse_mode: 'HTML', reply_markup: kb },
      );
      return;
    }

    const kb = new InlineKeyboard();
    product.variants.forEach((v, idx) => {
      const label = `${v.trafficGb} گیگ ${v.durationDays} روزه • ${formatToman(v.priceToman)} ت`;
      addStyledInlineButton(kb, label, `buy:var:${v.id}`, 'success');
      if (idx % 2 === 1 || idx === product.variants.length - 1) {
        kb.row();
      }
    });
    if (product.pricingMode === 'both' || product.pricingMode === 'custom_builder') {
      addStyledInlineButton(kb, 'ساخت بسته دلخواه (حجم و مدت)', `buy:custom:${product.id}`, 'primary');
      kb.row();
    }
    addStyledInlineButton(kb, '⬅️ بازگشت', 'buy:back');
    await safeEditMessageText(ctx, `<b>${escapeHtml(product.name)}</b>\nتعرفه مورد نظر را انتخاب کنید:`, {
      parse_mode: 'HTML',
      reply_markup: kb,
    });
  });

  bot.callbackQuery(/^buy:custom:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const productId = Number(ctx.match[1]);
    const product = deps.catalogService.getProductById(productId);
    if (!product || !product.isActiveBool || product.pricingMode === 'fixed_variants') {
      await safeEditMessageText(ctx, 'امکان ساخت بسته دلخواه برای این سرویس فعال نیست.');
      return;
    }
    if (deps.registry.isKillSwitched(product.providerKey)) {
      await safeEditMessageText(ctx, 'این سرویس موقتاً در دسترس نیست.');
      return;
    }
    deps.userService.setBotState(ctx.from.id, {
      flow: 'custom_days',
      orderType: 'purchase',
      productId: product.id,
    });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', `buy:prod:${product.id}`);
    addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
    const stepHint = product.daysStep > 1 ? ` (ضریب ${product.daysStep})` : '';
    await safeEditMessageText(
      ctx,
      `<b>${escapeHtml(product.name)}</b>\nمدت اشتراک را به <b>روز</b> وارد کنید (از ${product.minDays} تا ${product.maxDays}${stepHint}):`,
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery('buy:back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showBuyProducts(
      (text, kb) =>
        safeEditMessageText(ctx, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  bot.callbackQuery(/^buy:var:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const variantId = Number(ctx.match[1]);
    const variant = deps.catalogService.getVariantById(variantId);
    if (!variant || !variant.isActiveBool) {
      await safeEditMessageText(ctx, 'تعرفه انتخاب‌شده در دسترس نیست.');
      return;
    }

    await renderPurchaseCheckoutSummary(
      ctx.from.id,
      {
        productId: variant.productId,
        variantId: variant.id,
        days: variant.durationDays,
        gb: variant.trafficGb,
        amountToman: variant.priceToman,
      },
      (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery('buy:uname:prompt', async (ctx) => {
    await ctx.answerCallbackQuery();
    const state = deps.userService.getBotState(ctx.from.id);
    if (!state || state.flow !== 'custom_username') {
      await ctx.reply('لطفاً دوباره بسته خود را از بخش «خرید اشتراک» انتخاب کنید.');
      return;
    }
    deps.userService.setBotState(ctx.from.id, {
      ...state,
      awaitingText: true,
    });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '🎲 انتخاب نام تصادفی', 'buy:uname:random', 'primary');
    addStyledInlineButton(kb, '↩️ بازگشت به پیش‌فاکتور', 'buy:uname:cancel');
    await ctx.reply(
      [
        '✍️ نام کاربری دلخواه اشتراک را به انگلیسی وارد کنید (۴ تا ۳۲ کاراکتر، شروع با حرف انگلیسی، مجاز: حروف، عدد، <code>-</code> و <code>_</code>).',
        '',
        '💡 <i>نکته: روی سرورهای اشتراکی ممکن است نام‌های کوتاه و عمومی (مثل ali یا reza) توسط سایر کاربران ثبت شده باشد؛ ترکیب نام با عدد (مثل ali_2026) یا گزینه «🎲 نام تصادفی» مطمئن‌تر است. اگر پس از پرداخت هم تداخل نام رخ دهد، مبلغ به‌طور کامل به کیف‌پول برمی‌گردد.</i>',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery('buy:uname:random', async (ctx) => {
    const state = deps.userService.getBotState(ctx.from.id);
    if (!state || state.flow !== 'custom_username') {
      await ctx.answerCallbackQuery({ text: 'ابتدا یک بسته را انتخاب کنید.', show_alert: true });
      return;
    }
    const product = deps.catalogService.getProductById(state.productId);
    if (!product) {
      await ctx.answerCallbackQuery({ text: 'سرویس یافت نشد.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال تولید نام تصادفی...');
    const generated = await deps.provisioningService.generateAvailableRandomUsername(
      product.providerKey,
      ctx.from.id,
    );
    await renderPurchaseCheckoutSummary(
      ctx.from.id,
      {
        productId: state.productId,
        variantId: state.variantId,
        days: state.days,
        gb: state.gb,
        amountToman: state.amountToman,
        originalAmountToman: state.originalAmountToman,
        discountToman: state.discountToman,
        promoCode: state.promoCode,
        desiredUsername: generated,
      },
      (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery('buy:uname:clear', async (ctx) => {
    const state = deps.userService.getBotState(ctx.from.id);
    if (!state || state.flow !== 'custom_username') {
      await ctx.answerCallbackQuery();
      return;
    }
    await ctx.answerCallbackQuery('نام خودکار انتخاب شد');
    await renderPurchaseCheckoutSummary(
      ctx.from.id,
      {
        productId: state.productId,
        variantId: state.variantId,
        days: state.days,
        gb: state.gb,
        amountToman: state.amountToman,
        originalAmountToman: state.originalAmountToman,
        discountToman: state.discountToman,
        promoCode: state.promoCode,
        desiredUsername: undefined,
      },
      (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery('buy:uname:cancel', async (ctx) => {
    const state = deps.userService.getBotState(ctx.from.id);
    if (!state || state.flow !== 'custom_username') {
      await ctx.answerCallbackQuery();
      return;
    }
    await ctx.answerCallbackQuery();
    await renderPurchaseCheckoutSummary(
      ctx.from.id,
      {
        productId: state.productId,
        variantId: state.variantId,
        days: state.days,
        gb: state.gb,
        amountToman: state.amountToman,
        originalAmountToman: state.originalAmountToman,
        discountToman: state.discountToman,
        promoCode: state.promoCode,
        desiredUsername: state.desiredUsername,
      },
      (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery('buy:promo:prompt', async (ctx) => {
    await ctx.answerCallbackQuery();
    const state = deps.userService.getBotState(ctx.from.id);
    if (!state || state.flow !== 'custom_username') {
      await ctx.reply('لطفاً دوباره بسته خود را از بخش «خرید اشتراک» انتخاب کنید.');
      return;
    }
    deps.userService.setBotState(ctx.from.id, {
      ...state,
      awaitingText: false,
      awaitingPromoText: true,
    });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '↩️ بازگشت به پیش‌فاکتور', 'buy:uname:cancel');
    await safeEditMessageText(
      ctx,
      '🎟 کد تخفیف خود را وارد کنید (به حروف و اعداد انگلیسی):',
      { reply_markup: kb },
    );
  });

  bot.callbackQuery('buy:promo:clear', async (ctx) => {
    const state = deps.userService.getBotState(ctx.from.id);
    await ctx.answerCallbackQuery();
    if (!state || state.flow !== 'custom_username') return;
    const orig = state.originalAmountToman ?? state.amountToman + (state.discountToman ?? 0);
    await renderPurchaseCheckoutSummary(
      ctx.from.id,
      {
        productId: state.productId,
        variantId: state.variantId,
        days: state.days,
        gb: state.gb,
        amountToman: orig,
        originalAmountToman: orig,
        desiredUsername: state.desiredUsername,
      },
      (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery('buy:back:preview', async (ctx) => {
    const state = deps.userService.getBotState(ctx.from.id);
    await ctx.answerCallbackQuery();
    if (state && (state.flow === 'order_receipt' || state.flow === 'custom_username')) {
      await renderPurchaseCheckoutSummary(
        ctx.from.id,
        {
          productId: state.productId,
          variantId: state.variantId,
          days: state.days,
          gb: state.gb,
          amountToman: state.amountToman,
          originalAmountToman: state.originalAmountToman,
          discountToman: state.discountToman,
          promoCode: state.promoCode,
          desiredUsername: state.desiredUsername,
        },
        (text, kb) => safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
      );
      return;
    }
    await showBuyProducts(
      (text, kb) =>
        safeEditMessageText(ctx, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  async function executeWalletCheckoutFromState(
    ctx: {
      answerCallbackQuery: (arg?: string | { text?: string; show_alert?: boolean }) => Promise<unknown>;
      callbackQuery: { id: string; message?: { message_id?: number } };
      editMessageText: (text: string, opts?: Record<string, unknown>) => Promise<unknown>;
      reply: (text: string) => Promise<unknown>;
    },
    userId: number,
    state: {
      productId: number;
      variantId?: number;
      days: number;
      gb: number;
      amountToman: number;
      desiredUsername?: string;
      promoCode?: string;
    },
  ) {
    const cfg = deps.settingsService.getAll();
    await ctx.answerCallbackQuery('در حال پردازش...');
    try {
      const msgId = ctx.callbackQuery.message?.message_id;
      const stableKey = msgId
        ? `bot-wallet:${userId}:msg:${msgId}:p:${state.productId}:d:${state.days}:g:${state.gb}:a:${state.amountToman}:u:${state.desiredUsername ?? ''}`
        : `bot-wallet:${ctx.callbackQuery.id}`;
      const order = deps.orderService.createWalletOrder({
        userId,
        orderType: 'purchase',
        productId: state.productId,
        variantId: state.variantId,
        days: state.days,
        gb: state.gb,
        desiredUsername: state.desiredUsername,
        promoCode: state.promoCode,
        expectedAmountToman: state.amountToman,
        idempotencyKey: stableKey,
      });
      deps.userService.setBotState(userId, null);
      const processingText =
        renderCheckoutTemplate(cfg.bot_texts.order_processing_message, { orderId: order.id }) ||
        `⏳ سفارش #${order.id} ثبت شد. در حال ساخت اشتراک...`;
      await ctx.editMessageText(processingText);
      const res = await deps.provisioningService.executeOrder(order.id);
      await finalizeBotWalletPurchase(userId, order.id, res, deps);
    } catch (err) {
      await ctx.reply(err instanceof AppError ? err.message : 'خطا در ثبت سفارش');
    }
  }

  bot.callbackQuery(/^buy:paychoice:(wallet|card)$/, async (ctx) => {
    const mode = ctx.match[1];
    const userId = ctx.from.id;
    if (inFlightPurchases.has(userId)) {
      await ctx.answerCallbackQuery({ text: 'سفارش شما در حال پردازش است؛ لطفاً چند لحظه صبر کنید.' });
      return;
    }
    inFlightPurchases.add(userId);
    try {
      const state = deps.userService.getBotState(userId);
      if (!state || state.flow !== 'custom_username') {
        await ctx.answerCallbackQuery({ text: 'زمان پیش‌فاکتور منقضی شد. دوباره بسته را انتخاب کنید.', show_alert: true });
        return;
      }

      const product = deps.catalogService.getProductById(state.productId);
      if (!product || !product.isActiveBool) {
        await ctx.answerCallbackQuery({ text: 'این سرویس در دسترس نیست.', show_alert: true });
        return;
      }

      if (state.desiredUsername) {
        let chk: Awaited<ReturnType<typeof deps.provisioningService.checkUsernameAvailability>>;
        try {
          chk = await deps.provisioningService.checkUsernameAvailability(
            product.providerKey,
            state.desiredUsername,
          );
        } catch (err) {
          const msg =
            err instanceof ProviderUnavailableError
              ? 'سرور استعلام نام کاربری موقتاً پاسخ نداد. می‌توانید «🎲 نام تصادفی» را بزنید یا لحظاتی بعد دوباره امتحان کنید.'
              : 'امکان استعلام نام کاربری برقرار نشد. لطفاً نام تصادفی را انتخاب کنید یا دوباره تلاش کنید.';
          await ctx.answerCallbackQuery({ text: msg, show_alert: true });
          return;
        }
        if (!chk.available) {
          await ctx.answerCallbackQuery({ text: chk.reason ?? 'این نام کاربری قابل استفاده نیست.', show_alert: true });
          deps.userService.setBotState(userId, { ...state, awaitingText: true });
          const kb = new InlineKeyboard();
          addStyledInlineButton(kb, '🎲 انتخاب نام تصادفی', 'buy:uname:random', 'primary');
          addStyledInlineButton(kb, '↩️ بازگشت به پیش‌فاکتور', 'buy:uname:cancel');
          await ctx.reply(
            `⚠️ ${chk.reason ?? 'این نام کاربری قابل ثبت نیست.'}\nلطفاً نام کاربری دیگری وارد کنید (بسته انتخابی شما حفظ شده است):`,
            { reply_markup: kb },
          );
          return;
        }
      }

      if (mode === 'card') {
        await ctx.answerCallbackQuery();
        try {
          await executePurchaseCardPrompt(
            userId,
            state,
            (msg, kb) => safeEditMessageText(ctx, msg, { parse_mode: 'HTML', reply_markup: kb }),
            deps,
          );
        } catch (err) {
          await safeEditMessageText(ctx, err instanceof AppError ? err.message : 'اطلاعات بسته نامعتبر است.');
        }
        return;
      }

      const cfg = deps.settingsService.getAll();
      if (cfg.payment_wallet_enabled === false) {
        await ctx.answerCallbackQuery({
          text: cfg.bot_texts.payment_methods_disabled || 'پرداخت با کیف پول موقتاً غیرفعال است.',
          show_alert: true,
        });
        return;
      }
      const preNotice = resolvePrePurchaseNotice(cfg, { product });
      if (shouldConfirmWalletCheckout(cfg, preNotice)) {
        await ctx.answerCallbackQuery();
        const balance = deps.walletService.getBalance(userId);
        const confirmText = buildWalletConfirmMessageText(
          cfg,
          {
            product: product.name,
            gb: state.gb,
            days: state.days,
            amount: formatToman(state.amountToman),
            balance: formatToman(balance),
            username: state.desiredUsername || 'تولید تصادفی خودکار',
          },
          preNotice,
        );
        const kb = new InlineKeyboard();
        addStyledInlineButton(
          kb,
          cfg.bot_texts.wallet_confirm_button || '✅ تایید نهایی و پرداخت',
          'buy:payconfirm:wallet',
          'success',
        );
        kb.row();
        addStyledInlineButton(
          kb,
          cfg.bot_texts.wallet_cancel_button || '↩️ بازگشت / تغییر',
          'buy:back:preview',
        );
        await safeEditMessageText(ctx, escapeHtml(confirmText), {
          parse_mode: 'HTML',
          reply_markup: kb,
        });
        return;
      }

      await executeWalletCheckoutFromState(ctx, userId, state);
    } finally {
      inFlightPurchases.delete(userId);
    }
  });

  bot.callbackQuery('buy:payconfirm:wallet', async (ctx) => {
    const userId = ctx.from.id;
    if (inFlightPurchases.has(userId)) {
      await ctx.answerCallbackQuery({ text: 'سفارش شما در حال پردازش است؛ لطفاً چند لحظه صبر کنید.' });
      return;
    }
    inFlightPurchases.add(userId);
    try {
      const state = deps.userService.getBotState(userId);
      if (!state || state.flow !== 'custom_username') {
        await ctx.answerCallbackQuery({ text: 'زمان پیش‌فاکتور منقضی شد. دوباره بسته را انتخاب کنید.', show_alert: true });
        return;
      }
      const product = deps.catalogService.getProductById(state.productId);
      if (!product || !product.isActiveBool) {
        await ctx.answerCallbackQuery({ text: 'این سرویس در دسترس نیست.', show_alert: true });
        return;
      }
      if (state.desiredUsername) {
        const chk = await deps.provisioningService
          .checkUsernameAvailability(product.providerKey, state.desiredUsername)
          .catch(() => null);
        if (chk && !chk.available) {
          await ctx.answerCallbackQuery({ text: chk.reason ?? 'این نام کاربری قابل استفاده نیست.', show_alert: true });
          return;
        }
      }
      await executeWalletCheckoutFromState(ctx, userId, state);
    } finally {
      inFlightPurchases.delete(userId);
    }
  });

  bot.callbackQuery(/^buy:pay:(wallet|card):(\d+)(?::(\d+))?$/, async (ctx) => {
    const mode = ctx.match[1];
    const userId = ctx.from.id;
    const variantId = Number(ctx.match[2]);
    const expectedAmountToman = ctx.match[3] ? Number(ctx.match[3]) : undefined;
    const variant = deps.catalogService.getVariantById(variantId);
    if (!variant || !variant.isActiveBool) {
      await ctx.answerCallbackQuery({ text: 'تعرفه انتخاب‌شده در دسترس نیست.', show_alert: true });
      return;
    }

    if (mode === 'wallet') {
      const payCfg = deps.settingsService.getAll();
      if (payCfg.payment_wallet_enabled === false) {
        await ctx.answerCallbackQuery({
          text: payCfg.bot_texts.payment_methods_disabled || 'پرداخت با کیف پول موقتاً غیرفعال است.',
          show_alert: true,
        });
        return;
      }
      if (inFlightPurchases.has(userId)) {
        await ctx.answerCallbackQuery({ text: 'سفارش شما در حال پردازش است؛ لطفاً چند لحظه صبر کنید.' });
        return;
      }
      inFlightPurchases.add(userId);
      try {
        await ctx.answerCallbackQuery('در حال پردازش...');
        const msgId = ctx.callbackQuery.message?.message_id;
        const stableKey = msgId
          ? `bot-wallet:${userId}:msg:${msgId}:var:${variantId}:${expectedAmountToman ?? ''}`
          : `bot-wallet:${ctx.callbackQuery.id}`;
        const order = deps.orderService.createWalletOrder({
          userId,
          orderType: 'purchase',
          variantId,
          expectedAmountToman,
          idempotencyKey: stableKey,
        });
        const processingTxt =
          renderCheckoutTemplate(deps.settingsService.getAll().bot_texts.order_processing_message, {
            orderId: order.id,
          }) || `⏳ سفارش #${order.id} ثبت شد. در حال ساخت اشتراک...`;
        await ctx.editMessageText(processingTxt);
        const res = await deps.provisioningService.executeOrder(order.id);
        await finalizeBotWalletPurchase(userId, order.id, res, deps);
      } catch (err) {
        await ctx.reply(err instanceof AppError ? err.message : 'خطا در ثبت سفارش');
      } finally {
        inFlightPurchases.delete(userId);
      }
      return;
    }

    await ctx.answerCallbackQuery();
    try {
      await executePurchaseCardPrompt(
        userId,
        {
          productId: variant.productId,
          variantId: variant.id,
          days: variant.durationDays,
          gb: variant.trafficGb,
          amountToman: expectedAmountToman ?? variant.priceToman,
        },
        (msg, kb) => safeEditMessageText(ctx, msg, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
      );
    } catch (err) {
      await safeEditMessageText(ctx, err instanceof AppError ? err.message : 'تعرفه انتخاب‌شده در دسترس نیست.');
    }
  });

  bot.callbackQuery(/^buy:cpay:(wallet|card):(\d+):(\d+):(\d+):(\d+):(\d+)$/, async (ctx) => {
    const mode = ctx.match[1];
    const userId = ctx.from.id;
    const productId = Number(ctx.match[2]);
    const days = Number(ctx.match[4]);
    const gb = Number(ctx.match[5]);
    const expectedAmountToman = Number(ctx.match[6]);

    if (mode === 'wallet') {
      const cpayCfg = deps.settingsService.getAll();
      if (cpayCfg.payment_wallet_enabled === false) {
        await ctx.answerCallbackQuery({
          text: cpayCfg.bot_texts.payment_methods_disabled || 'پرداخت با کیف پول موقتاً غیرفعال است.',
          show_alert: true,
        });
        return;
      }
      if (inFlightPurchases.has(userId)) {
        await ctx.answerCallbackQuery({ text: 'سفارش شما در حال پردازش است؛ لطفاً چند لحظه صبر کنید.' });
        return;
      }
      inFlightPurchases.add(userId);
      try {
        await ctx.answerCallbackQuery('در حال پردازش...');
        const msgId = ctx.callbackQuery.message?.message_id;
        const stableKey = msgId
          ? `bot-cwallet:${userId}:msg:${msgId}:${productId}:${days}:${gb}:${expectedAmountToman}`
          : `bot-cwallet:${ctx.callbackQuery.id}`;
        const order = deps.orderService.createWalletOrder({
          userId,
          orderType: 'purchase',
          productId,
          days,
          gb,
          expectedAmountToman,
          idempotencyKey: stableKey,
        });
        const processingTxt =
          renderCheckoutTemplate(deps.settingsService.getAll().bot_texts.order_processing_message, {
            orderId: order.id,
          }) || `⏳ سفارش #${order.id} ثبت شد. در حال ساخت اشتراک...`;
        await ctx.editMessageText(processingTxt);
        const res = await deps.provisioningService.executeOrder(order.id);
        await finalizeBotWalletPurchase(userId, order.id, res, deps);
      } catch (err) {
        await ctx.reply(err instanceof AppError ? err.message : 'خطا در ثبت سفارش');
      } finally {
        inFlightPurchases.delete(userId);
      }
      return;
    }

    await ctx.answerCallbackQuery();
    try {
      await executePurchaseCardPrompt(
        userId,
        { productId, days, gb, amountToman: expectedAmountToman },
        (msg, kb) => safeEditMessageText(ctx, msg, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
      );
    } catch (err) {
      await safeEditMessageText(ctx, err instanceof AppError ? err.message : 'اطلاعات بسته نامعتبر است.');
    }
  });
}
