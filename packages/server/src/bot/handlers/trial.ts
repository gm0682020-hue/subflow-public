import { InlineKeyboard, type Bot } from 'grammy';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

async function executeTrialClaim(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  preferredProviderKey?: string,
): Promise<void> {
  await replyFn('⏳ در حال بررسی و ساخت اشتراک آزمایشی...');
  const res = await deps.trialService.claimFreeTrial(userId, preferredProviderKey);
  if (res.outcome === 'disabled') {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'trial:menu');
    await replyFn('در حال حاضر تست رایگان غیرفعال یا سرویس موقتاً در دسترس نیست.', kb);
    return;
  }
  if (res.outcome === 'already_claimed') {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'trial:menu');
    await replyFn('شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.', kb);
    return;
  }
  if (res.outcome === 'provision_failed') {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'trial:menu');
    await replyFn('⚠️ در ایجاد تست رایگان خطایی رخ داد. لطفاً دقایقی دیگر مجدد تلاش کنید.', kb);
    await deps.notifierService.alertAdminsProvisionFailure(res.orderId, userId, res.error);
    return;
  }

  await deps.notifierService.deliverSubscriptionToUser(
    userId,
    res.subscription,
    '✅ تست رایگان شما با موفقیت فعال شد.',
  );
}

export async function handleTrialClaim(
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
  if (!cfg.trial_enabled) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('در حال حاضر تست رایگان غیرفعال است.', kb);
    return;
  }

  const claimedProviders = deps.trialService.listActiveClaimedProviders(userId);
  const activeCatalog = deps.catalogService.listCatalog(true);

  if (cfg.trial_policy_mode === 'choose_product' && activeCatalog.length > 0) {
    const seen = new Set<string>();
    const options: Array<{ id: number; name: string; claimed: boolean; available: boolean }> = [];
    for (const prod of activeCatalog) {
      if (seen.has(prod.providerKey)) continue;
      seen.add(prod.providerKey);
      options.push({
        id: prod.id,
        name: prod.name,
        claimed: claimedProviders.includes(prod.providerKey),
        available: !deps.registry.isKillSwitched(prod.providerKey),
      });
    }

    const kb = new InlineKeyboard();
    for (const opt of options) {
      if (opt.claimed) {
        addStyledInlineButton(kb, `✅ ${opt.name} (دریافت شده)`, `trial:claimed:${opt.id}`);
      } else if (!opt.available) {
        addStyledInlineButton(kb, `⏸ ${opt.name} (موقتاً متوقف)`, `trial:unavailable:${opt.id}`);
      } else {
        addStyledInlineButton(kb, `🎁 ${opt.name}`, `trial:prod:${opt.id}`, 'success');
      }
      kb.row();
    }
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn(
      `برای هر سرویس می‌توانید یک تست رایگان (${cfg.trial_volume_gb} گیگ • ${cfg.trial_duration_hours} ساعت) دریافت کنید:`,
      kb,
    );
    return;
  }

  const targetKey = cfg.trial_provider_key || deps.registry.keys()[0] || '';
  if (!targetKey || !deps.registry.has(targetKey)) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('در حال حاضر سرویس فعالی برای تست رایگان پیکربندی نشده است.', kb);
    return;
  }
  if (claimedProviders.includes(targetKey)) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('شما قبلاً از تست رایگان استفاده کرده‌اید.', kb);
    return;
  }
  await executeTrialClaim(userId, replyFn, deps, targetKey);
}

export function registerTrialHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery('trial:menu', async (ctx) => {
    await ctx.answerCallbackQuery();
    await handleTrialClaim(
      ctx.from.id,
      (text, kb) => safeEditMessageText(ctx, text, kb ? { reply_markup: kb } : undefined),
      deps,
    );
  });

  bot.callbackQuery(/^trial:claimed:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery({
      text: 'شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.',
      show_alert: true,
    });
  });

  bot.callbackQuery(/^trial:unavailable:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery({
      text: 'این سرویس موقتاً در دسترس نیست.',
      show_alert: true,
    });
  });

  bot.callbackQuery(/^trial:prod:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const productId = Number(ctx.match[1]);
    const prod = deps.catalogService.getProductById(productId);
    if (!prod || !prod.isActiveBool) {
      await safeEditMessageText(ctx, 'سرویس انتخاب‌شده یافت نشد.');
      return;
    }
    await safeEditMessageText(ctx, `⏳ در حال بررسی درخواست تست رایگان «${prod.name}»...`);
    await executeTrialClaim(
      ctx.from.id,
      (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
      deps,
      prod.providerKey,
    );
  });

  bot.callbackQuery(/^trial:claim:([a-z0-9_-]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const providerKey = ctx.match[1];
    await safeEditMessageText(ctx, '⏳ در حال بررسی درخواست تست رایگان...');
    await executeTrialClaim(
      ctx.from.id,
      (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
      deps,
      providerKey,
    );
  });
}
