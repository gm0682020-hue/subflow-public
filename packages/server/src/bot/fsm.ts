import crypto from 'node:crypto';
import { InlineKeyboard, type Bot, type Context } from 'grammy';
import { AppError } from '../core/domain/errors.js';
import { scrubSecretString } from '../core/logging/logger.js';
import { formatToman } from '../services/notifier.service.js';
import { getCurrencyLabel, MAX_FAQ_ITEMS, resolveBotMenuLabels, resolvePrePurchaseNotice } from '../services/settings.service.js';
import type { ResolvedTelegramAdmin } from '../services/telegram-admin.service.js';
import type { BotState } from '../services/user.service.js';
import {
  resolveTelegramAdminActor,
  showTelegramAdminHome,
  showTelegramSubscriptionCardForAdmin,
  showTelegramUserCardForAdmin,
} from './handlers/admin-panel.js';
import { executeTelegramReceiptDecision } from './handlers/admin-receipts.js';
import { showAppsOsPrompt } from './handlers/apps.js';
import { renderPurchaseCheckoutSummary, showBuyProducts } from './handlers/buy.js';
import { showFaqView } from './handlers/faq.js';
import { showGuidesOsPrompt } from './handlers/guides.js';
import { showRenewSubscriptions } from './handlers/renew.js';
import { isMainMenuLabel, processReceiptPhotoSubmission } from './handlers/start.js';
import { showSubscriptionsView } from './handlers/subscriptions.js';
import { showReferralView, showSupportView } from './handlers/support.js';
import { handleTrialClaim } from './handlers/trial.js';
import { promptTopupCardPayment, showWalletView } from './handlers/wallet.js';
import { ADMIN_MENU_LABEL, MENU_LABELS, normalizePersianMenuText } from './keyboards/menus.js';
import { addStyledInlineButton } from './keyboards/styled.js';
import type { AppServices } from './types.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function normalizeDigits(input: string): string {
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  return input
    .replace(/[۰-۹]/g, (d) => String(persian.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(arabic.indexOf(d)))
    .replace(/[,٬\s_]/g, '');
}

