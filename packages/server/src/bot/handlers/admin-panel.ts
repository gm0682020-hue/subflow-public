import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { InlineKeyboard, InputFile, type Bot, type Context } from 'grammy';
import { scrubSecretString } from '../../core/logging/logger.js';
import { formatToman } from '../../services/notifier.service.js';
import { MAX_FAQ_ITEMS } from '../../services/settings.service.js';
import type { ResolvedTelegramAdmin } from '../../services/telegram-admin.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import { safeEditMessageText } from '../safe-edit.js';
import type { AppServices } from '../types.js';

export function resolveTelegramAdminActor(
  from: { id: number; username?: string } | undefined,
  deps: AppServices,
): ResolvedTelegramAdmin | null {
  if (!from) return null;
  if (deps.telegramAdminService) {
    const resolved = deps.telegramAdminService.resolveAdmin(from.id, from.username);
    if (resolved) return resolved;
  }
  const legacy = deps.authService.getAdminByTelegramId(from.id);
  if (legacy) {
    return {
      id: 0,
      telegramUserId: from.id,
      username: from.username?.toLowerCase() ?? legacy.username,
      displayName: legacy.username,
      role: 'super_admin',
      adminUserId: legacy.id,
    };
  }
  return null;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatGb(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'نامحدود';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2).replace(/\.00$/, '');
}

function formatJalali(ms: number): string {
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(ms));
}

function renderWindowLabel(win: 'today' | '7d' | '30d' | 'all'): string {
  if (win === 'today') return '۲۴ ساعت اخیر';
  if (win === '7d') return '۷ روز اخیر';
  if (win === '30d') return '۳۰ روز اخیر';
  return 'کل تاریخچه';
}

export async function showTelegramAdminHome(
  ctx: Context,
  deps: AppServices,
  admin: ResolvedTelegramAdmin,
  edit = false,
): Promise<void> {
  const pendingCount = deps.receiptService.countPending();
  const failedOrders = deps.orderService.listFailedProvisioningOrders();
  const staleOrders = deps.orderService.listAwaitingReceiptOrders(50).filter(
    (x) => Date.now() - x.order.createdAt > 2 * 3600_000,
  );
  const totalUsers = deps.userService.countAll();
  const cfg = deps.settingsService.getAll();
  const overview = deps.metricsService?.getOverviewMetrics({ excludeAdmins: true });
  const channelTargets = deps.channelService.getReceiptChannelTargets();

  const lines = [
    '🛠 <b>مرکز مدیریت تلگرام</b>',
    `نقش: <b>${admin.role === 'super_admin' ? 'سوپرادمین' : 'ادمین'}</b>`,
    '',
    `👥 کاربران: <b>${totalUsers}</b>${overview ? ` | اشتراک فعال: <b>${overview.activeSubscriptions}</b>` : ''}`,
    ...(overview
      ? [
          `💰 درآمد امروز: <b>${formatToman(overview.revenueBreakdown.todayRevenueToman)} تومان</b>`,
        ]
      : []),
    `🧾 رسید در انتظار (بررسی در کانال): <b>${pendingCount}</b>${channelTargets.primaryChannelId ? ` (<code>${escapeHtml(channelTargets.primaryChannelId)}</code>)` : ' ⚠️ کانال تنظیم نشده'}`,
    `📦 سفارش ناموفق: <b>${failedOrders.length}</b> | بلیط معطل (+۲ساعت): <b>${staleOrders.length}</b>`,
    `⚙️ تست رایگان: <b>${cfg.trial_enabled ? 'فعال' : 'متوقف'}</b> | تعمیرات: <b>${cfg.maintenance_mode_enabled ? 'فعال' : 'عادی'}</b>`,
  ];

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '📊 آمار و سود و زیان', 'tgadm:stats:7d', 'primary');
  addStyledInlineButton(kb, `🧾 رسیدهای کانال (${pendingCount})`, 'tgadm:receipts', 'primary');
  kb.row();
  addStyledInlineButton(
    kb,
    `📦 سفارش‌ها و اطمینان (${failedOrders.length})`,
    'tgadm:orders',
    failedOrders.length > 0 ? 'danger' : 'primary',
  );
  addStyledInlineButton(kb, '👥 کاربران و اشتراک‌ها', 'tgadm:users_hub', 'primary');
  kb.row();
  addStyledInlineButton(kb, '⚙️ پنل‌ها و تنظیمات', 'tgadm:ops_hub');
  addStyledInlineButton(kb, `❓ سوالات متداول (${cfg.faq_items.length}/${MAX_FAQ_ITEMS})`, 'tgadm:faq', 'primary');
  if (admin.role === 'super_admin') {
    kb.row();
    addStyledInlineButton(kb, '🛡 ادمین‌های تلگرام', 'tgadm:admins', 'success');
  }

  if (edit) {
    await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  } else {
    await ctx.reply(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  }
}

export async function showTelegramUserCardForAdmin(
  userId: number,
  replyFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  actor: ResolvedTelegramAdmin,
): Promise<void> {
  const u = deps.userService.getById(userId);
  if (!u) {
    await replyFn('کاربر یافت نشد.', new InlineKeyboard());
    return;
  }
  const subs = await deps.subscriptionService.listUserSubscriptions(u.id);
  const hasTrial = deps.trialService.hasActiveClaim(u.id);
  const targetIsAdmin = deps.telegramAdminService?.resolveAdmin(u.id, u.username) ?? null;

  const text = [
    `👤 <b>پرونده کاربر #${u.id}</b>`,
    `نام کاربری: ${u.username ? `@${escapeHtml(u.username)}` : '—'}`,
    `نام: ${escapeHtml([u.firstName, u.lastName].filter(Boolean).join(' ') || '—')}`,
    `موجودی کیف پول: <b>${formatToman(u.walletBalance)} تومان</b>`,
    `وضعیت حساب: <b>${u.isBanned === 1 ? '⛔️ مسدود' : '✅ آزاد'}</b>`,
    `تست رایگان: <b>${hasTrial ? 'استفاده‌شده' : 'مجاز'}</b>`,
    `اشتراک‌های ثبت‌شده: <b>${subs.length}</b>`,
    ...(u.adminNotes ? [`یادداشت مدیریت: <i>${escapeHtml(u.adminNotes)}</i>`] : []),
    ...(targetIsAdmin ? [`🛡 این کاربر <b>ادمین تلگرام</b> (${targetIsAdmin.role}) است.`] : []),
  ].join('\n');

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '💰 تغییر موجودی (+/-)', `tgadm:uwallet:${u.id}`, 'primary');
  addStyledInlineButton(kb, '🎁 هدیه اشتراک', `tgadm:ugift:${u.id}`, 'success');
  kb.row();
  addStyledInlineButton(kb, '✉️ پیام مستقیم', `tgadm:udm:${u.id}`, 'primary');
  addStyledInlineButton(
    kb,
    u.isBanned === 1 ? '✅ رفع مسدودیت' : '🚫 مسدود فوری',
    `tgadm:uban:${u.id}:${u.isBanned === 1 ? 0 : 1}`,
    u.isBanned === 1 ? 'success' : 'danger',
  );
  if (u.isBanned === 0) {
    addStyledInlineButton(kb, '📝 مسدود با دلیل', `tgadm:uban_reason:${u.id}`, 'danger');
  }
  kb.row();
  addStyledInlineButton(kb, '🔄 ریست تست رایگان', `tgadm:utrial:${u.id}`);

  for (const s of subs.slice(0, 6)) {
    kb.row();
    const icon = s.status === 'active' ? '🟢' : s.status === 'disabled' ? '⏸' : '🟠';
    addStyledInlineButton(
      kb,
      `${icon} اشتراک ${s.upstreamId} (${s.providerKey})`,
      `tgadm:subview:${s.id}:${u.id}`,
      'primary',
    );
  }
  if (actor.role === 'super_admin' && u.id !== actor.telegramUserId) {
    kb.row();
    if (!targetIsAdmin) {
      addStyledInlineButton(kb, '🛡 افزودن به ادمین‌های تلگرام', `tgadm:upromote:${u.id}`, 'success');
    } else if (targetIsAdmin.id > 0) {
      addStyledInlineButton(kb, '➖ عزل از ادمین‌های تلگرام', `tgadm:udeladmin:${targetIsAdmin.id}:${u.id}`, 'danger');
    }
  }
  kb.row();
  addStyledInlineButton(kb, '👥 جستجوی کاربر دیگر', 'tgadm:users');
  addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');
  await replyFn(text, kb);
}

