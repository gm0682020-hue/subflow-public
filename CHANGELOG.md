# Changelog

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/CHANGELOG.fa.md)**](./docs/fa/CHANGELOG.fa.md)

All notable changes to SubFlow are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [1.2.1] - 2026-12-16

### Added
- **Full Editable Telegram Bot Texts & Enforced Toggles:** Exposed 28+ customer-facing Telegram bot strings in `bot_texts` (`shop_prompt`, `forced_join_*`, `payment_methods_disabled`, `trial_*`, `wallet_*`, `renew_*`, `subscriptions_empty`, `apps_prompt`, `guides_prompt`, `delivery_default_caption`, `receipt_*`, `reminder_*`, `banned_notice`), added category pills, live search filtering, and 1-click Reset-to-Default (`↺`) buttons in Settings, enforced `forced_join_enabled` with a recheck callback + 15s TTL cache, enforced `payment_card_to_card_enabled` and `payment_wallet_enabled`, and replaced hardcoded currency labels with `currency_label`.
- **Enterprise Visuals, Custom Artwork & Unified Workflows:** Integrated bespoke brand emblem, overview hero banner, and panel cluster illustrations (`src/assets/*`) with stroke SVG icons (`Icon.tsx`), unified `UsersTab` row clicks into the 5-tab `UserCommandDrawer` (with Telegram Admin promote/demote), added Catalog net-profit margin column, live margin calculator + preset pills, custom builder sample quote, 1-click 30d preset plans, Select All/Clear/Reload panel options, and 3-step numbered Panel setup cards.
- **Embedded `@subflow/cf-worker` D1 Edge Panel & VPS ↔ Cloudflare Switcher:** Completed API parity in `packages/cf-worker` (`Drizzle` + Cloudflare D1 + Static Assets), added 1-command installer/switcher CLIs (`npm run cf:install` via `infra/cloudflare/install.{sh,ps1}`, `npm run cf:switch -- --to cloudflare|vps`), and embedded the interactive **Cloudflare ↔ VPS Migration Bridge** directly inside Web Admin **Audit & Logs -> Database & Backups** (`/api/admin/system/migration/*`) for D1 SQL export/import and live direct push/pull sync.

### Fixed
- **RTL/BiDi, Progress Bars & Non-Blocking Admin Loading:** Fixed `<SvgProgressBar />` `preserveAspectRatio="none"` edge-to-edge rendering, isolated `@username` / `#id` and traffic `UsagePair` (`X از Y گیگ`) from RTL BiDi reversal, fixed `byProvider` progress bar to track traffic utilization, consolidated `UsersTab` columns to prevent clipping, added non-blocking cached/timed `/api/admin/providers` loading, fixed mobile sidebar offscreen hiding + close button, and added `--manual` / `--force` support to `infra/scripts/apply-update.sh`.

## [1.2.0] - 2026-12-16

### Added
- **Default Instant Delivery & Non-Negative Fraud Clawback (`0014`):** Enabled immediate service activation upon payment receipt upload across both new purchases and renewals (`instant_delivery_enabled`, `instant_delivery_renew_enabled`), saving pre-renewal state (`orders.renewalCheckpointJson`) for accurate rollback. Rejected receipts support both **Auto-Revoke** (disables provisioned service / reverts renewal + reclaims only up to `min(walletBalance, provisionalCredit)` via `fraud_clawback`, never leaving negative balances, escalating ambiguous multi-order cases to `manual_pending`) and **Soft Reject** (`manual_only`), while deferring referral commissions until final receipt approval and blocking duplicate image SHA-256 / reference replays.
- **360-Degree User Command Drawer & Batch Receipt Review:** Added global clickable username badges across Receipts, Orders, Subscriptions, Transactions, Users, Overview, and Financial Reports plus `Ctrl+K` quick finder (`UserCommandDrawer`) for inline receipt approval/enforcement, live subscription toggle/reset/resend/renewal-rollback, wallet adjustments, gift provisioning, and direct DMs.
- **Redesigned Web Admin, Clean Charts & Offline Vazirmatn Font:** Bundled full-weight offline Vazirmatn (`400–700`, `tabular-nums`) across Web Admin and Mini App, isolated RTL/LTR chart axes (`direction: ltr` + compact `K`/`M` ticks + hover readouts), reorganized navigation into 6 groups with a dedicated Financial Reports view, and streamlined Settings with sticky unsaved-change bar (`Ctrl+S`), Payment/Instant policies, `least_daily_volume` card rotation, Forced Join channel check, Telegram webhook registration, and Admin Login Attempts log.

### Fixed
- **Initial Setup & Public GitHub Auto-Updater Hygiene:** Hardened `scripts/install.sh` (`curl | bash` headless TTY fallback -> `--defer-web`, `--sync-domains`, temporary catch-all `/setup` Nginx proxy), upgraded `/setup` bilingual UI to require admin credentials cleanly on fresh DBs and auto-register Telegram webhook + menu button, detected upstream updates on both GitHub releases and `main` branch commits (`SystemUpdateService`), and removed residual local/AI metadata from setup/docs.

## [1.1.1] - 2026-12-06