async function handleAdminPromptMessage(
  ctx: Context,
  rawText: string,
  state: Extract<NonNullable<BotState>, { flow: 'admin_prompt' }>,
  admin: ResolvedTelegramAdmin,
  deps: AppServices,
): Promise<void> {
  const actorTgId = admin.telegramUserId ?? ctx.from?.id ?? 0;
  const actorAdminId = admin.adminUserId ?? 1;
  const forwardedUser =
    ctx.message?.forward_origin?.type === 'user'
      ? ctx.message.forward_origin.sender_user
      : null;

  if (state.action === 'add_tg_admin') {
    if (admin.role !== 'super_admin' || !deps.telegramAdminService) {
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply('فقط سوپرادمین مجاز به افزودن ادمین است.');
      return;
    }
    const targetInput = forwardedUser ? String(forwardedUser.id) : rawText.trim();
    try {
      const added = deps.telegramAdminService.addOrUpdateAdmin({
        target: targetInput,
        role: 'admin',
        addedBy: `tg:${actorTgId}`,
        actorAdminUserId: actorAdminId,
      });
      deps.userService.setBotState(actorTgId, null);
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '🛡 مشاهده لیست ادمین‌ها', 'tgadm:admins', 'primary');
      await ctx.reply(
        `✅ ادمین جدید ثبت شد:\n${added.username ? `@${added.username}` : added.telegramUserId}`,
        { reply_markup: kb },
      );
    } catch (err) {
      await ctx.reply(
        `⚠️ ${err instanceof Error ? err.message : 'ورودی نامعتبر است.'}\nلطفاً دوباره @username یا شناسه عددی معتبر ارسال کنید یا /cancel بزنید.`,
      );
    }
    return;
  }

  if (state.action === 'search_user') {
    const query = forwardedUser ? String(forwardedUser.id) : rawText.trim().replace(/^@/, '');
    if (!query) {
      await ctx.reply('لطفاً شناسه عددی یا @username کاربر را وارد کنید (یا /cancel بزنید):');
      return;
    }
    const matches = deps.userService.search(query, 8);
    if (matches.length === 0) {
      await ctx.reply('کاربری با این مشخصات یافت نشد. دوباره جستجو کنید یا /cancel بزنید.');
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    if (matches.length === 1 && matches[0]) {
      await showTelegramUserCardForAdmin(
        matches[0].id,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
        admin,
      );
      return;
    }
    const kb = new InlineKeyboard();
    for (const u of matches) {
      const label = `${u.firstName ?? u.username ?? u.id} (${u.id})`;
      addStyledInlineButton(kb, label, `tgadm:uview:${u.id}`, 'primary');
      kb.row();
    }
    await ctx.reply('کاربران یافت‌شده:', { reply_markup: kb });
    return;
  }

  if (state.action === 'wallet_adjust' && state.targetId) {
    const parsed = Number(normalizeDigits(rawText));
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed === 0) {
      await ctx.reply(
        'مبلغ نامعتبر است. عدد صحیح غیرصفر (مثلاً +50000 یا -20000) وارد کنید یا /cancel بزنید:',
      );
      return;
    }
    try {
      deps.walletService.adminAdjustBalance({
        userId: state.targetId,
        deltaToman: parsed,
        reason: 'تعدیل دستی توسط ادمین تلگرام',
        adminUserId: actorAdminId,
        idempotencyKey: `tg-adm-wallet:${actorTgId}:${crypto.randomUUID()}`,
      });
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply('✅ موجودی کاربر با موفقیت به‌روزرسانی شد.');
      await showTelegramUserCardForAdmin(
        state.targetId,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
        admin,
      );
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : 'خطا در تعدیل کیف پول');
    }
    return;
  }

  if (state.action === 'reject_receipt' && state.targetId) {
    deps.userService.setBotState(actorTgId, null);
    const out = await executeTelegramReceiptDecision(ctx, deps, admin, {
      receiptId: state.targetId,
      decision: 'rejected',
      adminNote: rawText.trim(),
    });
    await ctx.reply(out.message);
    return;
  }

  if (state.action === 'underpay_receipt' && state.targetId) {
    const amount = Number(normalizeDigits(rawText));
    if (!Number.isInteger(amount) || amount <= 0) {
      await ctx.reply(`لطفاً مبلغ صحیح و مثبت به ${getCurrencyLabel(deps.settingsService.getAll())} وارد کنید (یا /cancel بزنید):`);
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    const out = await executeTelegramReceiptDecision(ctx, deps, admin, {
      receiptId: state.targetId,
      decision: 'approved',
      approvedAmountToman: amount,
      adminNote: 'تعدیل مبلغ واریزی و شارژ کیف پول',
    });
    await ctx.reply(out.message);
    return;
  }

  if (state.action === 'search_subscription') {
    const query = rawText.trim().replace(/^#/, '');
    if (!query) {
      await ctx.reply('لطفاً شناسه اشتراک یا @username مالک را وارد کنید (یا /cancel بزنید):');
      return;
    }
    const matches = deps.subscriptionService.listAllSubscriptions({ q: query, limit: 8 });
    if (matches.length === 0) {
      await ctx.reply('اشتراکی با این مشخصات یافت نشد. دوباره جستجو کنید یا /cancel بزنید.');
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    if (matches.length === 1 && matches[0]) {
      await showTelegramSubscriptionCardForAdmin(
        matches[0].subscription.id,
        matches[0].subscription.userId,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
      );
      return;
    }
    const kb = new InlineKeyboard();
    for (const m of matches) {
      addStyledInlineButton(
        kb,
        `#${m.subscription.id} — ${m.subscription.upstreamId} (${m.subscription.providerKey})`,
        `tgadm:subview:${m.subscription.id}:${m.subscription.userId}`,
        'primary',
      );
      kb.row();
    }
    await ctx.reply('اشتراک‌های یافت‌شده:', { reply_markup: kb });
    return;
  }

  if (state.action === 'direct_message_user' && state.targetId) {
    const cleanMsg = rawText.trim();
    if (!cleanMsg) {
      await ctx.reply('متن پیام نمی‌تواند خالی باشد. دوباره بنویسید یا /cancel بزنید:');
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    try {
      await deps.bot.api.sendMessage(
        state.targetId,
        `📩 <b>پیام از طرف مدیریت:</b>\n\n${escapeHtml(cleanMsg)}`,
        { parse_mode: 'HTML' },
      );
      await ctx.reply(`✅ پیام به کاربر #${state.targetId} ارسال شد.`);
    } catch {
      await ctx.reply(`⚠️ ارسال پیام به کاربر #${state.targetId} ناموفق بود (احتمالاً کاربر ربات را بلاک کرده است).`);
    }
    return;
  }

  if (state.action === 'gift_custom_params' && state.targetId) {
    const productId = Number(state.meta ?? 0);
    const product = deps.catalogService.getProductById(productId);
    if (!product) {
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply('سرویس انتخاب‌شده یافت نشد.');
      return;
    }
    const parts = rawText.trim().split(/\s+/);
    const gb = Number(normalizeDigits(parts[0] ?? ''));
    const days = Number(normalizeDigits(parts[1] ?? ''));
    const desiredUsername = parts[2]?.trim() || null;
    if (
      !Number.isInteger(gb) ||
      gb < 1 ||
      gb > 2000 ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 365
    ) {
      await ctx.reply(
        'فرمت ورودی نامعتبر است. لطفاً به شکل زیر بفرستید:\n<code>حجم_گیگ تعداد_روز [نام_کاربری]</code>\nمثال: <code>25 30 vip_ali</code>\nیا /cancel بزنید.',
        { parse_mode: 'HTML' },
      );
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    try {
      const order = deps.orderService.createAdminGiftOrder({
        userId: state.targetId,
        productId: product.id,
        providerKey: product.providerKey,
        requestedDays: days,
        requestedGb: gb,
        desiredUsername,
        adminUserId: actorAdminId,
        note: 'هدیه سفارشی از پنل تلگرام',
        meta: { userAgent: 'telegram' },
      });
      const prov = await deps.provisioningService.executeOrder(order.id);
      if (prov.outcome === 'completed') {
        await deps.notifierService.deliverSubscriptionToUser(
          state.targetId,
          prov.subscription,
          `🎁 یک اشتراک هدیه (${gb} گیگ / ${days} روز) از طرف مدیریت برای شما فعال شد:`,
          order.id,
        );
        await ctx.reply(
          `✅ اشتراک هدیه #${prov.subscription.id} (<code>${escapeHtml(prov.subscription.upstreamId)}</code>) ساخته و ارسال شد.`,
          { parse_mode: 'HTML' },
        );
      } else {
        await ctx.reply(
          `⚠️ ساخت هدیه ناموفق بود: <code>${escapeHtml(scrubSecretString(prov.outcome === 'failed' ? prov.error : 'Not claimable'))}</code>`,
          { parse_mode: 'HTML' },
        );
      }
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : 'خطا در اعطای اشتراک هدیه.');
    }
    return;
  }

  if (state.action === 'quick_promo_create') {
    if (!deps.promoService) {
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply('سرویس کد تخفیف فعال نیست.');
      return;
    }
    const parts = rawText.trim().split(/\s+/);
    const code = (parts[0] ?? '').toUpperCase();
    const pct = Number(normalizeDigits(parts[1] ?? ''));
    const maxUses = Number(normalizeDigits(parts[2] ?? '100'));
    const days = Number(normalizeDigits(parts[3] ?? '7'));
    if (
      !/^[A-Z0-9_-]{3,24}$/.test(code) ||
      !Number.isInteger(pct) ||
      pct < 1 ||
      pct > 100 ||
      !Number.isInteger(maxUses) ||
      maxUses < 1 ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 365
    ) {
      await ctx.reply(
        'فرمت نامعتبر است. فرمت صحیح:\n<code>CODE PERCENT MAX_USES DAYS</code>\nمثال: <code>VIP20 20 50 7</code>\nیا /cancel بزنید.',
        { parse_mode: 'HTML' },
      );
      return;
    }
    try {
      const created = deps.promoService.createPromoCode(
        {
          code,
          discountType: 'percent',
          discountValue: pct,
          maxTotalUses: maxUses,
          expiresAt: Date.now() + days * 86_400_000,
          note: 'ایجادشده از پنل تلگرام',
        },
        actorAdminId,
        { userAgent: 'telegram' },
      );
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply(
        `✅ کد تخفیف <code>${escapeHtml(created.code)}</code> (${pct}% تا ${maxUses} بار، ${days} روز) ساخته شد.`,
        { parse_mode: 'HTML' },
      );
    } catch (err) {
      await ctx.reply(
        `⚠️ ${err instanceof Error ? err.message : 'خطا در ساخت کد تخفیف.'}\nدوباره تلاش کنید یا /cancel بزنید.`,
      );
    }
    return;
  }

  if (state.action === 'retry_order_username' && state.targetId) {
    const newName = rawText.trim();
    try {
      deps.orderService.updateDesiredUsername(state.targetId, newName, actorAdminId, {
        userAgent: 'telegram',
      });
    } catch (err) {
      await ctx.reply(
        `⚠️ ${err instanceof Error ? err.message : 'نام کاربری نامعتبر است.'}\nنام کاربری دیگری بفرستید یا /cancel بزنید.`,
      );
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    const res = await deps.provisioningService.executeOrder(state.targetId);
    if (res.outcome === 'completed') {
      await deps.notifierService.deliverSubscriptionToUser(
        res.order.userId,
        res.subscription,
        undefined,
        res.order.id,
      );
      await ctx.reply(`✅ سفارش #${state.targetId} با نام جدید فعال و ارسال شد.`);
    } else {
      await ctx.reply(
        `⚠️ تلاش مجدد سفارش #${state.targetId} ناموفق بود:\n<code>${escapeHtml(
          scrubSecretString(res.outcome === 'failed' ? res.error : 'Not claimable').slice(0, 220),
        )}</code>`,
        { parse_mode: 'HTML' },
      );
    }
    return;
  }

  if (state.action === 'ban_reason' && state.targetId) {
    const reason = rawText.trim();
    if (!reason) {
      await ctx.reply('لطفاً دلیل مسدودیت را وارد کنید یا /cancel بزنید:');
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    const updated = deps.userService.setBanStatus(state.targetId, true, reason, actorAdminId, {
      userAgent: 'telegram',
    });
    if (!updated) {
      await ctx.reply('کاربر یافت نشد.');
      return;
    }
    await ctx.reply(`🚫 کاربر #${state.targetId} مسدود شد.\nدلیل: ${escapeHtml(reason)}`, {
      parse_mode: 'HTML',
    });
    await showTelegramUserCardForAdmin(
      state.targetId,
      (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      admin,
    );
    return;
  }

  if (state.action === 'referral_percent_edit') {
    const pct = Number(normalizeDigits(rawText));
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      await ctx.reply('لطفاً درصد معتبر بین ۰ تا ۱۰۰ وارد کنید (مثلاً 15) یا /cancel بزنید:');
      return;
    }
    deps.userService.setBotState(actorTgId, null);
    deps.settingsService.updateMany({ referral_commission_percent: pct }, actorAdminId, {
      userAgent: 'telegram',
    });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت به تنظیمات', 'tgadm:ops_hub', 'primary');
    await ctx.reply(
      `✅ درصد پورسانت دعوت دوستان روی <b>${pct}٪</b> ذخیره شد و بلافاصله در ربات و مینی‌اپ اعمال می‌گردد.`,
      { parse_mode: 'HTML', reply_markup: kb },
    );
    return;
  }

  if (state.action === 'broadcast_quick') {
    const cleanMsg = rawText.trim();
    if (cleanMsg.length < 3) {
      await ctx.reply('متن پیام همگانی بسیار کوتاه است. دوباره بنویسید یا /cancel بزنید:');
      return;
    }
    deps.userService.setBotState(actorTgId, {
      flow: 'admin_prompt',
      action: 'broadcast_quick',
      meta: cleanMsg,
    });
    const targets = deps.campaignService?.countTargets('all') ?? deps.userService.countAll();
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, `📣 تایید و ارسال (${targets} کاربر)`, 'tgadm:broadcast_go', 'success');
    addStyledInlineButton(kb, '❌ انصراف', 'tgadm:broadcast_cancel', 'danger');
    await ctx.reply(
      `📝 <b>پیش‌نمایش پیام همگانی:</b>\n\n${cleanMsg}\n\nمخاطب: <b>همه کاربران (${targets})</b>`,
      { parse_mode: 'HTML', reply_markup: kb },
    );
    return;
  }

  if (state.action === 'faq_add_question') {
    const q = rawText.trim();
    if (q.length < 2 || q.length > 200) {
      await ctx.reply('متن سوال باید بین ۲ تا ۲۰۰ کاراکتر باشد. دوباره بفرستید یا /cancel بزنید:');
      return;
    }
    const items = deps.settingsService.getAll().faq_items ?? [];
    if (items.length >= MAX_FAQ_ITEMS) {
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply(`حداکثر ${MAX_FAQ_ITEMS} سوال متداول مجاز است.`);
      return;
    }
    deps.userService.setBotState(actorTgId, {
      flow: 'admin_prompt',
      action: 'faq_add_answer',
      meta: q,
    });
    await ctx.reply(
      `✅ سوال ثبت شد:\n<b>${escapeHtml(q)}</b>\n\nحالا <b>متن پاسخ</b> را ارسال کنید (حداکثر ۲۰۰۰ کاراکتر، لغو با /cancel):`,
      { parse_mode: 'HTML' },
    );
    return;
  }

  if (state.action === 'faq_add_answer' && state.meta) {
    const a = rawText.trim();
    if (a.length < 2 || a.length > 2000) {
      await ctx.reply('متن پاسخ باید بین ۲ تا ۲۰۰۰ کاراکتر باشد. دوباره بفرستید یا /cancel بزنید:');
      return;
    }
    const items = [...(deps.settingsService.getAll().faq_items ?? [])];
    if (items.length >= MAX_FAQ_ITEMS) {
      deps.userService.setBotState(actorTgId, null);
      await ctx.reply(`حداکثر ${MAX_FAQ_ITEMS} سوال متداول مجاز است.`);
      return;
    }
    items.push({
      id: crypto.randomUUID().slice(0, 12),
      question: state.meta,
      answer: a,
    });
    deps.settingsService.updateMany({ faq_items: items }, actorAdminId, { userAgent: 'telegram' });
    deps.userService.setBotState(actorTgId, null);
    const kb = new InlineKeyboard();
    if (items.length < MAX_FAQ_ITEMS) {
      addStyledInlineButton(kb, '➕ افزودن سوال دیگر', 'tgadm:faq_add', 'success');
    }
    addStyledInlineButton(kb, '📋 مدیریت سوالات متداول', 'tgadm:faq', 'primary');
    kb.row();
    addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');
    await ctx.reply(
      `✅ سوال متداول #${items.length} با موفقیت ذخیره شد (${items.length} از ${MAX_FAQ_ITEMS}).`,
      { reply_markup: kb },
    );
    return;
  }

  if (state.action === 'faq_edit_question' && state.targetId !== undefined) {
    const q = rawText.trim();
    if (q.length < 2 || q.length > 200) {
      await ctx.reply('متن سوال باید بین ۲ تا ۲۰۰ کاراکتر باشد. دوباره بفرستید یا /cancel بزنید:');
      return;
    }
    const items = [...(deps.settingsService.getAll().faq_items ?? [])];
    const target = items[state.targetId];
    deps.userService.setBotState(actorTgId, null);
    if (!target) {
      await ctx.reply('این سوال یافت نشد.');
      return;
    }
    items[state.targetId] = { ...target, question: q };
    deps.settingsService.updateMany({ faq_items: items }, actorAdminId, { userAgent: 'telegram' });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '👁 مشاهده سوال', `tgadm:faq_item:${state.targetId}`, 'primary');
    addStyledInlineButton(kb, '📋 فهرست سوالات', 'tgadm:faq');
    await ctx.reply('✅ متن سوال با موفقیت ویرایش شد.', { reply_markup: kb });
    return;
  }

  if (state.action === 'faq_edit_answer' && state.targetId !== undefined) {
    const a = rawText.trim();
    if (a.length < 2 || a.length > 2000) {
      await ctx.reply('متن پاسخ باید بین ۲ تا ۲۰۰۰ کاراکتر باشد. دوباره بفرستید یا /cancel بزنید:');
      return;
    }
    const items = [...(deps.settingsService.getAll().faq_items ?? [])];
    const target = items[state.targetId];
    deps.userService.setBotState(actorTgId, null);
    if (!target) {
      await ctx.reply('این سوال یافت نشد.');
      return;
    }
    items[state.targetId] = { ...target, answer: a };
    deps.settingsService.updateMany({ faq_items: items }, actorAdminId, { userAgent: 'telegram' });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '👁 مشاهده سوال', `tgadm:faq_item:${state.targetId}`, 'primary');
    addStyledInlineButton(kb, '📋 فهرست سوالات', 'tgadm:faq');
    await ctx.reply('✅ پاسخ سوال با موفقیت ویرایش شد.', { reply_markup: kb });
    return;
  }

  deps.userService.setBotState(actorTgId, null);
  await ctx.reply('عملیات منقضی شد.');
}

export function registerConversationAndMenuRouter(bot: Bot, deps: AppServices): void {
  bot.on('message:photo', async (ctx) => {
    if (!ctx.from) return;
    const user = deps.userService.upsertTelegramUser({
      id: ctx.from.id,
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
    });
    if (user.isBanned === 1) return;

    const bestPhoto = ctx.message.photo.at(-1);
    if (!bestPhoto) return;

    const handled = await processReceiptPhotoSubmission(
      ctx,
      deps,
      bestPhoto.file_id,
      ctx.message.caption,
    );
    if (!handled) {
      await ctx.reply('برای ارسال رسید ابتدا از منوی «کیف پول» یا «خرید اشتراک» اقدام کنید.');
    }
  });

  bot.on('message:document', async (ctx) => {
    if (!ctx.from) return;
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (admin && ctx.message.caption?.trim() === '/fileid') {
      const safeFileId = ctx.message.document.file_id.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      await ctx.reply(`<code>${safeFileId}</code>`, { parse_mode: 'HTML' });
      return;
    }

    const user = deps.userService.upsertTelegramUser({
      id: ctx.from.id,
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
    });
    if (user.isBanned === 1) return;

    const state = deps.userService.getBotState(user.id);
    if (!state || (state.flow !== 'topup_receipt' && state.flow !== 'order_receipt')) {
      return;
    }

    const doc = ctx.message.document;
    const mime = (doc.mime_type ?? '').toLowerCase();
    const fname = (doc.file_name ?? '').toLowerCase();
    const allowedMime = mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
    const allowedExt = /\.(jpe?g|png|webp)$/i.test(fname);
    if (!allowedMime && !allowedExt) {
      await ctx.reply('❌ لطفاً رسید واریز را به صورت عکس یا فایل تصویر (JPG / PNG / WEBP) ارسال کنید.');
      return;
    }
    if (typeof doc.file_size === 'number' && doc.file_size > 5 * 1024 * 1024) {
      await ctx.reply('❌ حجم فایل تصویر بیشتر از ۵ مگابایت است. لطفاً نسخه فشرده‌تری ارسال کنید.');
      return;
    }

    await processReceiptPhotoSubmission(ctx, deps, doc.file_id, ctx.message.caption);
  });

  bot.on('message:text', async (ctx) => {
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

    const rawText = ctx.message.text.trim();
    const norm = normalizePersianMenuText(rawText);
    const activeLabels = resolveBotMenuLabels(deps.settingsService.getAll().bot_texts);

    if (isMainMenuLabel(rawText, activeLabels)) {
      deps.userService.setBotState(user.id, null);
    } else {
      const state = deps.userService.getBotState(user.id);
      if (state?.flow === 'admin_prompt') {
        const admin = resolveTelegramAdminActor(ctx.from, deps);
        if (!admin) {
          deps.userService.setBotState(user.id, null);
          await ctx.reply('دسترسی غیرمجاز.');
          return;
        }
        await handleAdminPromptMessage(ctx, rawText, state, admin, deps);
        return;
      }

      if (state?.flow === 'topup_amount') {
        const cfg = deps.settingsService.getAll();
        const minTopup = cfg.wallet_min_topup_toman ?? 10_000;
        const amount = Number(normalizeDigits(rawText));
        if (!Number.isInteger(amount) || amount < minTopup || amount > 100_000_000) {
          const currency = getCurrencyLabel(cfg);
          const kb = new InlineKeyboard();
          addStyledInlineButton(kb, '⬅️ بازگشت', 'wallet:topup');
          addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
          await ctx.reply(
            `لطفاً مبلغ معتبر بین ${minTopup.toLocaleString('fa-IR')} تا ۱۰۰٬۰۰۰٬۰۰۰ ${currency} وارد کنید:`,
            { reply_markup: kb },
          );
          return;
        }
        await promptTopupCardPayment(
          user.id,
          amount,
          (msg, kb) => ctx.reply(msg, { parse_mode: 'HTML', reply_markup: kb }),
          deps,
          'wallet:topup',
        );
        return;
      }

      if (state?.flow === 'custom_days') {
        const days = Number(normalizeDigits(rawText));
        const product = deps.catalogService.getProductById(state.productId);
        if (!product || !product.isActiveBool) {
          deps.userService.setBotState(user.id, null);
          await ctx.reply('محصول انتخاب‌شده در دسترس نیست.');
          return;
        }
        if (
          !Number.isInteger(days) ||
          days < product.minDays ||
          days > product.maxDays ||
          (days - product.minDays) % product.daysStep !== 0
        ) {
          const kb = new InlineKeyboard();
          addStyledInlineButton(kb, '⬅️ بازگشت', `buy:prod:${product.id}`);
          addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
          await ctx.reply(
            `تعداد روز نامعتبر است. عدد صحیح بین ${product.minDays} تا ${product.maxDays} وارد کنید:`,
            { reply_markup: kb },
          );
          return;
        }

        deps.userService.setBotState(user.id, {
          flow: 'custom_gb',
          orderType: state.orderType,
          productId: state.productId,
          days,
          targetSubscriptionId: state.targetSubscriptionId,
        });
        const kb = new InlineKeyboard();
        addStyledInlineButton(kb, '⬅️ بازگشت', `buy:custom:${product.id}`);
        addStyledInlineButton(kb, '❌ لغو', 'nav:cancel');
        const gbStepHint = product.gbStep > 1 ? ` (ضریب ${product.gbStep})` : '';
        await ctx.reply(
          `حجم اشتراک را به <b>گیگابایت</b> وارد کنید (از ${product.minGb} تا ${product.maxGb}${gbStepHint}):`,
          { parse_mode: 'HTML', reply_markup: kb },
        );
        return;
      }

      if (state?.flow === 'custom_gb') {
        const gb = Number(normalizeDigits(rawText));
        try {
          const quote = deps.pricingService.quoteOrder({
            productId: state.productId,
            days: state.days,
            gb,
          });
          deps.userService.setBotState(user.id, null);

          if (state.orderType === 'purchase') {
            await renderPurchaseCheckoutSummary(
              user.id,
              {
                productId: quote.productId,
                days: quote.days,
                gb: quote.gb,
                amountToman: quote.amountToman,
              },
              (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
              deps,
            );
            return;
          }

          const balance = deps.walletService.getBalance(user.id);
          const cfg = deps.settingsService.getAll();
          const currency = getCurrencyLabel(cfg);
          const walletEnabled = cfg.payment_wallet_enabled !== false;
          const cardEnabled = cfg.payment_card_to_card_enabled !== false;
          const prod = deps.catalogService.getProductById(quote.productId);
          const preNotice = resolvePrePurchaseNotice(cfg, {
            product: prod,
            providerKey: quote.providerKey,
          });
          const footer = cfg.bot_texts.checkout_summary_footer?.trim();
          const kb = new InlineKeyboard();
          const subPart = state.targetSubscriptionId ?? 0;

          if (walletEnabled && balance >= quote.amountToman) {
            addStyledInlineButton(
              kb,
              `✅ پرداخت با کیف پول (${formatToman(quote.amountToman)} ${currency})`,
              `renew:cpay:wallet:${quote.productId}:${subPart}:${quote.days}:${quote.gb}:${quote.amountToman}`,
              'success',
            );
          } else if (cardEnabled) {
            addStyledInlineButton(
              kb,
              `💳 پرداخت (${formatToman(quote.amountToman)} ${currency})`,
              `renew:cpay:card:${quote.productId}:${subPart}:${quote.days}:${quote.gb}:${quote.amountToman}`,
              'primary',
            );
          }
          kb.row();
          addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

          await ctx.reply(
            [
              `<b>پیش‌فاکتور تمدید بسته دلخواه</b>`,
              `مدت: ${quote.days} روز`,
              `حجم: ${quote.gb} گیگابایت`,
              `مبلغ قابل پرداخت: <b>${formatToman(quote.amountToman)} ${escapeHtml(currency)}</b>`,
              `موجودی کیف پول شما: ${formatToman(balance)} ${escapeHtml(currency)}`,
              ...(preNotice ? ['', `📌 <b>نکات پیش از پرداخت:</b>`, escapeHtml(preNotice)] : []),
              ...(footer ? ['', escapeHtml(footer)] : []),
              ...(!walletEnabled && !cardEnabled
                ? ['', escapeHtml(cfg.bot_texts.payment_methods_disabled || '⛔ روش پرداخت فعالی تنظیم نشده است.')]
                : balance < quote.amountToman && cardEnabled
                  ? ['', 'موجودی کیف پول برای پرداخت آنی کافی نیست.']
                  : []),
            ].join('\n'),
            { parse_mode: 'HTML', reply_markup: kb },
          );
        } catch (err) {
          const msg =
            err instanceof AppError
              ? err.message
              : 'مقدار حجم نامعتبر است. لطفاً عدد صحیح مجاز وارد کنید یا /cancel بزنید.';
          await ctx.reply(msg);
        }
        return;
      }

      if (state?.flow === 'custom_username' && state.awaitingPromoText) {
        if (!deps.promoService) {
          await ctx.reply('سیستم کد تخفیف فعال نیست.');
          return;
        }
        const baseAmount = state.originalAmountToman ?? state.amountToman + (state.discountToman ?? 0);
        try {
          const promo = deps.promoService.evaluateForOrder({
            code: rawText,
            userId: user.id,
            productId: state.productId,
            originalAmountToman: baseAmount,
            flow: 'new',
          });
          await renderPurchaseCheckoutSummary(
            user.id,
            {
              productId: state.productId,
              variantId: state.variantId,
              days: state.days,
              gb: state.gb,
              amountToman: promo.finalAmountToman,
              originalAmountToman: baseAmount,
              discountToman: promo.discountToman,
              promoCode: promo.code,
              desiredUsername: state.desiredUsername,
            },
            (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
            deps,
          );
        } catch (err) {
          const kb = new InlineKeyboard();
          addStyledInlineButton(kb, '↩️ بازگشت به پیش‌فاکتور', 'buy:uname:cancel');
          await ctx.reply(
            `⚠️ ${err instanceof AppError ? err.message : 'کد تخفیف نامعتبر است.'}\nدوباره تلاش کنید یا به پیش‌فاکتور برگردید:`,
            { reply_markup: kb },
          );
        }
        return;
      }

      if (state?.flow === 'custom_username' && state.awaitingText) {
        const product = deps.catalogService.getProductById(state.productId);
        if (!product || !product.isActiveBool) {
          deps.userService.setBotState(user.id, null);
          await ctx.reply('محصول انتخاب‌شده در دسترس نیست.');
          return;
        }
        const chk = await deps.provisioningService.checkUsernameAvailability(
          product.providerKey,
          rawText,
        );
        if (!chk.available || !chk.username) {
          const kb = new InlineKeyboard();
          addStyledInlineButton(kb, '🎲 انتخاب نام تصادفی', 'buy:uname:random', 'primary');
          addStyledInlineButton(kb, '↩️ بازگشت به پیش‌فاکتور', 'buy:uname:cancel');
          await ctx.reply(
            `⚠️ ${chk.reason ?? 'این نام کاربری قابل استفاده نیست.'}\nلطفاً نام دیگری وارد کنید (بسته انتخابی شما حفظ شده است):`,
            { reply_markup: kb },
          );
          return;
        }
        await renderPurchaseCheckoutSummary(
          user.id,
          {
            productId: state.productId,
            variantId: state.variantId,
            days: state.days,
            gb: state.gb,
            amountToman: state.amountToman,
            originalAmountToman: state.originalAmountToman,
            discountToman: state.discountToman,
            promoCode: state.promoCode,
            desiredUsername: chk.username,
          },
          (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
          deps,
        );
        return;
      }

      if (state?.flow === 'topup_receipt' || state?.flow === 'order_receipt') {
        await ctx.reply(
          'لطفاً <b>تصویر رسید پرداخت</b> را به صورت عکس ارسال کنید (یا /cancel بزنید).',
          { parse_mode: 'HTML' },
        );
        return;
      }
    }

    if (norm === normalizePersianMenuText(ADMIN_MENU_LABEL)) {
      const admin = resolveTelegramAdminActor(ctx.from, deps);
      if (admin) {
        await showTelegramAdminHome(ctx, deps, admin, false);
        return;
      }
    }

    const actionOrder: Array<keyof typeof MENU_LABELS> = [
      'BUY',
      'RENEW',
      'WALLET',
      'MY_SUBS',
      'TRIAL',
      'GUIDE',
      'APPS',
      'SUPPORT',
      'FAQ',
      'REFERRAL',
    ];
    // Evaluate all configured activeLabels first so customized/swapped menu labels never collide with defaults
    const resolvedAction =
      actionOrder.find((k) => norm === normalizePersianMenuText(activeLabels[k])) ??
      actionOrder.find((k) => norm === normalizePersianMenuText(MENU_LABELS[k]));

    if (resolvedAction === 'BUY') {
      await showBuyProducts(
        (text, kb) =>
          ctx.reply(text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
        deps,
      );
      return;
    }

    if (resolvedAction === 'RENEW') {
      await showRenewSubscriptions(
        user.id,
        (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
        deps,
      );
      return;
    }

    if (resolvedAction === 'WALLET') {
      await showWalletView(
        user.id,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
        deps,
      );
      return;
    }

    if (resolvedAction === 'MY_SUBS') {
      await showSubscriptionsView(
        user.id,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
        deps,
      );
      return;
    }

    if (resolvedAction === 'TRIAL') {
      await handleTrialClaim(
        user.id,
        (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
        deps,
      );
      return;
    }

    if (resolvedAction === 'GUIDE') {
      await showGuidesOsPrompt((text, kb) => ctx.reply(text, { reply_markup: kb }), deps);
      return;
    }

    if (resolvedAction === 'APPS') {
      await showAppsOsPrompt((text, kb) => ctx.reply(text, { reply_markup: kb }), deps);
      return;
    }

    if (resolvedAction === 'SUPPORT') {
      await showSupportView(
        (text, kb) => ctx.reply(text, kb ? { reply_markup: kb } : undefined),
        deps,
        'support',
      );
      return;
    }

    if (resolvedAction === 'FAQ') {
      await showFaqView(
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
        0,
      );
      return;
    }

    if (resolvedAction === 'REFERRAL') {
      await showReferralView(
        user.id,
        (text, kb) => ctx.reply(text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
        deps,
        ctx.me?.username,
        (photo, caption, kb) =>
          ctx.replyWithPhoto(photo, { caption, parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      );
      return;
    }

    await ctx.reply('لطفاً از دکمه‌های منوی پایین صفحه استفاده کنید.');
  });
}
