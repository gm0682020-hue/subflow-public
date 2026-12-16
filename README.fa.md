# ساب‌فلو (SubFlow)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English Documentation (README.md)**](./README.md)

[![مستندات انگلیسی](https://img.shields.io/badge/Docs-English%20(README.md)-0f766e)](./README.md)
[![نسخه v1.2.1](https://img.shields.io/badge/Release-v1.2.1-111827)](./docs/fa/CHANGELOG.fa.md)
[![کلادفلر Workers و D1](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1%20%7C%20subflow--cf-F38020?logo=cloudflare&logoColor=white)](./docs/fa/CLOUDFLARE.fa.md)
[![Tracked Installs](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgm0682020-hue%2Fsubflow-public%2Fmain%2Fdocs%2Fstats%2Finstalls.json&label=Installs)](#آمار-نصب-و-انتشار)
[![GitHub Downloads](https://img.shields.io/github/downloads/gm0682020-hue/subflow-public/total?color=0f766e&label=Release%20Downloads)](#آمار-نصب-و-انتشار)
[![اوبونتو ۲۲، ۲۴ و ۲۶](https://img.shields.io/badge/Ubuntu-22.04%20%7C%2024.04%20%7C%2026.04-E95420?logo=ubuntu&logoColor=white)](#نصب-فوری-تک‌دستوری)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](#مشخصات-فنی-و-پیش‌نیازها)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](#مشخصات-فنی-و-پیش‌نیازها)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Security Policy](https://img.shields.io/badge/Security-Policy-0f766e)](./SECURITY.md)

سامانه یکپارچه و امن‌سازی‌شده **ربات تلگرام**، **مینی‌اپ بدون نشت اطلاعات (Zero-Leak Mini App)** و **پنل مدیریت وب دوزبانه (فارسی/انگلیسی)** برای تحویل‌آنی هوشمند، راه‌اندازی گام‌به‌گام از صفر (`ستاپ اولیه` در تنظیمات)، مدیریت چند سرویس/API هم‌زمان (`MH-Sanaei 3x-ui`، `SolidLayer`، `PasarGuard` و **موتور API دلخواه REST HTTP**) با فرم‌های هوشمند مختص قابلیت‌های هر پنل، پرونده جامع ۳۶۰ درجه کاربر، حسابداری اتمیک کیف‌پول، تایید کانال‌محور رسید، جابجایی دوطرفه با **Cloudflare Workers + D1 (`@subflow/cf-worker`)**، تله‌متری زنده سرورها و مصرف حافظه بهینه برای سرورهای سبک (`1 GB RAM`).

---

## نصب فوری تک‌دستوری

کافی است دستور زیر را کپی کرده و روی سرور تمیز **اوبونتو ۲۲.۰۴**، **۲۴.۰۴** یا **۲۶.۰۴** (با دسترسی `root` یا `sudo`) اجرا کنید:

```bash
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh | sudo bash
```

این اسکریپت ۸ مرحله‌ای همه کارهای فنی زیر را خودکار انجام می‌دهد و فقط اطلاعات ضروری را به ترتیب از شما می‌پرسد:
- **[۱/۸ و ۲/۸] آماده‌سازی سیستم و Node.js 22 LTS**: انتظار امن برای آزاد شدن قفل `apt` / `unattended-upgrades` روی سرورهای تازه، نصب پیش‌نیازها (`git`، `sqlite3`، `openssl`، `nginx`، `ufw`، ابزارهای کامپایل)، نصب Node 22، و ساخت هوشمند `1 GB` Swap در سرورهای با رم زیر `1.5 GB`.
- **[۳/۸ و ۴/۸] دریافت سورس و ویزارد شفاف ترمینالی (`tools/configure`)**: انتخاب نام برند و پیشوند کاربری، دامنه‌ها (`root`، `app.`، `panel.`)، توکن ربات تلگرام (با تست زنده `getMe`)، آیدی ادمین‌ها و کانال‌های بایگانی/هشدار (با تست `getChat`)، رمز ورود پنل وب (حداقل ۱۲ کاراکتر یا تولید خودکار)، و پنل اولیه اختیاری (یا واگذاری به تب تنظیمات وب).
- **[۵/۸ و ۶/۸] بیلد سه ورک‌اسپیس و راه‌اندازی SQLite WAL**: ساخت فایل‌های سرور و رابط وب، تزریق دقیق هش‌های CSP (`emit-csp-hashes.mjs`)، بکاپ آنلاین از دیتابیس قبلی (در ارتقا) و اجرای مایگریشن‌ها.
- **[۷/۸ و ۸/۸] تنظیم خودکار Nginx + گواهی TLS + Systemd + Webhook**: تولید کانفیگ دامنه‌های شما در `/etc/nginx/conf.d/`، مدیریت گواهی TLS (انتخاب گواهی Cloudflare Origin / صدور خودکار گواهی Origin داخلی / Certbot)، همگام‌سازی IPهای کلادفلر، فایروال UFW، راه‌اندازی سرویس و تایمرهای بکاپ/واچ‌داگ، بررسی `/internal/health`، ثبت وب‌هوک تلگرام و نمایش آدرس نهایی پنل و مینی‌اپ.

---

## راهنمای جامع نصب و راه‌اندازی

### ۱. گزینه‌ها و سناریوهای اسکریپت نصب (`scripts/install.sh`)

```bash
# نصب غیرتعاملی روی VPS و واگذاری تنظیم توکن و دامنه‌ها به صفحه امن وب (/setup + .setup-token)
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | sudo bash -s -- --setup-web

# پیش‌نمایش تمام مراحل نصب بدون تغییر در فایل‌ها یا بسته‌های سیستم
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | sudo bash -s -- --dry-run

# ارتقای امن نصب فعلی (بکاپ‌گیری قبل از آپدیت، بیلد مجدد، مایگریشن دیتابیس و ری‌استارت سرویس)
sudo /opt/subflow/scripts/install.sh --upgrade

# نصب محلی روی دسکتاپ لینوکس یا مک (بدون نیاز به root و systemd)
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | bash -s -- --mode local

# باز کردن موقت صفحه راه‌اندازی (/setup) برای تغییر یا چرخش کلیدهای سرور پیکربندی‌شده
sudo /opt/subflow/scripts/install.sh --unlock-setup

# اجرای ابزار عیب‌یابی جامع (بررسی env، سلامت SQLite، هش CSP، وضعیت تلگرام و سرویس‌دهنده‌ها)
sudo /opt/subflow/scripts/install.sh --doctor

# حذف تمیز سرویس‌ها و تایمرهای systemd (با حفظ کامل دیتابیس، رسیدها، بکاپ‌ها و .env)
sudo /opt/subflow/scripts/install.sh --uninstall
```

### ۲. جدول پشتیبانی سیستم‌عامل‌ها

| سیستم‌عامل | دستور اجرا | توضیحات |
| :--- | :--- | :--- |
| **Ubuntu 22.04 / 24.04 / 26.04 (VPS)** | `curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \| sudo bash` | نصب در `/opt/subflow`، ساخت کاربر محدود `subflow`، تنظیم `/etc/subflow/.env` و تایمرهای بکاپ و واچ‌داگ |
| **Debian 12+ / macOS (محلی)** | `./scripts/install.sh --mode local` | نصب و بیلد در پوشه پروژه با تنظیم `./.env` بدون دستکاری سرویس‌های سیستم |
| **Windows 10 / 11 (PowerShell)** | `.\scripts\install.ps1` | بررسی و نصب خودکار Node.js >= 22 از طریق `winget`، بیلد و اجرای مایگریشن و تست سلامت |

### ۳. پیش‌نیازهای پیش از نصب

1. **ساخت ربات تلگرام در [`@BotFather`](https://t.me/BotFather)**: با دستور `/newbot` ربات بسازید و توکن (`TELEGRAM_BOT_TOKEN`) را ذخیره کنید.
2. **آماده‌سازی دامنه (در صورت اتصال عمومی)**: دامنه‌های `app.example.com` (مینی‌اپ) و `panel.example.com` (پنل مدیریت) را روی کلادفلر یا IP سرور تنظیم کنید.
3. **اطلاعات پنل‌های بالادست (اختیاری در لحظه نصب)**: می‌توانید همان ابتدا در ویزارد نصب اطلاعات `SolidLayer`، `PasarGuard` یا `MH-Sanaei (3x-ui)` را وارد کنید یا بعداً به‌صورت زنده از برگه **پنل‌ها و سلامت** اضافه و تست نمایید (مستندات گام‌به‌گام در [`docs/fa/INSTALL.fa.md`](./docs/fa/INSTALL.fa.md)).

### ۴. اتوماسیون کلادفلر و تونل اختیاری (`provision.sh`)

اسکریپت نصب به‌طور پیش‌فرض Nginx، گواهی TLS و وب‌هوک تلگرام را آماده می‌کند. در صورت تمایل به ثبت خودکار رکوردهای DNS کلادفلر، قوانین کش، یا راه‌اندازی Cloudflare Tunnel بدون IP عمومی می‌توانید از ابزار زیر استفاده کنید:

```bash
cd /opt/subflow

# ویزارد اختیاری DNS کلادفلر، Full (Strict) و Cloudflare Tunnel
./scripts/provision.sh
```

> راهنمای کامل قوانین فایروال (`ufw` / `iptables`) و تونل کلادفلر بدون نیاز به IP عمومی در [`docs/fa/NETWORKING.fa.md`](./docs/fa/NETWORKING.fa.md) موجود است.

### ۵. نصب دستی گام‌به‌گام (بدون اسکریپت)

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git /opt/subflow
cd /opt/subflow
npm ci
NODE_OPTIONS="--max-old-space-size=640" npm run build
node infra/scripts/emit-csp-hashes.mjs --write
cp .env.example .env && chmod 600 .env
npm run configure          # ویزارد ساخت کلیدهای ۶۴ کاراکتری و تست اتصال (یا برای حالت /setup خالی بگذارید)
npm run db:migrate
npm start
```

---

## قابلیت‌های کلیدی

- **تحویل‌آنی پیش‌فرض و جبران بدون منفی‌شدن کیف‌پول (مایگریشن `0014`)**: فعال‌سازی فوری خرید و تمدید بلافاصله پس از ارسال رسید (همراه با ذخیره اسنپ‌شات پیش از تمدید `renewalCheckpointJson`)، امکان **رد و ابطال خودکار** (قطع سرویس/بازگردانی تمدید و کسر غیرمنفی `fraud_clawback`) یا **رد ساده (مدیریت دستی)**، تعلیق پورسانت رفرال تا تایید نهایی و مسدودسازی رسیدهای تکراری با SHA-256.
- **پرونده جامع ۳۶۰ درجه کاربر (`Ctrl+K`)**: کلیک روی نام کاربری در هر بخش (رسیدها، سفارش‌ها، اشتراک‌ها، تراکنش‌ها، کاربران و گزارش‌های مالی) برای بررسی و تایید/رد رسید، فعال‌سازی یا بازگردانی تمدید، ویرایش موجودی، اعطای اشتراک هدیه، ارتقا/عزل ادمین تلگرام و ارسال پیام مستقیم از یک کشو.
- **بازطراحی ۶ گروهی اینترپرایز، گزارش‌های مالی و متون کامل ربات**: فونت بومی آفلاین **Vazirmatn (`400–700`, `tabular-nums`)**، تصاویر اختصاصی پنل و چارت‌های LTR بدون تداخل عددی، ویرایشگر بیش از ۲۸ پیام ربات تلگرام (`bot_texts`) با جستجو و بازگشت به پیش‌فرض، اعمال واقعی عضویت اجباری (`forced_join_enabled`) و تاگل‌های روش پرداخت، و ثبت خودکار وب‌هوک از ویزارد `/setup`.
- **اجرای هم‌زمان روی Cloudflare Workers + D1 و پل دوطرفه VPS ⇄ Cloudflare**: شامل ورکر داخلی `@subflow/cf-worker`، نصب تک‌دستوری `npm run cf:install` (`infra/cloudflare/install.sh` / `install.ps1`)، جابجایی سریع بین محیط‌ها با `npm run cf:switch -- --to cloudflare|vps` و پل زنده داخل پنل وب در **گزارش و لاگ‌ها ← دیتابیس و بکاپ** ([راهنمای کامل](./docs/fa/CLOUDFLARE.fa.md)). برای اجرای کامل ربات تلگرام و Durable Objects به صورت نیتیو روی کلادفلر نیز مخزن [`gm0682020-hue/subflow-cf`](https://github.com/gm0682020-hue/subflow-cf) در دسترس است.
- **ستاپ اولیه گام‌به‌گام مستقیم از داخل تنظیمات**: چک‌لیست زنده ۶ مرحله‌ای آماده‌سازی فروشگاه (هویت برند، پیشوند کاربری، اتصال پنل‌ها/APIها، کاتالوگ، کارت بانکی، کانال‌ها و تست رایگان) و امکان تغییر زنده نام برند و پیشوند اشتراک بدون نیاز به ویرایش دستی `.env`.
- **موتور انعطاف‌پذیر چند‌پنله و چند-API (`3x-ui`، `SolidLayer`، `PasarGuard` و `Custom REST HTTP`)**:
  - فرم هوشمند اختصاصی برای هر نوع پنل: تنها فیلدها و قابلیت‌های واقعی همان هسته نمایش داده می‌شوند (برای SolidLayer/PasarGuard صرفاً کلید API؛ برای `3x-ui` انتخاب بین Token یا Username/Password + اینباند و Flow اختیاری؛ برای `Custom HTTP` احراز هویت پویا، تعریف اندپوینت‌های عملیاتی، بدنه JSON و Dot-Path Extractor).
  - امکان تعریف **چند سرویس API مستقل از روی یک پنل مشترک** («ساخت API جدید از روی این پنل» با کپی امن اعتبارنامه رمزنگاری‌شده در سرور) به‌همراه **تست زنده مستقیم اندپوینت‌ها** (`Live Endpoint Tester`).
  - **پشتیبانی کامل از OpenAPI v3 پنل صناعی (`3x-ui`)**: کشف خودکار آدرس پایه ساب‌اسکریپشن از `/panel/api/setting/all`، لیست Inboundها از `/panel/api/inbounds/options`، مشاهده IP/HWID و مصرف، ری‌استارت هسته Xray و بکاپ به ربات تلگرام.
- **معماری یکپارچه ربات + مینی‌اپ جمع‌وجور + پنل وب دوزبانه (فارسی/انگلیسی)**: یک هسته تراکنشی مشترک روی TypeScript که همزمان ربات تلگرام (`grammY`)، مینی‌اپ بدون نشت با صفحه خانه خلاصه، تعویض لینک اشتراک، بنر نگهداری و هماهنگی پوسته (`web-miniapp`) و داشبورد مدیریتی راست‌به‌چپ / چپ‌به‌راست با حالت تیره/روشن (`web-admin`) را تغذیه می‌کند.
- **یکپارچگی مالی اتمیک و سامانه اطمینان تحویل (`AssuranceService`)**: استفاده از تراکنش‌های `BEGIN IMMEDIATE` در SQLite WAL، دفتر کل تغییرناپذیر کیف‌پول، چرخش هوشمند استخر کارت‌های بانکی، تایید/رد رسید در کانال خصوصی ادمین و بازیابی خودکار سفارش‌های ناموفق.
- **مینی‌اپ فوق‌سریع با سیاست صفر-نشت (Zero-Leak Stealth)**: فایل‌های استاتیک HTML/JS/CSS پیش از احراز هویت هیچ نام تجاری، کلمه فارسی، نام سرویس‌دهنده یا CDN خارجی ندارند؛ تمام متون و کاتالوگ صرفاً پس از تایید امضای HMAC-SHA256 تلگرام ارسال می‌شوند و توسط `scan-secrets-and-bundles.sh` و CSP سخت‌گیرانه محافظت می‌شوند.

---

## معماری سیستم و مثال‌های عملی

### ۱. توپولوژی لبه (Edge) و جریان ترافیک

```mermaid
flowchart TD
  TGUser["کاربر تلگرام (ربات و مینی‌اپ)"] -->|"Webhook / WebApp"| CF["لبه Cloudflare (SSL Strict و قوانین کش)"]
  AdminOp["مرورگر مدیر"] -->|"HTTPS Admin / Setup"| CF

  CF -->|"سرور ۴۴۳ یا تونل cloudflared"| Nginx["Nginx Reverse Proxy (Brotli/Gzip، Keepalive، CSP سخت‌گیرانه)"]
  Nginx -->|"باندل استاتیک (/)"| MiniApp["web-miniapp (مینی‌اپ بدون نشت)"]
  Nginx -->|"باندل استاتیک (/)"| AdminUI["web-admin (پوسته امن ورود ادمین)"]
  Nginx -->|"/api/* /wh/* /setup"| Server["@subflow/server (Node.js 22 + Hono + grammY)"]

  Server -->|"در صورت تنظیم‌نشدن یا --unlock-setup"| SetupMode["حالت راه‌اندازی (/setup + /api/setup/*)"]
  Server -->|"تراکنش‌های اتمیک WAL"| SQLite[("SQLite WAL + Drizzle ORM")]
  Server -->|"مدار حفاظتی + رمزنگاری AES-256-GCM"| Registry["ProviderRegistry"]

  Registry --> SL["SolidLayer API"]
  Registry --> PG["PasarGuard API"]
  Registry --> SX["MH-Sanaei 3x-ui API"]
```

### ۲. مثال عملی الف — بوت ۱-RTT مینی‌اپ بدون نشت و خرید اتمیک از کیف‌پول

```mermaid
sequenceDiagram
  autonumber
  participant U as کاربر تلگرام
  participant N as لبه Nginx
  participant API as سرور SubFlow
  participant DB as دیتابیس SQLite (BEGIN IMMEDIATE)
  participant P as پنل بالادست (3x-ui / PasarGuard / SolidLayer)

  U->>N: GET https://app.example.com/
  N-->>U: پوسته سبک Preact (صفر بایت متن فارسی یا نام سرویس‌دهنده؛ هش دقیق CSP)
  U->>API: POST /api/miniapp/auth { initData, catalogEtag }
  API->>API: اعتبارسنجی HMAC-SHA256 WebAppData (حداکثر ۳۰۰ ثانیه)
  API-->>U: { token, copy, catalog, config } در یک درخواست (1-RTT)
  U->>API: POST /api/miniapp/orders/wallet { productId, variantId, idempotencyKey }
  API->>DB: BEGIN IMMEDIATE، بررسی موجودی، کسر اتمیک و ثبت سفارش (paid_provisioning)
  DB-->>API: تراکنش نهایی شد (جلوگیری از خرید همزمان تکراری)
  API->>P: ساخت اشتراک با شناسه یکتای sf_<userId>_<orderId>
  P-->>API: دریافت لینک اشتراک + حجم و تاریخ انقضا
  API->>DB: تکمیل سفارش و ذخیره اشتراک در دیتابیس
  API-->>U: نمایش لینک + QR کد + ارسال خودکار در تلگرام
```

### ۳. مثال عملی ب — بازیابی هوشمند و ایمن با `AssuranceService`

فرض کنید کاربر `#104` اشتراک ۳۰ گیگابایتی (`سفارش #88`) می‌خرد؛ کیف‌پول اتمیک کسر می‌شود اما پنل بالادست اکانت `sf_104_88` را ساخته و پیش از رسیدن پاسخ HTTPS، ارتباط قطع می‌شود:
۱. سفارش `#88` با وضعیت `paid_provisioning` / `paid_provisioning_failed` ذخیره می‌شود تا نه پول کاربر بسوزد و نه وجه بی‌دلیل بازگردد.
۲. هنگام اجرای `AssuranceService` (خودکار در پس‌زمینه یا دستی از پیشخوان مدیریت):
   - ابتدا سلامت (`healthCheck`) همان پنل مقصد بررسی می‌شود تا پنل ازکارافتاده دوباره فشار نگیرد.
   - سپس پیش از هر ساخت جدید، وجود کلاینت با شناسه قطعی `sf_104_88` روی پنل استعلام (`getSubscriptionStatus`) می‌شود.
   - اگر اکانت **قبلاً روی پنل ساخته شده باشد**، `AssuranceService` از ساخت اکانت تکراری خودداری کرده، لینک موجود را در دیتابیس ثبت و همراه QR کد به تلگرام کاربر ارسال می‌کند.
   - اگر پنل `404` برگرداند و در حال حاضر سالم باشد، ساخت اکانت با شناسه یکسان تکرار و بلافاصله تحویل می‌شود.

### ۴. مثال عملی ج — نگاشت یکپارچه پنل‌ها (`VpnProviderAdapter`) و ۳x-ui صناعی

| سرویس‌دهنده | کلید اتصال در محصول | رفتار هنگام تمدید | امکانات اختصاصی پنل |
| :--- | :--- | :--- | :--- |
| **`solidlayer`** | `services: number[]` | ساخت کانفیگ جایگزین (حفظ تاریخچه `superseded_by`) | آمار نماینده، بازصدور لینک (`revokeSubscriptionLink`) |
| **`pasargad`** | `group_ids: number[]` | افزایش حجم و روز روی همان لینک اشتراک | وضعیت اولیه (`active` / `on_hold`)، سقف `hwid_limit`، سیاست ریست و مهلت مازاد |
| **`sanaei` (`3x-ui`)** | `inbound_ids: number[]` | ریست مصرف + `POST /panel/api/clients/update/{email}` با حفظ `subId` | کشف خودکار `subURI` از `/setting/all`، لیست و پاک‌سازی IPها، مسدود/حذف دستگاه‌های HWID، `usageHistory`، ری‌استارت هسته Xray، ارسال بکاپ به ربات پنل، `limit_ip`، `limit_hwid`، `group`، `flow` و `auto_reset_days` |

### ۵. ساختار پوشه‌های پروژه

| مسیر | مسئولیت |
| :--- | :--- |
| [`packages/server/`](./packages/server/) | هسته Hono، ربات grammY، اسکیمای SQLite WAL و مایگریشن‌های `0000`–`0014`، آداپتورهای پنل (`solidlayer`، `pasargad`، `sanaei`، `custom_http`)، `AssuranceService`، روتر `/setup` و پل مهاجرت کلادفلر |
| [`packages/cf-worker/`](./packages/cf-worker/) | ورکر لبه Cloudflare Workers + D1 (`@subflow/cf-worker`) با همخوانی کامل API پنل مدیریت و مینی‌اپ |
| [`packages/web-miniapp/`](./packages/web-miniapp/) | مینی‌اپ بدون نشت تلگرام با Preact و فونت WOFF2 بومی `Vazirmatn` |
| [`packages/web-admin/`](./packages/web-admin/) | پنل مدیریت وب دوزبانه با چارت‌های SVG، گزارش‌های مالی، پرونده ۳۶۰ درجه، پایش پنل‌ها و پل انتقال VPS ⇄ Cloudflare |
| [`tools/configure/`](./tools/configure/) | ویزارد پیکربندی ترمینال با تست زنده ربات تلگرام و پنل‌ها (از جمله ۳x-ui) |
| [`tools/provision/`](./tools/provision/) | ویزارد تنظیم DNS، SSL، Cache Rules و Cloudflare Tunnel (`cloudflared`) |
| [`tools/doctor/`](./tools/doctor/) | ابزار عیب‌یابی غیرتهاجمی محیط، مجوزها، دیتابیس و اتصال پنل‌ها |
| [`scripts/`](./scripts/) | اسکریپت نصب جامع (`install.sh` / `install.ps1`) و اسکریپت‌های کمکی راه‌اندازی و عیب‌یابی |
| [`infra/`](./infra/) | قالب‌های Nginx با CSP سخت‌گیرانه، سرویس‌ها و تایمرهای systemd، بکاپ آنلاین SQLite، اسکنر نشت باندل و ابزارهای استقرار و سوییچ کلادفلر ([`infra/cloudflare/`](./infra/cloudflare/)) |
| [`docs/`](./docs/) | مستندات دوزبانه: نصب ([FA](./docs/fa/INSTALL.fa.md) / [EN](./docs/INSTALL.md))، کلادفلر ([FA](./docs/fa/CLOUDFLARE.fa.md) / [EN](./docs/CLOUDFLARE.md))، شبکه ([FA](./docs/fa/NETWORKING.fa.md) / [EN](./docs/NETWORKING.md))، پنل ([FA](./docs/fa/ADMIN_GUIDE.fa.md) / [EN](./docs/ADMIN_GUIDE.md)) و امنیت ([FA](./docs/fa/SECURITY.fa.md)) |

---

## معماری امنیتی و پایگاه‌داده

- **تراکنش‌های `BEGIN IMMEDIATE` روی SQLite WAL**: حذف کامل خطاهای Race Condition در کسر کیف‌پول، ثبت سفارش، استفاده از کد تخفیف و تایید رسید. جدول `audit_logs` دارای Triggerهای SQL تغییرناپذیر است.
- **مقابله با SSRF و جعل IP**: تابع `isSafeProviderHttpUrl` آدرس‌های شبکه داخلی (RFC 1918)، `127.0.0.0/8`، متادیتای ابری (`169.254.0.0/16`)، IPv6 ULA و دامنه‌های `.local` / `.internal` را مسدود می‌کند.
- **سخت‌سازی وب‌هوک و پنل مدیریت**: مسیر مخفی وب‌هوک + هدر `X-Telegram-Bot-Api-Secret-Token` در زمان ثابت؛ رمزنگاری `scrypt` + احراز هویت دو مرحله‌ای TOTP (RFC 6238)، کوکی `HttpOnly; SameSite=Strict`، اعتبارسنجی `Origin` و `X-CSRF-Token`.
- **اجرای هم‌زمان روی یک سرور با `3x-ui` و `PasarGuard` + آپدیت از داخل پنل**: انتخاب خودکار پورت آزاد (`3000..3099`)، جلوگیری از تداخل `default_server` و `real_ip_header` در Nginx، حفظ سایت‌های از پیش موجود دامنه اصلی و پورت‌های `2053`/`2096`/`8000`/`8443`، پشتیبانی اختیاری از `ALLOW_LOCAL_PANEL_LOOPBACK=true` و نمایش نسخه (`v1.2.1`) و دکمه ارتقای امن `systemd` در تب «ستاپ اولیه».

---

## مشخصات فنی و پیش‌نیازها

| لایه | فناوری | سقف منابع هدف |
| :--- | :--- | :--- |
| **هسته سرور** | Node.js `>= 22.0.0` (تک‌پردازش) | مصرف رم زیر `200 MB` (`MemoryMax=450M`) |
| **وب و ربات** | Hono `4.7+` + `grammy` `1.48+` + `undici` `8.14+` | بوت ۱-RTT در مینی‌اپ |
| **دیتابیس** | SQLite WAL (`better-sqlite3` `11.8+` + `drizzle-orm` `0.40+`) | قفل نوشتن اتمیک `BEGIN IMMEDIATE` |
| **فرانت‌اند** | Preact `10.26+` + Vite `6.2+` + فشرده‌سازی `.br` / `.gz` | فونت بومی `Vazirmatn` (`400–700`, WOFF2 آفلاین) |
| **امنیت و اعتبارسنجی** | Zod `3.24+` + `scrypt` + AES-256-GCM + TOTP | صفر نشت کلید در باندل و لاگ |

---

## عیب‌یابی، بیلد و رفع مشکلات رایج

```bash
# اجرای بررسی تایپ TypeScript در تمام ورک‌اسپیس‌ها (سرور و ورکر کلادفلر)
npm run typecheck
npm run typecheck --workspace=@subflow/cf-worker

# بیلد کامل، بیلد باندل کلادفلر، بررسی هش‌های CSP و اسکن نشت باندل و سکرت‌ها
npm run build
npm run cf:build
node infra/scripts/emit-csp-hashes.mjs --check
bash infra/scripts/scan-secrets-and-bundles.sh

# بررسی جامع سلامت نصب زنده
./scripts/doctor.sh
```

| نشانه | علت احتمالی | راه‌حل |
| :--- | :--- | :--- |
| سرور در `[Setup Mode]` بالا آمده است | مقادیر الزامی `.env` هنوز تنظیم نشده‌اند | توکن را از فایل `.setup-token` بخوانید، صفحه `/setup` را باز کرده و با فرم ورود توکن (`POST /api/setup/auth`) وارد شوید یا `./scripts/configure.sh` را اجرا کنید |
| آدرس `/setup` خطای `404` می‌دهد | تنظیمات قفل شده‌اند (رفتار امنیتی عادی) | در صورت نیاز عمدی به تغییر، `./scripts/install.sh --unlock-setup` بزنید |
| ورود پنل مدیریت خطای `403 INVALID_ORIGIN` می‌دهد | عدم تطابق `PANEL_DOMAIN` یا دسترسی بدون HTTPS در حالت `production` | مقدار دقیق `PANEL_DOMAIN` را در `.env` چک و روی HTTPS بررسی کنید |
| اسکن `scan-secrets-and-bundles.sh` خطای CSP می‌دهد | پس از بیلد جدید، هش `<style>` مینی‌اپ تغییر کرده است | دستور `node infra/scripts/emit-csp-hashes.mjs --write` را اجرا و کانفیگ Nginx را همگام کنید |

---

## آمار نصب و انتشار

تعداد نصب‌ها و دانلودهای ثبت‌شده به‌صورت شفاف در فایل [`docs/stats/installs.json`](./docs/stats/installs.json) نگهداری می‌شود و هم در نشان‌های بالای صفحه و هم در پنل ادمین (**تنظیمات ← ستاپ اولیه ← وضعیت نسخه و به‌روزرسانی**) نمایش داده می‌شود:
- **گردآوری خودکار گیت‌هاب (`.github/workflows/install-stats.yml`)**: اسکریپت [`tools/metrics/update-install-stats.mjs`](./tools/metrics/update-install-stats.mjs) روزانه و هنگام انتشار هر Release اجرا شده و مجموع دانلود Releaseها را همراه با آمار تجمعی Cloneهای روزانه (در صورت تنظیم سکرت `TRAFFIC_TOKEN` در ریپو) محاسبه می‌کند.
- **شمارنده اختیاری بدون اطلاعات شخصی**: در صورت استقرار [`infra/cloudflare/install-counter-worker.js`](./infra/cloudflare/install-counter-worker.js) روی Cloudflare Workers همراه با `INSTALL_STATS_KV` و تنظیم `SUBFLOW_TELEMETRY_URL` / `SUBFLOW_COUNTER_URL`، نصب‌های جدید بدون ذخیره IP خام شمرده می‌شوند. بدون تنظیم این آدرس هیچ درخواست خارجی ارسال نمی‌شود و با `--no-telemetry` (یا `SUBFLOW_NO_TELEMETRY=1`) نیز قابل غیرفعال‌سازی است.

---

<p align="center">
  <strong>سازنده و توسعه‌دهنده: mamad pour (<a href="https://github.com/gm0682020-hue">@gm0682020-hue</a>)</strong><br />
  <a href="https://t.me/A_leff">💬 ارسال پیام مستقیم به سازنده در تلگرام (@A_leff)</a>
</p>
