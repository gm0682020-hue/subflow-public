import crypto from 'node:crypto';
import fs from 'node:fs';
import { count } from 'drizzle-orm';
import { hashPassword } from '../core/security/crypto.js';
import { loadDotEnvIfPresent } from '../config/env.js';
import { openDatabase, type AppDatabase } from './index.js';
import { bankCards, adminUsers, settings } from './schema.js';

export function scrubEnvKeysIfWritable(envFilePath: string | undefined, keys: string[]): void {
  if (!envFilePath || keys.length === 0 || !fs.existsSync(envFilePath)) return;
  try {
    const raw = fs.readFileSync(envFilePath, 'utf8');
    const removeSet = new Set(keys);
    let changed = false;
    const kept = raw.split(/\r?\n/).filter((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return true;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) return true;
      const k = trimmed.slice(0, eq).trim();
      if (removeSet.has(k)) {
        changed = true;
        return false;
      }
      return true;
    });
    if (!changed) return;
    const tmpPath = `${envFilePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, `${kept.join('\n').replace(/\n*$/, '\n')}`, {
      mode: 0o600,
      encoding: 'utf8',
    });
    fs.renameSync(tmpPath, envFilePath);
  } catch {
    // Ignore permission errors when running as unprivileged service user after hardening
  }
}

export interface SeedOptions {
  bootstrapAdminUsername?: string;
  bootstrapAdminPassword?: string;
  bootstrapAdminTelegramId?: number;
  adminIds?: number[];
  supportContact?: string;
  appName?: string;
  appTitle?: string;
  usernamePrefix?: string;
  defaultLocale?: string;
  initialCard?: {
    number?: string;
    holder?: string;
    label?: string;
  };
}

export function hasAnyAdminUser(db: AppDatabase): boolean {
  const row = db.select({ total: count() }).from(adminUsers).get();
  return (row?.total ?? 0) > 0;
}

export { hashPassword };

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  payment_card_number: '',
  payment_card_holder: '',
  support_telegram: '',
  faq_items: [],
  referral_enabled: true,
  referral_commission_percent: 20,
  referral_show_pending_notice: true,
  payment_card_to_card_enabled: true,
  payment_wallet_enabled: true,
  instant_delivery_enabled: true,
  instant_delivery_renew_enabled: true,
  instant_delivery_wallet_topup_enabled: false,
  instant_delivery_max_pending_per_user: 2,
  instant_delivery_max_amount_toman: 0,
  instant_delivery_block_duplicates: true,
  instant_delivery_auto_restrict_on_reject: true,
  forced_join_enabled: false,
  reminders_low_hours: 24,
  brand_name: 'SubFlow',
  brand_title: 'پنل مدیریت SubFlow',
  miniapp_hero_subtitle: '',
  brand_accent_color: '',
  currency_label: 'تومان',
  wallet_topup_presets: [100000, 200000, 500000, 1000000],
  wallet_min_topup_toman: 10000,
  admin_locale: 'fa-IR',
  username_prefix: '',
  trial_provider_key: '',
  trial_provider_config: { services: [] },
  trial_volume_gb: 1,
  trial_duration_hours: 24,
  trial_max_total_per_user: 0,
  trial_provider_rules: {},
  wallet_confirm_mode: 'always',
  provider_pre_purchase_notices: {},
  provider_delivery_notices: {},
  trial_solidlayer_plan_config: { services: [] },
  trial_pasargad_plan_config: {
    group_ids: [1],
    initial_status: 'on_hold',
    data_limit_reset_strategy: 'no_reset',
  },
  trial_enabled: true,
  bot_texts: {
    welcome: 'به پنل کاربری SubFlow خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.',
    card_instructions:
      'لطفاً مبلغ دقیق را به شماره کارت زیر واریز کرده و تصویر رسید بانکی را ارسال کنید.',
    support_message: 'برای ارتباط با پشتیبانی از دکمه زیر استفاده کنید.',
    faq_intro: 'برای مشاهده پاسخ هر سوال، روی آن بزنید:',
    replacement_renewal_warning:
      'توجه: تمدید روی این سرویس باعث تغییر لینک اشتراک قبلی و دریافت لینک جدید خواهد شد. آیا ادامه می‌دهید؟',
    referral_message:
      'با دعوت دوستان خود از طریق لینک اختصاصی زیر، {percent}٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
    shop_button_label: 'فروشگاه SubFlow',
    menu_button_label: '',
    menu_buy: 'خرید اشتراک',
    menu_renew: 'تمدید اشتراک',
    menu_wallet: 'کیف پول',
    menu_subscriptions: 'اشتراک‌های من',
    menu_trial: 'تست رایگان',
    menu_guides: 'آموزش اتصال',
    menu_apps: 'اپلیکیشن‌ها',
    menu_support: 'پشتیبانی',
    menu_faq: 'سوالات متداول',
    menu_referral: 'دعوت دوستان',
    buy_choose_service_title: 'سرویس مورد نظر خود را انتخاب کنید:',
    buy_choose_service_intro: '',
    checkout_summary_footer: '',
    wallet_confirm_prompt:
      '🔔 پیش از پرداخت نهایی از کیف پول، مشخصات و شرایط زیر را بررسی و تایید کنید:\n\nسرویس: {product}\nبسته: {gb} گیگ • {days} روز\nنام کاربری: {username}\nمبلغ قابل کسر: {amount} تومان',
    wallet_confirm_button: '✅ تایید نهایی و پرداخت',
    wallet_cancel_button: '↩️ بازگشت / تغییر',
    card_submit_receipt_hint: 'لطفاً اکنون تصویر رسید پرداخت را ارسال کنید.',
    order_processing_message: '⏳ سفارش #{orderId} ثبت شد. در حال ساخت و تحویل اشتراک...',
    delivery_multiplier_note:
      '⚠️ توجه: در صورت وجود سرورهای دارای علامت ضریب (مثل x{multiplier}) در لیست، مصرف آن سرورها حدود {percent}٪ بیشتر و بقیه سرورها با نرخ عادی (x1) محاسبه می‌شود؛ نام و لیست سرورها ممکن است توسط پنل به‌روزرسانی شوند.',
    instant_delivery_notice:
      '⚡ سرویس شما برای جلوگیری از معطلی به‌صورت موقت فعال و تحویل شد. رسید شما در صف بررسی ادمین است و در صورت عدم تطابق، سرویس غیرفعال خواهد شد.',
    receipt_soft_rejected_notice:
      '⚠️ رسید #{receiptId} در بررسی ادمین تایید نشد و برای پیگیری دستی ثبت شد. لطفاً در صورت نیاز با پشتیبانی تماس بگیرید.',
  },
  bot_button_emoji_ids: {},
  happ_apps: {
    android: { label: 'Android Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی اندروید' },
    ios: { label: 'iOS Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی آیفون و آیپد' },
    windows: { label: 'Windows Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی ویندوز' },
    macos: { label: 'macOS Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی مک' },
    linux: { label: 'Linux Client', deliveryType: 'url', url: '', note: 'نسخه پیشنهادی لینوکس' },
  },
  connection_guides: {
    android: {
      title: 'راهنمای اتصال اندروید',
      steps: [
        'اپلیکیشن اتصال را از بخش اپلیکیشن‌ها نصب کنید.',
        'لینک اشتراک خود را کپی کنید.',
        'در برنامه گزینه افزودن اشتراک (Import from Clipboard) را بزنید.',
        'سرور را انتخاب و دکمه اتصال را لمس کنید.',
      ],
    },
    ios: {
      title: 'راهنمای اتصال آیفون (iOS)',
      steps: [
        'اپلیکیشن اتصال را از App Store یا بخش اپلیکیشن‌ها نصب کنید.',
        'لینک اشتراک را کپی کنید.',
        'در برنامه روی آیکون + بزنید و Paste / Import را انتخاب کنید.',
        'درخواست افزودن VPN را تایید و متصل شوید.',
      ],
    },
    windows: {
      title: 'راهنمای اتصال ویندوز',
      steps: [
        'نسخه ویندوز اپلیکیشن اتصال را دانلود و اجرا کنید.',
        'لینک اشتراک را کپی کرده و در برنامه Import کنید.',
        'حالت اتصال را انتخاب و دکمه Connect را بزنید.',
      ],
    },
    macos: {
      title: 'راهنمای اتصال macOS',
      steps: [
        'نسخه مک اپلیکیشن اتصال را نصب و باز کنید.',
        'لینک اشتراک خود را در بخش Subscriptions اضافه کنید.',
        'پروفایل را بروزرسانی کرده و متصل شوید.',
      ],
    },
    linux: {
      title: 'راهنمای اتصال لینوکس',
      steps: [
        'کلاینت سازگار را از بخش اپلیکیشن‌ها دریافت کنید.',
        'لینک اشتراک را وارد کرده و سرویس را فعال کنید.',
      ],
    },
  },
  admin_notify_chat_ids: [],
};

export function seedDatabase(db: AppDatabase, opts: SeedOptions = {}): void {
  const now = Date.now();
  const resolvedBrandName = opts.appName?.trim() || 'SubFlow';
  const resolvedLocale = opts.defaultLocale?.toLowerCase().startsWith('en') ? 'en-US' : 'fa-IR';
  const rawTitle = opts.appTitle?.trim();
  const isGenericTitle =
    !rawTitle ||
    rawTitle === 'SubFlow Admin Panel' ||
    rawTitle === `${resolvedBrandName} Admin Panel`;
  const resolvedBrandTitle = !isGenericTitle
    ? rawTitle
    : resolvedLocale === 'en-US'
      ? `${resolvedBrandName} Admin Panel`
      : `پنل مدیریت ${resolvedBrandName}`;
  const defaultBotTexts = DEFAULT_SETTINGS.bot_texts as Record<string, string>;
  const resolvedBotTexts = {
    ...defaultBotTexts,
    welcome: `به پنل کاربری ${resolvedBrandName} خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.`,
    shop_button_label: `فروشگاه ${resolvedBrandName}`,
    menu_button_label: `فروشگاه ${resolvedBrandName}`,
  };
  const resolvedPrefix = opts.usernamePrefix?.trim().toLowerCase() ?? '';

  const initialSettings: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
    brand_name: resolvedBrandName,
    brand_title: resolvedBrandTitle,
    admin_locale: resolvedLocale,
    username_prefix: resolvedPrefix,
    bot_texts: resolvedBotTexts,
    ...(opts.supportContact?.trim() ? { support_telegram: opts.supportContact.trim() } : {}),
    ...(opts.adminIds && opts.adminIds.length > 0 ? { admin_notify_chat_ids: opts.adminIds } : {}),
  };

  for (const [key, value] of Object.entries(initialSettings)) {
    db.insert(settings)
      .values({
        key,
        valueJson: JSON.stringify(value),
        updatedAt: now,
        updatedBy: null,
      })
      .onConflictDoNothing()
      .run();
  }

  const adminCountRow = db.select({ total: count() }).from(adminUsers).get();
  if ((adminCountRow?.total ?? 0) === 0 && opts.bootstrapAdminUsername && opts.bootstrapAdminPassword) {
    db.insert(adminUsers)
      .values({
        username: opts.bootstrapAdminUsername,
        passwordHash: hashPassword(opts.bootstrapAdminPassword),
        telegramUserId: opts.bootstrapAdminTelegramId ?? null,
        isActive: 1,
        createdAt: now,
      })
      .run();
  }

  const cardNum = opts.initialCard?.number?.replace(/\s+/g, '').trim() ?? '';
  const cardHolder = opts.initialCard?.holder?.trim() ?? '';
  if (cardNum && cardHolder) {
    const cardsCountRow = db.select({ total: count() }).from(bankCards).get();
    if ((cardsCountRow?.total ?? 0) === 0) {
      const inserted = db
        .insert(bankCards)
        .values({
          label: opts.initialCard?.label?.trim() || 'کارت اصلی',
          cardNumber: cardNum,
          cardHolder,
          dailyCapToman: 0,
          isActive: 1,
          sortOrder: 0,
          lastAssignedAt: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (inserted) {
        const cardSettings: Record<string, unknown> = {
          payment_card_number: cardNum,
          payment_card_holder: cardHolder,
          active_card_id: inserted.id,
        };
        for (const [k, v] of Object.entries(cardSettings)) {
          db.insert(settings)
            .values({ key: k, valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null })
            .onConflictDoUpdate({
              target: settings.key,
              set: { valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null },
            })
            .run();
        }
      }
    }
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('seed.ts') ||
  process.argv[1]?.endsWith('seed.js')
) {
  loadDotEnvIfPresent(process.env.ENV_FILE || '.env');
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const conn = openDatabase(dbPath);
  try {
    const tgIdRaw = process.env.BOOTSTRAP_ADMIN_TELEGRAM_ID;
    const adminIdsParsed = (process.env.ADMIN_IDS || '')
      .split(/[\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    seedDatabase(conn.db, {
      bootstrapAdminUsername: process.env.BOOTSTRAP_ADMIN_USERNAME || undefined,
      bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || undefined,
      bootstrapAdminTelegramId: tgIdRaw ? Number(tgIdRaw) : undefined,
      adminIds: adminIdsParsed.length > 0 ? adminIdsParsed : undefined,
      supportContact: process.env.SUPPORT_CONTACT || undefined,
      appName: process.env.APP_NAME || undefined,
      appTitle: process.env.APP_TITLE || undefined,
      usernamePrefix: process.env.USERNAME_PREFIX || undefined,
      defaultLocale: process.env.DEFAULT_LOCALE || undefined,
    });
    if (process.env.BOOTSTRAP_ADMIN_PASSWORD) {
      scrubEnvKeysIfWritable(process.env.ENV_FILE, ['BOOTSTRAP_ADMIN_PASSWORD']);
      delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
    }
    process.stdout.write(`${JSON.stringify({ event: 'seed_complete', dbPath })}\n`);
  } finally {
    conn.close();
  }
}
