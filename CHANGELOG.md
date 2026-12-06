# Changelog

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/CHANGELOG.fa.md)**](./docs/fa/CHANGELOG.fa.md)

All notable changes to SubFlow are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-05

### Added
- **Settings-First Initial Setup & Dynamic Branding:** Added `1. Initial Setup` readiness checklist in Web Admin Settings (`brand_name`, `brand_title`, `username_prefix` editable live without restart) plus unified `2. Panels & APIs` workspace.
- **Multi-API Panel Engine & Custom HTTP Adapter:** Added `custom_http` generic REST provider (Bearer, header, query, Basic, cookie/token login, dot-path extractors, SSRF/redirect guards), per-adapter capability-aware modal fields, `panelGroup` + `cloneCredentialsFromPanelId`, and live endpoint tester.
- **Upstream Panel Compatibility:** Full compatibility with **MH-Sanaei `3x-ui`** (API token & cookie+CSRF session, subURI discovery, custom inbound/flow defaults), **PasarGuard** (`OpenAPI v5.6.0` `X-API-Key` + JWT/Bearer support, group selection, in-place renew), and **SolidLayer**.
- **Shared-VPS Coexistence (`3x-ui` / `PasarGuard`):** Non-destructive Nginx config (`default_server` and `real_ip_header` collision guards, root-domain preservation), free backend loopback port auto-selection (`3000..3099`), port `443`/`80` conflict detection, non-destructive UFW handling, and opt-in `ALLOW_LOCAL_PANEL_LOOPBACK=true` for co-located loopback upstream calls.
- **Web Version Badge & 1-Click Safe Updater:** Added sidebar version badge, GitHub Release check (`GET /api/admin/system/updates`), and privilege-separated `subflow-update.path` + `subflow-update.service` (`infra/scripts/apply-update.sh`) preserving `NoNewPrivileges=true` on `subflow.service`.
- **Complete Bilingual Web Admin (`fa-IR` / `en-US`) & Typography Upgrade:** Full English Admin Panel copy (`admin-copy-en.ts`), instant topbar `EN / فارسی` switcher + dark/light toggle + Settings language selector, automatic `dir="ltr"` / `dir="rtl"` switching, customizable hero subtitle/accent/currency/top-up presets, and enlarged readable font scale across Admin Dashboard & Mini App.
- **8-Stage Installer, CI/CD & Documentation:** Unified `scripts/install.sh` (`--upgrade`, `--setup-web`, `--dry-run`, `--doctor`, `--uninstall`), GitHub Actions CI + tag Release workflow, and full English & Persian (`README.fa.md`) documentation.
