# SubFlow

> **Language / زبان:** **English** | [**🇮🇷 نسخه کامل فارسی (Persian Guide → README.fa.md)**](./README.fa.md)

[![Persian Docs](https://img.shields.io/badge/Docs-%D9%81%D8%A7%D8%B1%D8%B3%DB%8C%20(README.fa.md)-0f766e)](./README.fa.md)
[![Version v1.2.1](https://img.shields.io/badge/Release-v1.2.1-111827)](./CHANGELOG.md)
[![Cloudflare Edition](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1%20%7C%20subflow--cf-F38020?logo=cloudflare&logoColor=white)](./docs/CLOUDFLARE.md)
[![Tracked Installs](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgm0682020-hue%2Fsubflow-public%2Fmain%2Fdocs%2Fstats%2Finstalls.json&label=Installs)](#install-metrics)
[![GitHub Downloads](https://img.shields.io/github/downloads/gm0682020-hue/subflow-public/total?color=0f766e&label=Release%20Downloads)](#install-metrics)
[![Ubuntu 22 | 24 | 26](https://img.shields.io/badge/Ubuntu-22.04%20%7C%2024.04%20%7C%2026.04-E95420?logo=ubuntu&logoColor=white)](#quick-installation)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](#tech-stack--specifications)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](#tech-stack--specifications)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Security Policy](https://img.shields.io/badge/Security-Policy-0f766e)](./SECURITY.md)

Self-hosted, security-hardened **Telegram Bot**, **Zero-Leak Telegram Mini App**, and **RTL Web Admin Control Panel** built for settings-first zero-to-production setup (`1. Initial Setup` checklist & dynamic branding), multi-API / cloned panel profiles (`MH-Sanaei 3x-ui`, `SolidLayer`, `PasarGuard`, and dynamic **`Custom REST HTTP`** APIs) with per-adapter capability-aware forms, atomic wallet & receipt accounting, live server telemetry, and resilient 1 GB RAM VPS operations.

---

## Quick Installation

Copy and run this single command on a clean **Ubuntu 22.04**, **Ubuntu 24.04**, or **Ubuntu 26.04** server (as `root` or `sudo` user):

```bash
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh | sudo bash
```

What the 8-stage guided installer automates cleanly end-to-end:
- **[1/8–2/8] OS Guard, Node.js 22 LTS & Swap**: Detects Ubuntu `22.04` / `24.04` / `26.04` and Debian `12+`, waits safely for `unattended-upgrades` / `dpkg` locks, installs `git`, `sqlite3`, `openssl`, `nginx`, `ufw`, C++ build tools, Node.js 22.x LTS, and provisions a safe `1 GB` `/swapfile` on `< 1.5 GB` RAM hosts.
- **[3/8–4/8] Guided Terminal Onboarding (`tools/configure`)**: Clearly prompts only what is needed—brand & username prefix, domains (`root`, `app.`, `panel.`), Telegram bot token (live `getMe` check), numeric admin IDs & optional Archive/Alert channel IDs (live `getChat` check), >= 12-char admin login password (or secure `auto` generator), and optional initial panel (or defer cleanly to Admin Web `Settings -> APIs`).
- **[5/8–6/8] Workspace Build, CSP Hashes & SQLite WAL**: Builds `@subflow/server`, `@subflow/web-miniapp`, and `@subflow/web-admin`, emits exact inline `<style>` SHA-256 CSP hashes, takes a verified `.backup` if upgrading, and runs Drizzle migrations.
- **[7/8–8/8] Automated Nginx, Origin TLS, Systemd & Verification**: Installs domain vhosts in `/etc/nginx/conf.d/` (Brotli/Gzip safe), sets up TLS certificates (Cloudflare Origin PEM / auto-generated SAN origin cert for CF `Full` / optional Let's Encrypt Certbot), syncs Cloudflare Real-IP allowlists, starts hardened `systemd` units + timers, registers the Telegram webhook, runs `tools/doctor`, and prints your final URLs & paths.

---

## Complete Installation Guide

### 1. Installer Modes & Flags (`scripts/install.sh`)

```bash
# Non-interactive VPS install delegating secrets & bot token to Web Setup UI (/setup?token=...)
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | sudo bash -s -- --setup-web

# Non-interactive install / CI dry-run preview
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | sudo bash -s -- --dry-run

# Upgrade existing installation safely (backs up SQLite DB, preserves .env, rebuilds & migrates)
sudo /opt/subflow/scripts/install.sh --upgrade

# Install locally on macOS / desktop Linux (non-root)
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \
  | bash -s -- --mode local

# Re-open /setup UI on a configured server if you need to rotate secrets or bot config
sudo /opt/subflow/scripts/install.sh --unlock-setup

# Run full diagnostic report (env, DB integrity, CSP hashes, Nginx, Telegram webhook)
sudo /opt/subflow/scripts/install.sh --doctor

# Remove systemd services cleanly (database, receipts, backups & .env are preserved)
sudo /opt/subflow/scripts/install.sh --uninstall
```

### 2. Platform Matrix

| Platform | Command | Notes |
| :--- | :--- | :--- |
| **Ubuntu 22.04 / 24.04 / 26.04 (VPS)** | `curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh \| sudo bash` | Installs `/opt/subflow`, user `subflow`, `/etc/subflow/.env`, `/var/lib/subflow`, systemd timers, and `gzip_static`/Brotli Nginx prep |
| **Debian 12+ / Ubuntu Local Desktop** | `./scripts/install.sh --mode local` | Builds locally, writes `./.env`, runs migrations without touching `systemd` |
| **Windows 10 / 11 (PowerShell 5.1+ / 7+)** | `.\scripts\install.ps1` | Checks Node.js >= 22 via `winget`, builds workspaces, configures `.env`, runs doctor |

### 3. Pre-Flight Manual Checklist

Prepare these items (detailed screenshots & step-by-step clicks in [`docs/INSTALL.md`](./docs/INSTALL.md)):
1. **Telegram Bot Token**: Create a bot with [`@BotFather`](https://t.me/BotFather) (`/newbot`) and copy its token.
2. **Domains & DNS (Optional at initial boot)**: Point your root, Mini App (`app.example.com`), and Admin (`panel.example.com`) hostnames to Cloudflare or your VPS IP.
3. **Upstream Panel Access (Optional during install)**: Prepare URLs & credentials for SolidLayer, PasarGuard, or **MH-Sanaei `3x-ui`** — or add/test/auto-discover them live later in the **Panels** tab.

### 4. Optional Cloudflare DNS & Tunnel Automation (`provision.sh`)

The installer already configures Nginx vhosts, TLS certificates, UFW firewall rules, and Telegram webhook registration. If you also want automated Cloudflare DNS records, Speed/SSL/Cache Rules, or a zero-open-port Cloudflare Tunnel:

```bash
cd /opt/subflow

# Optional Cloudflare DNS, SSL Full (Strict), Cache Rules & Tunnel wizard
./scripts/provision.sh
```

> Full firewall blueprints (`ufw` / `iptables` / Windows Firewall) and Cloudflare Tunnel NAT/CGNAT setup live in [`docs/NETWORKING.md`](./docs/NETWORKING.md).

### 5. Manual Step-by-Step Fallback

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git /opt/subflow
cd /opt/subflow
npm ci
NODE_OPTIONS="--max-old-space-size=640" npm run build
node infra/scripts/emit-csp-hashes.mjs --write
cp .env.example .env && chmod 600 .env
npm run configure          # Interactive .env wizard (or leave empty to boot in /setup mode)
npm run db:migrate
npm start
```

---

## Core Capabilities

- **Settings-First Onboarding & Live Checklist**: Built-in `1. Initial Setup` subtab in Admin Settings tracks 6 setup milestones (Identity, APIs, Catalog, Payments, Channels, Trial) and updates store branding & username prefixes live with zero `.env` restarts.
- **Adapter-Aware Multi-Panel & Custom REST Engine (`3x-ui`, `SolidLayer`, `PasarGuard`, `Custom HTTP`)**:
  - **Capability-Driven Forms**: Only fields supported by the selected adapter are shown (key-only for SolidLayer/PasarGuard; Token or Session login + optional inbound/flow discovery for `3x-ui`; full auth modes, custom endpoint templates, and dot-path extractors for `Custom HTTP`).
  - **Clone Multiple Service APIs per Panel + Live Endpoint Tester**: Spawn secondary API profiles from any registered panel (AES-256-GCM credentials cloned server-side) and test arbitrary relative REST endpoints live right inside Settings or Panels.
  - **Full `3x-ui` OpenAPI v3 Integration**: Automatic `subURI` discovery (`/panel/api/setting/all`), fast inbound discovery (`/panel/api/inbounds/options`), live online/IP/HWID diagnostics, `usageHistory`, and one-click Xray restart / Telegram DB backup.
- **Unified Bot + Compact Mini App + Bilingual Web Admin (`fa-IR` / `en-US`)**: Single TypeScript transactional core powering a `grammY` Telegram webhook bot, a compact zero-leak Preact Mini App (`web-miniapp` with dynamic starting-price CTA, link rotation, maintenance banner, and theme sync), and a mobile-ready RTL/LTR Web Admin Console (`web-admin` with dark/light mode).
- **Atomic Financial & `AssuranceService` Recovery**: SQLite WAL with `BEGIN IMMEDIATE`, append-only `wallet_transactions` ledger, idempotent `AssuranceService` self-healing (checks upstream deterministically before retrying timed-out provisions), multi-card rotation with locked snapshots, and race-proof 1-per-user trials.
- **Stealth-First Zero-Leak Static Frontends**: Unauthenticated static JS/CSS/HTML contain zero brand copy, zero Persian literals, zero protocol/vendor strings, and zero external CDNs (enforced in CI by `infra/scripts/scan-secrets-and-bundles.sh`), strict CSP without `'unsafe-inline'`, self-hosted WOFF2 fonts (`< 40 KB`), and `.br`/`.gz` pre-compression.

---

## System Architecture & Worked Examples

### 1. Component & Edge Topology

```mermaid
flowchart TD
  TGUser["Telegram User (Bot & Mini App)"] -->|"Webhook / WebApp"| CF["Cloudflare Edge (Strict TLS & Cache Rules)"]
  AdminOp["Operator Browser"] -->|"HTTPS Admin / Setup"| CF

  CF -->|"VPS 443 or cloudflared Tunnel"| Nginx["Nginx Reverse Proxy (Brotli/Gzip, Keepalive, Strict CSP)"]
  Nginx -->|"Static Dist (/)"| MiniApp["web-miniapp (Zero-Leak Preact SPA)"]
  Nginx -->|"Static Dist (/)"| AdminUI["web-admin (Minimal Auth Shell)"]
  Nginx -->|"/api/* /wh/* /setup"| Server["@subflow/server (Node.js 22 + Hono + grammY)"]

  Server -->|"Unconfigured or --unlock-setup"| SetupMode["Setup Mode (/setup + /api/setup/*)"]
  Server -->|"BEGIN IMMEDIATE WAL"| SQLite[("SQLite WAL + Drizzle ORM")]
  Server -->|"Circuit Breaker + AES-256-GCM"| Registry["ProviderRegistry"]

  Registry --> SL["SolidLayer API"]
  Registry --> PG["PasarGuard API"]
  Registry --> SX["MH-Sanaei 3x-ui API"]
```

### 2. Worked Example A — Zero-Leak 1-RTT Mini App Boot & Atomic Wallet Order

```mermaid
sequenceDiagram
  autonumber
  participant U as Telegram User
  participant N as Nginx Edge
  participant API as SubFlow Server
  participant DB as SQLite (BEGIN IMMEDIATE)
  participant P as Upstream Panel (3x-ui / PasarGuard / SolidLayer)

  U->>N: GET https://app.example.com/
  N-->>U: Neutral Preact shell (0 brand/locale/vendor bytes, strict CSP SHA-256)
  U->>API: POST /api/miniapp/auth { initData, catalogEtag }
  API->>API: Verify HMAC-SHA256 WebAppData (<= 300s replay window)
  API-->>U: { token, copy, catalog, config } in 1 round-trip
  U->>API: POST /api/miniapp/orders/wallet { productId, variantId, idempotencyKey }
  API->>DB: BEGIN IMMEDIATE, verify wallet >= price, debit wallet, insert order (paid_provisioning)
  DB-->>API: Order committed (cannot double-spend)
  API->>P: Create subscription with deterministic reference sf_<userId>_<orderId>
  P-->>API: Subscription URL + traffic/expiry
  API->>DB: Mark order completed + save subscription row
  API-->>U: Subscription URL + SVG QR + Telegram delivery
```

### 3. Worked Example B — `AssuranceService` Upstream Recovery (Zero Double Provisioning)

Suppose user `#104` buys a 30 GB / 30-day plan (`order #88`), SQLite debits the wallet atomically, and the request to the upstream panel times out right *after* the upstream panel actually created `sf_104_88`:
1. Order `#88` transitions safely into recovery monitoring (`paid_provisioning` / `paid_provisioning_failed`) without refunding prematurely or losing the transaction.
2. When `AssuranceService` runs its reconciliation pass (scheduled or triggered manually from Overview):
   - It runs a live `healthCheck()` on the target `provider_instance`.
   - Before calling `createSubscription` again, it queries upstream **read-only** for `sf_104_88` (`getSubscriptionStatus('sf_104_88')`).
   - If `sf_104_88` **already exists** upstream (even in `on_hold`), `AssuranceService` skips creation, saves the recovered `subscriptionUrl`, marks order `#88` `completed`, and delivers the subscription + QR to the user via Telegram — preventing duplicate upstream accounts!
   - If upstream returns `404` (never created) and the panel is now healthy, `AssuranceService` idempotently retries `createSubscription`, delivers the account, and audits every recovery attempt.

### 4. Worked Example C — Multi-Provider `VpnProviderAdapter` & `3x-ui` OpenAPI v3

Every panel type implements the same `VpnProviderAdapter` contract while mapping cleanly to each panel's native concepts:

| Provider | Catalog Option Key | Renewal Strategy | Notable Native Controls |
| :--- | :--- | :--- | :--- |
| **`solidlayer`** | `services: number[]` | Creates replacement subscription (`superseded_by` history kept) | Reseller quota/count telemetry, `revokeSubscriptionLink` |
| **`pasargad`** | `group_ids: number[]` | Extends traffic/expiry in place (preserves link) | `initial_status` (`active` / `on_hold`), `hwid_limit`, `data_limit_reset_strategy`, `graceDays`/`graceGb` |
| **`sanaei` (`3x-ui`)** | `inbound_ids: number[]` | Reset traffic + `POST /panel/api/clients/update/{email}` preserving `subId` | Auto-discover `subURI` via `/panel/api/setting/all`, live IP list & `/clearIps/{email}`, HWID block/delete, `usageHistory`, `restartXrayService`, `backuptotgbot`, `limit_ip`, `limit_hwid`, `group`, `flow`, `auto_reset_days` |

### 5. Worked Example D — First-Run `/setup` Lockdown Lifecycle

```mermaid
flowchart LR
  Boot["Server Boot"] --> Check{"Configured & .setup-locked?"}
  Check -->|"No"| Setup["Setup Mode (/setup + .setup-token)"]
  Setup -->|"Live probes: Telegram + Panels"| Save["Atomic write .env (0600) + Migrate/Seed + Create .setup-locked"]
  Save --> Runtime["Normal Runtime (/setup returns 404 permanently)"]
  Check -->|"Yes"| Runtime
```

### Repository Layout

| Path | Responsibility |
| :--- | :--- |
| [`packages/server/`](./packages/server/) | Hono HTTP API, grammY bot, Drizzle SQLite WAL schema/migrations (`0000`–`0014`), provider adapters (`solidlayer`, `pasargad`, `sanaei`, `custom_http`), `AssuranceService`, `/setup` router, Cloudflare D1 Bridge |
| [`packages/cf-worker/`](./packages/cf-worker/) | Cloudflare Workers + D1 edge panel runtime (`@subflow/cf-worker`) serving `@subflow/web-admin`, `@subflow/web-miniapp`, and shared admin APIs |
| [`packages/web-miniapp/`](./packages/web-miniapp/) | Zero-leak Preact Telegram Mini App (`@subflow/web-miniapp`) with offline `Vazirmatn` font |
| [`packages/web-admin/`](./packages/web-admin/) | Hardened 6-group RTL/LTR Preact Web Admin Control Panel (`@subflow/web-admin`) with 360° User Drawer, Financial Reports, custom SVG artwork, and Migration Bridge |
| [`tools/configure/`](./tools/configure/) | Interactive terminal onboarding + live Telegram/SolidLayer/PasarGuard/3x-ui probe wizard |
| [`tools/provision/`](./tools/provision/) | Cloudflare DNS, Strict SSL, Cache Rules, Tunnel (`cloudflared`), and Nginx blueprint generator |
| [`tools/doctor/`](./tools/doctor/) | Non-destructive diagnostics (env validation, SQLite integrity, disk/RAM, upstream probes) |
| [`scripts/`](./scripts/) | Universal Ubuntu/Debian/macOS installer (`install.sh`), Windows installer (`install.ps1`), and CLI wrappers |
| [`infra/`](./infra/) | Nginx strict-CSP configs, systemd units/timers, SQLite online `.backup`, watchdog, `scan-secrets-and-bundles.sh`, and [`infra/cloudflare/`](./infra/cloudflare/) installer/switcher scripts |
| [`docs/`](./docs/) | Bilingual guides: Install ([EN](./docs/INSTALL.md) / [FA](./docs/fa/INSTALL.fa.md)), Cloudflare ([EN](./docs/CLOUDFLARE.md) / [FA](./docs/fa/CLOUDFLARE.fa.md)), Networking ([EN](./docs/NETWORKING.md) / [FA](./docs/fa/NETWORKING.fa.md)), Admin ([EN](./docs/ADMIN_GUIDE.md) / [FA](./docs/fa/ADMIN_GUIDE.fa.md)), Security ([EN](./SECURITY.md) / [FA](./docs/fa/SECURITY.fa.md)) |

### Release Highlights (`v1.2.1`)

- **Default Instant Delivery & Non-Negative Fraud Clawback (`0014`):** Provisions purchases and renewals immediately upon receipt submission, stores pre-renewal checkpoints (`renewalCheckpointJson`), supports **Auto-Revoke** (with non-negative `fraud_clawback`) or **Soft Reject**, defers referral commissions until approval, and blocks duplicate SHA-256 receipts.
- **360-Degree User Command Drawer (`Ctrl+K`):** Click any user badge across Receipts, Orders, Subscriptions, Transactions, Users, Overview, or Financial Reports to approve/reject receipts, toggle/reset/resend configs, rollback renewals, adjust wallet balances, promote/demote Telegram admins, or send direct DMs.
- **Redesigned 6-Group Enterprise UI & Full Bot Texts:** Bundles offline `Vazirmatn` (`400–700`, `tabular-nums`), custom artwork, BiDi-safe LTR SVG charts, dedicated Financial Reports, 28+ editable `bot_texts` templates with live search & 1-click reset, enforced `forced_join_enabled` + payment toggles, and hardened `/setup`.

### Cloudflare Workers + D1 & Bidirectional VPS Switcher

SubFlow ships with both an embedded **`@subflow/cf-worker`** Workers + D1 edge panel and one-command VPS ↔ Cloudflare migration tools ([full runbook](./docs/CLOUDFLARE.md)):

- **One-Command Cloudflare Install:** `npm run cf:install` (or `./infra/cloudflare/install.sh` / `.\infra\cloudflare\install.ps1`) builds workspaces, creates/targets a D1 database, translates local SQLite + receipts (or initializes `0000`–`0014` fresh), deploys Workers Static Assets + `@subflow/cf-worker`, and configures secrets.
- **One-Command Environment Switcher:** `npm run cf:switch -- --to cloudflare` or `npm run cf:switch -- --to vps` syncs full SQLite/D1 state plus receipt binaries cleanly.
- **In-Panel Cloudflare ↔ VPS Migration Bridge:** Export/import D1 SQL snapshots or push/pull directly against Cloudflare D1 from **Web Admin → Audit & Logs → Database & Backups**.
- **Need Full Edge Telegram Bot + Durable Objects?** Use the dedicated native Cloudflare port at [**`gm0682020-hue/subflow-cf`**](https://github.com/gm0682020-hue/subflow-cf) with full Durable Object SQLite + Telegram webhook + `@subflow/compat` support.

---

## Database & Security Architecture

- **SQLite WAL + `BEGIN IMMEDIATE`**: Eliminates concurrent write races across financial tables (`users`, `wallet_transactions`, `orders`, `receipts`, `bank_cards`, `promo_codes`, `promo_redemptions`, `subscriptions`, `free_trials`). `audit_logs` has immutable SQL triggers blocking `UPDATE`/`DELETE`.
- **SSRF & Spoofing Defense**: `isSafeProviderHttpUrl` blocks RFC 1918 private IPs, loopback (`127.0.0.0/8`), cloud metadata (`169.254.0.0/16`), IPv6 ULA (`fc00::/7`), IPv4-mapped IPv6, and `.local`/`.internal` hostnames. Proxy IP headers are honored strictly when `TRUST_PROXY_HEADERS=true`.
- **Webhook & Admin Hardening**: Telegram webhooks verify BOTH secret URL path (`/wh/:WEBHOOK_PATH_SECRET`) and constant-time `X-Telegram-Bot-Api-Secret-Token`. Admin routes enforce `scrypt` passwords, RFC 6238 TOTP 2FA with single-use recovery codes, `HttpOnly; SameSite=Strict` cookies, strict browser `Origin` validation, and `X-CSRF-Token`.
- **Same-VPS Coexistence (`3x-ui` & `PasarGuard`) & In-Panel Updates**: Automatically selects a free local backend port (`3000..3099`), skips conflicting `default_server` / duplicate `real_ip_header` / existing root-domain Nginx blocks, preserves panel ports (`2053`, `2096`, `8000`, `8443`), supports optional `ALLOW_LOCAL_PANEL_LOOPBACK=true` for co-located `127.0.0.1` panel connections, and displays live version & safe `systemd.path` 1-click updates inside Web Admin Settings.

---

## Tech Stack & Specifications

| Layer | Technology | Target Budget |
| :--- | :--- | :--- |
| **Runtime** | Node.js `>= 22.0.0` (single process) | RSS `< 200 MB` (`MemoryMax=450M`) |
| **HTTP & Bot** | Hono `4.7+` + `@hono/node-server` + `grammy` `1.48+` + `undici` `8.14+` | 1-RTT Mini App auth |
| **Database** | SQLite WAL (`better-sqlite3` `11.8+` + `drizzle-orm` `0.40+`) | Atomic `BEGIN IMMEDIATE` |
| **Frontends** | Preact `10.26+` + Vite `6.2+` + `vite-plugin-compression2` (`.br` + `.gz`) | Self-hosted WOFF2 (`< 40 KB`) |
| **Validation** | Zod `3.24+` + `scrypt` + AES-256-GCM + RFC 6238 TOTP | Zero secret leaks |

---

## Diagnostics & Verification

```bash
# Run TypeScript typechecks across all workspaces
npm run typecheck

# Build production artifacts + verify CSP hashes & zero unauthenticated bundle leaks
npm run build
node infra/scripts/emit-csp-hashes.mjs --check
bash infra/scripts/scan-secrets-and-bundles.sh

# Inspect live server health & configuration
./scripts/doctor.sh
```

| Symptom | Cause | Solution |
| :--- | :--- | :--- |
| Server booted in `[Setup Mode]` | Required `.env` keys missing | Read `.setup-token` on the host, open `/setup` (or SSH tunnel `ssh -L 3000:127.0.0.1:3000 root@<IP>`), sign in via `POST /api/setup/auth`, or run `./scripts/configure.sh` |
| `/setup` returns `404` | Configuration already locked | Expected production hardening; run `./scripts/install.sh --unlock-setup` to re-open intentionally |
| `403 INVALID_ORIGIN` on Admin Panel | `PANEL_DOMAIN` mismatch or HTTP in production | Verify `PANEL_DOMAIN` in `.env` and serve over HTTPS (`NODE_ENV=production`) |
| `scan-secrets-and-bundles.sh` CSP error | Rebuilt static bundle changed style hash | Run `node infra/scripts/emit-csp-hashes.mjs --write` and update Nginx CSP header |

---

## Install Metrics

Public install/download counts are tracked transparently in [`docs/stats/installs.json`](./docs/stats/installs.json), displayed in the README badges above, and surfaced in Admin **Settings → Initial Setup → System Updates**:
- **Automated Workflow (`.github/workflows/install-stats.yml`)**: Runs daily and on release publications via [`tools/metrics/update-install-stats.mjs`](./tools/metrics/update-install-stats.mjs) to aggregate GitHub Release asset `download_count` plus cumulative daily clone counts when a `TRAFFIC_TOKEN` repository secret (`repo` read scope) is configured.
- **Optional Zero-PII Installer Counter**: Deploy [`infra/cloudflare/install-counter-worker.js`](./infra/cloudflare/install-counter-worker.js) with KV binding `INSTALL_STATS_KV`, then set `SUBFLOW_TELEMETRY_URL` (installer hit endpoint) and `SUBFLOW_COUNTER_URL` (GitHub secret/var). When unused, no outbound install telemetry is sent; pass `--no-telemetry` (or `SUBFLOW_NO_TELEMETRY=1`) to explicitly disable hits.

---

<p align="center">
  <strong>Created &amp; Maintained by mamad pour (<a href="https://github.com/gm0682020-hue">@gm0682020-hue</a>)</strong><br />
  <a href="https://t.me/A_leff">💬 Message Creator on Telegram (@A_leff)</a>
</p>
