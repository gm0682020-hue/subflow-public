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
  const cfg = deps.settingsService.getAll();
  await replyFn('⏳ در حال بررسی و ساخت اشتراک آزمایشی...');
  const res = await deps.trialService.claimFreeTrial(userId, preferredProviderKey);
  if (res.outcome === 'disabled') {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'trial:menu');
    await replyFn(cfg.bot_texts.trial_disabled || 'در حال حاضر تست رایگان غیرفعال یا سرویس موقتاً در دسترس نیست.', kb);
    return;
  }
  if (res.outcome === 'already_claimed') {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'trial:menu');
    await replyFn(cfg.bot_texts.trial_already_claimed || 'شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.', kb);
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
    cfg.bot_texts.trial_success || '✅ تست رایگان شما با موفقیت فعال شد.',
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
    await replyFn(cfg.bot_texts.trial_disabled || 'در حال حاضر تست رایگان غیرفعال است.', kb);
    return;
  }

  const activeCatalog = deps.catalogService.listCatalog(true);
  const registeredKeys = deps.registry.keys();
  const displayNames = new Map(
    registeredKeys.map((k) => [k, deps.registry.get(k).capabilities.displayName]),
  );
  const options = deps.trialService.buildTrialOptionsForUser({
    userId,
    catalog: activeCatalog,
    registeredProviderKeys: registeredKeys,
    providerDisplayNames: displayNames,
    isKillSwitched: (key) => deps.registry.isKillSwitched(key),
  });

  if (cfg.trial_policy_mode === 'choose_product') {
    if (options.length === 0) {
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
      await replyFn('در حال حاضر سرویسی برای تست رایگان فعال نیست.', kb);
      return;
    }

    const kb = new InlineKeyboard();
    for (const opt of options) {
      const specText = `${opt.volumeGb} گیگ • ${opt.durationHours} ساعت`;
      if (opt.claimed) {
        const countTag = opt.maxClaims > 1 ? ` (${opt.claimedCount}/${opt.maxClaims})` : '';
        addStyledInlineButton(
          kb,
          `✅ ${opt.name}${countTag} (دریافت شده)`,
          opt.productId ? `trial:claimed:${opt.productId}` : `trial:claimed:0`,
        );
      } else if (!opt.available) {
        addStyledInlineButton(
          kb,
          `⏸ ${opt.name} (موقتاً متوقف)`,
          opt.productId ? `trial:unavailable:${opt.productId}` : `trial:unavailable:0`,
        );
      } else {
        const quotaTag = opt.maxClaims > 1 ? ` (${opt.remainingClaims}/${opt.maxClaims} مانده)` : '';
        const action = opt.productId
          ? `trial:prod:${opt.productId}`
          : `trial:prov:${opt.providerKey}`;
        addStyledInlineButton(kb, `🎁 ${opt.name}${quotaTag} — ${specText}`, action, 'success');
      }
      kb.row();
    }
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn(
      cfg.bot_texts.trial_intro || 'برای دریافت تست رایگان، سرویس مورد نظر را انتخاب کنید:',
      kb,
    );
    return;
  }

  const singleOpt = options[0];
  if (!singleOpt) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('در حال حاضر سرویس فعالی برای تست رایگان پیکربندی نشده است.', kb);
    return;
  }
  if (singleOpt.claimed) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('سهمیه تست رایگان شما در این سرویس تکمیل شده است.', kb);
    return;
  }
  await executeTrialClaim(userId, replyFn, deps, singleOpt.providerKey);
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
      text: deps.settingsService.getAll().bot_texts.trial_already_claimed || 'شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.',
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

  bot.callbackQuery(/^trial:prov:([a-zA-Z0-9_-]{1,40})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const providerKey = ctx.match[1]!;
    if (!deps.registry.has(providerKey)) {
      await safeEditMessageText(ctx, 'سرویس انتخاب‌شده یافت نشد.');
      return;
    }
    const label = deps.registry.get(providerKey).capabilities.displayName;
    await safeEditMessageText(ctx, `⏳ در حال بررسی درخواست تست رایگان «${label}»...`);
    await executeTrialClaim(
      ctx.from.id,
      (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
      deps,
      providerKey,
    );
  });
}
