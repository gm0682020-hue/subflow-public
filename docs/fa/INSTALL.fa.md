# راهنمای نصب، راه‌اندازی و ارتقا (`docs/fa/INSTALL.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English (INSTALL.md)**](../INSTALL.md)

این راهنما تمام پیش‌نیازهای پیش از نصب، روش‌های نصب خودکار روی لینوکس و ویندوز، نصب دستی، هم‌زیستی روی سرور مشترک (`3x-ui` و `PasarGuard`)، ارتقا و حذف سرویس را توضیح می‌دهد.

---

## ۱. پیش‌نیازهای پیش از نصب

پیش از اجرای اسکریپت روی سرور، موارد زیر را آماده کنید:

1. **ساخت ربات تلگرام در [`@BotFather`](https://t.me/BotFather)**
   - دستور `/newbot` را بزنید، نام نمایشی و نام کاربری (`*_bot`) انتخاب کنید و توکن ربات (`TELEGRAM_BOT_TOKEN`) را ذخیره کنید.
   - دکمه ورود به فروشگاه (`WebApp`) پس از راه‌اندازی اولیه به‌صورت خودکار با عنوان قابل ویرایش شما تنظیم می‌شود.
2. **شناسه عددی ادمین و کانال‌های تلگرام (اختیاری در لحظه نصب)**
   - شناسه عددی تلگرام خود را برای `ADMIN_IDS` یا `BOOTSTRAP_ADMIN_TELEGRAM_ID` آماده کنید.
   - در صورت استفاده از بایگانی رسیدها و کانال هشدارها، دو کانال خصوصی بسازید، ربات را با دسترسی **ارسال پیام (Post Messages)** مدیر کنید و شناسه عددی (`-100...`) آن‌ها را در تنظیمات پنل ثبت و تایید کنید.
3. **دامنه و تنظیم DNS در کلادفلر**
   - دامنه‌های مورد نظر (مثلاً `example.com`، `app.example.com` برای مینی‌اپ و `panel.example.com` برای پنل مدیریت) را به IP سرور متصل کنید یا از ابزار `scripts/provision.sh` کمک بگیرید.
4. **توکن کلادفلر با دسترسی محدود (اختیاری برای `scripts/provision.*`)**
   - در صورت استفاده از اتوماسیون DNS/Tunnel، یک توکن کلادفلر با دسترسی‌های `Zone:Read`، `DNS:Edit`، `Zone Settings:Edit` و `Cache Rules:Edit` (و در صورت نیاز به تونل، `Cloudflare Tunnel:Edit`) بسازید.

---

## ۲. نصب بر اساس سیستم‌عامل

### الف) سرور لینوکس (Ubuntu 22.04 / 24.04 / 26.04 و Debian 12+)

**نصب تک‌دستوری پیشنهادی:**

```bash
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh | sudo bash
```

**یا کلون و اجرای مستقیم:**

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git /opt/subflow
cd /opt/subflow
chmod +x scripts/*.sh infra/scripts/*.sh
sudo ./scripts/install.sh --mode vps
```

در حالت `--setup-web` می‌توانید واردکردن اطلاعات تکمیلی را به صفحه امن وب (`/setup`) بسپارید و با توکن ذخیره‌شده در فایل `.setup-token` وارد شوید؛ پس از ذخیره، `/setup` به‌صورت خودکار قفل (`404`) می‌شود.

### ب) نصب محلی روی لینوکس یا macOS

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git subflow
cd subflow
chmod +x scripts/*.sh infra/scripts/*.sh
./scripts/install.sh --mode local
npm start
```

### پ) ویندوز ۱۰ / ۱۱ (PowerShell)

```powershell
git clone https://github.com/gm0682020-hue/subflow-public.git subflow
cd subflow
.\scripts\install.ps1
npm start
```

---

## ۳. نصب دستی گام‌به‌گام

```bash
npm ci
npm run build
node infra/scripts/emit-csp-hashes.mjs --write
cp .env.example .env && chmod 600 .env
npm run configure
npm run db:migrate
npm run db:seed
npm run doctor
npm start
```

---

## ۴. هم‌زیستی روی سرور مشترک (`3x-ui` و `PasarGuard`)

هنگام نصب SubFlow روی سروری که از قبل `3x-ui`، `PasarGuard` یا سایت Nginx دیگری روی آن اجراست:
- اسکریپت نصب به‌طور خودکار بازه پورت `3000..3099` را بررسی می‌کند و یک پورت آزاد برای `PORT` انتخاب می‌کند.
- فایل `99-subflow-catchall.conf` تنها در صورتی فعال می‌شود که هیچ `default_server` فعالی از قبل وجود نداشته باشد؛ تنظیمات دامنه اصلی و پورت‌های پنل‌ها (`2053`، `2096`، `8000`، `8443`) دست‌نخورده باقی می‌مانند.
- اگر پنل بالادست روی همان سرور و آدرس `127.0.0.1` اجراست، در `.env` مقدار `ALLOW_LOCAL_PANEL_LOOPBACK=true` را فعال و سرویس `subflow` را ری‌استارت کنید.

---

## ۵. ارتقا و حذف سرویس

### ارتقای امن
```bash
sudo bash /opt/subflow/scripts/install.sh --upgrade --env-file /etc/subflow/.env
```

### حذف سرویس‌ها (با حفظ دیتابیس و بکاپ‌ها)
```bash
sudo bash /opt/subflow/scripts/install.sh --uninstall
```
