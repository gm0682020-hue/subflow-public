# راهنمای گام‌به‌گام انتقال و اجرای SubFlow روی کلادفلر (Workers + D1) و بازگشت به VPS

این راهنما مسیر عملی و تست‌شده برای:
1. ترجمه دیتابیس SQLite نسخه VPS (`app.db`) به دیتابیس Cloudflare D1 (`subflow-db`)
2. استقرار کامل پنل مدیریت و مینی‌اپ روی Cloudflare Workers + Workers Static Assets
3. مسیر معکوس (تبدیل دیتابیس Cloudflare D1 به فایل استاندارد `app.db` برای بازگشت کامل به VPS)

---

## پیش‌نیازها (یک‌بار تنظیم)

یک API Token کلادفلر با دسترسی‌های زیر از داشبورد Cloudflare بسازید:
- `Account -> D1 -> Edit`
- `Account -> Workers Scripts -> Edit`
- `Account -> Workers KV Storage -> Edit` (اختیاری)
- `Account -> Account Settings -> Read`

متغیرهای محیطی را تنظیم کنید:
```bash
export CLOUDFLARE_API_TOKEN="your_cf_api_token"
export CLOUDFLARE_ACCOUNT_ID="your_cf_account_id"
```
(در ویندوز PowerShell از `$env:CLOUDFLARE_API_TOKEN="..."` و `$env:CLOUDFLARE_ACCOUNT_ID="..."` استفاده کنید.)

**نکته امنیتی مهم در مهاجرت از VPS به کلادفلر:**
رمزهای پنل‌های بالادست (`provider_instances.credentials_enc`) با کلید `APP_ENCRYPTION_KEY` رمزگذاری شده‌اند. اگر می‌خواهید پنل‌های ثبت‌شده روی VPS بلافاصله روی کلادفلر بدون نیاز به ورود مجدد رمزها کار کنند، **حتماً همان مقدار `APP_ENCRYPTION_KEY` فایل `/etc/subflow/.env` سرور VPS را قبل از اجرای اسکریپت استقرار در محیط خود ست کنید** (همراه با `ADMIN_SESSION_SECRET` و `MINIAPP_JWT_SECRET`).

---

## سناریو اول: انتقال دیتابیس و پنل از VPS به کلادفلر

### مرحله ۱: تهیه اسنپ‌شات امن از دیتابیس و رسیدهای VPS
روی کامپیوتر خودتان از دیتابیس VPS یک کپی آنلاین امن بگیرید:
```bash
ssh root@your-vps "sqlite3 /var/lib/subflow/app.db '.backup /tmp/subflow-export.db'"
scp root@your-vps:/tmp/subflow-export.db ./subflow-vps.db
scp -r root@your-vps:/var/lib/subflow/receipts ./vps-receipts   # اختیاری: انتقال تصاویر رسیدها
```

### مرحله ۲: ترجمه دیتابیس به فرمت D1 (تست یا خروجی SQL)
اگر فقط می‌خواهید فایل SQL آماده D1 بسازید (بدون اعمال مستقیم):
```bash
node infra/cloudflare/scripts/sqlite-to-d1.mjs \
  --db ./subflow-vps.db \
  --receipts-dir ./vps-receipts \
  --out ./subflow-d1-dump.sql
```
و برای اعمال مستقیم روی دیتابیس `subflow-db` در کلادفلر:
```bash
node infra/cloudflare/scripts/sqlite-to-d1.mjs \
  --db ./subflow-vps.db \
  --receipts-dir ./vps-receipts \
  --apply \
  --database-name subflow-db
```
این اسکریپت تمام ۲۵ جدول SubFlow را به ترتیب کلیدهای خارجی (`FOREIGN KEY`) و با رعایت محدودیت‌های D1 (بدون `BEGIN TRANSACTION`/`sqlite_sequence` ناسازگار و با انکد امن رشته‌های چندخطی) به D1 منتقل می‌کند و تصاویر رسیدها (تا ۹۰۰ کیلوبایت) را نیز در جدول `cf_receipt_blobs` ذخیره می‌نماید.

