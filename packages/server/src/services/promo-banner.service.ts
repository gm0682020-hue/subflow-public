import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InlineKeyboard, InputFile, type Bot } from 'grammy';
import { detectImageExtension, MAX_RECEIPT_BYTES } from '../core/security/upload.js';
import type { SettingsService, PromoBannersConfig } from './settings.service.js';
import type { TelegramAdminService } from './telegram-admin.service.js';

export type BuiltInBannerId = 'neon' | 'luxury' | 'light' | 'minimal' | 'promo' | 'clean';
export type BannerId = BuiltInBannerId | 'custom';

export interface BuiltInBannerDefinition {
  id: BuiltInBannerId;
  fileName: string;
  label: string;
  description: string;
  defaultCaption: string;
  defaultButtonLabel: string;
}

export const BUILT_IN_PROMO_BANNERS: readonly BuiltInBannerDefinition[] = [
  {
    id: 'neon',
    fileName: 'neon.jpg',
    label: 'ذغالی مینیمال (تیره)',
    description: 'قالب ۴:۳ تیره مات با تایپوگرافی درشت — مناسب فوروارد مستقیم در گروه‌ها',
    defaultCaption: [
      '<b>فروش VPN پرسرعت و بدون قطعی</b>',
      'تحویل آنی • اندروید، آیفون، ویندوز و مک',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
  {
    id: 'light',
    fileName: 'light.jpg',
    label: 'کرم روشن (مینیمال)',
    description: 'قالب ۴:۳ روشن و خوانا در همه تم‌های تلگرام',
    defaultCaption: [
      '<b>فروش VPN — ساده و بدون قطعی</b>',
      'تحویل فوری • تمدید آسان • همه دستگاه‌ها',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
  {
    id: 'luxury',
    fileName: 'luxury.jpg',
    label: 'سبز تیره و لیمویی',
    description: 'قالب ۴:۳ سبز جنگلی با تاکید روی امنیت و قیمت منصفانه',
    defaultCaption: [
      '<b>فروش VPN امن و پایدار</b>',
      'موبایل و کامپیوتر • پشتیبانی مستقیم',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
  {
    id: 'minimal',
    fileName: 'minimal.jpg',
    label: 'آبی ساده (پوستری)',
    description: 'قالب ۴:۳ آبی تخت با بیشترین وضوح در چت‌ها و گروه‌ها',
    defaultCaption: [
      '<b>فروش VPN پرسرعت و ارزان</b>',
      'تحویل خودکار • همراه با آموزش اتصال',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
  {
    id: 'promo',
    fileName: 'promo.jpg',
    label: 'تیره و نارنجی (تست رایگان)',
    description: 'قالب ۴:۳ با تاکید روی تست رایگان قبل از خرید',
    defaultCaption: [
      '<b>فروش VPN با امکان تست رایگان</b>',
      'اول کیفیت را امتحان کن، بعد خرید کن.',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
  {
    id: 'clean',
    fileName: 'clean.jpg',
    label: 'ساده بدون متن روی تصویر',
    description: 'قالب ۴:۳ مینیمال بدون نوشته روی عکس برای کپشن دلخواه',
    defaultCaption: [
      '<b>فروش VPN پرسرعت و مطمئن</b>',
      'تحویل فوری در تلگرام',
      '',
      '{link}',
    ].join('\n'),
    defaultButtonLabel: '',
  },
];

const BUILT_IN_ID_SET = new Set<string>(BUILT_IN_PROMO_BANNERS.map((b) => b.id));
const CUSTOM_BASENAME = 'custom-banner';
const CUSTOM_EXTS = ['.jpg', '.png', '.webp'] as const;
const TELEGRAM_CAPTION_LIMIT = 1024;

export function isBuiltInBannerId(id: string): id is BuiltInBannerId {
  return BUILT_IN_ID_SET.has(id);
}

export function isValidBannerId(id: string): id is BannerId {
  return id === 'custom' || isBuiltInBannerId(id);
}

export function escapeBannerHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function contentTypeFromExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    default:
      return 'image/jpeg';
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ResolvedBannerAsset {
  id: BannerId;
  filePath: string;
  contentType: string;
  sizeBytes: number;
  mtimeMs: number;
  cacheKey: string;
}

export interface BannerSendResult {
  bannerId: BannerId;
  chatId: number;
  ok: boolean;
  messageId?: number;
  error?: string;
}

export class PromoBannerService {
  private readonly fileIdCache = new Map<string, string>();
  private readonly bannersDir: string;

  constructor(
    private readonly dataDir: string,
    private readonly settingsService: SettingsService,
    private readonly bot?: Bot,
    private readonly telegramAdminService?: TelegramAdminService,
  ) {
    this.bannersDir = path.resolve(this.dataDir, 'banners');
  }

  private resolveBuiltInPath(fileName: string): string | null {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, '../../../assets/banners', fileName),
      path.resolve(here, '../../../../assets/banners', fileName),
      path.resolve(process.cwd(), 'packages/server/assets/banners', fileName),
      path.resolve(process.cwd(), 'assets/banners', fileName),
      // Legacy fallback for default single image
      path.resolve(here, '../../../assets/promo-banner.jpg'),
      path.resolve(process.cwd(), 'packages/server/assets/promo-banner.jpg'),
    ];
    for (const cand of candidates) {
      try {
        if (fs.existsSync(cand)) return cand;
      } catch {
        // continue
      }
    }
    return null;
  }

  findCustomBannerPath(): string | null {
    for (const ext of CUSTOM_EXTS) {
      const cand = path.resolve(this.bannersDir, `${CUSTOM_BASENAME}${ext}`);
      try {
        if (fs.existsSync(cand)) return cand;
      } catch {
        // continue
      }
    }
    return null;
  }

  saveCustomBannerBuffer(buf: Buffer): { path: string; sizeBytes: number; contentType: string } {
    if (buf.length === 0 || buf.length > MAX_RECEIPT_BYTES) {
      throw new Error('حجم تصویر بنر باید بین ۱ بایت تا ۵ مگابایت باشد.');
    }
    const ext = detectImageExtension(buf);
    if (!ext) {
      throw new Error('فرمت تصویر پشتیبانی نمی‌شود (فقط JPEG، PNG یا WebP مجاز است).');
    }
    fs.mkdirSync(this.bannersDir, { recursive: true });
    this.deleteCustomBanner();
    const outPath = path.resolve(this.bannersDir, `${CUSTOM_BASENAME}${ext}`);
    fs.writeFileSync(outPath, buf, { mode: 0o600 });
    return {
      path: outPath,
      sizeBytes: buf.length,
      contentType: contentTypeFromExt(ext),
    };
  }

  deleteCustomBanner(): boolean {
    let removed = false;
    for (const ext of CUSTOM_EXTS) {
      const cand = path.resolve(this.bannersDir, `${CUSTOM_BASENAME}${ext}`);
      try {
        if (fs.existsSync(cand)) {
          fs.unlinkSync(cand);
          removed = true;
        }
      } catch {
        // ignore cleanup errors
      }
    }
    for (const key of Array.from(this.fileIdCache.keys())) {
      if (key.includes(CUSTOM_BASENAME)) {
        this.fileIdCache.delete(key);
      }
    }
    return removed;
  }

  resolveAsset(bannerId: string): ResolvedBannerAsset | null {
    if (bannerId === 'custom') {
      const customPath = this.findCustomBannerPath();
      if (customPath) {
        try {
          const stat = fs.statSync(customPath);
          const ext = path.extname(customPath);
          return {
            id: 'custom',
            filePath: customPath,
            contentType: contentTypeFromExt(ext),
            sizeBytes: stat.size,
            mtimeMs: Math.trunc(stat.mtimeMs),
            cacheKey: `${customPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`,
          };
        } catch {
          // fall through to neon
        }
      }
    }

    const builtInId: BuiltInBannerId = isBuiltInBannerId(bannerId) ? bannerId : 'neon';
    const def = BUILT_IN_PROMO_BANNERS.find((b) => b.id === builtInId) ?? BUILT_IN_PROMO_BANNERS[0]!;
    const filePath = this.resolveBuiltInPath(def.fileName);
    if (!filePath) return null;
    try {
      const stat = fs.statSync(filePath);
      const ext = path.extname(filePath);
      return {
        id: def.id,
        filePath,
        contentType: contentTypeFromExt(ext),
        sizeBytes: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs),
        cacheKey: `${filePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`,
      };
    } catch {
      return null;
    }
  }

  getTelegramPhotoSource(bannerId: string): { asset: ResolvedBannerAsset; source: string | InputFile } | null {
    const asset = this.resolveAsset(bannerId);
    if (!asset) return null;
    const cached = this.fileIdCache.get(asset.cacheKey);
    if (cached) {
      return { asset, source: cached };
    }
    return { asset, source: new InputFile(asset.filePath) };
  }

  rememberFileId(cacheKey: string, fileId?: string | null): void {
    if (fileId && fileId.trim()) {
      this.fileIdCache.set(cacheKey, fileId.trim());
    }
  }

  clearCachedFileId(cacheKey: string): void {
    this.fileIdCache.delete(cacheKey);
  }

  resolveEffectiveCopy(bannerId: BannerId, cfg: PromoBannersConfig): {
    label: string;
    caption: string;
    buttonLabel: string;
  } {
    const override = cfg.bannerOverrides?.[bannerId];
    if (bannerId === 'custom') {
      return {
        label: 'بنر اختصاصی آپلودشده',
        caption: (override?.caption?.trim() || cfg.adminPromoCaption?.trim() || BUILT_IN_PROMO_BANNERS[0]!.defaultCaption),
        buttonLabel: (override?.buttonLabel?.trim() || cfg.adminPromoButtonLabel?.trim() || BUILT_IN_PROMO_BANNERS[0]!.defaultButtonLabel),
      };
    }
    const def = BUILT_IN_PROMO_BANNERS.find((b) => b.id === bannerId) ?? BUILT_IN_PROMO_BANNERS[0]!;
    const isActive = cfg.activeBannerId === bannerId;
    const caption =
      override?.caption !== undefined && override.caption.trim() !== ''
        ? override.caption.trim()
        : isActive && cfg.adminPromoCaption.trim() !== ''
          ? cfg.adminPromoCaption.trim()
          : def.defaultCaption;
    const buttonLabel =
      override?.buttonLabel !== undefined
        ? override.buttonLabel.trim()
        : isActive
          ? cfg.adminPromoButtonLabel.trim()
          : def.defaultButtonLabel;
    return {
      label: def.label,
      caption,
      buttonLabel,
    };
  }

  listAdminRecipientIds(): number[] {
    const out = new Set<number>();
    if (this.telegramAdminService) {
      for (const id of this.telegramAdminService.listActiveAlertTelegramIds()) {
        out.add(id);
      }
    }
    const cfgIds = this.settingsService.getAll().admin_notify_chat_ids ?? [];
    for (const id of cfgIds) {
      if (Number.isInteger(id) && id > 0) out.add(id);
    }
    return Array.from(out);
  }

  getCatalog() {
    const cfg = this.settingsService.getAll().promo_banners_config;
    const customPath = this.findCustomBannerPath();
    let customMeta: { exists: boolean; sizeBytes: number; updatedAt: number; contentType: string } | null = null;
    if (customPath) {
      try {
        const st = fs.statSync(customPath);
        customMeta = {
          exists: true,
          sizeBytes: st.size,
          updatedAt: Math.trunc(st.mtimeMs),
          contentType: contentTypeFromExt(path.extname(customPath)),
        };
      } catch {
        customMeta = null;
      }
    }

    const banners = BUILT_IN_PROMO_BANNERS.map((b) => {
      const asset = this.resolveAsset(b.id);
      const eff = this.resolveEffectiveCopy(b.id, cfg);
      return {
        id: b.id,
        label: b.label,
        description: b.description,
        available: Boolean(asset),
        sizeBytes: asset?.sizeBytes ?? 0,
        updatedAt: asset?.mtimeMs ?? 0,
        defaultCaption: b.defaultCaption,
        defaultButtonLabel: b.defaultButtonLabel,
        effectiveCaption: eff.caption,
        effectiveButtonLabel: eff.buttonLabel,
      };
    });

    if (customMeta) {
      const eff = this.resolveEffectiveCopy('custom', cfg);
      banners.push({
        id: 'custom' as BuiltInBannerId,
        label: eff.label,
        description: 'تصویر آپلودشده توسط مدیر در پنل',
        available: true,
        sizeBytes: customMeta.sizeBytes,
        updatedAt: customMeta.updatedAt,
        defaultCaption: BUILT_IN_PROMO_BANNERS[0]!.defaultCaption,
        defaultButtonLabel: BUILT_IN_PROMO_BANNERS[0]!.defaultButtonLabel,
        effectiveCaption: eff.caption,
        effectiveButtonLabel: eff.buttonLabel,
      });
    }

    const recipientIds = this.listAdminRecipientIds();
    return {
      banners,
      hasCustom: Boolean(customMeta),
      customMeta,
      config: cfg,
      recipientIds,
      recipientCount: recipientIds.length,
      botUsername: this.bot?.botInfo?.username ?? null,
    };
  }

  async sendBannerToChat(
    chatId: number,
    bannerId: BannerId,
    opts: {
      caption?: string;
      buttonLabel?: string;
      buttonUrl?: string;
      prefixBadge?: string;
    } = {},
  ): Promise<BannerSendResult> {
    if (!this.bot) {
      return { bannerId, chatId, ok: false, error: 'ربات تلگرام متصل نیست.' };
    }
    const photo = this.getTelegramPhotoSource(bannerId);
    if (!photo) {
      return { bannerId, chatId, ok: false, error: 'فایل تصویر بنر یافت نشد.' };
    }

    const cfg = this.settingsService.getAll().promo_banners_config;
    const eff = this.resolveEffectiveCopy(bannerId, cfg);

    let botUsername = this.bot.botInfo?.username;
    if (!botUsername && !opts.buttonUrl) {
      try {
        const me = await this.bot.api.getMe();
        botUsername = me.username;
      } catch {
        // leave undefined
      }
    }
    const buttonUrl = opts.buttonUrl ?? (botUsername ? `https://t.me/${botUsername}` : undefined);
    const rawBody = (opts.caption ?? eff.caption).trim();
    const withLink = buttonUrl
      ? /\{link\}/i.test(rawBody)
        ? rawBody.replace(/\{link\}/gi, escapeBannerHtml(buttonUrl))
        : rawBody.includes(buttonUrl)
          ? rawBody
          : `${rawBody}\n\n${escapeBannerHtml(buttonUrl)}`
      : rawBody.replace(/\{link\}/gi, '').trim();
    const caption = (opts.prefixBadge ? `${opts.prefixBadge}\n\n${withLink}` : withLink).slice(
      0,
      TELEGRAM_CAPTION_LIMIT,
    );
    const buttonLabel = (opts.buttonLabel ?? eff.buttonLabel).trim();
    // Only attach an inline URL button if explicitly configured (empty = clean forwardable photo + clickable link).
    const kb = buttonUrl && buttonLabel ? new InlineKeyboard().url(buttonLabel, buttonUrl) : undefined;

    try {
      const sent = await this.bot.api.sendPhoto(chatId, photo.source, {
        caption,
        parse_mode: 'HTML',
        ...(kb ? { reply_markup: kb } : {}),
      });
      const largest = sent.photo && sent.photo.length > 0 ? sent.photo[sent.photo.length - 1] : undefined;
      if (largest?.file_id) {
        this.rememberFileId(photo.asset.cacheKey, largest.file_id);
      }
      return { bannerId, chatId, ok: true, messageId: sent.message_id };
    } catch (err) {
      // Retry once with InputFile if cached file_id was rejected
      if (typeof photo.source === 'string') {
        this.clearCachedFileId(photo.asset.cacheKey);
        try {
          const sent = await this.bot.api.sendPhoto(chatId, new InputFile(photo.asset.filePath), {
            caption,
            parse_mode: 'HTML',
            ...(kb ? { reply_markup: kb } : {}),
          });
          const largest = sent.photo && sent.photo.length > 0 ? sent.photo[sent.photo.length - 1] : undefined;
          if (largest?.file_id) {
            this.rememberFileId(photo.asset.cacheKey, largest.file_id);
          }
          return { bannerId, chatId, ok: true, messageId: sent.message_id };
        } catch (retryErr) {
          return {
            bannerId,
            chatId,
            ok: false,
            error: retryErr instanceof Error ? retryErr.message : 'خطای نامشخص در ارسال عکس',
          };
        }
      }
      return {
        bannerId,
        chatId,
        ok: false,
        error: err instanceof Error ? err.message : 'خطای نامشخص در ارسال عکس',
      };
    }
  }

  async sendBannersToAdmins(opts: {
    bannerId?: BannerId;
    sendAll?: boolean;
    caption?: string;
    buttonLabel?: string;
    chatId?: number;
  }): Promise<{
    recipients: number[];
    sentCount: number;
    failedCount: number;
    results: BannerSendResult[];
  }> {
    const recipients =
      typeof opts.chatId === 'number' && Number.isInteger(opts.chatId) && opts.chatId > 0
        ? [opts.chatId]
        : this.listAdminRecipientIds();

    if (recipients.length === 0) {
      return { recipients: [], sentCount: 0, failedCount: 0, results: [] };
    }

    const targets: BannerId[] = [];
    if (opts.sendAll) {
      for (const b of BUILT_IN_PROMO_BANNERS) targets.push(b.id);
      if (this.findCustomBannerPath()) targets.push('custom');
    } else {
      const id = opts.bannerId && isValidBannerId(opts.bannerId) ? opts.bannerId : this.settingsService.getAll().promo_banners_config.activeBannerId;
      targets.push(id);
    }

    const results: BannerSendResult[] = [];
    for (const chatId of recipients) {
      if (opts.sendAll && this.bot) {
        try {
          await this.bot.api.sendMessage(
            chatId,
            `${targets.length} بنر آماده فوروارد — هر پیام را مستقیم برای دوستان یا گروه‌ها فوروارد کنید.`,
          );
        } catch {
          // continue sending photos even if intro hint fails
        }
      }
      for (let i = 0; i < targets.length; i += 1) {
        const id = targets[i]!;
        const res = await this.sendBannerToChat(chatId, id, {
          caption: opts.sendAll ? undefined : opts.caption,
          buttonLabel: opts.sendAll ? undefined : opts.buttonLabel,
        });
        results.push(res);
        if (i < targets.length - 1 || chatId !== recipients[recipients.length - 1]) {
          await sleepMs(220);
        }
      }
    }

    const sentCount = results.filter((r) => r.ok).length;
    const failedCount = results.length - sentCount;
    return { recipients, sentCount, failedCount, results };
  }
}
