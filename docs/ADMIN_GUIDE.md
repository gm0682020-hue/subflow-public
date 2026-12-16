# SubFlow Web Admin Control Panel Guide (`docs/ADMIN_GUIDE.md`)

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (fa/ADMIN_GUIDE.fa.md)**](./fa/ADMIN_GUIDE.fa.md)

This guide covers every section of the SubFlow Web Admin Panel (`panel.example.com`) and Telegram command center (`/admin`). A searchable live version is also built into the **Docs & Guide** tab inside the panel.

---

## 1. Initial Setup, Bilingual UI & Updates (`Settings -> 1. Initial Setup & 2. Panels & APIs`)

- **6-Step Launch Readiness Checklist:** Tracks brand identity, panel/API connectivity, active catalog products, bank cards, Telegram channels, and free trial readiness.
- **Live Brand & Identity Settings:** Configure short brand name (`SubFlow` by default), panel title, subscription username prefix (`USERNAME_PREFIX`), and Telegram support/cooperation handles without restarting the server.
- **Bilingual Web Admin (`Persian RTL` / `English LTR`):** Switch instantly via the topbar **`EN / فارسی`** button or from Settings; `dir`, 6-group menus, tables, SVG charts, and notifications update immediately with offline `Vazirmatn` (`400–700`, `tabular-nums`) and custom brand artwork.
- **System Version & Safe Updater (`v1.2.1`):** Displays the installed version, checks official GitHub releases and upstream commits, triggers privilege-separated 1-click updates via `systemd.path` (`subflow-update.service`) with automatic SQLite backup, or provides the canonical CLI command:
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
- **Receipts Review & Instant Delivery (`Receipts`):** Inspect bank receipt images with zoom/rotation/lightbox, instant-delivery enforcement (`Auto-Revoke` with non-negative `fraud_clawback` or `Soft Reject`), duplicate SHA-256 badges, full-amount approvals, or partial adjustments.
- **Transactions, Financial Reports & Catalog:** Immutable `wallet_transactions` ledger with `CSV` export, dedicated Financial Reports breakdown, plus a Catalog profit-margin calculator, 1-click 30d preset plans, and bulk tariff multiplier with before/after preview.
- **Database, Backups & Cloudflare Migration Bridge:** Live SQLite table/index sizes, WAL metrics, online `.backup` + `PRAGMA integrity_check`, manual `.db`/`.gz` upload restore, Telegram archive delivery, and interactive **Cloudflare ↔ VPS Migration Bridge** (D1 SQL export/import and direct push/pull sync).

---

## 4. Customers, Subscriptions, Referrals & Bot Customization

- **360° User Command Drawer (`Users & Configs`, `Ctrl+K`):** Click any user across tables to review/enforce receipts, toggle/reset/resend configs, roll back renewals, adjust wallets, gift subscriptions, promote/demote Telegram admins, or message them directly.
- **Referrals (`Referrals`):** Toggle referral program, set global commission rate (`0–100%`), assign per-user overrides, and choose first-receipt or all-receipts commission mode (deferred until final receipt approval).
- **Full Editable Bot & Mini App Texts (`Bot Texts`) & Enforced Toggles:** Search, filter by category, and customize 28+ customer-facing bot messages (welcome, card payment, forced-join prompts, trials, receipts, reminders, disabled payment notices, menu buttons, currency label) with 1-click Reset-to-Default (`↺`), plus enforced `forced_join_enabled`, `payment_card_to_card_enabled`, and `payment_wallet_enabled` toggles.
- **Marketing & Promos:** Scoped promo codes (user, referrer, first order, product) and Telegram HTML campaign broadcaster with safe AST preview.

---

## 5. Channel-Based Review & Telegram `/admin`

- **Channel-Only Receipt Queue:** New customer receipts go strictly to your verified alerts/archive channel with inline Approve, Reject, Reject-with-Reason, and Adjust-Amount actions.
- **Telegram `/admin` Hub:** Quick access to P&L stats, failed order assurance retries, user lookup/gift/ban, referral percentage updates, panel kill switches, and online DB backups.
