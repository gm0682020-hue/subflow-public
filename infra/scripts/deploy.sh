#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/subflow}"
DATA_DIR="${DATA_DIR:-/var/lib/subflow}"
ENV_FILE="${ENV_FILE:-/etc/subflow/.env}"
BACKUP_PRE_DIR="${BACKUP_PRE_DIR:-/var/backups/subflow/pre-deploy}"
SERVICE_USER="${SERVICE_USER:-subflow}"
SERVICE_NAME="${SERVICE_NAME:-subflow}"

if [ ! -f "${ENV_FILE}" ]; then
  echo "Missing ${ENV_FILE}" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

mkdir -p "${DATA_DIR}/receipts" "${BACKUP_PRE_DIR}"

# 1. Pre-deploy immutable SQLite backup + integrity verification
DB_PATH="${DATABASE_PATH:-${DATA_DIR}/app.db}"
if [ -f "${DB_PATH}" ]; then
  PRE_BAK="${BACKUP_PRE_DIR}/app-$(date -u +%Y%m%d-%H%M%S).db"
  sqlite3 "${DB_PATH}" ".backup '${PRE_BAK}'"
  chmod 600 "${PRE_BAK}"
  if [ "$(sqlite3 "${PRE_BAK}" "PRAGMA integrity_check;")" != "ok" ]; then
    echo "Pre-deploy SQLite backup failed integrity check!" >&2
    exit 1
  fi
  echo "Pre-deploy SQLite backup verified: ${PRE_BAK}"
fi

# 2. Ensure executable script permissions & clean Unix line endings
cd "${APP_DIR}"
sed -i 's/\r$//' infra/scripts/*.sh infra/scripts/*.mjs scripts/*.sh 2>/dev/null || true
chmod +x infra/scripts/*.sh infra/scripts/*.mjs scripts/*.sh 2>/dev/null || true

# 3. Ensure Nginx Brotli static module & production runtime deps (including undici) are present
if ! dpkg -s libnginx-mod-http-brotli-static >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnginx-mod-http-brotli-static
fi

if [ ! -d "${APP_DIR}/node_modules/undici" ]; then
  npm install --omit=dev --workspace=@subflow/server --no-audit --no-fund
fi

# 4. Install hardened journald retention (150M max) & Nginx logrotate (14d compressed)
mkdir -p /etc/systemd/journald.conf.d
cat > "/etc/systemd/journald.conf.d/${SERVICE_NAME}.conf" <<'EOF'
[Journal]
SystemMaxUse=150M
MaxRetentionSec=14day
EOF
systemctl restart systemd-journald

cat > "/etc/logrotate.d/${SERVICE_NAME}" <<'EOF'
/var/log/nginx/*.log {
    daily
    missingok
    rotate 14
    compress
    delaycompress
    notifempty
    create 0640 www-data adm
    sharedscripts
    postrotate
        [ -s /run/nginx.pid ] && kill -USR1 "$(cat /run/nginx.pid)" 2>/dev/null || true
    endscript
}
EOF

# 5. Run idempotent Drizzle migration + seed
NODE_OPTIONS="--max-old-space-size=512" node packages/server/dist/db/migrate.js
NODE_OPTIONS="--max-old-space-size=512" node packages/server/dist/db/seed.js

chown -R "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}"
chmod 750 "${DATA_DIR}"
chmod 700 "${DATA_DIR}/receipts"

# 6. Install Nginx site configs and validate before reload (when rendered files exist)
if compgen -G "infra/nginx/*.conf" >/dev/null; then
  nginx -t
  systemctl reload nginx
fi

# 7. Install systemd services & timers, restart core daemon
cp infra/systemd/*.service /etc/systemd/system/
cp infra/systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable "${SERVICE_NAME}.service" "${SERVICE_NAME}-backup.timer" "${SERVICE_NAME}-watchdog.timer" "${SERVICE_NAME}-cf-sync.timer"
systemctl restart "${SERVICE_NAME}.service"
systemctl start "${SERVICE_NAME}-backup.timer" "${SERVICE_NAME}-watchdog.timer" "${SERVICE_NAME}-cf-sync.timer"

# 8. Poll localhost-only /internal/health
HEALTH_PORT="${PORT:-3000}"
HEALTH_OK=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${HEALTH_PORT}/internal/health" >/tmp/sf-health.json 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
  sleep 0.5
done

systemctl is-active --quiet "${SERVICE_NAME}.service"
if [ "${HEALTH_OK}" -ne 1 ]; then
  echo "Core service failed /internal/health probe" >&2
  exit 1
fi
cat /tmp/sf-health.json
rm -f /tmp/sf-health.json
