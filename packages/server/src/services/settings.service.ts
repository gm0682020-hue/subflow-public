import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, settings } from '../db/schema.js';
import { DEFAULT_SETTINGS } from '../db/default-settings.js';
import { solidlayerPlanParamsSchema } from '../providers/solidlayer/schemas.js';
import { pasargadProviderConfigSchema } from '../providers/pasargad/schemas.js';

export const osPlatformSchema = z.enum(['android', 'ios', 'windows', 'macos', 'linux']);
export type OsPlatform = z.infer<typeof osPlatformSchema>;

export const channelConfigSchema = z.object({
  enabled: z.boolean().default(false),
  chatId: z.string().trim().default(''),
  verified: z.boolean().default(false),
  verifiedAt: z.number().int().nullable().default(null),
  chatTitle: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
});
export type ChannelConfig = z.infer<typeof channelConfigSchema>;

export const DEFAULT_CHANNEL_CONFIG: ChannelConfig = {
  enabled: false,
  chatId: '',
  verified: false,
  verifiedAt: null,
  chatTitle: null,
  lastError: null,
};

export const happAppEntrySchema = z.object({
  label: z.string().min(1),
  deliveryType: z.enum(['url', 'telegram_file_id']),
  url: z
    .string()
    .trim()
    .refine((v) => v === '' || /^https?:\/\//i.test(v), 'آدرس دانلود باید با http:// یا https:// شروع شود.')
    .optional(),
  fileId: z.string().optional(),
  note: z.string().optional(),
});
export type HappAppEntry = z.infer<typeof happAppEntrySchema>;

export const connectionGuideEntrySchema = z.object({
  title: z.string().min(1),
  steps: z.array(z.string().min(1)),
});
export type ConnectionGuideEntry = z.infer<typeof connectionGuideEntrySchema>;

export const MAX_FAQ_ITEMS = 20;

export const trialProviderRuleSchema = z.object({
  enabled: z.boolean().default(true),
  maxClaimsPerUser: z.number().int().min(0).max(20).default(1),
  volumeGb: z.number().int().min(1).max(100).optional(),
  durationHours: z.number().int().min(1).max(720).optional(),
  displayLabel: z.string().trim().max(80).optional().default(''),
});
export type TrialProviderRule = z.infer<typeof trialProviderRuleSchema>;

export function resolveTrialProviderRule(
  cfg: {
    trial_volume_gb: number;
    trial_duration_hours: number;
    trial_provider_rules?: Record<string, Partial<TrialProviderRule>>;
  },
  providerKey: string,
): {
  enabled: boolean;
  maxClaimsPerUser: number;
  volumeGb: number;
  durationHours: number;
  displayLabel: string;
} {
  const raw = cfg.trial_provider_rules?.[providerKey];
  return {
    enabled: raw?.enabled ?? true,
    maxClaimsPerUser:
      typeof raw?.maxClaimsPerUser === 'number' && Number.isInteger(raw.maxClaimsPerUser)
        ? Math.max(0, Math.min(20, raw.maxClaimsPerUser))
        : 1,
    volumeGb:
      typeof raw?.volumeGb === 'number' && Number.isInteger(raw.volumeGb) && raw.volumeGb >= 1
        ? raw.volumeGb
        : cfg.trial_volume_gb,
    durationHours:
      typeof raw?.durationHours === 'number' &&
      Number.isInteger(raw.durationHours) &&
      raw.durationHours >= 1
        ? raw.durationHours
        : cfg.trial_duration_hours,
    displayLabel: typeof raw?.displayLabel === 'string' ? raw.displayLabel.trim() : '',
  };
}

export const faqItemSchema = z.object({
  id: z.string().trim().min(1).max(32),
  question: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(2000),
});
export type FaqItem = z.infer<typeof faqItemSchema>;

export const DEFAULT_BOT_MENU_LABELS = {
  BUY: 'خرید اشتراک',
  RENEW: 'تمدید اشتراک',
  WALLET: 'کیف پول',
  MY_SUBS: 'اشتراک‌های من',
  TRIAL: 'تست رایگان',
  GUIDE: 'آموزش اتصال',
  APPS: 'اپلیکیشن‌ها',
  SUPPORT: 'پشتیبانی',
  FAQ: 'سوالات متداول',
  REFERRAL: 'دعوت دوستان',
} as const;

export const botTextsSchema = z.object({
  welcome: z.string().min(1),
  card_instructions: z.string().min(1),
  support_message: z.string().min(1),
  cooperation_message: z.string().optional().default(''),
  faq_intro: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .default('برای مشاهده پاسخ هر سوال، روی آن بزنید:'),
  replacement_renewal_warning:
    z
      .string()
      .min(1)
      .default(
        'توجه: تمدید روی این سرویس باعث تغییر لینک اشتراک قبلی و دریافت لینک جدید خواهد شد. آیا ادامه می‌دهید؟',
      ),
  referral_message: z
    .string()
    .min(1)
    .default(
      'با دعوت دوستان خود از طریق لینک اختصاصی زیر، {percent}٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
    ),
  shop_button_label: z.string().trim().min(1).max(60).default('فروشگاه SubFlow'),
  menu_button_label: z.string().trim().max(40).default(''),
  menu_buy: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.BUY),
  menu_renew: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.RENEW),
  menu_wallet: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.WALLET),
  menu_subscriptions: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.MY_SUBS),
  menu_trial: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.TRIAL),
  menu_guides: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.GUIDE),
  menu_apps: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.APPS),
  menu_support: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.SUPPORT),
  menu_cooperation: z.string().optional().default(''),
  menu_faq: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.FAQ),
  menu_referral: z.string().trim().min(1).max(40).default(DEFAULT_BOT_MENU_LABELS.REFERRAL),
  buy_choose_service_title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default('سرویس مورد نظر خود را انتخاب کنید:'),
  buy_choose_service_intro: z.string().trim().max(2000).default(''),
  checkout_summary_footer: z.string().trim().max(1000).default(''),
  wallet_confirm_prompt: z
    .string()
    .trim()
    .min(1)
    .max(1200)
    .default(
      '🔔 پیش از پرداخت نهایی از کیف پول، مشخصات و شرایط زیر را بررسی و تایید کنید:\n\nسرویس: {product}\nبسته: {gb} گیگ • {days} روز\nنام کاربری: {username}\nمبلغ قابل کسر: {amount} تومان',
    ),
  wallet_confirm_button: z.string().trim().min(1).max(60).default('✅ تایید نهایی و پرداخت'),
  wallet_cancel_button: z.string().trim().min(1).max(60).default('↩️ بازگشت / تغییر'),
  card_submit_receipt_hint: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .default('لطفاً اکنون تصویر رسید پرداخت را ارسال کنید.'),
  order_processing_message: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .default('⏳ سفارش #{orderId} ثبت شد. در حال ساخت و تحویل اشتراک...'),
  delivery_multiplier_note: z
    .string()
    .trim()
    .max(1000)
    .default(
      '⚠️ توجه: در صورت وجود سرورهای دارای علامت ضریب (مثل x{multiplier}) در لیست، مصرف آن سرورها حدود {percent}٪ بیشتر و بقیه سرورها با نرخ عادی (x1) محاسبه می‌شود؛ نام و لیست سرورها ممکن است توسط پنل به‌روزرسانی شوند.',
    ),
  instant_delivery_notice: z
    .string()
    .trim()
    .max(600)
    .default(
      '⚡ سرویس شما برای جلوگیری از معطلی به‌صورت موقت فعال و تحویل شد. رسید شما در صف بررسی ادمین است و در صورت عدم تطابق، سرویس غیرفعال خواهد شد.',
    ),
  receipt_soft_rejected_notice: z
    .string()
    .trim()
    .max(600)
    .default(
      '⚠️ رسید #{receiptId} در بررسی ادمین تایید نشد و برای پیگیری دستی ثبت شد. لطفاً در صورت نیاز با پشتیبانی تماس بگیرید.',
    ),
  shop_prompt: z
    .string()
    .trim()
    .max(400)
    .default('برای دسترسی سریع به نسخه وب‌اپلیکیشن فروشگاه روی دکمه زیر بزنید:'),
  forced_join_prompt: z
    .string()
    .trim()
    .max(800)
    .default(
      '🔒 برای استفاده از خدمات ربات، لطفاً ابتدا در کانال رسمی ما عضو شوید و سپس دکمه «عضو شدم / بررسی مجدد» را بزنید.',
    ),
  forced_join_button: z.string().trim().max(80).default('📢 عضویت در کانال'),
  forced_join_verify_button: z.string().trim().max(80).default('✅ عضو شدم / بررسی مجدد'),
  payment_methods_disabled: z
    .string()
    .trim()
    .max(400)
    .default('⛔ در حال حاضر روش پرداخت فعالی برای این عملیات تنظیم نشده است. لطفاً با پشتیبانی تماس بگیرید.'),
  trial_intro: z
    .string()
    .trim()
    .max(500)
    .default('برای دریافت تست رایگان، سرویس مورد نظر خود را انتخاب کنید:'),
  trial_disabled: z
    .string()
    .trim()
    .max(400)
    .default('در حال حاضر تست رایگان غیرفعال یا سرویس موقتاً در دسترس نیست.'),
  trial_already_claimed: z
    .string()
    .trim()
    .max(400)
    .default('شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.'),
  trial_success: z.string().trim().max(500).default('✅ تست رایگان شما با موفقیت فعال شد.'),
  wallet_topup_prompt: z.string().trim().max(400).default('مبلغ شارژ کیف پول را انتخاب کنید:'),
  wallet_empty_transactions: z.string().trim().max(300).default('هنوز تراکنشی ثبت نشده است.'),
  renew_select_subscription: z
    .string()
    .trim()
    .max(400)
    .default('اشتراکی که می‌خواهید تمدید کنید را انتخاب نمایید:'),
  renew_empty_subscriptions: z
    .string()
    .trim()
    .max(400)
    .default('هیچ اشتراک فعالی برای تمدید یافت نشد.'),
  renew_success: z.string().trim().max(400).default('✅ اشتراک شما با موفقیت تمدید شد.'),
  subscriptions_empty: z
    .string()
    .trim()
    .max(400)
    .default('هنوز اشتراکی ندارید. می‌توانید از «خرید اشتراک» یا «تست رایگان» شروع کنید.'),
  apps_prompt: z
    .string()
    .trim()
    .max(400)
    .default('سیستم‌عامل خود را برای دریافت اپلیکیشن اتصال انتخاب کنید:'),
  guides_prompt: z
    .string()
    .trim()
    .max(400)
    .default('سیستم‌عامل خود را برای مشاهده راهنمای اتصال انتخاب کنید:'),
  delivery_default_caption: z
    .string()
    .trim()
    .max(500)
    .default('✅ اشتراک شما با موفقیت فعال شد.'),
  receipt_instant_order_submitted: z
    .string()
    .trim()
    .max(600)
    .default(
      '⚡ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}) و تحویل آنی موقت انجام شد.\nرسید در صف بررسی ادمین قرار گرفت.',
    ),
  receipt_pending_submitted: z
    .string()
    .trim()
    .max(600)
    .default(
      '✅ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}).\nپس از تایید ادمین، اشتراک به صورت خودکار فعال و ارسال می‌شود.',
    ),
  receipt_instant_topup_submitted: z
    .string()
    .trim()
    .max(600)
    .default(
      '⚡ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت و اعتبار موقت در کیف پول شما اعمال شد (شماره رسید: #{receiptId}).\nرسید شما در صف بررسی نهایی ادمین است.',
    ),
  receipt_pending_topup_submitted: z
    .string()
    .trim()
    .max(600)
    .default(
      '✅ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت شد (شماره رسید: #{receiptId}).\nپس از بررسی ادمین به موجودی شما اضافه می‌شود.',
    ),
  receipt_approved_topup: z
    .string()
    .trim()
    .max(500)
    .default('✅ رسید #{receiptId} تایید نهایی شد و کیف پول شما شارژ گردید.'),
  receipt_approved_instant_order: z
    .string()
    .trim()
    .max(500)
    .default('✅ رسید #{receiptId} تایید نهایی شد و سرویس شما به‌صورت قطعی فعال ماند.'),
  receipt_rejected_default: z.string().trim().max(500).default('❌ رسید #{receiptId} رد شد.'),
  reminder_expiry_24h: z
    .string()
    .trim()
    .max(800)
    .default(
      '⏳ یادآوری انقضای اشتراک\n\nکمتر از {hours} ساعت تا پایان اعتبار اشتراک {username} باقی مانده است. برای جلوگیری از قطع اتصال، از دکمه زیر تمدید کنید.',
    ),
  reminder_expiry_3d: z
    .string()
    .trim()
    .max(800)
    .default(
      '⏳ یادآوری انقضای اشتراک\n\nکمتر از ۳ روز تا پایان اعتبار اشتراک {username} باقی مانده است.',
    ),
  reminder_low_traffic: z
    .string()
    .trim()
    .max(800)
    .default(
      '📉 هشدار کاهش حجم\n\nحجم باقی‌مانده اشتراک {username} به {remainingGb} گیگابایت رسیده است. در صورت نیاز می‌توانید هم‌اکنون تمدید کنید.',
    ),
  reminder_trial_expired: z
    .string()
    .trim()
    .max(800)
    .default(
      '✨ اشتراک تست شما به پایان رسید\n\nامیدواریم از کیفیت سرویس راضی بوده باشید. برای خرید اشتراک کامل با حجم و زمان دلخواه می‌توانید از دکمه زیر اقدام کنید یا با پشتیبانی در ارتباط باشید.',
    ),
  banned_notice: z.string().trim().max(400).default('حساب کاربری شما مسدود شده است.'),
});

