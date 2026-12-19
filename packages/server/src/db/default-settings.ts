export const DEFAULT_SETTINGS: Record<string, unknown> = {
  payment_card_number: '',
  payment_card_holder: '',
  support_telegram: '',
  faq_items: [],
  referral_enabled: true,
  referral_commission_percent: 20,
  referral_show_pending_notice: true,
  promo_banners_config: {
    activeBannerId: 'neon',
    adminPromoCaption:
      '<b>فروش VPN پرسرعت و بدون قطعی</b>\n\nتحویل خودکار بلافاصله پس از خرید • مناسب اندروید، آیفون، ویندوز و مک\nبرای خرید از ربات وارد شوید 👇',
    adminPromoButtonLabel: 'خرید و تست VPN',
    referralTwoMessageMode: true,
    referralBannerId: 'same',
    referralStatsTemplate:
      '🎁 <b>دعوت دوستان و کسب پاداش</b>\n\nپورسانت شما: <b>{percent}٪</b> از هر پرداخت دوستتان\nتعداد دعوت‌های موفق: <b>{invitedCount} نفر</b>\nمجموع پاداش دریافتی: <b>{totalCommission} {currency}</b>\n\nلینک اختصاصی شما:\n{link}\n\n👇 <b>پیام پایینی</b> را مستقیم برای دوستان یا گروه‌ها فوروارد کنید؛ بنر فروش VPN همراه با لینک شما ارسال می‌شود.',
    referralForwardCaption:
      '<b>فروش VPN پرسرعت و بدون قطعی</b>\n\nتحویل آنی و خودکار در تلگرام • مناسب موبایل و کامپیوتر • امکان تست رایگان\n\nورود به ربات و خرید:\n{link}',
    referralForwardButtonLabel: 'ورود به ربات فروش VPN',
    bannerOverrides: {},
  },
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
    shop_prompt: 'برای دسترسی سریع به نسخه وب‌اپلیکیشن فروشگاه روی دکمه زیر بزنید:',
    forced_join_prompt:
      '🔒 برای استفاده از خدمات ربات، لطفاً ابتدا در کانال رسمی ما عضو شوید و سپس دکمه «عضو شدم / بررسی مجدد» را بزنید.',
    forced_join_button: '📢 عضویت در کانال',
    forced_join_verify_button: '✅ عضو شدم / بررسی مجدد',
    payment_methods_disabled:
      '⛔ در حال حاضر روش پرداخت فعالی برای این عملیات تنظیم نشده است. لطفاً با پشتیبانی تماس بگیرید.',
    trial_intro: 'برای دریافت تست رایگان، سرویس مورد نظر خود را انتخاب کنید:',
    trial_disabled: 'در حال حاضر تست رایگان غیرفعال یا سرویس موقتاً در دسترس نیست.',
    trial_already_claimed: 'شما قبلاً تست رایگان این سرویس را دریافت کرده‌اید.',
    trial_success: '✅ تست رایگان شما با موفقیت فعال شد.',
    wallet_topup_prompt: 'مبلغ شارژ کیف پول را انتخاب کنید:',
    wallet_empty_transactions: 'هنوز تراکنشی ثبت نشده است.',
    renew_select_subscription: 'اشتراکی که می‌خواهید تمدید کنید را انتخاب نمایید:',
    renew_empty_subscriptions: 'هیچ اشتراک فعالی برای تمدید یافت نشد.',
    renew_success: '✅ اشتراک شما با موفقیت تمدید شد.',
    subscriptions_empty: 'هنوز اشتراکی ندارید. می‌توانید از «خرید اشتراک» یا «تست رایگان» شروع کنید.',
    apps_prompt: 'سیستم‌عامل خود را برای دریافت اپلیکیشن اتصال انتخاب کنید:',
    guides_prompt: 'سیستم‌عامل خود را برای مشاهده راهنمای اتصال انتخاب کنید:',
    delivery_default_caption: '✅ اشتراک شما با موفقیت فعال شد.',
    receipt_instant_order_submitted:
      '⚡ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}) و تحویل آنی موقت انجام شد.\nرسید در صف بررسی ادمین قرار گرفت.',
    receipt_pending_submitted:
      '✅ رسید سفارش #{orderId} ثبت شد (شماره رسید: #{receiptId}).\nپس از تایید ادمین، اشتراک به صورت خودکار فعال و ارسال می‌شود.',
    receipt_instant_topup_submitted:
      '⚡ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت و اعتبار موقت در کیف پول شما اعمال شد (شماره رسید: #{receiptId}).\nرسید شما در صف بررسی نهایی ادمین است.',
    receipt_pending_topup_submitted:
      '✅ رسید شارژ کیف پول به مبلغ {amount} {currency} ثبت شد (شماره رسید: #{receiptId}).\nپس از بررسی ادمین به موجودی شما اضافه می‌شود.',
    receipt_approved_topup: '✅ رسید #{receiptId} تایید نهایی شد و کیف پول شما شارژ گردید.',
    receipt_approved_instant_order:
      '✅ رسید #{receiptId} تایید نهایی شد و سرویس شما به‌صورت قطعی فعال ماند.',
    receipt_rejected_default: '❌ رسید #{receiptId} رد شد.',
    reminder_expiry_24h:
      '⏳ یادآوری انقضای اشتراک\n\nکمتر از {hours} ساعت تا پایان اعتبار اشتراک {username} باقی مانده است. برای جلوگیری از قطع اتصال، از دکمه زیر تمدید کنید.',
    reminder_expiry_3d:
      '⏳ یادآوری انقضای اشتراک\n\nکمتر از ۳ روز تا پایان اعتبار اشتراک {username} باقی مانده است.',
    reminder_low_traffic:
      '📉 هشدار کاهش حجم\n\nحجم باقی‌مانده اشتراک {username} به {remainingGb} گیگابایت رسیده است. در صورت نیاز می‌توانید هم‌اکنون تمدید کنید.',
    reminder_trial_expired:
      '✨ اشتراک تست شما به پایان رسید\n\nامیدواریم از کیفیت سرویس راضی بوده باشید. برای خرید اشتراک کامل با حجم و زمان دلخواه می‌توانید از دکمه زیر اقدام کنید یا با پشتیبانی در ارتباط باشید.',
    banned_notice: 'حساب کاربری شما مسدود شده است.',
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
