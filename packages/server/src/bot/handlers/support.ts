import { InlineKeyboard } from 'grammy';
import { formatToman } from '../../services/notifier.service.js';
import { getCurrencyLabel, renderReferralInviteMessage } from '../../services/settings.service.js';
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
  _kind: 'support' = 'support',
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const url = buildTelegramContactUrl(cfg.support_telegram);
  const kb = new InlineKeyboard();
  if (url) {
    kb.url('💬 ارتباط با پشتیبانی', url).row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  await replyFn(cfg.bot_texts.support_message, kb);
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
    `💰 <b>مجموع پاداش دریافتی:</b> ${formatToman(stats.totalCommissionToman)} ${getCurrencyLabel(cfg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}`,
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
