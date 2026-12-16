import type { Bot } from 'grammy';
import { logger, scrubSecretString } from '../core/logging/logger.js';
import type {
  ChannelConfig,
  ChannelKind,
  SettingsService,
} from './settings.service.js';

export interface ForcedJoinStatus {
  required: boolean;
  isMember: boolean;
  inviteUrl: string | null;
  chatTitle: string | null;
}

export interface ChannelVerificationResult {
  ok: boolean;
  channel: ChannelConfig;
  message: string;
}

const CHAT_ID_RE = /^-?\d{4,20}$/;

function formatJalaliNow(): string {
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date());
}

export class ChannelService {
  private readonly forcedMemberCache = new Map<string, { isMember: boolean; checkedAt: number }>();
  private readonly channelInviteCache = new Map<
    string,
    { inviteUrl: string | null; chatTitle: string | null; fetchedAt: number }
  >();

  constructor(
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
  ) {}

  invalidateForcedJoinCache(userId?: number): void {
    if (userId === undefined) {
      this.forcedMemberCache.clear();
      return;
    }
    const suffix = `:${userId}`;
    for (const k of this.forcedMemberCache.keys()) {
      if (k.endsWith(suffix)) {
        this.forcedMemberCache.delete(k);
      }
    }
  }

  private async resolveInviteMeta(
    chatId: string,
    fallbackTitle: string | null,
  ): Promise<{ inviteUrl: string | null; chatTitle: string | null }> {
    const trimmed = chatId.trim();
    if (trimmed.startsWith('@')) {
      const handle = trimmed.replace(/^@+/, '');
      return { inviteUrl: `https://t.me/${handle}`, chatTitle: fallbackTitle ?? trimmed };
    }
    const now = Date.now();
    const cached = this.channelInviteCache.get(trimmed);
    if (cached && now - cached.fetchedAt < 300_000) {
      return { inviteUrl: cached.inviteUrl, chatTitle: cached.chatTitle ?? fallbackTitle };
    }
    try {
      const chat = await this.bot.api.getChat(trimmed);
      const title =
        'title' in chat && typeof chat.title === 'string'
          ? chat.title
          : 'username' in chat && typeof chat.username === 'string'
            ? `@${chat.username}`
            : fallbackTitle;
      const inviteUrl =
        'username' in chat && typeof chat.username === 'string' && chat.username
          ? `https://t.me/${chat.username}`
          : 'invite_link' in chat && typeof chat.invite_link === 'string' && chat.invite_link
            ? chat.invite_link
            : null;
      this.channelInviteCache.set(trimmed, { inviteUrl, chatTitle: title, fetchedAt: now });
      return { inviteUrl, chatTitle: title };
    } catch {
      return { inviteUrl: null, chatTitle: fallbackTitle };
    }
  }

  async checkForcedJoinMembership(
    userId: number,
    opts: { forceRefresh?: boolean } = {},
  ): Promise<ForcedJoinStatus> {
    const all = this.settingsService.getAll();
    const ch = all.forced_join_channel;
    const chatId = ch.chatId.trim();
    if (!all.forced_join_enabled || !ch.enabled || !chatId) {
      return { required: false, isMember: true, inviteUrl: null, chatTitle: null };
    }

    const cacheKey = `${chatId}:${userId}`;
    const now = Date.now();
    if (!opts.forceRefresh) {
      const cached = this.forcedMemberCache.get(cacheKey);
      if (cached && cached.isMember && now - cached.checkedAt < 15_000) {
        const meta = await this.resolveInviteMeta(chatId, ch.chatTitle);
        return { required: true, isMember: true, ...meta };
      }
    }

    try {
      const member = await this.bot.api.getChatMember(chatId, userId);
      const isMember =
        member.status === 'creator' ||
        member.status === 'administrator' ||
        member.status === 'member' ||
        (member.status === 'restricted' && member.is_member !== false);
      if (isMember) {
        this.forcedMemberCache.set(cacheKey, { isMember: true, checkedAt: now });
      } else {
        this.forcedMemberCache.delete(cacheKey);
      }
      const meta = await this.resolveInviteMeta(chatId, ch.chatTitle);
      return { required: true, isMember, ...meta };
    } catch (err) {
      logger.warn('channel.forced_join', 'Forced join check failed; failing open to protect UX', {
        chatId,
        userId,
        error: scrubSecretString(err instanceof Error ? err.message : String(err)),
      });
      const meta = await this.resolveInviteMeta(chatId, ch.chatTitle);
      return { required: true, isMember: true, ...meta };
    }
  }