export async function showTelegramSubscriptionCardForAdmin(
  subId: number,
  userIdHint: number | null,
  replyFn: (text: string, kb: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
): Promise<void> {
  const found = deps.subscriptionService
    .listAllSubscriptions({ q: String(subId), limit: 20 })
    .find((row) => row.subscription.id === subId);

  if (!found) {
    const kb = new InlineKeyboard();
    if (userIdHint) addStyledInlineButton(kb, '⬅️ بازگشت به کاربر', `tgadm:uview:${userIdHint}`);
    else addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');
    await replyFn('اشتراک یافت نشد.', kb);
    return;
  }

  const s = found.subscription;
  const uid = userIdHint ?? s.userId;
  const text = [
    `🌐 <b>اشتراک #${s.id}</b> — <code>${escapeHtml(s.upstreamId)}</code>`,
    `مالک: ${found.username ? `@${escapeHtml(found.username)}` : ''} (<code>${s.userId}</code>)`,
    `پنل: <code>${escapeHtml(s.providerKey)}</code> | سرویس: ${escapeHtml(found.productName ?? s.label)}`,
    `وضعیت: <b>${escapeHtml(s.cachedStatus ?? 'نامشخص')}</b>${s.isTrial === 1 ? ' (تست)' : ''}`,
    `مصرف: <b>${formatGb(s.cachedUsedBytes)} GB</b> از <b>${formatGb(s.cachedTotalBytes)} GB</b>`,
    `انقضا: ${s.cachedExpiresAt ? formatJalali(s.cachedExpiresAt) : 'نامحدود / در انتظار اتصال'}`,
    '',
    `لینک اشتراک:\n<code>${escapeHtml(s.subscriptionUrl)}</code>`,
  ].join('\n');

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '🔄 همگام‌سازی لحظه‌ای', `tgadm:subsync:${s.id}:${uid}`, 'primary');
  addStyledInlineButton(
    kb,
    s.cachedStatus === 'disabled' ? '▶️ فعال‌سازی' : '⏸ غیرفعالسازی',
    `tgadm:subtoggle:${s.id}:${uid}:${s.cachedStatus === 'disabled' ? 1 : 0}`,
    s.cachedStatus === 'disabled' ? 'success' : 'danger',
  );
  kb.row();
  addStyledInlineButton(kb, '➕ ۱۰ گیگ', `tgadm:subext:${s.id}:${uid}:gb10`, 'primary');
  addStyledInlineButton(kb, '➕ ۳۰ روز', `tgadm:subext:${s.id}:${uid}:days30`, 'primary');
  kb.row();
  addStyledInlineButton(kb, '♻️ ریست حجم مصرفی', `tgadm:subreset:${s.id}:${uid}`);
  addStyledInlineButton(kb, '🔑 تعویض لینک', `tgadm:subrevoke:${s.id}:${uid}`, 'danger');
  kb.row();
  addStyledInlineButton(kb, '👤 پرونده کاربر', `tgadm:uview:${uid}`);
  addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');

  await replyFn(text, kb);
}

async function renderStatsScreen(
  ctx: Context,
  deps: AppServices,
  win: 'today' | '7d' | '30d' | 'all',
): Promise<void> {
  const kb = new InlineKeyboard()
    .text(win === 'today' ? '• امروز •' : 'امروز', 'tgadm:stats:today')
    .text(win === '7d' ? '• ۷ روز •' : '۷ روز', 'tgadm:stats:7d')
    .text(win === '30d' ? '• ۳۰ روز •' : '۳۰ روز', 'tgadm:stats:30d')
    .text(win === 'all' ? '• کل •' : 'کل', 'tgadm:stats:all')
    .row();
  addStyledInlineButton(kb, '🔄 بروزرسانی', `tgadm:stats:${win}`, 'primary');
  addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');

  if (!deps.metricsService) {
    await safeEditMessageText(ctx, 'سرویس آمار در دسترس نیست.', { reply_markup: kb });
    return;
  }

  const ovAll = deps.metricsService.getOverviewMetrics({ excludeAdmins: false });
  const ovCust = deps.metricsService.getOverviewMetrics({ excludeAdmins: true });
  const pnl = deps.metricsService.getFinancialPnl(win, true);
  const subsSummary = deps.subscriptionService.getAdminSummary();

  const provLines = pnl.byProvider.slice(0, 6).map(
    (p) =>
      `• <code>${escapeHtml(p.providerKey)}</code>: ${p.ordersCount} سفارش | ${formatToman(p.revenueToman)} ت`,
  );

  const lines = [
    `📊 <b>گزارش مالی و عملیاتی (${renderWindowLabel(win)})</b>`,
    '',
    `💵 درآمد ناخالص مشتریان: <b>${formatToman(pnl.grossRevenueToman)} تومان</b>`,
    `🧾 هزینه پنل (برآوردی): <b>${formatToman(pnl.estimatedCostToman)} تومان</b>`,
    `🏷 تخفیف کدها: <b>${formatToman(pnl.promoDiscountsToman)} ت</b> | 🤝 کارمزد معرفی: <b>${formatToman(pnl.referralCommissionsToman)} ت</b>`,
    `📈 <b>سود خالص تخمینی: ${formatToman(pnl.netMarginToman)} تومان</b>`,
    '',
    `👥 تفکیک کل فروش: مشتریان <b>${formatToman(ovCust.totalRevenueToman)} ت</b> | خرید ادمین‌ها <b>${formatToman(ovAll.revenueBreakdown.adminRevenueToman)} ت</b>`,
    `🌐 اشتراک‌ها: فعال <b>${subsSummary.active}</b> | در انتظار اتصال <b>${subsSummary.onHold}</b> | نزدیک به انقضا(۳روز) <b>${subsSummary.expiringSoon3d}</b>`,
    ...(provLines.length > 0 ? ['', '<b>فروش به تفکیک پنل:</b>', ...provLines] : []),
  ];

  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

async function renderOrdersHub(ctx: Context, deps: AppServices): Promise<void> {
  const failed = deps.orderService.listFailedProvisioningOrders().slice(0, 4);
  const stale = deps.orderService
    .listAwaitingReceiptOrders(20)
    .filter((x) => Date.now() - x.order.createdAt > 2 * 3600_000)
    .slice(0, 4);

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '🛡 اجرای چرخه اطمینان پنل‌ها', 'tgadm:run_assurance', 'primary');
  kb.row();

  const lines = [
    '📦 <b>مدیریت سفارش‌ها و سیستم اطمینان</b>',
    `⚠️ سفارش‌های ناموفق در صف: <b>${failed.length}</b> | ⏳ معطل رسید (+۲ ساعت): <b>${stale.length}</b>`,
  ];

  if (failed.length > 0) {
    lines.push('', '<b>سفارش‌های ناموفق:</b>');
    for (const item of failed) {
      lines.push(
        `• <b>#${item.order.id}</b> | ${escapeHtml(item.order.orderType)} | <code>${escapeHtml(item.order.providerKey)}</code> | ${formatToman(item.order.amountToman)} ت`,
      );
      if (item.order.lastError) {
        lines.push(`  └ <i>${escapeHtml(scrubSecretString(item.order.lastError).slice(0, 80))}</i>`);
      }
      addStyledInlineButton(kb, `🔄 تلاش #${item.order.id}`, `tgadm:oretry:${item.order.id}`, 'primary');
      addStyledInlineButton(kb, `✏️ نام کاربری #${item.order.id}`, `tgadm:ouser:${item.order.id}`);
      if (item.order.amountToman > 0) {
        addStyledInlineButton(kb, `↩️ عودت #${item.order.id}`, `tgadm:orefund:${item.order.id}`, 'danger');
      }
      kb.row();
    }
  }

  if (stale.length > 0) {
    lines.push('', '<b>بلیط‌های پرداخت قدیمی بدون رسید:</b>');
    for (const s of stale) {
      lines.push(
        `• سفارش <b>#${s.order.id}</b> | کاربر <code>${s.order.userId}</code> | ${formatToman(s.order.amountToman)} ت`,
      );
      addStyledInlineButton(kb, `🧹 بستن بلیط #${s.order.id}`, `tgadm:odismiss:${s.order.id}`, 'danger');
      kb.row();
    }
  }

  const recentCompleted = deps.orderService
    .listAdminOrders({ status: 'completed', limit: 3, offset: 0 })
    .orders.filter((x) => x.order.orderType !== 'trial');

  if (recentCompleted.length > 0) {
    lines.push('', '<b>آخرین سفارش‌های تحویل‌شده (ارسال مجدد):</b>');
    for (const cItem of recentCompleted) {
      lines.push(
        `• <b>#${cItem.order.id}</b> | ${escapeHtml(cItem.username ? `@${cItem.username}` : String(cItem.order.userId))} | ${formatToman(cItem.order.amountToman)} ت`,
      );
      addStyledInlineButton(kb, `🔁 بازفرستادن #${cItem.order.id}`, `tgadm:oresend:${cItem.order.id}`);
      kb.row();
    }
  }

  if (failed.length === 0 && stale.length === 0 && recentCompleted.length === 0) {
    lines.push('', '✅ در حال حاضر هیچ سفارش معوق یا خطاداری وجود ندارد.');
  }

  addStyledInlineButton(kb, '🔄 بروزرسانی', 'tgadm:orders');
  addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');
  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

async function renderOpsHub(ctx: Context, deps: AppServices): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const activePromos = deps.promoService?.listPromoCodes().filter((p) => p.isActive).length ?? 0;
  const activeCards = deps.cardPoolService?.listCards().filter((c) => c.isActive).length ?? 0;

  const text = [
    '⚙️ <b>تنظیمات عملیاتی و پنل‌ها</b>',
    '',
    `🔧 حالت تعمیرات: <b>${cfg.maintenance_mode_enabled ? '🟡 فعال (خرید متوقف)' : '🟢 عادی'}</b>`,
    `🧪 تست رایگان: <b>${cfg.trial_enabled ? '🟢 فعال' : '⏸ متوقف'}</b>`,
    `🔔 یادآور هوشمند: <b>${cfg.reminders_enabled ? '🟢 فعال' : '⏸ متوقف'}</b>`,
    `🎁 رفرال: <b>${cfg.referral_enabled ? '🟢 فعال' : '⏸ متوقف'}</b> | پورسانت: <b>${cfg.referral_commission_percent}٪</b>`,
    `💳 کارت‌های فعال: <b>${activeCards}</b> (حالت: <code>${escapeHtml(cfg.card_rotation_mode)}</code>)`,
    `🎟 کدهای تخفیف فعال: <b>${activePromos}</b>`,
  ].join('\n');

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '📡 سلامت پنل‌ها و Kill Switch', 'tgadm:health', 'primary');
  addStyledInlineButton(kb, '🗄 بکاپ آنلاین دیتابیس', 'tgadm:run_backup', 'primary');
  kb.row();
  addStyledInlineButton(
    kb,
    cfg.maintenance_mode_enabled ? '🟢 خروج از حالت تعمیرات' : '🔧 فعال‌سازی تعمیرات',
    'tgadm:toggle_maintenance',
    cfg.maintenance_mode_enabled ? 'success' : 'danger',
  );
  addStyledInlineButton(
    kb,
    cfg.trial_enabled ? '⏸ توقف تست' : '▶️ فعال‌سازی تست',
    'tgadm:toggle_trial',
  );
  kb.row();
  addStyledInlineButton(
    kb,
    cfg.reminders_enabled ? '🔕 توقف یادآورها' : '🔔 فعال‌سازی یادآورها',
    'tgadm:toggle_reminders',
  );
  addStyledInlineButton(
    kb,
    cfg.referral_enabled ? '⏸ توقف رفرال' : '▶️ فعال‌سازی رفرال',
    'tgadm:toggle_referral',
  );
  kb.row();
  addStyledInlineButton(kb, `🎁 تغییر درصد رفرال (${cfg.referral_commission_percent}٪)`, 'tgadm:ref_pct', 'primary');
  addStyledInlineButton(kb, '💳 مدیریت کارت‌ها', 'tgadm:cards_view');
  kb.row();
  addStyledInlineButton(kb, '🎟 تخفیف سریع', 'tgadm:promo_hub');
  addStyledInlineButton(kb, '📣 پیام همگانی سریع', 'tgadm:broadcast', 'success');
  kb.row();
  addStyledInlineButton(
    kb,
    `❓ سوالات متداول (${cfg.faq_items.length}/${MAX_FAQ_ITEMS})`,
    'tgadm:faq',
    'primary',
  );
  addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');

  await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
}

