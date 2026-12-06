import { InlineKeyboard } from 'grammy';
import { formatToman } from '../../services/notifier.service.js';
import { renderReferralInviteMessage } from '../../services/settings.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import type { AppServices } from '../types.js';

export function buildTelegramContactUrl(handleOrId: string): string | null {
  const clean = handleOrId.trim().replace(/^@/, '');
  if (!clean) return null;
  if (/^\d+$/.test(clean)) {
    return `tg://user?id=${clean}`;
  }
  return `https://t.me/${clean}`;
}

export async function showSupportView(
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  kind: 'support' | 'cooperation',
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const target = kind === 'support' ? cfg.support_telegram : cfg.cooperation_telegram;
  const msg =
    kind === 'support' ? cfg.bot_texts.support_message : cfg.bot_texts.cooperation_message;
  const btnLabel = kind === 'support' ? '💬 ارتباط با پشتیبانی' : '🤝 ارتباط برای همکاری';

  const url = buildTelegramContactUrl(target);
  const kb = new InlineKeyboard();
  if (url) {
    kb.url(btnLabel, url).row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  await replyFn(msg, kb);
}

export async function showReferralView(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  botUsername?: string,
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  if (!cfg.referral_enabled) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('در حال حاضر بخش دعوت دوستان غیرفعال است.', kb);
    return;
  }

  const stats = deps.userService.getReferralStats(userId);
  const resolvedUsername = botUsername?.trim() || deps.bot.botInfo?.username?.trim();
  const link = resolvedUsername
    ? `https://t.me/${resolvedUsername}?start=ref_${stats.referralCode}`
    : `ref_${stats.referralCode}`;
  const effectivePercent =
    stats.customCommissionPercent !== null && stats.customCommissionPercent !== undefined
      ? stats.customCommissionPercent
      : cfg.referral_commission_percent;

  const inviteMessage = renderReferralInviteMessage(cfg.bot_texts.referral_message, effectivePercent);
  const lines = [
    `🎁 <b>دعوت دوستان و کسب درآمد</b>`,
    '',
    inviteMessage,
    '',
    `📊 <b>پورسانت فعلی:</b> ${effectivePercent}٪ از هر پرداخت دوست شما`,
    `👥 <b>تعداد دعوت‌های موفق:</b> ${stats.invitedCount} نفر`,
    `💰 <b>مجموع پاداش دریافتی:</b> ${formatToman(stats.totalCommissionToman)} تومان`,
    '',
    `🔗 <b>لینک اختصاصی دعوت شما:</b>`,
    `\u2066<code>${link}</code>\u2069`,
  ];

  const kb = new InlineKeyboard();
  if (resolvedUsername) {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(inviteMessage)}`;
    kb.url('📤 اشتراک‌گذاری لینک دعوت', shareUrl).row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  await replyFn(lines.join('\n'), kb);
}
