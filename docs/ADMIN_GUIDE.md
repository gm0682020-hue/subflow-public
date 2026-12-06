# SubFlow Web Admin Control Panel Guide (`docs/ADMIN_GUIDE.md`)

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (fa/ADMIN_GUIDE.fa.md)**](./fa/ADMIN_GUIDE.fa.md)

This guide covers every section of the SubFlow Web Admin Panel (`panel.example.com`) and Telegram command center (`/admin`). A searchable live version is also built into the **Docs & Guide** tab inside the panel.

---

## 1. Initial Setup, Bilingual UI & Updates (`Settings -> 1. Initial Setup & 2. Panels & APIs`)

- **6-Step Launch Readiness Checklist:** Tracks brand identity, panel/API connectivity, active catalog products, bank cards, Telegram channels, and free trial readiness.
- **Live Brand & Identity Settings:** Configure short brand name (`SubFlow` by default), panel title, subscription username prefix (`USERNAME_PREFIX`), and Telegram support/cooperation handles without restarting the server.
- **Bilingual Web Admin (`Persian RTL` / `English LTR`):** Switch instantly via the topbar **`EN / فارسی`** button or from Settings; `dir`, menus, tables, charts, and notifications update immediately.
- **System Version & Safe Updater (`v1.0.0`):** Displays the installed version, checks official GitHub releases, triggers privilege-separated 1-click updates via `systemd.path` (`subflow-update.service`) with automatic SQLite backup, or provides the canonical CLI command:
  `sudo bash /opt/subflow/scripts/install.sh --upgrade --env-file /etc/subflow/.env`

---

## 2. Multi-Panel & Custom REST API Engine (`Panels & APIs`)

- **Capability-Driven Panel Forms:**
  - **SolidLayer & PasarGuard:** Displays only required API key / JWT and provider-specific plan parameters.
  - **MH-Sanaei (`3x-ui`):** Supports token or username/password auth, auto-discovers `subURI` (`/panel/api/setting/all`), and lists inbound options (`/panel/api/inbounds/options`).
  - **Custom HTTP (`custom_http`):** Supports custom auth modes (`bearer`, header, query, Basic, or token/cookie login), endpoint templates, and dot-path extractors with SSRF/redirect guards.
- **Multi-API Cloning & Live Probe:** Spawn multiple independent API profiles from a shared panel (server-side AES-256-GCM credentials) and test relative endpoints live right inside Settings or Panels.

---

## 3. Overview, P&L Analytics & Financial Controls

- **Comprehensive Revenue & P&L:** Tracks gross revenue, estimated upstream cost (`costPriceToman`), promo discounts, referral commissions, and net profit margin, with an option to exclude internal Telegram-admin test purchases.
- **Receipts Review (`Receipts`):** Inspect bank receipt images with zoom/rotation/lightbox, approve full amounts, adjust underpayments, or reject with canned/custom reasons.
- **Transactions (`Transactions`) & Catalog (`Catalog`):** Immutable `wallet_transactions` ledger with `CSV` export, plus a bulk tariff multiplier with before/after preview.
- **Database & Backup Inspector:** Live SQLite table/index sizes, WAL metrics, online `.backup` + `PRAGMA integrity_check`, direct download, and Telegram archive delivery.

---

## 4. Customers, Subscriptions, Referrals & Bot Customization

- **Users & Configs:** Advanced filtering, bulk wallet/renewal/sync actions, link revocation, and traffic resets.
- **Referrals (`Referrals`):** Toggle referral program, set global commission rate (`0–100%`), assign per-user overrides, and choose first-receipt or all-receipts commission mode.
- **Customizable Bot & Mini App Texts & Buttons (`Bot Texts`):** Customize welcome, card payment, support, cooperation, replacement-renewal warning, Mini App launch button label, and all 10 main menu button labels — every field ships with clean SubFlow defaults and inline default examples.
- **Marketing & Promos:** Scoped promo codes (user, referrer, first order, product) and Telegram HTML campaign broadcaster with safe AST preview.

---

## 5. Channel-Based Review & Telegram `/admin`

- **Channel-Only Receipt Queue:** New customer receipts go strictly to your verified alerts/archive channel with inline Approve, Reject, Reject-with-Reason, and Adjust-Amount actions.
- **Telegram `/admin` Hub:** Quick access to P&L stats, failed order assurance retries, user lookup/gift/ban, referral percentage updates, panel kill switches, and online DB backups.