export function getCurrencyLabel(cfg?: { currency_label?: string | null } | null): string {
  return cfg?.currency_label?.trim() || 'تومان';
}

export type BotMenuLabelsMap = {
  BUY: string;
  RENEW: string;
  WALLET: string;
  MY_SUBS: string;
  TRIAL: string;
  GUIDE: string;
  APPS: string;
  SUPPORT: string;
  FAQ: string;
  REFERRAL: string;
};

export function resolveBotMenuLabels(
  bt?: Partial<z.infer<typeof botTextsSchema>> | null,
): BotMenuLabelsMap {
  return {
    BUY: bt?.menu_buy?.trim() || DEFAULT_BOT_MENU_LABELS.BUY,
    RENEW: bt?.menu_renew?.trim() || DEFAULT_BOT_MENU_LABELS.RENEW,
    WALLET: bt?.menu_wallet?.trim() || DEFAULT_BOT_MENU_LABELS.WALLET,
    MY_SUBS: bt?.menu_subscriptions?.trim() || DEFAULT_BOT_MENU_LABELS.MY_SUBS,
    TRIAL: bt?.menu_trial?.trim() || DEFAULT_BOT_MENU_LABELS.TRIAL,
    GUIDE: bt?.menu_guides?.trim() || DEFAULT_BOT_MENU_LABELS.GUIDE,
    APPS: bt?.menu_apps?.trim() || DEFAULT_BOT_MENU_LABELS.APPS,
    SUPPORT: bt?.menu_support?.trim() || DEFAULT_BOT_MENU_LABELS.SUPPORT,
    FAQ: bt?.menu_faq?.trim() || DEFAULT_BOT_MENU_LABELS.FAQ,
    REFERRAL: bt?.menu_referral?.trim() || DEFAULT_BOT_MENU_LABELS.REFERRAL,
  };
}

