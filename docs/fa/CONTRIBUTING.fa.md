# مشارکت در توسعه SubFlow (`docs/fa/CONTRIBUTING.fa.md`)

> **زبان / Language:** **🇮🇷 فارسی** | [**🇬🇧 English (CONTRIBUTING.md)**](../../CONTRIBUTING.md)

از مشارکت، گزارش خطا و بهبود آداپتورها در پروژه SubFlow استقبال می‌کنیم.

## راه‌اندازی محیط توسعه محلی

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git
cd subflow-public
npm ci
cp .env.example .env
npm run typecheck
npm run build
```

## استانداردهای کیفیت پیش از ارسال Pull Request

1. همیشه روی یک برنچ مجزا (`feat/...`، `fix/...`، `docs/...`) کار کنید و مستقیم روی `main` کامیت نزنید.
2. از قالب Conventional Commits (`feat(scope): summary` یا `fix(scope): summary`) استفاده کنید.
3. پیش از ارسال تغییرات، اجرای موفق دستورات زیر الزامی است:
   - `npm run typecheck`
   - `npm run build`
   - `npm test`
   - `npm run scan` (`bash infra/scripts/scan-secrets-and-bundles.sh`)
4. فایل‌های استاتیک فرانت‌اند (`packages/web-admin` و `packages/web-miniapp`) پیش از احراز هویت نباید حاوی هیچ متن فارسی، نام برند یا نام پروتکل/پنل باشند.

## گزارش موارد امنیتی

لطفاً آسیب‌پذیری‌های امنیتی را به‌جای ثبت Issue عمومی، به‌صورت خصوصی مطابق راهنمای [`SECURITY.fa.md`](./SECURITY.fa.md) (یا [`SECURITY.md`](../../SECURITY.md)) گزارش دهید.