### مرحله ۳: استقرار کامل با یک دستور روی کلادفلر
می‌توانید مرحله ۲ و استقرار کل فرانت‌اند + ورکر را یک‌جا با اسکریپت کامل انجام دهید:
```bash
node infra/cloudflare/scripts/deploy-cloudflare.mjs \
  --from-sqlite ./subflow-vps.db \
  --receipts-dir ./vps-receipts \
  --worker-name subflow-panel \
  --database-name subflow-db
```
*(اگر دیتابیس خالی است و می‌خواهید با ادمین اولیه بالا بیاید، به‌جای `--from-sqlite` از `--admin-user admin --admin-pass "StrongPass#2026"` استفاده کنید.)*

اسکریپت به‌صورت خودکار:
1. `@subflow/web-miniapp`، `@subflow/web-admin` و `@subflow/cf-worker` را بیلد می‌کند.
2. دیتابیس D1 را در کلادفلر می‌سازد یا پیدا می‌کند، اسکیمای ۱۵ مایگریشن (`0000` تا `0014`) و داده‌ها را وارد می‌کند.
3. فایل‌های استاتیک (`/assets/*`، پوسته پنل و مینی‌اپ) را در **Workers Static Assets** آپلود می‌کند.
4. ورکر را با بایندینگ `DB` و `observability` کامل (Logs + Traces) مستقر می‌کند، سکرت‌ها را ست کرده و آدرس `https://<worker>.<subdomain>.workers.dev/panel` را برمی‌گرداند.

### مرحله ۴ (در زمان تصمیم به مهاجرت دائمی): اتصال دامنه و تلگرام
هنگامی که تست‌ها روی `workers.dev` تایید شد و خواستید همه‌چیز را به کلادفلر منتقل کنید:
- در Cloudflare Dashboard -> Worker -> **Settings -> Domains & Routes** دامنه `panel.domain.com` و `app.domain.com` را متصل کنید و `--panel-domain` / `--miniapp-domain` را ست کنید.
- اگر ربات تلگرام را نیز روی کلادفلر می‌برید، سکرت `TELEGRAM_BOT_TOKEN` را روی Worker ست کرده و وب‌هوک را به آدرس Worker منتقل کنید (تا پیش از آن، ربات می‌تواند روی VPS باقی بماند و تداخلی ایجاد نخواهد شد).

---

## سناریو دوم (برعکس): بازگشت کامل از کلادفلر D1 به VPS (`app.db`)

هر زمان بخواهید تمام داده‌ها، کاربران، سفارش‌ها، تنظیمات و رسیدهایی که در کلادفلر تغییر کرده‌اند را دقیقاً به سرور VPS برگردانید:

### مرحله ۱: ترجمه و دریافت خروجی از Cloudflare D1 به فایل SQLite استاندارد
```bash
node infra/cloudflare/scripts/d1-to-sqlite.mjs \
  --database-name subflow-db \
  --out ./restored-from-cf.db \
  --receipts-dir ./restored-receipts
```
*(همچنین اگر فایل `.sql` را قبلاً با `wrangler d1 export subflow-db --remote --output=dump.sql` گرفته‌اید، می‌توانید به‌جای API از `--sql-file ./dump.sql` استفاده کنید.)*

این اسکریپت:
- از طریق D1 Export API کل دیتابیس کلادفلر را استخراج می‌کند.
- فایل `restored-from-cf.db` را می‌سازد، تصاویر `cf_receipt_blobs` را دوباره به فایل‌های واقعی در `./restored-receipts` تبدیل می‌کند، جداول کمکی کلادفلر را پاک می‌کند تا اسکیما ۱۰۰٪ منطبق با VPS باشد، و `PRAGMA foreign_key_check` و `PRAGMA integrity_check` را اجرا می‌نماید.

### مرحله ۲: بازگردانی روی VPS (دو روش)
- **روش ساده (از داخل پنل وب VPS):** به بخش **تنظیمات و سیستم -> گزارش و لاگ‌ها / دیتابیس و بکاپ** در پنل VPS بروید و فایل `restored-from-cf.db` را مستقیماً در بخش **آپلود فایل بکاپ دستی** بارگذاری کنید.
- **روش مستقیم SSH روی سرور:**
  ```bash
  scp ./restored-from-cf.db root@your-vps:/tmp/restored-from-cf.db
  scp -r ./restored-receipts/* root@your-vps:/var/lib/subflow/receipts/
  ssh root@your-vps "systemctl stop subflow && cp /var/lib/subflow/app.db /var/backups/subflow/pre-cf-restore.db && mv /tmp/restored-from-cf.db /var/lib/subflow/app.db && chown subflow:subflow /var/lib/subflow/app.db && systemctl start subflow"
  ```
