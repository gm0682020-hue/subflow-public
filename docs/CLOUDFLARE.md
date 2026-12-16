# SubFlow on Cloudflare (Workers + D1 + Static Assets) & Bidirectional VPS Sync

Practical step-by-step runbook for:
1. Translating a VPS SQLite database (`app.db`) into Cloudflare D1 (`subflow-db`)
2. Deploying the exact `@subflow/web-admin` & `@subflow/web-miniapp` UI + `@subflow/cf-worker` backend onto Cloudflare Workers
3. Exporting Cloudflare D1 back into a VPS-compatible SQLite WAL `app.db` (reverse migration)
4. Switching effortlessly via 1-command CLI (`cf:install` / `cf:switch`) or inside the Web Admin **Migration Bridge**

> **Edge Telegram Bot vs Panel Mode:** `@subflow/cf-worker` inside this repo runs the full Web Admin panel, Mini App preview shell, and D1 database (with `/wh/*` returning a decoupled preview payload when your Telegram bot stays on a VPS). If you want the **Telegram Bot itself + Durable Object SQLite** running natively on Cloudflare Edge as well, use [**`gm0682020-hue/subflow-cf`**](https://github.com/gm0682020-hue/subflow-cf).

## Fast Track: One-Command Cloudflare Installer & Switcher

Use the integrated installer wrapper from any host with Node.js `>= 22`:
```bash
# Linux / macOS:
./infra/cloudflare/install.sh

# Windows PowerShell:
.\infra\cloudflare\install.ps1

# Or inside an already cloned repo:
npm run cf:install
```
Non-interactive flags supported by `infra/cloudflare/scripts/install-cloudflare.mjs`: `--token`, `--account-id`, `--script-name`, `--db-name`, `--db-id`, `--location`, `--import-db`, `--receipts-dir`, `--app-url`, `--panel-domain`, `--admin-user`, `--admin-pass`, `--skip-build`, and `--yes`. Non-secret deployment coordinates are saved to `.cloudflare-target.json` (gitignored).

Once configured, switch data cleanly in either direction:
```bash
# Push VPS SQLite + receipts -> Cloudflare D1 (append --redeploy to rebuild & upload Worker)
npm run cf:switch -- --to cloudflare --redeploy

# Pull live Cloudflare D1 -> local VPS SQLite + restored receipts (creates a pre-switch backup first)
npm run cf:switch -- --to vps
```

You can also export/import D1 SQL snapshots or run **direct Push/Pull sync** from **Web Admin -> Audit & Logs -> Database & Backups -> Cloudflare ↔ VPS Migration Bridge** (`/api/admin/system/migration/*`).

## Prerequisites

Create a Cloudflare API Token with:
- `Account -> D1 -> Edit`
- `Account -> Workers Scripts -> Edit`
- `Account -> Account Settings -> Read`

Export credentials:
```bash
export CLOUDFLARE_API_TOKEN="your_cf_api_token"
export CLOUDFLARE_ACCOUNT_ID="your_cf_account_id"
```

> **Encryption Key Parity:** `provider_instances.credentials_enc` is encrypted with `APP_ENCRYPTION_KEY`. When migrating existing upstream panels from VPS to Cloudflare, set the exact `APP_ENCRYPTION_KEY` from `/etc/subflow/.env` before running `deploy-cloudflare.mjs` so stored panel credentials decrypt without re-entry.

## Path A: VPS -> Cloudflare Migration

1. **Snapshot VPS SQLite safely:**
   ```bash
   ssh root@your-vps "sqlite3 /var/lib/subflow/app.db '.backup /tmp/subflow-export.db'"
   scp root@your-vps:/tmp/subflow-export.db ./subflow-vps.db
   scp -r root@your-vps:/var/lib/subflow/receipts ./vps-receipts
   ```
2. **Translate SQLite -> D1 (`.sql` file or live remote push):**
   ```bash
   node infra/cloudflare/scripts/sqlite-to-d1.mjs \
     --db ./subflow-vps.db \
     --receipts-dir ./vps-receipts \
     --apply \
     --database-name subflow-db
   ```
3. **One-command full build + deploy (Assets + Worker + D1 + Secrets):**
   ```bash
   node infra/cloudflare/scripts/deploy-cloudflare.mjs \
     --from-sqlite ./subflow-vps.db \
     --receipts-dir ./vps-receipts \
     --worker-name subflow-panel \
     --database-name subflow-db
   ```

## Path B: Cloudflare -> VPS Reverse Migration

1. **Export D1 -> clean VPS SQLite (`restored-from-cf.db`) + receipt files:**
   ```bash
   node infra/cloudflare/scripts/d1-to-sqlite.mjs \
     --database-name subflow-db \
     --out ./restored-from-cf.db \
     --receipts-dir ./restored-receipts
   ```
   *(Or pass `--sql-file ./dump.sql` if you exported manually with `wrangler d1 export`.)*
2. **Restore onto VPS:** Upload `restored-from-cf.db` via Web Admin **Logs & Database -> Upload Manual Backup**, or copy directly to `/var/lib/subflow/app.db` while `subflow.service` is stopped.
