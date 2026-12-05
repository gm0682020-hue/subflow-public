import { count } from 'drizzle-orm';
import { hashPassword } from '../core/security/crypto.js';
import { openDatabase, type AppDatabase } from './index.js';
import { adminUsers, settings } from './schema.js';

export interface SeedOptions {
  bootstrapAdminUsername?: string;
  bootstrapAdminPassword?: string;
  bootstrapAdminTelegramId?: number;
  adminIds?: number[];
  supportContact?: string;
}

export { hashPassword };

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  payment_card_number: '',
  payment_card_holder: '',
  support_telegram: '',
  cooperation_telegram: '',
  referral_enabled: true,
  referral_commission_percent: 20,
  brand_name: 'SubFlow',
  brand_title: 'پنل مدیریت SubFlow',
  admin_locale: 'fa-IR',
  username_prefix: '',
  trial_provider_key: '',
  trial_provider_config: { services: [] },
  trial_volume_gb: 1,
  trial_duration_hours: 24,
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
    cooperation_message: 'برای همکاری و دریافت نمایندگی با ما در ارتباط باشید.',
    replacement_renewal_warning:
      'توجه: تمدید روی این سرویس باعث تغییر لینک اشتراک قبلی و دریافت لینک جدید خواهد شد. آیا ادامه می‌دهید؟',
    referral_message:
      'با دعوت دوستان خود از طریق لینک اختصاصی زیر، {percent}٪ از هر پرداخت آن‌ها به عنوان پاداش به کیف پول شما واریز می‌شود.',
    shop_button_label: 'فروشگاه SubFlow',
    menu_buy: 'خرید اشتراک',
    menu_renew: 'تمدید اشتراک',
    menu_wallet: 'کیف پول',
    menu_subscriptions: 'اشتراک‌های من',
    menu_trial: 'تست رایگان',
    menu_guides: 'آموزش اتصال',
    menu_apps: 'اپلیکیشن‌ها',
    menu_support: 'پشتیبانی',
    menu_cooperation: 'همکاری',
    menu_referral: 'دعوت دوستان',
  },
  bot_button_emoji_ids: {},
  happ_apps: {
    android: { label: 'Android (Happ)', deliveryType: 'url', url: '', note: 'نسخه اندروید Happ' },
    ios: { label: 'iOS (Happ)', deliveryType: 'url', url: '', note: 'نسخه آیفون و آیپد Happ' },
    windows: { label: 'Windows (Happ)', deliveryType: 'url', url: '', note: 'نسخه ویندوز Happ' },
    macos: { label: 'macOS (Happ)', deliveryType: 'url', url: '', note: 'نسخه مک Happ' },
    linux: { label: 'Linux (Happ)', deliveryType: 'url', url: '', note: 'نسخه لینوکس Happ' },
  },
  connection_guides: {
    android: {
      title: 'راهنمای اتصال اندروید',
      steps: [
        'اپلیکیشن Happ را از بخش اپلیکیشن‌ها نصب کنید.',
        'لینک اشتراک خود را کپی کنید.',
        'در برنامه Happ گزینه افزودن اشتراک (Import from Clipboard) را بزنید.',
        'سرور را انتخاب و دکمه اتصال را لمس کنید.',
      ],
    },
    ios: {
      title: 'راهنمای اتصال آیفون (iOS)',
      steps: [
        'اپلیکیشن Happ را از App Store نصب کنید.',
        'لینک اشتراک را کپی کنید.',
        'در برنامه Happ روی آیکون + بزنید و Paste را انتخاب کنید.',
        'درخواست افزودن VPN را تایید و متصل شوید.',
      ],
    },
    windows: {
      title: 'راهنمای اتصال ویندوز',
      steps: [
        'نسخه ویندوز Happ را دانلود و اجرا کنید.',
        'لینک اشتراک را کپی کرده و در برنامه Import کنید.',
        'حالت اتصال را انتخاب و دکمه Connect را بزنید.',
      ],
    },
    macos: {
      title: 'راهنمای اتصال macOS',
      steps: [
        'نسخه مک Happ را نصب و باز کنید.',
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
  const initialSettings: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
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
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('seed.ts') ||
  process.argv[1]?.endsWith('seed.js')
) {
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const conn = openDatabase(dbPath);
  try {
    const tgIdRaw = process.env.BOOTSTRAP_ADMIN_TELEGRAM_ID;
    seedDatabase(conn.db, {
      bootstrapAdminUsername: process.env.BOOTSTRAP_ADMIN_USERNAME || undefined,
      bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || undefined,
      bootstrapAdminTelegramId: tgIdRaw ? Number(tgIdRaw) : undefined,
    });
    process.stdout.write(`${JSON.stringify({ event: 'seed_complete', dbPath })}\n`);
  } finally {
    conn.close();
  }
}
