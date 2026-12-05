import { InlineKeyboard, type Bot } from 'grammy';
import { formatToman } from '../../services/notifier.service.js';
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

  const lines = [
    `💳 <b>کیف پول</b>`,
    `<b>موجودی فعلی:</b> ${formatToman(balance)} تومان`,
  ];

  if (txs.length > 0) {
    lines.push('', '<b>تراکنش‌های اخیر:</b>');
    for (const tx of txs) {
      const sign = tx.amountToman >= 0 ? '+' : '';
      lines.push(`• ${sign}${formatToman(tx.amountToman)} ت — ${escapeHtml(tx.note ?? tx.type)}`);
    }
  }

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '💳 شارژ کیف پول', 'wallet:topup', 'success');
  kb.row();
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
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '۱۰۰٬۰۰۰ تومان', 'wallet:amt:100000', 'primary');
    addStyledInlineButton(kb, '۲۰۰٬۰۰۰ تومان', 'wallet:amt:200000', 'primary');
    kb.row();
    addStyledInlineButton(kb, '۵۰۰٬۰۰۰ تومان', 'wallet:amt:500000', 'primary');
    addStyledInlineButton(kb, '۱٬۰۰۰٬۰۰۰ تومان', 'wallet:amt:1000000', 'primary');
    kb.row();
    addStyledInlineButton(kb, 'مبلغ دلخواه', 'wallet:amt:custom');
    kb.row();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:view');

    await safeEditMessageText(ctx, 'مبلغ شارژ کیف پول را انتخاب کنید:', { reply_markup: kb });
  });

  bot.callbackQuery(/^wallet:amt:(\d+|custom)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const raw = ctx.match[1];
    if (raw === 'custom') {
      deps.userService.setBotState(ctx.from.id, { flow: 'topup_amount' });
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:topup');
      await safeEditMessageText(
        ctx,
        'مبلغ دلخواه را به <b>تومان</b> و با اعداد انگلیسی یا فارسی وارد کنید (مثال: 150000):',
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
        `<b>مبلغ دقیق:</b> ${formatToman(amountToman)} تومان`,
        `<b>شماره کارت:</b> <code>${escapeHtml(card.cardNumber)}</code>`,
        `<b>به نام:</b> ${escapeHtml(card.cardHolder)}`,
        '',
        'اکنون <b>تصویر رسید پرداخت</b> را ارسال کنید.',
      ]
    : [
        `<b>مبلغ شارژ:</b> ${formatToman(amountToman)} تومان`,
        '',
        '⚠️ در حال حاضر شماره کارت فعالی در سیستم ثبت نشده است.',
        'برای دریافت شماره کارت موقت با پشتیبانی هماهنگ کرده و سپس تصویر رسید را ارسال کنید.',
      ];

  await sendFn(lines.join('\n'), kb);
}
