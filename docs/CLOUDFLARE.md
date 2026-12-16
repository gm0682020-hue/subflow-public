# SubFlow on Cloudflare (Workers + D1 + Static Assets) & Bidirectional VPS Sync

Practical step-by-step runbook for:
1. Translating a VPS SQLite database (`app.db`) into Cloudflare D1 (`subflow-db`)
2. Deploying the exact `@subflow/web-admin` & `@subflow/web-miniapp` UI + `@subflow/cf-worker` backend onto Cloudflare Workers
3. Exporting Cloudflare D1 back into a VPS-compatible SQLite WAL `app.db` (reverse migration)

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