  getAlertTargets(): { primaryChatId: string | null; allChatIds: Array<string | number> } {
    const all = this.settingsService.getAll();
    const channel = all.admin_alerts_channel;
    const out: Array<string | number> = [];
    const seen = new Set<string>();

    let primary: string | null = null;
    if (channel.enabled && channel.chatId.trim()) {
      primary = channel.chatId.trim();
      seen.add(primary);
      out.push(primary);
    }

    for (const id of all.admin_notify_chat_ids) {
      const key = String(id);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(id);
      }
    }

    return { primaryChatId: primary, allChatIds: out };
  }

  /**
   * Returns only configured Telegram channel IDs for receipt verification routing.
   * Never returns personal admin PM chat IDs so pending receipts stay inside management channels.
   */
  getReceiptChannelTargets(): { primaryChannelId: string | null; channelIds: string[] } {
    const all = this.settingsService.getAll();
    const alerts = all.admin_alerts_channel;
    if (alerts.enabled && alerts.chatId.trim()) {
      const id = alerts.chatId.trim();
      return { primaryChannelId: id, channelIds: [id] };
    }
    const archive = all.receipt_archive_channel;
    if (archive.enabled && archive.chatId.trim()) {
      const id = archive.chatId.trim();
      return { primaryChannelId: id, channelIds: [id] };
    }
    return { primaryChannelId: null, channelIds: [] };
  }

  async verifyAndPersistChannel(opts: {
    kind: ChannelKind;
    chatId: string;
    adminUserId: number;
    meta?: { ipAddress?: string; userAgent?: string };
  }): Promise<ChannelVerificationResult> {
    const cleanId = opts.chatId.trim();
    const current = this.settingsService.getChannelConfig(opts.kind);

    if (!CHAT_ID_RE.test(cleanId)) {
      const msg =
        'شناسه عددی کانال معتبر نیست. شناسه کانال خصوصی معمولاً با -100 شروع می‌شود (مثال: -1001234567890).';
      const saved = this.settingsService.saveChannelConfig(
        opts.kind,
        {
          enabled: current.enabled,
          chatId: cleanId,
          verified: false,
          verifiedAt: null,
          chatTitle: null,
          lastError: msg,
        },
        opts.adminUserId,
        'channel.verify_failed',
        opts.meta,
      );
      return { ok: false, channel: saved, message: msg };
    }

    let chatTitle: string | null = null;
    try {
      const chat = await this.bot.api.getChat(cleanId);
      chatTitle =
        'title' in chat && typeof chat.title === 'string'
          ? chat.title
          : 'username' in chat && typeof chat.username === 'string'
            ? `@${chat.username}`
            : cleanId;

      if (opts.kind === 'archive' && chat.type === 'private') {
        const msg =
          'برای کانال بایگانی رسیدها باید از کانال خصوصی یا سوپرگروه استفاده کنید؛ چت شخصی مجاز نیست.';
        const saved = this.settingsService.saveChannelConfig(
          opts.kind,
          {
            enabled: current.enabled,
            chatId: cleanId,
            verified: false,
            verifiedAt: null,
            chatTitle,
            lastError: msg,
          },
          opts.adminUserId,
          'channel.verify_failed',
          opts.meta,
        );
        return { ok: false, channel: saved, message: msg };
      }

      if (chat.type === 'channel' || chat.type === 'supergroup' || chat.type === 'group') {
        const botId = this.bot.isInited()
          ? this.bot.botInfo.id
          : (await this.bot.api.getMe()).id;
        const member = await this.bot.api.getChatMember(cleanId, botId);

        if (chat.type === 'channel') {
          const isAdmin = member.status === 'administrator' || member.status === 'creator';
          const canPost =
            member.status === 'creator' ||
            (member.status === 'administrator' && member.can_post_messages === true);
          if (!isAdmin || !canPost) {
            const msg =
              'ربات در این کانال ادمین نیست یا دسترسی ارسال پیام (Post Messages) ندارد. لطفاً دسترسی ادمین را در تلگرام فعال کنید.';
            const saved = this.settingsService.saveChannelConfig(
              opts.kind,
              {
                enabled: current.enabled,
                chatId: cleanId,
                verified: false,
                verifiedAt: null,
                chatTitle,
                lastError: msg,
              },
              opts.adminUserId,
              'channel.verify_failed',
              opts.meta,
            );
            return { ok: false, channel: saved, message: msg };
          }
        } else {
          const blocked =
            member.status === 'left' ||
            member.status === 'kicked' ||
            (member.status === 'restricted' && member.can_send_messages === false);
          if (blocked) {
            const msg =
              'ربات عضو این گروه نیست یا امکان ارسال پیام در گروه را ندارد.';
            const saved = this.settingsService.saveChannelConfig(
              opts.kind,
              {
                enabled: current.enabled,
                chatId: cleanId,
                verified: false,
                verifiedAt: null,
                chatTitle,
                lastError: msg,
              },
              opts.adminUserId,
              'channel.verify_failed',
              opts.meta,
            );
            return { ok: false, channel: saved, message: msg };
          }
        }
      }

      const roleTitle =
        opts.kind === 'archive'
          ? 'کانال بایگانی رسیدها'
          : opts.kind === 'forced_join'
            ? 'کانال عضویت اجباری'
            : 'کانال هشدارها و گزارش‌های مدیریت';
      await this.bot.api.sendMessage(
        cleanId,
        [
          `✅ <b>اتصال تایید شد</b>`,
          `<b>نقش:</b> ${roleTitle}`,
          `<b>مقصد:</b> ${chatTitle ?? cleanId}`,
          `<b>زمان:</b> ${formatJalaliNow()}`,
        ].join('\n'),
        { parse_mode: 'HTML' },
      );

      const verifiedCfg = this.settingsService.saveChannelConfig(
        opts.kind,
        {
          enabled: true,
          chatId: cleanId,
          verified: true,
          verifiedAt: Date.now(),
          chatTitle,
          lastError: null,
        },
        opts.adminUserId,
        'channel.verify',
        opts.meta,
      );

      return {
        ok: true,
        channel: verifiedCfg,
        message: `اتصال به «${chatTitle ?? cleanId}» تایید و ذخیره شد.`,
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Telegram check failed';
      const safeRaw = scrubSecretString(raw);
      const diagnostic = safeRaw.toLowerCase().includes('chat not found')
        ? 'کانال یافت نشد؛ مطمئن شوید شناسه عددی (-100...) صحیح است و ربات در کانال عضو شده است.'
        : safeRaw.toLowerCase().includes('not enough rights') ||
            safeRaw.toLowerCase().includes('need administrator')
          ? 'ربات دسترسی کافی برای ارسال پیام در این کانال ندارد.'
          : `بررسی اتصال ناموفق بود: ${safeRaw.slice(0, 180)}`;

      const saved = this.settingsService.saveChannelConfig(
        opts.kind,
        {
          enabled: current.enabled,
          chatId: cleanId,
          verified: false,
          verifiedAt: null,
          chatTitle,
          lastError: diagnostic,
        },
        opts.adminUserId,
        'channel.verify_failed',
        opts.meta,
      );

      return { ok: false, channel: saved, message: diagnostic };
    }
  }
}
