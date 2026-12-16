import type { Bot } from 'grammy';
import { scrubSecretString } from '../core/logging/logger.js';
import type {
  ChannelConfig,
  ChannelKind,
  SettingsService,
} from './settings.service.js';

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
  constructor(
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
  ) {}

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
