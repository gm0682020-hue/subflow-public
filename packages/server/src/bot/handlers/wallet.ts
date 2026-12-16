import { InlineKeyboard, type Bot } from 'grammy';
import { formatToman } from '../../services/notifier.service.js';
import { getCurrencyLabel } from '../../services/settings.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';
import { buildTelegramContactUrl } from './support.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function showWalletView(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const balance = deps.walletService.getBalance(userId);
  const txs = deps.walletService.listTransactions(userId, 5, 0);

  const cfg = deps.settingsService.getAll();
  const currency = getCurrencyLabel(cfg);
  const lines = [
    `💳 <b>کیف پول</b>`,
    `<b>موجودی فعلی:</b> ${formatToman(balance)} ${escapeHtml(currency)}`,
  ];

  if (txs.length > 0) {
    lines.push('', '<b>تراکنش‌های اخیر:</b>');
    for (const tx of txs) {
      const sign = tx.amountToman >= 0 ? '+' : '';
      lines.push(`• ${sign}${formatToman(tx.amountToman)} ${escapeHtml(currency)} — ${escapeHtml(tx.note ?? tx.type)}`);
    }
  } else {
    lines.push('', escapeHtml(cfg.bot_texts.wallet_empty_transactions || 'هنوز تراکنشی ثبت نشده است.'));
  }

  const kb = new InlineKeyboard();
  if (cfg.payment_card_to_card_enabled !== false) {
    addStyledInlineButton(kb, '💳 شارژ کیف پول', 'wallet:topup', 'success');
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

  await replyFn(lines.join('\n'), kb);
}

export function registerWalletHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery('wallet:view', async (ctx) => {
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    await showWalletView(
      ctx.from.id,
      (text, kb) =>
        safeEditMessageText(ctx, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  bot.callbackQuery('wallet:topup', async (ctx) => {
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    const cfg = deps.settingsService.getAll();
    if (cfg.payment_card_to_card_enabled === false) {
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:view');
      await safeEditMessageText(
        ctx,
        cfg.bot_texts.payment_methods_disabled ||
          '⛔ در حال حاضر شارژ کارت‌به‌کارت غیرفعال است. لطفاً با پشتیبانی تماس بگیرید.',
        { reply_markup: kb },
      );
      return;
    }
    const presets = cfg.wallet_topup_presets?.length
      ? cfg.wallet_topup_presets
      : [100_000, 200_000, 500_000, 1_000_000];
    const currencyLabel = getCurrencyLabel(cfg);
    const kb = new InlineKeyboard();
    presets.forEach((amt, idx) => {
      addStyledInlineButton(kb, `${formatToman(amt)} ${currencyLabel}`, `wallet:amt:${amt}`, 'primary');
      if (idx % 2 === 1 && idx < presets.length - 1) kb.row();
    });
    kb.row();
    addStyledInlineButton(kb, 'مبلغ دلخواه', 'wallet:amt:custom');
    kb.row();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:view');

    await safeEditMessageText(ctx, cfg.bot_texts.wallet_topup_prompt || 'مبلغ شارژ کیف پول را انتخاب کنید:', {
      reply_markup: kb,
    });
  });

  bot.callbackQuery(/^wallet:amt:(\d+|custom)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const raw = ctx.match[1];
    if (raw === 'custom') {
      const cfg = deps.settingsService.getAll();
      const minTopup = cfg.wallet_min_topup_toman ?? 10_000;
      const currencyLabel = cfg.currency_label?.trim() || 'تومان';
      deps.userService.setBotState(ctx.from.id, { flow: 'topup_amount' });
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:topup');
      addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
      await safeEditMessageText(
        ctx,
        `مبلغ دلخواه را به <b>${escapeHtml(currencyLabel)}</b> وارد کنید (حداقل ${formatToman(minTopup)}):`,
        { parse_mode: 'HTML', reply_markup: kb },
      );
      return;
    }

    const amountToman = Number(raw);
    await promptTopupCardPayment(
      ctx.from.id,
      amountToman,
      (txt, kb) => safeEditMessageText(ctx, txt, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      'wallet:topup',
    );
  });

  bot.callbackQuery(/^wallet:shortfall:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const amountToman = Number(ctx.match[1]);
    if (!Number.isInteger(amountToman) || amountToman <= 0) return;
    await promptTopupCardPayment(
      ctx.from.id,
      amountToman,
      (txt, kb) => safeEditMessageText(ctx, txt, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      'wallet:view',
    );
  });
}

export async function promptTopupCardPayment(
  userId: number,
  amountToman: number,
  sendFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  backCallback = 'wallet:topup',
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const currency = getCurrencyLabel(cfg);
  if (cfg.payment_card_to_card_enabled === false) {
    deps.userService.setBotState(userId, null);
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', backCallback);
    await sendFn(
      cfg.bot_texts.payment_methods_disabled ||
        '⛔ در حال حاضر شارژ کارت‌به‌کارت غیرفعال است. لطفاً با پشتیبانی تماس بگیرید.',
      kb,
    );
    return;
  }
  const card = deps.cardPoolService
    ? deps.cardPoolService.selectCardForTicket()
    : cfg.payment_card_number.trim()
      ? {
          cardId: null,
          cardNumber: cfg.payment_card_number.trim(),
          cardHolder: cfg.payment_card_holder.trim() || '—',
        }
      : null;

  deps.userService.setBotState(userId, {
    flow: 'topup_receipt',
    amountToman,
    cardId: card?.cardId ?? null,
    cardNumberSnapshot: card?.cardNumber ?? null,
    cardHolderSnapshot: card?.cardHolder ?? null,
  });

  const kb = new InlineKeyboard();
  if (!card) {
    const supUrl = buildTelegramContactUrl(cfg.support_telegram);
    if (supUrl) {
      kb.url('💬 هماهنگی پرداخت با پشتیبانی', supUrl).row();
    }
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', backCallback);

  const lines = card
    ? [
        cfg.bot_texts.card_instructions,
        '',
        `<b>مبلغ دقیق:</b> ${formatToman(amountToman)} ${escapeHtml(currency)}`,
        `<b>شماره کارت:</b> <code>${escapeHtml(card.cardNumber)}</code>`,
        `<b>به نام:</b> ${escapeHtml(card.cardHolder)}`,
        '',
        escapeHtml(cfg.bot_texts.card_submit_receipt_hint),
      ]
    : [
        `<b>مبلغ شارژ:</b> ${formatToman(amountToman)} ${escapeHtml(currency)}`,
        '',
        '⚠️ در حال حاضر شماره کارت فعالی در سیستم ثبت نشده است.',
        'برای دریافت شماره کارت موقت با پشتیبانی هماهنگ کرده و سپس تصویر رسید را ارسال کنید.',
      ];

  await sendFn(lines.join('\n'), kb);
}
