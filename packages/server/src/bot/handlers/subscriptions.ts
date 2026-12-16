import { InlineKeyboard, InputFile, type Bot } from 'grammy';
import { AppError } from '../../core/domain/errors.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

function formatGb(bytes: number): string {
  return (bytes / (1024 * 1024 * 1024)).toFixed(2).replace(/\.00$/, '');
}

function renderUsageBar(usedBytes: number, totalBytes: number): string {
  if (totalBytes <= 0) return '';
  const ratio = Math.min(1, Math.max(0, usedBytes / totalBytes));
  const filled = Math.round(ratio * 10);
  const pct = Math.round(ratio * 100);
  return `\u200E[${'█'.repeat(filled)}${'░'.repeat(10 - filled)}] ${pct}%`;
}

function formatRemainingDuration(expiresAtMs: number): string {
  const diff = expiresAtMs - Date.now();
  if (diff <= 0) return 'منقضی شده';
  const hours = Math.floor(diff / 3600_000);
  if (hours < 24) return `${Math.max(1, hours)} ساعت مانده`;
  const days = Math.ceil(diff / 86_400_000);
  return `${days} روز مانده`;
}

function formatJalaliDate(ms: number): string {
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

const STATUS_MAP: Record<string, string> = {
  active: 'فعال',
  expired: 'منقضی',
  limited: 'اتمام حجم',
  disabled: 'غیرفعال',
  on_hold: 'در انتظار اولین اتصال',
};

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function resolveProductIdForSub(
  sub: { productId: number | null; providerKey: string },
  activeCatalog: Array<{ id: number; providerKey: string }>,
): number | null {
  if (sub.productId) return sub.productId;
  return activeCatalog.find((p) => p.providerKey === sub.providerKey)?.id ?? null;
}

export async function showSubscriptionsView(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  if (!deps.subscriptionService.hasFreshCacheForUser(userId)) {
    await replyFn('⏳ در حال دریافت آخرین وضعیت اشتراک‌ها...');
  }
  const subs = await deps.subscriptionService.listUserSubscriptions(userId);
  if (subs.length === 0) {
    const cfg = deps.settingsService.getAll();
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn(
      cfg.bot_texts.subscriptions_empty ||
        'هنوز اشتراکی ندارید. می‌توانید از «خرید اشتراک» یا «تست رایگان» شروع کنید.',
      kb,
    );
    return;
  }

  const activeCatalog = deps.catalogService.listCatalog(true);
  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, `همه اشتراک‌ها (${subs.length})`, 'subs:cat:all', 'primary');
  kb.row();

  for (const prod of activeCatalog) {
    const countInCat = subs.filter(
      (s) => resolveProductIdForSub(s, activeCatalog) === prod.id,
    ).length;
    addStyledInlineButton(kb, `${prod.name} (${countInCat})`, `subs:cat:${prod.id}`);
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

  await replyFn('دسته‌بندی اشتراک‌های خود را انتخاب کنید:', kb);
}

async function renderSubscriptionsCategoryList(
  userId: number,
  cat: string,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const subs = await deps.subscriptionService.listUserSubscriptions(userId);
  const activeCatalog = deps.catalogService.listCatalog(true);

  const filtered =
    cat === 'all'
      ? subs
      : subs.filter((s) => String(resolveProductIdForSub(s, activeCatalog) ?? '') === cat);

  const catName =
    cat === 'all'
      ? 'همه اشتراک‌ها'
      : (activeCatalog.find((p) => String(p.id) === cat)?.name ?? 'اشتراک‌ها');

  const kb = new InlineKeyboard();
  if (filtered.length === 0) {
    addStyledInlineButton(kb, '⬅️ بازگشت به دسته‌ها', 'subs:cats');
    await replyFn(`در بخش «${escapeHtml(catName)}» هنوز اشتراکی ثبت نشده است.`, kb);
    return;
  }

  for (const s of filtered) {
    const totalLabel = s.totalBytes > 0 ? `${formatGb(s.totalBytes)} گیگ` : 'نامحدود';
    const shortName = s.upstreamId || s.label;
    addStyledInlineButton(kb, `${shortName} • ${totalLabel}`, `subs:item:${s.id}:${cat}`, 'primary');
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت به دسته‌ها', 'subs:cats');

  await replyFn(`<b>${escapeHtml(catName)}</b>\nبرای مشاهده جزئیات، روی اشتراک مورد نظر بزنید:`, kb);
}

export function registerSubscriptionsHandlers(bot: Bot, deps: AppServices): void {
  bot.callbackQuery('subs:cats', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSubscriptionsView(
      ctx.from.id,
      (text, kb) =>
        safeEditMessageText(ctx, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  bot.callbackQuery(/^subs:cat:(all|\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const cat = ctx.match[1]!;
    await renderSubscriptionsCategoryList(
      ctx.from.id,
      cat,
      (text, kb) =>
        safeEditMessageText(ctx, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) }),
      deps,
    );
  });

  bot.callbackQuery(/^subs:item:(\d+):(all|\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const cat = ctx.match[2]!;
    const subs = await deps.subscriptionService.listUserSubscriptions(ctx.from.id);
    const s = subs.find((item) => item.id === subId);
    if (!s) {
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, '⬅️ بازگشت', `subs:cat:${cat}`);
      await safeEditMessageText(ctx, 'اشتراک مورد نظر یافت نشد.', { reply_markup: kb });
      return;
    }

    const usedGb = formatGb(s.usedBytes);
    const totalGb = s.totalBytes > 0 ? `${formatGb(s.totalBytes)} گیگ` : 'نامحدود';
    const remainingGb =
      s.totalBytes > 0 ? `${formatGb(Math.max(0, s.totalBytes - s.usedBytes))} گیگ مانده` : null;
    const bar = renderUsageBar(s.usedBytes, s.totalBytes);
    const expireStr = s.expiresAtMs ? formatJalaliDate(s.expiresAtMs) : 'بدون انقضا';
    const remainingTime = s.expiresAtMs ? formatRemainingDuration(s.expiresAtMs) : null;
    const text = [
      `<b>${escapeHtml(s.label)}</b>`,
      `نام اشتراک: \u2066<code>${escapeHtml(s.upstreamId)}</code>\u2069`,
      `وضعیت: <b>${STATUS_MAP[s.status] ?? s.status}</b>`,
      `مصرف: ${usedGb} از ${totalGb}${remainingGb ? ` (${remainingGb})` : ''}`,
      ...(bar ? [`پیشرفت: <code>${bar}</code>`] : []),
      `انقضا: ${expireStr}${remainingTime ? ` (${remainingTime})` : ''}`,
      `لینک اتصال:\n\u2066<code>${escapeHtml(s.subscriptionUrl)}</code>\u2069`,
    ].join('\n');

    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, 'دریافت کد QR', `sub:qr:${s.id}`, 'primary');
    if (!s.isTrial) {
      addStyledInlineButton(kb, 'تمدید اشتراک', `renew:sub:${s.id}`, 'success');
    }
    kb.row();
    addStyledInlineButton(kb, '📖 راهنمای اتصال', 'guides:menu');
    addStyledInlineButton(kb, '📱 دانلود برنامه', 'apps:menu');
    if (s.supportsResetLink) {
      kb.row();
      addStyledInlineButton(kb, '🔄 تغییر لینک اشتراک', `sub:reset_link:${s.id}:${cat}`, 'danger');
    }
    kb.row();
    addStyledInlineButton(kb, '⬅️ بازگشت به لیست', `subs:cat:${cat}`);

    await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery(/^sub:reset_link:(\d+):(all|\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const cat = ctx.match[2]!;
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '✅ بله، لینک جدید بساز', `sub:reset_link_ok:${subId}:${cat}`, 'danger');
    kb.row();
    addStyledInlineButton(kb, '⬅️ انصراف', `subs:item:${subId}:${cat}`);
    await safeEditMessageText(
      ctx,
      '⚠️ <b>هشدار تغییر لینک اشتراک</b>\n\nبا تایید این عملیات، لینک فعلی اشتراک فوراً از کار می‌افتد و یک لینک جدید ساخته می‌شود. مطمئن هستید؟',
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^sub:reset_link_ok:(\d+):(all|\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const cat = ctx.match[2]!;
    try {
      const updated = await deps.subscriptionService.revokeSubscriptionLinkForUser(
        subId,
        ctx.from.id,
      );
      if (!updated) {
        await safeEditMessageText(ctx, 'اشتراک مورد نظر یافت نشد.');
        return;
      }
      const kb = new InlineKeyboard();
      addStyledInlineButton(kb, 'دریافت کد QR جدید', `sub:qr:${updated.id}`, 'primary');
      kb.row();
      addStyledInlineButton(kb, '⬅️ بازگشت به اشتراک', `subs:item:${updated.id}:${cat}`);
      await safeEditMessageText(
        ctx,
        `✅ <b>لینک اشتراک با موفقیت تغییر یافت!</b>\n\nلینک جدید:\n\u2066<code>${escapeHtml(updated.subscriptionUrl)}</code>\u2069`,
        { parse_mode: 'HTML', reply_markup: kb },
      );
    } catch (err) {
      await safeEditMessageText(
        ctx,
        err instanceof AppError ? err.message : 'خطا در تغییر لینک اشتراک؛ لطفاً کمی بعد تلاش کنید.',
      );
    }
  });

  bot.callbackQuery(/^sub:qr:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const subId = Number(ctx.match[1]);
    const sub = deps.subscriptionService.getByIdForUser(subId, ctx.from.id);
    if (!sub) {
      await ctx.reply('اشتراک یافت نشد.');
      return;
    }

    const qrBuf = await deps.subscriptionService.generateQrPngBuffer(sub.subscriptionUrl);
    await ctx.replyWithPhoto(new InputFile(qrBuf, `qr-${sub.id}.png`), {
      caption: `\u2066<code>${escapeHtml(sub.subscriptionUrl)}</code>\u2069`,
      parse_mode: 'HTML',
    });
  });
}
