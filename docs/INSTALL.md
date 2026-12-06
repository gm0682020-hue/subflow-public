# Installation & Manual Prerequisites Guide (`docs/INSTALL.md`)

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (fa/INSTALL.fa.md)**](./fa/INSTALL.fa.md)

This guide covers every manual prerequisite that should **not** be force-automated, platform-specific installation flows, and complete manual fallbacks for every automated script.

---

## 1. Pre-Flight Manual Checklist

Complete these steps in the respective web/app portals before configuring the server:

1. **Create a Telegram Bot (`@BotFather`)**
   - Open [`@BotFather`](https://t.me/BotFather) in Telegram -> `/newbot`.
   - Choose a display name and bot username (`*_bot`).
   - Copy the generated Bot Token (`TELEGRAM_BOT_TOKEN`).
   - Optional: Enable Mini App support via `/newapp` or configure the Web App Menu Button automatically via `infra/scripts/register-webhook.sh`.
2. **Prepare Telegram Admin IDs & Channels (Optional at initial boot)**
   - Obtain your numeric Telegram User ID (`ADMIN_IDS` / `BOOTSTRAP_ADMIN_TELEGRAM_ID`).
   - Create two private Telegram channels if desired (one for Receipt Archiving, one for Admin Alerts & Ticket Review), promote your bot to **Administrator** with **Post Messages**, and copy their `-100...` chat IDs (or verify them live inside the Admin Panel **Settings -> Telegram & Channels** tab).
3. **Domain Registration & Registrar Nameserver Delegation**
   - Register a domain at your registrar and add the zone in the [Cloudflare Dashboard](https://dash.cloudflare.com/).
   - Update your registrar's nameservers to the two Cloudflare nameservers assigned to your account and wait for zone status `active`.
4. **Scoped Cloudflare API Token (for `scripts/provision.*`)**
   - Visit `https://dash.cloudflare.com/profile/api-tokens` -> **Create Token** -> Custom Token with:
     - `Zone -> Zone -> Read`
     - `Zone -> DNS -> Edit`
     - `Zone -> Zone Settings -> Edit`
     - `Zone -> Cache Rules -> Edit`
     - `Account -> Cloudflare Tunnel -> Edit` (only if using Tunnel topology)

---

## 2. Platform-Specific Installation

### A. Linux VPS (Ubuntu 22.04 / 24.04 / 26.04 & Debian 12+)

**One-Line Installer (Recommended):**

```bash
curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh | sudo bash
```

**Or clone and invoke manually:**

```bash
# Install Node.js 22+, Git, SQLite3, Nginx (as root/sudo)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git sqlite3 nginx curl

# Clone & run automated installer
git clone https://github.com/gm0682020-hue/subflow-public.git /opt/subflow
cd /opt/subflow
chmod +x scripts/*.sh infra/scripts/*.sh
sudo ./scripts/install.sh --mode vps
```

Next:
1. Run `./scripts/provision.sh` to configure Cloudflare DNS/SSL/Cache (or Tunnel) and generate Nginx site configs under `infra/nginx/generated/`.
2. Copy generated Nginx configs (`sudo cp infra/nginx/generated/*.conf /etc/nginx/conf.d/`), install your Cloudflare Origin CA cert (`/etc/ssl/cloudflare/<domain>.pem` + `.key`) or Let's Encrypt cert, then run `sudo nginx -t && sudo systemctl reload nginx`.
3. Enable and start services via `sudo bash infra/scripts/deploy.sh`.
4. Register Telegram webhook: `sudo ENV_FILE=/etc/subflow/.env bash infra/scripts/register-webhook.sh`.

### B. Local Machine (Linux / macOS)

```bash
git clone <YOUR_REPO_URL> subflow
cd subflow
chmod +x scripts/*.sh infra/scripts/*.sh
./scripts/install.sh --mode local
npm start
```

If you deferred configuration (`--defer-web` or empty `.env`), retrieve the bootstrap token from `.setup-token` in your data directory, open `/setup`, and sign in using the token form (on Windows / local / tunnel setups `SERVE_STATIC_FRONTENDS=auto` also serves `/` and `/panel`).

### C. Windows 10 / 11 (PowerShell)

```powershell
git clone https://github.com/gm0682020-hue/subflow-public.git subflow
cd subflow
.\scripts\install.ps1
npm start
```

### D. Docker / Docker Compose

```bash
cp .env.example .env && chmod 600 .env
npm run configure -- --mode local --target-env .env
docker compose up -d --build
```

> **Windows Firewall / SmartScreen Notes:** If running locally behind a Cloudflare Tunnel (`cloudflared`), no inbound Windows Firewall ports need to be opened. If Node.js triggers a Windows Defender Firewall prompt on first start, allow Private/Domain access only while binding `HOST=127.0.0.1`.

---

## 3. Manual Fallback (Without Install Scripts)

If you prefer executing every step explicitly without `install.sh` / `install.ps1`:

```bash
# 1. Install dependencies & build all workspaces
npm ci
npm run build

# 2. Copy template and populate secrets (generate 64-hex random secrets)
cp .env.example .env
chmod 600 .env
# Generate 32-byte hex secret example:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Run SQLite migrations & idempotent initial seed
npm run db:migrate
npm run db:seed

# 4. Verify diagnostics and start server
node tools/doctor/index.mjs
npm start
```

---

## 4. Upgrade & Uninstall

### Upgrade
```bash
sudo bash /opt/subflow/scripts/install.sh --upgrade --env-file /etc/subflow/.env
# Local workspace fallback:
git pull --ff-only && ./scripts/install.sh --upgrade   # or .\scripts\install.ps1 -Upgrade
```

### Shared-VPS Coexistence (`3x-ui` & `PasarGuard`)
When installing SubFlow on a server already running `3x-ui`, `PasarGuard`, or another Nginx site:
- The installer automatically scans `3000..3099` and picks an unused local backend port (`PORT`).
- `99-subflow-catchall.conf` is enabled **only** if no pre-existing `default_server` exists in Nginx, and root-domain Nginx vhosts or panel ports (`2053`, `2096`, `8000`, `8443`) are never overwritten.
- If SubFlow should call a co-located panel on `127.0.0.1` / `localhost`, enable `ALLOW_LOCAL_PANEL_LOOPBACK=true` in `.env` and restart `subflow`.

### Uninstall
```bash
# Safely disables systemd services/timers while preserving database & backups
./scripts/install.sh --uninstall     # or .\scripts\install.ps1 -Uninstall
```
