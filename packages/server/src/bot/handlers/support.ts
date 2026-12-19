import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InlineKeyboard, InputFile } from 'grammy';
import { formatToman } from '../../services/notifier.service.js';
import {
  getCurrencyLabel,
  renderCheckoutTemplate,
  renderReferralInviteMessage,
} from '../../services/settings.service.js';
import { addStyledInlineButton } from '../keyboards/styled.js';
import type { AppServices } from '../types.js';

const DEFAULT_SHORT_SHARE_TEXT = 'فروش VPN پرسرعت و بدون قطعی — از طریق لینک زیر وارد ربات شوید:';
const TELEGRAM_CAPTION_LIMIT = 1024;

let cachedBannerFileId: { key: string; fileId: string } | null = null;

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatLinkHtml(link: string): string {
  return `\u2066<code>${escapeHtml(link)}</code>\u2069`;
}

export function resolvePromoBannerPath(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../assets/banners/neon.jpg'),
    path.resolve(here, '../../../../assets/banners/neon.jpg'),
    path.resolve(process.cwd(), 'packages/server/assets/banners/neon.jpg'),
    path.resolve(here, '../../../assets/promo-banner.jpg'),
    path.resolve(here, '../../../../assets/promo-banner.jpg'),
    path.resolve(process.cwd(), 'packages/server/assets/promo-banner.jpg'),
    path.resolve(process.cwd(), 'assets/promo-banner.jpg'),
  ];
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function getCachedPromoBannerSource(): { source: string | InputFile; cacheKey: string } | null {
  const bannerPath = resolvePromoBannerPath();
  if (!bannerPath) return null;
  try {
    const stat = fs.statSync(bannerPath);
    const cacheKey = `${bannerPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    if (cachedBannerFileId && cachedBannerFileId.key === cacheKey) {
      return { source: cachedBannerFileId.fileId, cacheKey };
    }
    return { source: new InputFile(bannerPath), cacheKey };
  } catch {
    return null;
  }
}

export function rememberPromoBannerFileId(cacheKey: string, fileId?: string | null): void {
  if (fileId && fileId.trim()) {
    cachedBannerFileId = { key: cacheKey, fileId: fileId.trim() };
  }
}

export function buildTelegramContactUrl(handleOrId: string): string | null {
  const clean = handleOrId.trim().replace(/^@/, '');
  if (!clean) return null;
  if (/^\d+$/.test(clean)) return `tg://user?id=${clean}`;
  if (/^[A-Za-z0-9_]{3,64}$/.test(clean)) return `https://t.me/${clean}`;
  return null;
}

export async function showSupportView(
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  _kind: 'support' = 'support',
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  const kb = new InlineKeyboard();
  const url = buildTelegramContactUrl(cfg.support_telegram);
  if (url) {
    kb.url('💬 ارتباط با پشتیبانی', url).row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  await replyFn(cfg.bot_texts.support_message, kb);
}

export interface ReferralPhotoReplyFn {
  (
    photo: string | InputFile,
    caption: string,
    kb: InlineKeyboard,
  ): Promise<{ photo?: Array<{ file_id?: string }> } | unknown>;
}

function renderTemplateWithLink(
  template: string,
  vars: Record<string, string | number>,
  link: string,
): string {
  const hasLinkToken = /\{link\}/i.test(template);
  const rendered = renderCheckoutTemplate(template, {
    ...vars,
    link: formatLinkHtml(link),
  });
  return hasLinkToken ? rendered : `${rendered}\n\n${formatLinkHtml(link)}`;
}

async function sendReferralBannerPhoto(
  deps: AppServices,
  bannerId: string,
  caption: string,
  kb: InlineKeyboard,
  replyPhotoFn: ReferralPhotoReplyFn,
): Promise<boolean> {
  if (caption.length > TELEGRAM_CAPTION_LIMIT) return false;

  if (deps.promoBannerService) {
    const resolved = deps.promoBannerService.getTelegramPhotoSource(bannerId);
    if (resolved) {
      try {
        const sent = (await replyPhotoFn(resolved.source, caption, kb)) as
          | { photo?: Array<{ file_id?: string }> }
          | undefined;
        const largest = sent?.photo && sent.photo.length > 0 ? sent.photo[sent.photo.length - 1] : undefined;
        if (largest?.file_id) {
          deps.promoBannerService.rememberFileId(resolved.asset.cacheKey, largest.file_id);
        }
        return true;
      } catch {
        deps.promoBannerService.clearCachedFileId(resolved.asset.cacheKey);
        if (typeof resolved.source === 'string') {
          try {
            const retrySent = (await replyPhotoFn(
              new InputFile(resolved.asset.filePath),
              caption,
              kb,
            )) as { photo?: Array<{ file_id?: string }> } | undefined;
            const largest =
              retrySent?.photo && retrySent.photo.length > 0
                ? retrySent.photo[retrySent.photo.length - 1]
                : undefined;
            if (largest?.file_id) {
              deps.promoBannerService.rememberFileId(resolved.asset.cacheKey, largest.file_id);
            }
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }
    }
  }

  const fallback = getCachedPromoBannerSource();
  if (!fallback) return false;
  try {
    const sent = (await replyPhotoFn(fallback.source, caption, kb)) as
      | { photo?: Array<{ file_id?: string }> }
      | undefined;
    const largest = sent?.photo && sent.photo.length > 0 ? sent.photo[sent.photo.length - 1] : undefined;
    if (largest?.file_id) {
      rememberPromoBannerFileId(fallback.cacheKey, largest.file_id);
    }
    return true;
  } catch {
    cachedBannerFileId = null;
    return false;
  }
}

export async function showReferralView(
  userId: number,
  replyFn: (text: string, kb?: InlineKeyboard) => Promise<unknown>,
  deps: AppServices,
  botUsername?: string,
  replyPhotoFn?: ReferralPhotoReplyFn,
): Promise<void> {
  const cfg = deps.settingsService.getAll();
  if (!cfg.referral_enabled) {
    const kb = new InlineKeyboard();
    addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
    await replyFn('برنامه دعوت دوستان در حال حاضر غیرفعال است.', kb);
    return;
  }

  const resolvedUsername = botUsername || deps.bot.botInfo?.username || '';
  const link = resolvedUsername
    ? `https://t.me/${resolvedUsername}?start=ref_${userId}`
    : `ref_${userId}`;
  const stats = deps.userService.getReferralStats(userId);
  const userRow = deps.userService.getById(userId);
  const effectivePercent =
    typeof userRow?.customCommissionPercent === 'number' &&
    userRow.customCommissionPercent >= 0 &&
    userRow.customCommissionPercent <= 100
      ? userRow.customCommissionPercent
      : cfg.referral_commission_percent;

  const currency = escapeHtml(getCurrencyLabel(cfg));
  const totalCommissionFormatted = formatToman(stats.totalCommissionToman);
  const bannerCfg = cfg.promo_banners_config;
  const targetBannerId =
    bannerCfg.referralBannerId === 'same' ? bannerCfg.activeBannerId : bannerCfg.referralBannerId;

  const templateVars = {
    percent: effectivePercent,
    invitedCount: stats.invitedCount,
    totalCommission: totalCommissionFormatted,
    currency,
  };

  const isShareableLink = /^https?:\/\//i.test(link);

  // Two-message forwardable mode:
  //   Message 1 (Top): user stats, reward %, instructions + Back / Share button
  //   Message 2 (Bottom): standalone forwardable VPN banner photo + short copy + URL button ONLY
  if (bannerCfg.referralTwoMessageMode && replyPhotoFn) {
    const statsText = renderTemplateWithLink(bannerCfg.referralStatsTemplate, templateVars, link);
    const statsKb = new InlineKeyboard();
    if (isShareableLink) {
      const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(DEFAULT_SHORT_SHARE_TEXT)}`;
      statsKb.url('اشتراک‌گذاری سریع لینک', shareUrl).row();
    }
    addStyledInlineButton(statsKb, '⬅️ بازگشت', 'nav:home');
    await replyFn(statsText, statsKb);

    const forwardCaption = renderTemplateWithLink(bannerCfg.referralForwardCaption, templateVars, link);
    const forwardBtnLabel = bannerCfg.referralForwardButtonLabel.trim() || 'ورود به ربات فروش VPN';
    const forwardKb = new InlineKeyboard();
    if (isShareableLink) {
      // Only URL button — Telegram preserves URL buttons when forwarded to friends/groups
      forwardKb.url(forwardBtnLabel, link);
    }

    const sentPhoto = await sendReferralBannerPhoto(
      deps,
      targetBannerId,
      forwardCaption,
      forwardKb,
      replyPhotoFn,
    );
    if (!sentPhoto) {
      await replyFn(forwardCaption, isShareableLink ? forwardKb : undefined);
    }
    return;
  }

  // Single-message fallback mode
  const inviteMessage = renderReferralInviteMessage(cfg.bot_texts.referral_message, effectivePercent);
  const lines = [
    `🎁 <b>دعوت دوستان • ${effectivePercent}٪ پاداش</b>`,
    '',
    escapeHtml(inviteMessage),
    '',
    `دعوت موفق: <b>${stats.invitedCount} نفر</b>  |  پاداش: <b>${totalCommissionFormatted} ${currency}</b>`,
    '',
    formatLinkHtml(link),
  ];
  const caption = lines.join('\n');

  const kb = new InlineKeyboard();
  if (isShareableLink) {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(DEFAULT_SHORT_SHARE_TEXT)}`;
    kb.url('ارسال بنر دعوت به دوستان', shareUrl).row();
  }
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');

  if (replyPhotoFn) {
    const sent = await sendReferralBannerPhoto(deps, targetBannerId, caption, kb, replyPhotoFn);
    if (sent) return;
  }

  await replyFn(caption, kb);
}