export function resolveTelegramMenuButtonLabel(
  s: { brand_name?: string | null; bot_texts?: { menu_button_label?: string; shop_button_label?: string } | null },
): string {
  return (
    s.bot_texts?.menu_button_label?.trim() ||
    s.bot_texts?.shop_button_label?.trim() ||
    s.brand_name?.trim() ||
    'فروشگاه'
  );
}

const LEGACY_DEFAULT_REFERRAL_MESSAGE =
  'با دعوت دوستان خود از طریق لینک اختصاصی زیر، ۲۰٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.';

export function renderReferralInviteMessage(template: string, percent: number): string {
  const pctStr = String(percent);
  if (/\{percent\}|%percent%/i.test(template)) {
    return template.replace(/\{percent\}|%percent%/gi, pctStr);
  }
  if (template.trim() === LEGACY_DEFAULT_REFERRAL_MESSAGE) {
    return `با دعوت دوستان خود از طریق لینک اختصاصی زیر، ${pctStr}٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.`;
  }
  return template;
}

export function renderCheckoutTemplate(
  template: string,
  vars: Record<string, string | number | null | undefined>,
): string {
  return template
    .replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
      if (!(key in vars)) return match;
      const val = vars[key];
      return val === null || val === undefined ? '' : String(val);
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function resolvePrePurchaseNotice(
  cfg: RuntimeSettings,
  opts: {
    product?: { prePurchaseMessageFa?: string | null; providerKey?: string | null } | null;
    providerKey?: string | null;
  },
): string | null {
  const prodMsg = opts.product?.prePurchaseMessageFa?.trim() || '';
  const resolvedProviderKey = (opts.providerKey ?? opts.product?.providerKey ?? '').trim();
  const provMsg = resolvedProviderKey
    ? (cfg.provider_pre_purchase_notices?.[resolvedProviderKey]?.trim() || '')
    : '';
  const parts: string[] = [];
  if (prodMsg) parts.push(prodMsg);
  if (provMsg && provMsg !== prodMsg) parts.push(provMsg);
  return parts.length > 0 ? parts.join('\n') : null;
}

export function shouldConfirmWalletCheckout(
  cfg: RuntimeSettings,
  prePurchaseNotice: string | null,
): boolean {
  if (cfg.wallet_confirm_mode === 'off') return false;
  if (cfg.wallet_confirm_mode === 'when_notice_present') {
    return Boolean(prePurchaseNotice?.trim());
  }
  return true;
}

export function buildWalletConfirmMessageText(
  cfg: RuntimeSettings,
  vars: {
    product: string;
    gb: number | string;
    days: number | string;
    amount: string;
    balance: string;
    username: string;
  },
  prePurchaseNotice: string | null,
): string {
  const tpl = cfg.bot_texts.wallet_confirm_prompt;
  const noticeBlock = prePurchaseNotice?.trim() || '';
  const rendered = renderCheckoutTemplate(tpl, {
    ...vars,
    notice: noticeBlock,
  });
  if (/\{notice\}/i.test(tpl) || !noticeBlock) {
    return rendered;
  }
  return `${rendered}\n\n📌 ${noticeBlock}`;
}

export const bannerIdSchema = z.enum(['neon', 'luxury', 'light', 'minimal', 'promo', 'clean', 'custom']);
export const referralBannerIdSchema = z.enum(['same', 'neon', 'luxury', 'light', 'minimal', 'promo', 'clean', 'custom']);

export const DEFAULT_ADMIN_PROMO_CAPTION = [
  '<b>فروش VPN پرسرعت و بدون قطعی</b>',
  '',
  'تحویل خودکار بلافاصله پس از خرید • مناسب اندروید، آیفون، ویندوز و مک',
  'برای خرید از ربات وارد شوید 👇',
].join('\n');

export const DEFAULT_REFERRAL_STATS_TEMPLATE = [
  '🎁 <b>دعوت دوستان و کسب پاداش</b>',
  '',
  'پورسانت شما: <b>{percent}٪</b> از هر پرداخت دوستتان',
  'تعداد دعوت‌های موفق: <b>{invitedCount} نفر</b>',
  'مجموع پاداش دریافتی: <b>{totalCommission} {currency}</b>',
  '',
  'لینک اختصاصی شما:',
  '{link}',
  '',
  '👇 <b>پیام پایینی</b> را مستقیم برای دوستان یا گروه‌ها فوروارد کنید؛ بنر فروش VPN همراه با لینک شما ارسال می‌شود.',
].join('\n');

export const DEFAULT_REFERRAL_FORWARD_CAPTION = [
  '<b>فروش VPN پرسرعت و بدون قطعی</b>',
  '',
  'تحویل آنی و خودکار در تلگرام • مناسب موبایل و کامپیوتر • امکان تست رایگان',
  '',
  'ورود به ربات و خرید:',
  '{link}',
].join('\n');

export const promoBannerOverrideSchema = z.object({
  caption: z.string().trim().max(900).optional(),
  buttonLabel: z.string().trim().max(64).optional(),
});

export const promoBannersConfigSchema = z.object({
  activeBannerId: bannerIdSchema.default('neon'),
  adminPromoCaption: z.string().trim().max(900).default(DEFAULT_ADMIN_PROMO_CAPTION),
  adminPromoButtonLabel: z.string().trim().max(64).default('خرید و تست VPN'),
  referralTwoMessageMode: z.boolean().default(true),
  referralBannerId: referralBannerIdSchema.default('same'),
  referralStatsTemplate: z.string().trim().max(1200).default(DEFAULT_REFERRAL_STATS_TEMPLATE),
  referralForwardCaption: z.string().trim().max(900).default(DEFAULT_REFERRAL_FORWARD_CAPTION),
  referralForwardButtonLabel: z.string().trim().max(64).default('ورود به ربات فروش VPN'),
  bannerOverrides: z.record(z.string(), promoBannerOverrideSchema).default({}),
});

export type PromoBannersConfig = z.infer<typeof promoBannersConfigSchema>;

export const DEFAULT_PROMO_BANNERS_CONFIG: PromoBannersConfig = {
  activeBannerId: 'neon',
  adminPromoCaption: DEFAULT_ADMIN_PROMO_CAPTION,
  adminPromoButtonLabel: 'خرید و تست VPN',
  referralTwoMessageMode: true,
  referralBannerId: 'same',
  referralStatsTemplate: DEFAULT_REFERRAL_STATS_TEMPLATE,
  referralForwardCaption: DEFAULT_REFERRAL_FORWARD_CAPTION,
  referralForwardButtonLabel: 'ورود به ربات فروش VPN',
  bannerOverrides: {},
};

export const runtimeSettingsSchema = z.object({
  brand_name: z.string().trim().max(60).default(''),
  brand_title: z.string().trim().max(80).default(''),
  miniapp_hero_subtitle: z.string().trim().max(160).default(''),
  brand_accent_color: z
    .string()
    .trim()
    .refine((v) => v === '' || /^#[0-9a-fA-F]{6}$/.test(v), 'رنگ باید به فرمت #RRGGBB باشد.')
    .default(''),
  currency_label: z.string().trim().min(1).max(20).default('تومان'),
  wallet_topup_presets: z
    .array(z.number().int().min(1000).max(500_000_000))
    .min(1)
    .max(8)
    .default([100000, 200000, 500000, 1000000]),
  wallet_min_topup_toman: z.number().int().min(1000).max(50_000_000).default(10000),
  admin_locale: z
    .enum(['fa-IR', 'en-US', 'fa', 'en'])
    .default('fa-IR')
    .transform((v): 'fa-IR' | 'en-US' => (v.startsWith('en') ? 'en-US' : 'fa-IR')),
  username_prefix: z.string().trim().max(16).default(''),
  payment_card_number: z.string(),
  payment_card_holder: z.string(),
  support_telegram: z.string(),
  cooperation_telegram: z.string().optional().default(''),
  faq_items: z.array(faqItemSchema).max(MAX_FAQ_ITEMS).default([]),
  referral_enabled: z.boolean().default(true),
  referral_commission_percent: z.number().int().min(0).max(100).default(20),
  referral_commission_mode: z.enum(['all_receipts', 'first_receipt_only']).default('all_receipts'),
  referral_min_receipt_toman: z.number().int().min(0).default(0),
  trial_provider_key: z.string().default(''),
  trial_provider_config: z.record(z.string(), z.unknown()).default({ services: [] }),
  trial_instance_configs: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  trial_volume_gb: z.number().int().min(1).max(100),
  trial_duration_hours: z.number().int().min(1).max(720),
  trial_max_total_per_user: z.number().int().min(0).max(100).default(0),
  trial_provider_rules: z.record(z.string(), trialProviderRuleSchema).default({}),
  wallet_confirm_mode: z.enum(['always', 'when_notice_present', 'off']).default('always'),
  provider_pre_purchase_notices: z.record(z.string(), z.string().trim().max(1000)).default({}),
  provider_delivery_notices: z.record(z.string(), z.string().trim().max(600)).default({}),
  trial_solidlayer_plan_config: solidlayerPlanParamsSchema,
  trial_pasargad_plan_config: pasargadProviderConfigSchema.default({
    group_ids: [1],
    initial_status: 'on_hold',
    data_limit_reset_strategy: 'no_reset',
    allowCustomUsername: true,
  }),
  trial_enabled: z.boolean(),
  bot_texts: botTextsSchema,
  bot_button_emoji_ids: z.record(z.string(), z.string()),
  happ_apps: z.object({
    android: happAppEntrySchema,
    ios: happAppEntrySchema,
    windows: happAppEntrySchema,
    macos: happAppEntrySchema,
    linux: happAppEntrySchema,
  }),
  connection_guides: z.object({
    android: connectionGuideEntrySchema,
    ios: connectionGuideEntrySchema,
    windows: connectionGuideEntrySchema,
    macos: connectionGuideEntrySchema,
    linux: connectionGuideEntrySchema,
  }),
  admin_notify_chat_ids: z.array(z.number().int()),
  receipt_archive_channel: channelConfigSchema.default(DEFAULT_CHANNEL_CONFIG),
  admin_alerts_channel: channelConfigSchema.default(DEFAULT_CHANNEL_CONFIG),
  forced_join_channel: channelConfigSchema.default(DEFAULT_CHANNEL_CONFIG),
  forced_join_enabled: z.boolean().default(false),
  card_rotation_mode: z
    .enum(['single_manual', 'round_robin', 'random', 'least_daily_volume'])
    .default('single_manual'),
  active_card_id: z.number().int().positive().nullable().default(null),
  payment_card_to_card_enabled: z.boolean().default(true),
  payment_wallet_enabled: z.boolean().default(true),
  instant_delivery_enabled: z.boolean().default(true),
  instant_delivery_renew_enabled: z.boolean().default(true),
  instant_delivery_wallet_topup_enabled: z.boolean().default(false),
  instant_delivery_max_pending_per_user: z.number().int().min(0).max(50).default(2),
  instant_delivery_max_amount_toman: z.number().int().min(0).max(500_000_000).default(0),
  instant_delivery_block_duplicates: z.boolean().default(true),
  instant_delivery_auto_restrict_on_reject: z.boolean().default(true),
  referral_show_pending_notice: z.boolean().default(true),
  promo_banners_config: promoBannersConfigSchema.default(DEFAULT_PROMO_BANNERS_CONFIG),
  allow_zero_price: z.boolean().default(false),
  trial_policy_mode: z.enum(['fixed_provider', 'choose_product', 'global_one']).default('fixed_provider'),
  maintenance_mode_enabled: z.boolean().default(false),
  maintenance_message_fa: z
    .string()
    .min(1)
    .default('سیستم در حال بروزرسانی موقت است. خرید و تمدید جدید به زودی فعال می‌شود.'),
  reminders_enabled: z.boolean().default(true),
  reminders_low_traffic_percent: z.number().int().min(1).max(50).default(15),
  reminders_low_traffic_gb: z.number().min(0.1).max(10).default(1),
  reminders_low_hours: z.number().int().min(1).max(168).default(24),
  provider_controls: z
    .record(
      z.string(),
      z.object({
        killSwitch: z.boolean().default(false),
        timeoutMs: z.number().int().min(3000).max(60000).default(15000),
        maxRetries: z.number().int().min(0).max(5).default(2),
      }),
    )
    .default({}),
});

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;
export type ChannelKind = 'archive' | 'alerts' | 'forced_join';

export interface ChannelEnvFallbacks {
  receiptArchiveChannelId?: string;
  adminAlertChannelId?: string;
}

export class SettingsService {
  private cache: RuntimeSettings | null = null;
  private revision = 1;

  constructor(
    private readonly db: AppDatabase,
    private readonly envFallbacks: ChannelEnvFallbacks = {},
  ) {}

  getRevision(): number {
    return this.revision;
  }

  invalidate(): void {
    this.cache = null;
    this.revision += 1;
  }

  getAll(): RuntimeSettings {
    if (this.cache) return this.cache;

    const rows = this.db.select().from(settings).all();
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    const presentKeys = new Set<string>();

    for (const row of rows) {
      presentKeys.add(row.key);
      try {
        merged[row.key] = JSON.parse(row.valueJson);
      } catch {
        // Keep default if malformed
      }
    }

    if (
      !merged.trial_provider_config &&
      merged.trial_solidlayer_plan_config &&
      merged.trial_provider_key === 'solidlayer'
    ) {
      merged.trial_provider_config = merged.trial_solidlayer_plan_config;
    }

    // Bootstrap fallback from .env ONLY if the DB key has never been persisted
    if (!presentKeys.has('receipt_archive_channel')) {
      const fbArchive = this.envFallbacks.receiptArchiveChannelId?.trim() ?? '';
      merged.receipt_archive_channel = fbArchive
        ? { ...DEFAULT_CHANNEL_CONFIG, enabled: true, chatId: fbArchive }
        : { ...DEFAULT_CHANNEL_CONFIG };
    }
    if (!presentKeys.has('admin_alerts_channel')) {
      const fbAlert = this.envFallbacks.adminAlertChannelId?.trim() ?? '';
      merged.admin_alerts_channel = fbAlert
        ? { ...DEFAULT_CHANNEL_CONFIG, enabled: true, chatId: fbAlert }
        : { ...DEFAULT_CHANNEL_CONFIG };
    }

    this.cache = runtimeSettingsSchema.parse(merged);
    return this.cache;
  }

  getChannelConfig(kind: ChannelKind): ChannelConfig {
    const all = this.getAll();
    if (kind === 'archive') return all.receipt_archive_channel;
    if (kind === 'forced_join') return all.forced_join_channel;
    return all.admin_alerts_channel;
  }

  saveChannelConfig(
    kind: ChannelKind,
    nextChannel: ChannelConfig,
    adminUserId: number,
    auditAction: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): ChannelConfig {
    const dbKey =
      kind === 'archive'
        ? 'receipt_archive_channel'
        : kind === 'forced_join'
          ? 'forced_join_channel'
          : 'admin_alerts_channel';
    const current = this.getChannelConfig(kind);
    const validated = channelConfigSchema.parse(nextChannel);
    const now = Date.now();

    this.db
      .insert(settings)
      .values({
        key: dbKey,
        valueJson: JSON.stringify(validated),
        updatedAt: now,
        updatedBy: adminUserId,
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: {
          valueJson: JSON.stringify(validated),
          updatedAt: now,
          updatedBy: adminUserId,
        },
      })
      .run();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: auditAction,
        targetType: 'settings',
        targetId: dbKey,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: JSON.stringify(current),
        afterJson: JSON.stringify(validated),
        payloadJson: JSON.stringify({ kind, chatId: validated.chatId, verified: validated.verified }),
        createdAt: now,
      })
      .run();

    this.invalidate();
    return validated;
  }

  updateMany(
    patch: Partial<RuntimeSettings>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): RuntimeSettings {
    const current = this.getAll();
    const mergedPatch: Partial<RuntimeSettings> = { ...patch };
    if (
      mergedPatch.trial_solidlayer_plan_config &&
      !mergedPatch.trial_provider_config &&
      (mergedPatch.trial_provider_key ?? current.trial_provider_key) === 'solidlayer'
    ) {
      mergedPatch.trial_provider_config = mergedPatch.trial_solidlayer_plan_config;
    }

    // Preserve verified badge only if chatId didn't change on channel patch
    for (const chKey of ['receipt_archive_channel', 'admin_alerts_channel', 'forced_join_channel'] as const) {
      const incoming = mergedPatch[chKey];
      if (incoming) {
        const prev = current[chKey];
        const chatChanged = incoming.chatId.trim() !== prev.chatId.trim();
        if (chatChanged) {
          mergedPatch[chKey] = {
            ...incoming,
            verified: false,
            verifiedAt: null,
            chatTitle: null,
            lastError: null,
          };
        }
      }
    }

    const next = runtimeSettingsSchema.parse({ ...current, ...mergedPatch });
    const now = Date.now();

    for (const key of Object.keys(mergedPatch) as Array<keyof RuntimeSettings>) {
      const value = next[key];
      this.db
        .insert(settings)
        .values({
          key,
          valueJson: JSON.stringify(value),
          updatedAt: now,
          updatedBy: adminUserId,
        })
        .onConflictDoUpdate({
          target: settings.key,
          set: {
            valueJson: JSON.stringify(value),
            updatedAt: now,
            updatedBy: adminUserId,
          },
        })
        .run();
    }

    const beforeDiff: Record<string, unknown> = {};
    const afterDiff: Record<string, unknown> = {};
    for (const key of Object.keys(mergedPatch) as Array<keyof RuntimeSettings>) {
      beforeDiff[key] = current[key];
      afterDiff[key] = next[key];
    }

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'settings.update',
        targetType: 'settings',
        targetId: Object.keys(mergedPatch).join(','),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: JSON.stringify(beforeDiff),
        afterJson: JSON.stringify(afterDiff),
        payloadJson: JSON.stringify(mergedPatch),
        createdAt: now,
      })
      .run();

    this.invalidate();
    this.cache = next;
    return next;
  }
}