### Added
- **Customizable Pre-Purchase Notices & Service Comparison Intro:** Added `products.pre_purchase_message_fa` (Migration `0013`), `provider_pre_purchase_notices` per panel, `buy_choose_service_title` + `buy_choose_service_intro` under "Choose Service" in both Telegram Bot and Mini App, and `checkout_summary_footer` inside checkout invoices.
- **Configurable Wallet Two-Step Confirmation & Full Checkout Copy Control:** Added `wallet_confirm_mode` (`always` | `when_notice_present` | `off`) and customizable templates (`wallet_confirm_prompt` with `{product}`, `{gb}`, `{days}`, `{amount}`, `{balance}`, `{username}`, `{notice}`, `wallet_confirm_button`, `wallet_cancel_button`, `card_submit_receipt_hint`, `order_processing_message`) across Bot (`buy.ts`, `renew.ts`), Mini App (`App.tsx`, `SecondaryViews.tsx`), and Web Admin (`SettingsTab.tsx`, `CatalogTab.tsx`).

### Changed
- **Concise, Provider-Resilient Post-Delivery Multiplier Note:** Replaced enumerating specific config/location names inside post-delivery messages with a brief, customizable general rule (`bot_texts.delivery_multiplier_note`) so notices never go stale as upstream providers add or rename nodes.

## [1.1.0] - 2026-12-06

### Added
- **Subscription Config Inspector & Traffic Multiplier Notice:** Automatically fetches and parses generated subscription configs (`1×` normal vs `(x1.7)` tunnel servers) after purchase or trial delivery, notifies buyers about tunnel multiplier consumption, and supports optional per-panel and per-product custom post-delivery Telegram messages.
- **Configurable Multi-Panel Free Trial Quotas:** Added global per-user trial cap (`trial_max_total_per_user`) and per-panel rules (`trial_provider_rules`: enable/disable toggle, max claims per user, custom GB/hours, custom button label, tunnel/service selection) across Bot, Mini App, and Web Admin Settings.
- **Per-User Telegram Message History (`user_messages`):** Persists individual outgoing bot notifications/replies/warnings and manual DMs per user with delivery status (`sent` / `failed`), viewable directly inside User Details in Web Admin.
- **Deposits vs In-App Transactions Split & Safe Deletion:** Separated Transactions tab into **Deposits & Top-Ups** vs **In-App Orders & Wallet Ledger** subtabs, plus audited transaction deletion (`DELETE /api/admin/transactions/:id`) with optional wallet balance adjustment guard.
- **SQLite Backup Restore & Manual Upload with Automatic Latest-Build Schema Rebuild:** Added Web Admin controls and API endpoints (`POST /api/admin/system/backups/restore-latest`, `restore-file`, `restore-upload`) supporting `.db`, `.sqlite`, `.sqlite3`, and `.gz` backups, integrity checks, automatic pre-restore safety snapshots, and automatic migration + seeding to upgrade older backups to the latest build schema cleanly.
- **In-Bot & Mini App FAQ System:** Replaced the Cooperation menu with a dynamic FAQ section supporting up to 20 customizable Q&A items per store managed from both Web Admin and Telegram `/admin` (`faq_items` defaults to `[]`).

### Fixed
- **SolidLayer Usage Accounting & Renewal Stability:** Fixed `SolidLayerAdapter` to subtract `reset_usage` from cumulative `total_usage`, and added full resilience against shared-reseller `UsernameTakenError`, automated retries (`AssuranceService`), and wallet auto-refund notifications.

## [1.0.0] - 2026-12-05

### Added
- **Settings-First Initial Setup & Dynamic Branding:** Added `1. Initial Setup` readiness checklist in Web Admin Settings (`brand_name`, `brand_title`, `username_prefix` editable live without restart) plus unified `2. Panels & APIs` workspace.
- **Multi-API Panel Engine & Custom HTTP Adapter:** Added `custom_http` generic REST provider (Bearer, header, query, Basic, cookie/token login, dot-path extractors, SSRF/redirect guards), per-adapter capability-aware modal fields, `panelGroup` + `cloneCredentialsFromPanelId`, and live endpoint tester.
- **Upstream Panel Compatibility:** Full compatibility with **MH-Sanaei `3x-ui`** (API token & cookie+CSRF session, subURI discovery, custom inbound/flow defaults), **PasarGuard** (`OpenAPI v5.6.0` `X-API-Key` + JWT/Bearer support, group selection, in-place renew), and **SolidLayer**.
- **Shared-VPS Coexistence (`3x-ui` / `PasarGuard`):** Non-destructive Nginx config (`default_server` and `real_ip_header` collision guards, root-domain preservation), free backend loopback port auto-selection (`3000..3099`), port `443`/`80` conflict detection, non-destructive UFW handling, and opt-in `ALLOW_LOCAL_PANEL_LOOPBACK=true` for co-located loopback upstream calls.
- **Web Version Badge & 1-Click Safe Updater:** Added sidebar version badge, GitHub Release check (`GET /api/admin/system/updates`), and privilege-separated `subflow-update.path` + `subflow-update.service` (`infra/scripts/apply-update.sh`) preserving `NoNewPrivileges=true` on `subflow.service`.
- **Complete Bilingual Web Admin (`fa-IR` / `en-US`) & Typography Upgrade:** Full English Admin Panel copy (`admin-copy-en.ts`), instant topbar `EN / فارسی` switcher + dark/light toggle + Settings language selector, automatic `dir="ltr"` / `dir="rtl"` switching, customizable hero subtitle/accent/currency/top-up presets, and enlarged readable font scale across Admin Dashboard & Mini App.
- **8-Stage Installer, CI/CD & Documentation:** Unified `scripts/install.sh` (`--upgrade`, `--setup-web`, `--dry-run`, `--doctor`, `--uninstall`), GitHub Actions CI + tag Release workflow, and full English & Persian (`README.fa.md`) documentation.
