import { InlineKeyboard, type Bot } from 'grammy';
import { osPlatformSchema } from '../../services/settings.service.js';
import { buildOsSelectionKeyboard } from '../keyboards/menus.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function showGuidesOsPrompt(
  replyFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps?: AppServices,
): Promise<void> {
  const prompt =
    deps?.settingsService.getAll().bot_texts.guides_prompt ||
    'سیستم‌عامل خود را برای مشاهده راهنمای اتصال انتخاب کنید:';
  await replyFn(prompt, buildOsSelectionKeyboard('guides'));
}

export function registerGuidesHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery('guides:menu', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showGuidesOsPrompt((text, kb) => ctx.reply(text, { reply_markup: kb }), deps);
  });

  bot.callbackQuery('guides:back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showGuidesOsPrompt(
      (text, kb) => safeEditMessageText(ctx, text, { reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^guides:os:([a-z]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const parsed = osPlatformSchema.safeParse(ctx.match[1]);
    if (!parsed.success) return;

    const guide = deps.guideService.getForOs(parsed.data);
    const stepsText = guide.steps.map((s, idx) => `${idx + 1}. ${escapeHtml(s)}`).join('\n');
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'guides:back');
    await safeEditMessageText(ctx, `<b>${escapeHtml(guide.title)}</b>\n\n${stepsText}`, {
      parse_mode: 'HTML',
      reply_markup: kb,
    });
  });
}
