import { InlineKeyboard, type Bot } from 'grammy';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

const FAQ_PAGE_SIZE = 10;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncateButtonLabel(text: string, maxLen = 48): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function buildFaqListPayload(deps: AppServices, requestedPage = 0) {
  const cfg = deps.settingsService.getAll();
  const items = cfg.faq_items ?? [];
  if (items.length === 0) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    return {
      text: '❓ <b>سوالات متداول</b>\n\nدر حال حاضر سوالی ثبت نشده است.',
      kb,
    };
  }

  const totalPages = Math.max(1, Math.ceil(items.length / FAQ_PAGE_SIZE));
  const page = Math.max(0, Math.min(totalPages - 1, requestedPage));
  const start = page * FAQ_PAGE_SIZE;
  const slice = items.slice(start, start + FAQ_PAGE_SIZE);

  const kb = new InlineKeyboard();
  slice.forEach((item, offset) => {
    const globalIdx = start + offset;
    addStyledInlineButton(
      kb,
      `${globalIdx + 1}. ${truncateButtonLabel(item.question)}`,
      `faq:view:${globalIdx}`,
      'primary',
    );
    kb.row();
  });

  if (totalPages > 1) {
    if (page > 0) {
      addStyledInlineButton(kb, '◀️ صفحه قبل', `faq:page:${page - 1}`);
    }
    if (page < totalPages - 1) {
      addStyledInlineButton(kb, 'صفحه بعد ▶️', `faq:page:${page + 1}`);
    }
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

  const intro = cfg.bot_texts.faq_intro?.trim() || 'برای مشاهده پاسخ هر سوال، روی آن بزنید:';
  const pageHint = totalPages > 1 ? ` (صفحه ${page + 1} از ${totalPages})` : '';
  return {
    text: `❓ <b>سوالات متداول${pageHint}</b>\n\n${escapeHtml(intro)}`,
    kb,
  };
}

export async function showFaqView(
  replyFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  page = 0,
): Promise<void> {
  const { text, kb } = buildFaqListPayload(deps, page);
  await replyFn(text, kb);
}

export function registerFaqHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery(/^faq:page:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const page = Number(ctx.match[1]);
    const { text, kb } = buildFaqListPayload(deps, Number.isInteger(page) ? page : 0);
    await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery(/^faq:view:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const idx = Number(ctx.match[1]);
    const items = deps.settingsService.getAll().faq_items ?? [];
    const item = items[idx];
    if (!item) {
      const { text, kb } = buildFaqListPayload(deps, 0);
      await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
      return;
    }

    const page = Math.floor(idx / FAQ_PAGE_SIZE);
    const kb = new InlineKeyboard();
    if (idx > 0 || idx < items.length - 1) {
      if (idx > 0) addStyledInlineButton(kb, '◀️ سوال قبلی', `faq:view:${idx - 1}`);
      if (idx < items.length - 1) addStyledInlineButton(kb, 'سوال بعدی ▶️', `faq:view:${idx + 1}`);
      kb.row();
    }
    addStyledInlineButton(kb, '📋 فهرست همه سوالات', `faq:page:${page}`, 'primary');
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

    const text = [
      `❓ <b>${idx + 1}. ${escapeHtml(item.question)}</b>`,
      '',
      `💡 ${escapeHtml(item.answer)}`,
    ].join('\n');

    await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
  });
}
