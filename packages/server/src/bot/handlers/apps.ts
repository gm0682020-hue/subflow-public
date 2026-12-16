import { InlineKeyboard, type Bot } from 'grammy';
import { osPlatformSchema } from '../../services/settings.service.js';
import { buildOsSelectionKeyboard } from '../keyboards/menus.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function showAppsOsPrompt(
  replyFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
): Promise<void> {
  await replyFn('سیستم‌عامل خود را برای دریافت اپلیکیشن اتصال انتخاب کنید:', buildOsSelectionKeyboard('apps'));
}

export function registerAppsHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery('apps:menu', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showAppsOsPrompt((text, kb) => ctx.reply(text, { reply_markup: kb }));
  });

  bot.callbackQuery('apps:back', async (ctx) => {
    await ctx.answerCallbackQuery();
    await safeEditMessageText(ctx, 'سیستم‌عامل خود را برای دریافت اپلیکیشن اتصال انتخاب کنید:', {
      reply_markup: buildOsSelectionKeyboard('apps'),
    });
  });

  bot.callbackQuery(/^apps:os:([a-z]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const parsed = osPlatformSchema.safeParse(ctx.match[1]);
    if (!parsed.success) return;

    const app = deps.appDeliveryService.getForOs(parsed.data);
    if (app.deliveryType === 'telegram_file_id' && app.fileId) {
      await ctx.replyWithDocument(app.fileId, {
        caption: `${app.label}${app.note ? `\n${app.note}` : ''}`,
      });
      return;
    }

    if (app.url) {
      const kb = new InlineKeyboard().url('دانلود اپلیکیشن', app.url).row();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'apps:back');
      await safeEditMessageText(
        ctx,
        `<b>${escapeHtml(app.label)}</b>${app.note ? `\n${escapeHtml(app.note)}` : ''}`,
        { parse_mode: 'HTML', reply_markup: kb },
      );
      return;
    }

    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'apps:back');
    await safeEditMessageText(ctx, `نسخه ${app.label} هنوز توسط ادمین تنظیم نشده است.`, {
      reply_markup: kb,
    });
  });
}