async function renderFaqAdminScreen(
  ctx: Context,
  deps: AppServices,
  requestedPage = 0,
): Promise<void> {
  const items = deps.settingsService.getAll().faq_items ?? [];
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.max(0, Math.min(totalPages - 1, requestedPage));
  const start = page * pageSize;
  const slice = items.slice(start, start + pageSize);

  const lines = [
    `❓ <b>مدیریت سوالات متداول (${items.length} از ${MAX_FAQ_ITEMS})</b>`,
    '',
    ...(items.length === 0
      ? ['هنوز سوالی ثبت نشده است. با دکمه «➕ افزودن سوال جدید» می‌توانید تا ۲۰ سوال و پاسخ از همین‌جا اضافه کنید.']
      : slice.map(
          (item, offset) =>
            `<b>${start + offset + 1}.</b> ${escapeHtml(item.question.slice(0, 75))}`,
        )),
  ];

  const kb = new InlineKeyboard();
  if (items.length < MAX_FAQ_ITEMS) {
    addStyledInlineButton(kb, '➕ افزودن سوال جدید', 'tgadm:faq_add', 'success');
    kb.row();
  }
  slice.forEach((item, offset) => {
    const idx = start + offset;
    const shortQ = item.question.replace(/\s+/g, ' ').trim().slice(0, 42);
    addStyledInlineButton(
      kb,
      `✏️ ${idx + 1}. ${shortQ}${item.question.length > 42 ? '…' : ''}`,
      `tgadm:faq_item:${idx}`,
      'primary',
    );
    kb.row();
  });
  if (totalPages > 1) {
    if (page > 0) addStyledInlineButton(kb, '◀️ صفحه قبل', `tgadm:faq_page:${page - 1}`);
    if (page < totalPages - 1) addStyledInlineButton(kb, 'صفحه بعد ▶️', `tgadm:faq_page:${page + 1}`);
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ تنظیمات عملیاتی', 'tgadm:ops_hub');
  addStyledInlineButton(kb, '🏠 خانه مدیریت', 'tgadm:home');

  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

async function renderFaqItemAdminScreen(
  ctx: Context,
  deps: AppServices,
  idx: number,
): Promise<void> {
  const items = deps.settingsService.getAll().faq_items ?? [];
  const item = items[idx];
  if (!item) {
    await renderFaqAdminScreen(ctx, deps, 0);
    return;
  }

  const text = [
    `❓ <b>سوال متداول #${idx + 1} از ${items.length}</b>`,
    '',
    `<b>سوال:</b>\n${escapeHtml(item.question)}`,
    '',
    `<b>پاسخ:</b>\n${escapeHtml(item.answer)}`,
  ].join('\n');

  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, '✏️ ویرایش سوال', `tgadm:faq_edit_q:${idx}`, 'primary');
  addStyledInlineButton(kb, '📝 ویرایش پاسخ', `tgadm:faq_edit_a:${idx}`, 'primary');
  kb.row();
  if (idx > 0 || idx < items.length - 1) {
    if (idx > 0) addStyledInlineButton(kb, '⬆️ انتقال به بالا', `tgadm:faq_move:${idx}:up`);
    if (idx < items.length - 1) addStyledInlineButton(kb, '⬇️ انتقال به پایین', `tgadm:faq_move:${idx}:down`);
    kb.row();
  }
  addStyledInlineButton(kb, '🗑 حذف این سوال', `tgadm:faq_del:${idx}`, 'danger');
  kb.row();
  addStyledInlineButton(kb, '⬅️ فهرست سوالات', `tgadm:faq_page:${Math.floor(idx / 10)}`);

  await safeEditMessageText(ctx, text, { parse_mode: 'HTML', reply_markup: kb });
}

async function renderHealthScreen(ctx: Context, deps: AppServices): Promise<void> {
  const mon = deps.monitoringService ? await deps.monitoringService.runAllChecks() : null;
  const controls = deps.settingsService.getAll().provider_controls ?? {};
  const keys = deps.registry.keys();
  const kb = new InlineKeyboard();

  for (const key of keys.slice(0, 8)) {
    const ks = controls[key]?.killSwitch === true || deps.registry.isKillSwitched(key);
    addStyledInlineButton(
      kb,
      ks ? `▶️ رفع توقف ${key}` : `🛑 توقف اضطراری ${key}`,
      `tgadm:killswitch:${key}`,
      ks ? 'success' : 'danger',
    );
    kb.row();
  }
  addStyledInlineButton(kb, '🔄 بررسی مجدد', 'tgadm:health', 'primary');
  addStyledInlineButton(kb, '⬅️ تنظیمات عملیاتی', 'tgadm:ops_hub');

  if (!mon) {
    await safeEditMessageText(ctx, 'سرویس پایش فعال نیست.', { reply_markup: kb });
    return;
  }

  const lines = [
    `📊 <b>وضعیت کلی سیستم:</b> ${mon.overallOk ? '✅ سالم' : '⚠️ دارای هشدار'}`,
    '',
    ...mon.subsystems.map(
      (s) =>
        `${s.ok ? '✅' : '❌'} <b>${escapeHtml(s.label)}</b> (${s.latencyMs}ms)\n<code>${escapeHtml(scrubSecretString(s.detail).slice(0, 140))}</code>`,
    ),
  ];
  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

async function renderCardsScreen(ctx: Context, deps: AppServices): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const cards = deps.cardPoolService?.listCards() ?? [];
  const lines = [
    '💳 <b>مدیریت استخر کارت‌های بانکی</b>',
    `حالت فعلی چرخش: <code>${escapeHtml(cfg.card_rotation_mode)}</code>`,
    '',
    ...(cards.length > 0
      ? cards.map(
          (c) =>
            `${c.isActive ? '✅' : '⏸'} <b>${escapeHtml(c.label)}</b> — <code>${escapeHtml(c.cardNumber)}</code>\n  └ مصرف امروز: ${formatToman(c.usedTodayToman)}${c.dailyCapToman ? ` / سقف ${formatToman(c.dailyCapToman)}` : ''} ت`,
        )
      : ['کارتی ثبت نشده است.']),
  ];
  const kb = new InlineKeyboard()
    .text('دستی (Single)', 'tgadm:card_mode:single_manual')
    .text('چرخشی (Round Robin)', 'tgadm:card_mode:round_robin')
    .text('تصادفی', 'tgadm:card_mode:random')
    .row();
  for (const c of cards.slice(0, 6)) {
    addStyledInlineButton(
      kb,
      `${c.isActive ? '⏸ غیرفعال کردن' : '▶️ فعال کردن'} ${c.label}`,
      `tgadm:card_toggle:${c.id}:${c.isActive ? 0 : 1}`,
      c.isActive ? 'danger' : 'success',
    );
    kb.row();
  }
  addStyledInlineButton(kb, '⬅️ تنظیمات عملیاتی', 'tgadm:ops_hub');
  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

async function renderPromoHubScreen(ctx: Context, deps: AppServices): Promise<void> {
  const promos = deps.promoService?.listPromoCodes() ?? [];
  const lines = [
    '🎟 <b>کدهای تخفیف اخیر</b>',
    '',
    ...(promos.slice(0, 8).map(
      (p) =>
        `${p.isActive ? '🟢' : '⏸'} <code>${escapeHtml(p.code)}</code> — ${p.discountValue}${p.discountType === 'percent' ? '%' : ' ت'} (مصرف: ${p.usedCount}${p.maxTotalUses ? `/${p.maxTotalUses}` : ''})`,
    )),
  ];
  const kb = new InlineKeyboard();
  for (const p of promos.slice(0, 6)) {
    addStyledInlineButton(
      kb,
      `${p.isActive ? '⏸ توقف' : '▶️ فعال'} ${p.code}`,
      `tgadm:promo_toggle:${p.id}:${p.isActive ? 0 : 1}`,
      p.isActive ? 'danger' : 'success',
    );
    kb.row();
  }
  addStyledInlineButton(kb, '➕ ساخت کد تخفیف سریع', 'tgadm:promo_new', 'success');
  kb.row();
  addStyledInlineButton(kb, '⬅️ تنظیمات عملیاتی', 'tgadm:ops_hub');
  await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
}

export function registerAdminPanelHandlers(bot: Bot, deps: AppServices): void {
  bot.command('admin', async (ctx) => {
    if (!ctx.from) return;
    if (ctx.chat && ctx.chat.type !== 'private') {
      await ctx.reply('پنل مدیریت ربات فقط در گفت‌وگوی خصوصی با ربات قابل استفاده است.');
      return;
    }
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.reply('شما دسترسی مدیریت ربات را ندارید.');
      return;
    }
    deps.userService.setBotState(ctx.from.id, null);
    await showTelegramAdminHome(ctx, deps, admin, false);
  });

  bot.callbackQuery('tgadm:home', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, null);
    await showTelegramAdminHome(ctx, deps, admin, true);
  });

  bot.callbackQuery(/^tgadm:stats:(today|7d|30d|all)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderStatsScreen(ctx, deps, ctx.match[1] as 'today' | '7d' | '30d' | 'all');
  });

  // Channel-only receipt status & actions (never spam receipt photos into admin bot PM)
  bot.callbackQuery('tgadm:receipts', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const rows = deps.receiptService.listReceipts('pending', 8, 0);
    const targets = deps.channelService.getReceiptChannelTargets();
    const cfg = deps.settingsService.getAll();
    const chanCfg = cfg.admin_alerts_channel.enabled
      ? cfg.admin_alerts_channel
      : cfg.receipt_archive_channel;

    const lines = [
      '🧾 <b>مدیریت رسیدهای در انتظار (فقط کانال)</b>',
      `📡 کانال تایید فعال: ${
        targets.primaryChannelId
          ? `<code>${escapeHtml(targets.primaryChannelId)}</code> (${chanCfg.verified ? '✅ متصل' : '⚠️ تاییدنشده'})`
          : '❌ هیچ کانالی تنظیم/فعال نشده است (در پنل وب > تنظیمات تلگرام ست کنید).'
      }`,
      '',
    ];

    if (rows.length === 0) {
      lines.push('✅ در حال حاضر هیچ رسید در انتظار بررسی وجود ندارد.');
    } else {
      lines.push(`<b>فهرست ${rows.length} رسید در انتظار:</b>`);
      for (const r of rows) {
        const who = r.username ? `@${escapeHtml(r.username)}` : `<code>${r.receipt.userId}</code>`;
        lines.push(
          `• <b>#${r.receipt.id}</b> | ${who} | <b>${formatToman(r.receipt.amountToman)} ت</b> | ${r.receipt.purpose === 'wallet_topup' ? 'شارژ' : 'سفارش'}`,
        );
      }
      lines.push('', '💡 تایید، رد یا اصلاح مبلغ رسیدها مستقیماً زیر پیام همان رسید در کانال مدیریت انجام می‌شود.');
    }

    const kb = new InlineKeyboard();
    if (rows.length > 0 && targets.primaryChannelId) {
      addStyledInlineButton(kb, '📣 بازفرستادن درانتظارها به کانال', 'tgadm:rcpt_resend', 'primary');
      kb.row();
    }
    addStyledInlineButton(kb, '🗄 تلاش مجدد آرشیو ناموفق', 'tgadm:rcpt_archive');
    addStyledInlineButton(kb, '🔄 بروزرسانی', 'tgadm:receipts');
    kb.row();
    addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');

    await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery('tgadm:rcpt_resend', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const targets = deps.channelService.getReceiptChannelTargets();
    if (targets.channelIds.length === 0) {
      await ctx.answerCallbackQuery({ text: 'ابتدا کانال هشدار را در تنظیمات وب فعال کنید.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال ارسال مجدد به کانال...');
    const rows = deps.receiptService.listReceipts('pending', 5, 0);
    for (const r of rows) {
      await deps.notifierService.dispatchReceiptToAdmins(r.receipt.id);
    }
    await ctx.reply(`📣 ${rows.length} رسید در انتظار به کانال مدیریت ارسال شد.`);
  });

  bot.callbackQuery('tgadm:rcpt_archive', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال بررسی صف آرشیو...');
    const result = await deps.receiptArchiveService.retryFailed({
      adminUserId: admin.adminUserId,
    });
    await ctx.reply(
      `🗄 آرشیو رسیدها بررسی شد: تلاش <b>${result.attempted}</b> | موفق <b>${result.archived}</b> | ناموفق <b>${result.failed}</b>`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('tgadm:orders', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderOrdersHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:failed', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderOrdersHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:run_assurance', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    if (!deps.assuranceService) {
      await ctx.answerCallbackQuery({ text: 'سرویس اطمینان فعال نیست.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال بررسی پنل‌ها و بازیابی سفارش‌ها...');
    const rep = await deps.assuranceService.runCycle({ ignoreCooldownMs: true });
    await ctx.reply(
      [
        '🛡 <b>گزارش چرخه اطمینان پنل‌ها</b>',
        `بازیابی از پنل: <b>${rep.recovered}</b>`,
        `ارسال مجدد موفق: <b>${rep.delivered}</b>`,
        `تلاش مجدد: <b>${rep.retried}</b> | خطادار باقی‌مانده: <b>${rep.failed}</b>`,
      ].join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:oretry:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال تلاش مجدد...');
    const orderId = Number(ctx.match[1]);
    const res = await deps.provisioningService.executeOrder(orderId);
    if (res.outcome === 'completed') {
      await deps.notifierService.deliverSubscriptionToUser(
        res.order.userId,
        res.subscription,
        undefined,
        res.order.id,
      );
      await ctx.reply(`✅ سفارش #${orderId} با موفقیت فعال و برای کاربر ارسال شد.`);
    } else {
      await ctx.reply(
        `⚠️ تلاش مجدد سفارش #${orderId} ناموفق بود:\n<code>${escapeHtml(
          scrubSecretString(res.outcome === 'failed' ? res.error : 'Not claimable').slice(0, 220),
        )}</code>\n\n💡 در صورت تمایل با «✏️ نام کاربری» نام دیگری بدهید یا با «↩️ عودت» مبلغ را به کیف پول برگردانید.`,
        { parse_mode: 'HTML' },
      );
    }
  });

  bot.callbackQuery(/^tgadm:ord_rand:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const orderId = Number(ctx.match[1]);
    const detail = deps.orderService.getAdminOrderDetail(orderId);
    if (
      !detail ||
      (detail.order.status !== 'paid_provisioning_failed' &&
        detail.order.status !== 'paid_provisioning')
    ) {
      await ctx.answerCallbackQuery({ text: 'این سفارش در وضعیت قابل تلاش مجدد نیست.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال تولید نام تصادفی و ساخت اشتراک...');
    const generated = await deps.provisioningService.generateAvailableRandomUsername(
      detail.order.providerKey,
      detail.order.userId,
    );
    deps.orderService.updateDesiredUsername(orderId, generated, admin.adminUserId, {
      userAgent: 'telegram',
    });
    const res = await deps.provisioningService.executeOrder(orderId);
    if (res.outcome === 'completed') {
      await deps.notifierService.deliverSubscriptionToUser(
        res.order.userId,
        res.subscription,
        undefined,
        res.order.id,
      );
      await ctx.reply(
        `✅ سفارش #${orderId} با نام کاربری تصادفی <code>${escapeHtml(generated)}</code> فعال و برای کاربر ارسال شد.`,
        { parse_mode: 'HTML' },
      );
    } else {
      await ctx.reply(
        `⚠️ تلاش مجدد سفارش #${orderId} با نام <code>${escapeHtml(generated)}</code> ناموفق بود:\n<code>${escapeHtml(
          scrubSecretString(res.outcome === 'failed' ? res.error : 'Not claimable').slice(0, 220),
        )}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  bot.callbackQuery(/^tgadm:ouser:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const orderId = Number(ctx.match[1]);
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'retry_order_username',
      targetId: orderId,
    });
    await ctx.reply(
      `✏️ نام کاربری دلخواه جدید (حداقل ۳ کاراکتر انگلیسی/عدد) را برای تلاش مجدد سفارش <b>#${orderId}</b> ارسال کنید (یا /cancel):`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:orefund:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const orderId = Number(ctx.match[1]);
    const res = deps.orderService.refundFailedOrder(orderId, admin.adminUserId, { userAgent: 'telegram' });
    if (res.outcome === 'not_refundable') {
      await ctx.answerCallbackQuery({ text: 'این سفارش قابل بازگشت وجه نیست.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('مبلغ به کیف پول کاربر برگشت.');
    await deps.notifierService.notifyOrderRefunded({
      order: res.order,
      newBalanceToman: res.walletBalanceAfter,
      reason: res.order.lastError,
      auto: false,
    });
    await ctx.reply(
      `✅ وجه سفارش #${orderId} (${formatToman(res.order.amountToman)} تومان) به کیف پول کاربر بازگشت داده شد (موجودی جدید: ${formatToman(res.walletBalanceAfter)} تومان).`,
    );
  });

  bot.callbackQuery(/^tgadm:odismiss:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const orderId = Number(ctx.match[1]);
    const updated = deps.orderService.dismissStaleOrder(
      orderId,
      admin.adminUserId,
      'بسته شده توسط ادمین تلگرام',
      { userAgent: 'telegram' },
    );
    if (!updated) {
      await ctx.answerCallbackQuery({ text: 'بلیط یافت نشد یا قبلاً بسته شده است.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('بلیط معطل بسته شد.');
    await renderOrdersHub(ctx, deps);
  });

  // Hub 4: Users & Subscriptions
  bot.callbackQuery('tgadm:users_hub', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '🔍 جستجوی کاربر (آیدی / یوزرنیم / فوروارد)', 'tgadm:users', 'primary');
    kb.row();
    addStyledInlineButton(kb, '🌐 جستجوی اشتراک (شناسه پنل / #ID)', 'tgadm:sub_search', 'primary');
    kb.row();
    addStyledInlineButton(kb, '⬅️ خانه مدیریت', 'tgadm:home');
    await safeEditMessageText(
      ctx,
      '👥 <b>مدیریت کاربران و اشتراک‌ها</b>\nروش جستجو را انتخاب کنید:',
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery('tgadm:users', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, { flow: 'admin_prompt', action: 'search_user' });
    await safeEditMessageText(
      ctx,
      '🔍 شناسه عددی تلگرام یا <code>@username</code> کاربر را ارسال کنید (یا پیامی از او فوروارد نمایید).\nبرای لغو /cancel بزنید.',
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('tgadm:sub_search', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, { flow: 'admin_prompt', action: 'search_subscription' });
    await safeEditMessageText(
      ctx,
      '🌐 شناسه کانفیگ در پنل (<code>upstreamId</code>)، شماره اشتراک (<code>#ID</code>) یا <code>@username</code> مالک را ارسال کنید (یا /cancel):',
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:uview:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await showTelegramUserCardForAdmin(
      Number(ctx.match[1]),
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      admin,
    );
  });

  bot.callbackQuery(/^tgadm:uwallet:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'wallet_adjust',
      targetId: Number(ctx.match[1]),
    });
    await ctx.reply(
      '💰 مبلغ تغییر موجودی را به تومان بنویسید (مثلاً <code>+50000</code> یا <code>-20000</code>):',
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:udm:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'direct_message_user',
      targetId: Number(ctx.match[1]),
    });
    await ctx.reply('✉️ متن پیام مستقیم برای ارسال به این کاربر را بنویسید (یا /cancel):');
  });

  bot.callbackQuery(/^tgadm:ugift:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const targetUserId = Number(ctx.match[1]);
    const activeProducts = deps.catalogService.listCatalog(true);
    const kb = new InlineKeyboard();
    for (const p of activeProducts.slice(0, 8)) {
      addStyledInlineButton(
        kb,
        `${p.name} (${p.providerKey})`,
        `tgadm:ugiftp:${targetUserId}:${p.id}`,
        'primary',
      );
      kb.row();
    }
    addStyledInlineButton(kb, '⬅️ بازگشت به کاربر', `tgadm:uview:${targetUserId}`);
    await safeEditMessageText(
      ctx,
      activeProducts.length > 0
        ? `🎁 <b>هدیه اشتراک به کاربر #${targetUserId}</b>\nسرویس/پنل مقصد را انتخاب کنید:`
        : 'هیچ سرویس فعالی در کاتالوگ تعریف نشده است.',
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^tgadm:ugiftp:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const targetUserId = Number(ctx.match[1]);
    const productId = Number(ctx.match[2]);
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'gift_custom_params',
      targetId: targetUserId,
      meta: String(productId),
    });
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '۱۰ GB / ۳۰ روز', `tgadm:ugiftq:${targetUserId}:${productId}:10:30`, 'success');
    addStyledInlineButton(kb, '۳۰ GB / ۳۰ روز', `tgadm:ugiftq:${targetUserId}:${productId}:30:30`, 'success');
    kb.row();
    addStyledInlineButton(kb, '۵۰ GB / ۳۰ روز', `tgadm:ugiftq:${targetUserId}:${productId}:50:30`, 'primary');
    addStyledInlineButton(kb, '⬅️ انصراف', `tgadm:uview:${targetUserId}`);
    await safeEditMessageText(
      ctx,
      '🎁 یکی از بسته‌های سریع زیر را بزنید یا مشخصات دلخواه را به صورت:\n<code>حجم_گیگ تعداد_روز [نام_کاربری]</code>\nمثال: <code>25 60 vip_user</code>\nبفرستید:',
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^tgadm:ugiftq:(\d+):(\d+):(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const targetUserId = Number(ctx.match[1]);
    const productId = Number(ctx.match[2]);
    const gb = Number(ctx.match[3]);
    const days = Number(ctx.match[4]);
    const product = deps.catalogService.getProductById(productId);
    if (!product) {
      await ctx.answerCallbackQuery({ text: 'سرویس یافت نشد.', show_alert: true });
      return;
    }
    deps.userService.setBotState(ctx.from.id, null);
    await ctx.answerCallbackQuery('در حال ساخت اشتراک هدیه...');
    try {
      const order = deps.orderService.createAdminGiftOrder({
        userId: targetUserId,
        productId: product.id,
        providerKey: product.providerKey,
        requestedDays: days,
        requestedGb: gb,
        adminUserId: admin.adminUserId,
        note: 'هدیه سریع از پنل تلگرام',
        meta: { userAgent: 'telegram' },
      });
      const prov = await deps.provisioningService.executeOrder(order.id);
      if (prov.outcome === 'completed') {
        await deps.notifierService.deliverSubscriptionToUser(
          targetUserId,
          prov.subscription,
          `🎁 یک اشتراک هدیه (${gb} گیگ / ${days} روز) از طرف مدیریت برای شما فعال شد:`,
          order.id,
        );
        await ctx.reply(
          `✅ اشتراک هدیه #${prov.subscription.id} (<code>${escapeHtml(prov.subscription.upstreamId)}</code>) ساخته و به کاربر ارسال شد.`,
          { parse_mode: 'HTML' },
        );
      } else {
        await ctx.reply(
          `⚠️ ساخت هدیه ناموفق بود: <code>${escapeHtml(scrubSecretString(prov.outcome === 'failed' ? prov.error : 'Not claimable'))}</code>`,
          { parse_mode: 'HTML' },
        );
      }
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : 'خطا در اعطای هدیه.');
    }
  });

  bot.callbackQuery(/^tgadm:uban_reason:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'ban_reason',
      targetId: Number(ctx.match[1]),
    });
    await ctx.reply('📝 دلیل مسدودسازی این کاربر را بنویسید (برای کاربر هم قابل ثبت در سابقه است؛ لغو با /cancel):');
  });

  bot.callbackQuery(/^tgadm:oresend:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const orderId = Number(ctx.match[1]);
    const detail = deps.orderService.getAdminOrderDetail(orderId);
    if (!detail || !detail.subscription || detail.order.status !== 'completed') {
      await ctx.answerCallbackQuery({ text: 'این سفارش قابل بازفرستادن نیست.', show_alert: true });
      return;
    }
    const sent = await deps.notifierService.deliverSubscriptionToUser(
      detail.order.userId,
      detail.subscription,
      detail.order.orderType === 'renew' ? '🔄 اطلاعات اشتراک تمدیدشده شما:' : undefined,
      detail.order.id,
    );
    await ctx.answerCallbackQuery({
      text: sent ? `لینک سفارش #${orderId} بازفرستاده شد` : 'ارسال ناموفق بود (ربات بلاک؟)',
      show_alert: !sent,
    });
  });

  bot.callbackQuery(/^tgadm:uban:(\d+):(0|1)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const targetUserId = Number(ctx.match[1]);
    const ban = ctx.match[2] === '1';
    deps.userService.setBanStatus(targetUserId, ban, ban ? 'مسدودیت توسط ادمین تلگرام' : null, admin.adminUserId);
    await ctx.answerCallbackQuery(ban ? 'کاربر مسدود شد' : 'مسدودیت رفع شد');
    await showTelegramUserCardForAdmin(
      targetUserId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      admin,
    );
  });

  bot.callbackQuery(/^tgadm:utrial:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const targetUserId = Number(ctx.match[1]);
    deps.trialService.resetEligibility(targetUserId, admin.adminUserId);
    await ctx.answerCallbackQuery('سهمیه تست رایگان ریست شد.');
    await showTelegramUserCardForAdmin(
      targetUserId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      admin,
    );
  });

  bot.callbackQuery(/^tgadm:subview:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await showTelegramSubscriptionCardForAdmin(
      Number(ctx.match[1]),
      Number(ctx.match[2]),
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^tgadm:subsync:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال همگام‌سازی...');
    await deps.subscriptionService.syncSubscriptionById(Number(ctx.match[1])).catch(() => null);
    await showTelegramSubscriptionCardForAdmin(
      Number(ctx.match[1]),
      Number(ctx.match[2]),
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^tgadm:subtoggle:(\d+):(\d+):(0|1)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال اعمال تغییر...');
    const subId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);
    const enabled = ctx.match[3] === '1';
    await deps.subscriptionService.setSubscriptionEnabled(subId, enabled, admin.adminUserId).catch(() => null);
    await showTelegramSubscriptionCardForAdmin(
      subId,
      userId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^tgadm:subext:(\d+):(\d+):(gb10|days30)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const subId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);
    const mode = ctx.match[3];
    try {
      await deps.subscriptionService.updateSubscriptionLimits(
        subId,
        mode === 'gb10' ? { addGb: 10, note: '+10GB توسط ادمین تلگرام' } : { addDays: 30, note: '+30 روز توسط ادمین تلگرام' },
        admin.adminUserId,
        { userAgent: 'telegram' },
      );
      await ctx.answerCallbackQuery(mode === 'gb10' ? '۱۰ گیگابایت اضافه شد.' : '۳۰ روز اضافه شد.');
    } catch (e) {
      await ctx.answerCallbackQuery({ text: e instanceof Error ? e.message : 'خطا', show_alert: true });
      return;
    }
    await showTelegramSubscriptionCardForAdmin(
      subId,
      userId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^tgadm:subreset:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const subId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);
    try {
      await deps.subscriptionService.resetSubscriptionUsage(subId, admin.adminUserId, { userAgent: 'telegram' });
      await ctx.answerCallbackQuery('مصرف اشتراک صفر شد.');
    } catch (e) {
      await ctx.answerCallbackQuery({ text: e instanceof Error ? e.message : 'خطا', show_alert: true });
      return;
    }
    await showTelegramSubscriptionCardForAdmin(
      subId,
      userId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  bot.callbackQuery(/^tgadm:subrevoke:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const subId = Number(ctx.match[1]);
    const userId = Number(ctx.match[2]);
    try {
      await deps.subscriptionService.revokeSubscriptionLinkAdmin(subId, admin.adminUserId, { userAgent: 'telegram' });
      await ctx.answerCallbackQuery('لینک جدید صادر و جایگزین شد.');
    } catch (e) {
      await ctx.answerCallbackQuery({ text: e instanceof Error ? e.message : 'خطا', show_alert: true });
      return;
    }
    await showTelegramSubscriptionCardForAdmin(
      subId,
      userId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
    );
  });

  // Hub 5: Ops, Health, Kill Switch, Cards, Promos, SuperAdmin
  bot.callbackQuery('tgadm:ops_hub', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:health', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال بررسی...');
    await renderHealthScreen(ctx, deps);
  });

  bot.callbackQuery(/^tgadm:killswitch:([a-z0-9_-]+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const key = ctx.match[1];
    if (!key || !deps.registry.has(key)) {
      await ctx.answerCallbackQuery({ text: 'پنل یافت نشد.', show_alert: true });
      return;
    }
    const controls = { ...(deps.settingsService.getAll().provider_controls ?? {}) };
    const current = controls[key] ?? { killSwitch: false, timeoutMs: 15000, maxRetries: 2 };
    controls[key] = { ...current, killSwitch: !current.killSwitch };
    const updated = deps.settingsService.updateMany(
      { provider_controls: controls },
      admin.adminUserId,
      { userAgent: 'telegram' },
    );
    deps.registry.applyControls(updated.provider_controls);
    await ctx.answerCallbackQuery(controls[key].killSwitch ? `توقف اضطراری ${key} فعال شد.` : `پنل ${key} مجدداً فعال شد.`);
    await renderHealthScreen(ctx, deps);
  });

  bot.callbackQuery('tgadm:toggle_trial', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const cur = deps.settingsService.getAll().trial_enabled;
    deps.settingsService.updateMany({ trial_enabled: !cur }, admin.adminUserId, { userAgent: 'telegram' });
    await ctx.answerCallbackQuery(!cur ? 'تست رایگان فعال شد' : 'تست رایگان متوقف شد');
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:toggle_maintenance', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const cur = deps.settingsService.getAll().maintenance_mode_enabled;
    deps.settingsService.updateMany(
      { maintenance_mode_enabled: !cur },
      admin.adminUserId,
      { userAgent: 'telegram' },
    );
    await ctx.answerCallbackQuery(!cur ? 'حالت تعمیرات فعال شد' : 'حالت تعمیرات غیرفعال شد');
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:toggle_reminders', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const cur = deps.settingsService.getAll().reminders_enabled;
    deps.settingsService.updateMany({ reminders_enabled: !cur }, admin.adminUserId, { userAgent: 'telegram' });
    await ctx.answerCallbackQuery(!cur ? 'یادآورها فعال شدند' : 'یادآورها متوقف شدند');
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:toggle_referral', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const cur = deps.settingsService.getAll().referral_enabled;
    deps.settingsService.updateMany({ referral_enabled: !cur }, admin.adminUserId, { userAgent: 'telegram' });
    await ctx.answerCallbackQuery(!cur ? 'سیستم رفرال فعال شد' : 'سیستم رفرال متوقف شد');
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:ref_pct', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const cur = deps.settingsService.getAll().referral_commission_percent;
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'referral_percent_edit',
    });
    await ctx.reply(
      `🎁 درصد پورسانت فعلی: <b>${cur}٪</b>\nعدد صحیح جدید بین ۰ تا ۱۰۰ بفرستید (یا /cancel بزنید):`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('tgadm:run_backup', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery('در حال تهیه بکاپ آنلاین...');
    const tmpPath = path.join(os.tmpdir(), `subflow_tg_bk_${Date.now()}.db`);
    try {
      await deps.sqlite.backup(tmpPath);
      const chkDb = new Database(tmpPath, { readonly: true });
      const chkRes = chkDb.pragma('integrity_check', { simple: true });
      chkDb.close();
      const stat = fs.statSync(tmpPath);
      if (chkRes !== 'ok') {
        throw new Error(`integrity_check=${String(chkRes)}`);
      }
      const archiveCfg = deps.settingsService.getAll().receipt_archive_channel;
      let archived = false;
      if (archiveCfg.enabled && archiveCfg.chatId) {
        const buf = fs.readFileSync(tmpPath);
        await deps.bot.api.sendDocument(
          archiveCfg.chatId,
          new InputFile(buf, `subflow-backup-${new Date().toISOString().slice(0, 10)}.db`),
          { caption: `🗄 بکاپ آنلاین دیتابیس از تلگرام (${Math.round(stat.size / 1024)} KB) — integrity: ok` },
        );
        archived = true;
      }
      deps.auditService.record({
        adminUserId: admin.adminUserId,
        action: 'system.backup',
        targetType: 'database',
        targetId: archived ? 'telegram_archive' : 'telegram_verify',
        userAgent: 'telegram',
        payload: { sizeBytes: stat.size, integrity: chkRes, archivedToChannel: archived },
      });
      await ctx.reply(
        `✅ <b>بکاپ آنلاین موفق بود</b>\nحجم: <b>${Math.round(stat.size / 1024)} KB</b>\nسلامت: <code>ok</code>\nارسال به کانال بایگانی: <b>${archived ? 'بله' : 'خیر (کانال غیرفعال)'}</b>`,
        { parse_mode: 'HTML' },
      );
    } catch (err) {
      await ctx.reply(
        `❌ خطا در بکاپ آنلاین: <code>${escapeHtml(scrubSecretString(err instanceof Error ? err.message : 'unknown'))}</code>`,
        { parse_mode: 'HTML' },
      );
    } finally {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    }
  });

  bot.callbackQuery('tgadm:broadcast', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, { flow: 'admin_prompt', action: 'broadcast_quick' });
    await ctx.reply(
      '📣 متن پیام همگانی را ارسال کنید (پیش‌نمایش و دکمه تایید قبل از ارسال نمایش داده می‌شود؛ لغو با /cancel):',
    );
  });

  bot.callbackQuery('tgadm:broadcast_cancel', async (ctx) => {
    if (!ctx.from) return;
    deps.userService.setBotState(ctx.from.id, null);
    await ctx.answerCallbackQuery('ارسال همگانی لغو شد.');
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:broadcast_go', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || !ctx.from) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const state = deps.userService.getBotState(ctx.from.id);
    if (state?.flow !== 'admin_prompt' || state.action !== 'broadcast_quick' || !state.meta?.trim()) {
      await ctx.answerCallbackQuery({ text: 'متن پیام منقضی شده است.', show_alert: true });
      return;
    }
    const messageText = state.meta.trim();
    deps.userService.setBotState(ctx.from.id, null);
    if (!deps.campaignService) {
      await ctx.answerCallbackQuery({ text: 'سرویس کمپین فعال نیست.', show_alert: true });
      return;
    }
    const campaign = deps.campaignService.launchCampaign({
      title: `ارسال سریع تلگرام (${new Date().toISOString().slice(0, 10)})`,
      messageText,
      audience: 'all',
      ctaType: 'none',
      adminUserId: admin.adminUserId,
      meta: { userAgent: 'telegram' },
    });
    await ctx.answerCallbackQuery('ارسال کمپین آغاز شد.');
    await safeEditMessageText(
      ctx,
      `✅ کمپین همگانی #${campaign.id} برای <b>${campaign.totalTargets} کاربر</b> در پس‌زمینه آغاز شد.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery('tgadm:cards_view', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderCardsScreen(ctx, deps);
  });

  bot.callbackQuery(/^tgadm:card_toggle:(\d+):(0|1)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || !deps.cardPoolService) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const cardId = Number(ctx.match[1]);
    const isActive = ctx.match[2] === '1';
    const updated = deps.cardPoolService.updateCard(cardId, { isActive }, admin.adminUserId, {
      userAgent: 'telegram',
    });
    if (!updated) {
      await ctx.answerCallbackQuery({ text: 'کارت یافت نشد.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery(isActive ? 'کارت فعال شد' : 'کارت غیرفعال شد');
    await renderCardsScreen(ctx, deps);
  });

  bot.callbackQuery(/^tgadm:card_mode:(single_manual|round_robin|random)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const mode = ctx.match[1] as 'single_manual' | 'round_robin' | 'random';
    deps.settingsService.updateMany({ card_rotation_mode: mode }, admin.adminUserId, { userAgent: 'telegram' });
    await ctx.answerCallbackQuery(`حالت چرخش روی ${mode} تنظیم شد.`);
    await renderOpsHub(ctx, deps);
  });

  bot.callbackQuery('tgadm:promo_hub', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderPromoHubScreen(ctx, deps);
  });

  bot.callbackQuery(/^tgadm:promo_toggle:(\d+):(0|1)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || !deps.promoService) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const promoId = Number(ctx.match[1]);
    const isActive = ctx.match[2] === '1';
    const updated = deps.promoService.updatePromoCode(promoId, { isActive }, admin.adminUserId, {
      userAgent: 'telegram',
    });
    if (!updated) {
      await ctx.answerCallbackQuery({ text: 'کد تخفیف یافت نشد.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery(isActive ? 'کد تخفیف فعال شد' : 'کد تخفیف غیرفعال شد');
    await renderPromoHubScreen(ctx, deps);
  });

  bot.callbackQuery('tgadm:promo_new', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, { flow: 'admin_prompt', action: 'quick_promo_create' });
    await ctx.reply(
      '🎟 مشخصات کد تخفیف درصدی را در یک خط ارسال کنید:\n<code>CODE PERCENT MAX_USES DAYS</code>\nمثال: <code>VIP20 20 50 7</code> (۲۰٪ تخفیف، ۵۰ بار مصرف، ۷ روز اعتبار)\nبرای لغو /cancel بزنید.',
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:upromote:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || admin.role !== 'super_admin' || !deps.telegramAdminService) {
      await ctx.answerCallbackQuery({ text: 'فقط سوپرادمین مجاز است.', show_alert: true });
      return;
    }
    const targetId = Number(ctx.match[1]);
    deps.telegramAdminService.addOrUpdateAdmin({
      target: targetId,
      role: 'admin',
      addedBy: `tg:${admin.telegramUserId}`,
      actorAdminUserId: admin.adminUserId,
    });
    await ctx.answerCallbackQuery('کاربر به عنوان ادمین تلگرام اضافه شد.');
    await showTelegramUserCardForAdmin(
      targetId,
      (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
      deps,
      admin,
    );
  });

  bot.callbackQuery(/^tgadm:udeladmin:(\d+):(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || admin.role !== 'super_admin' || !deps.telegramAdminService) {
      await ctx.answerCallbackQuery({ text: 'فقط سوپرادمین مجاز است.', show_alert: true });
      return;
    }
    try {
      deps.telegramAdminService.removeAdmin(Number(ctx.match[1]), { actorAdminUserId: admin.adminUserId });
      await ctx.answerCallbackQuery('دسترسی ادمینی برداشته شد.');
      await showTelegramUserCardForAdmin(
        Number(ctx.match[2]),
        (t, kb) => safeEditMessageText(ctx, t, { parse_mode: 'HTML', reply_markup: kb }),
        deps,
        admin,
      );
    } catch (e) {
      await ctx.answerCallbackQuery({ text: e instanceof Error ? e.message : 'خطا', show_alert: true });
    }
  });

  bot.callbackQuery('tgadm:admins', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || admin.role !== 'super_admin' || !deps.telegramAdminService) {
      await ctx.answerCallbackQuery({ text: 'فقط سوپرادمین مجاز است.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    const list = deps.telegramAdminService.listAdmins();
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '➕ افزودن ادمین جدید (@username یا آیدی)', 'tgadm:add_admin', 'success');
    kb.row();
    const lines = ['🛡 <b>ادمین‌های تلگرام:</b>', ''];
    for (const a of list) {
      const label = [a.username ? `@${a.username}` : '', a.telegramUserId ?? 'در انتظار اولین پیام']
        .filter(Boolean)
        .join(' | ');
      lines.push(`• <code>${escapeHtml(label)}</code> (${a.role === 'super_admin' ? 'سوپرادمین' : 'ادمین'})`);
      if (a.telegramUserId !== admin.telegramUserId) {
        addStyledInlineButton(
          kb,
          `🗑 حذف ${a.username ? `@${a.username}` : a.telegramUserId}`,
          `tgadm:rm_admin:${a.id}`,
          'danger',
        );
        kb.row();
      }
    }
    addStyledInlineButton(kb, '⬅️ بازگشت', 'tgadm:home');
    await safeEditMessageText(ctx, lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery('tgadm:add_admin', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || admin.role !== 'super_admin') {
      await ctx.answerCallbackQuery({ text: 'فقط سوپرادمین مجاز است.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, { flow: 'admin_prompt', action: 'add_tg_admin' });
    await ctx.reply(
      '🛡 لطفاً <code>@username</code> یا شناسه عددی تلگرام ادمین جدید را بنویسید (یا پیامی از او را اینجا فوروارد کنید).\nبرای لغو /cancel بزنید.',
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:rm_admin:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin || admin.role !== 'super_admin' || !deps.telegramAdminService) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    try {
      deps.telegramAdminService.removeAdmin(Number(ctx.match[1]), { actorAdminUserId: admin.adminUserId });
      await ctx.answerCallbackQuery('ادمین حذف شد.');
    } catch (e) {
      await ctx.answerCallbackQuery({ text: e instanceof Error ? e.message : 'خطا', show_alert: true });
      return;
    }
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت به مدیریت ادمین‌ها', 'tgadm:admins');
    await safeEditMessageText(ctx, '✅ ادمین با موفقیت حذف شد.', { reply_markup: kb });
  });

  bot.callbackQuery('tgadm:faq', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderFaqAdminScreen(ctx, deps, 0);
  });

  bot.callbackQuery(/^tgadm:faq_page:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderFaqAdminScreen(ctx, deps, Number(ctx.match[1]) || 0);
  });

  bot.callbackQuery('tgadm:faq_add', async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const items = deps.settingsService.getAll().faq_items ?? [];
    if (items.length >= MAX_FAQ_ITEMS) {
      await ctx.answerCallbackQuery({
        text: `حداکثر ${MAX_FAQ_ITEMS} سوال متداول مجاز است.`,
        show_alert: true,
      });
      return;
    }
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'faq_add_question',
    });
    await ctx.reply(
      `❓ لطفاً <b>متن سوال</b> جدید را ارسال کنید (مورد ${items.length + 1} از ${MAX_FAQ_ITEMS}، حداکثر ۲۰۰ کاراکتر).\nبرای لغو /cancel بزنید.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.callbackQuery(/^tgadm:faq_item:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await renderFaqItemAdminScreen(ctx, deps, Number(ctx.match[1]));
  });

  bot.callbackQuery(/^tgadm:faq_edit_q:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const idx = Number(ctx.match[1]);
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'faq_edit_question',
      targetId: idx,
    });
    await ctx.reply('✏️ متن جدید <b>سوال</b> را ارسال کنید (لغو: /cancel):', { parse_mode: 'HTML' });
  });

  bot.callbackQuery(/^tgadm:faq_edit_a:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const idx = Number(ctx.match[1]);
    await ctx.answerCallbackQuery();
    deps.userService.setBotState(ctx.from.id, {
      flow: 'admin_prompt',
      action: 'faq_edit_answer',
      targetId: idx,
    });
    await ctx.reply('📝 متن جدید <b>پاسخ</b> را ارسال کنید (لغو: /cancel):', { parse_mode: 'HTML' });
  });

  bot.callbackQuery(/^tgadm:faq_move:(\d+):(up|down)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const idx = Number(ctx.match[1]);
    const dir = ctx.match[2];
    const items = [...(deps.settingsService.getAll().faq_items ?? [])];
    const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (idx >= 0 && targetIdx >= 0 && idx < items.length && targetIdx < items.length) {
      const tmp = items[idx]!;
      items[idx] = items[targetIdx]!;
      items[targetIdx] = tmp;
      deps.settingsService.updateMany({ faq_items: items }, admin.adminUserId, { userAgent: 'telegram' });
      await ctx.answerCallbackQuery('ترتیب ذخیره شد.');
      await renderFaqItemAdminScreen(ctx, deps, targetIdx);
    } else {
      await ctx.answerCallbackQuery();
    }
  });

  bot.callbackQuery(/^tgadm:faq_del:(\d+)$/, async (ctx) => {
    const admin = resolveTelegramAdminActor(ctx.from, deps);
    if (!admin) {
      await ctx.answerCallbackQuery({ text: 'دسترسی غیرمجاز', show_alert: true });
      return;
    }
    const idx = Number(ctx.match[1]);
    const items = [...(deps.settingsService.getAll().faq_items ?? [])];
    if (idx < 0 || idx >= items.length) {
      await ctx.answerCallbackQuery({ text: 'سوال یافت نشد.', show_alert: true });
      return;
    }
    items.splice(idx, 1);
    deps.settingsService.updateMany({ faq_items: items }, admin.adminUserId, { userAgent: 'telegram' });
    await ctx.answerCallbackQuery('سوال حذف شد.');
    await renderFaqAdminScreen(ctx, deps, Math.floor(Math.max(0, idx - 1) / 10));
  });
}
