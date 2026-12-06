#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/subflow}"
DATA_DIR="${DATA_DIR:-/var/lib/subflow}"
ENV_FILE="${ENV_FILE:-/etc/subflow/.env}"
BACKUP_PRE_DIR="${BACKUP_PRE_DIR:-/var/backups/subflow/pre-deploy}"
SERVICE_USER="${SERVICE_USER:-subflow}"
SERVICE_NAME="${SERVICE_NAME:-subflow}"

if [ ! -f "${ENV_FILE}" ] || [ -L "${ENV_FILE}" ]; then
  echo "Missing or symlinked ${ENV_FILE}" >&2
  exit 1
fi

load_env_file() {
  local file="$1" line key val
  while IFS= read -r line || [ -n "${line}" ]; do
    line="${line%$'\r'}"
    [[ -z "${line}" || "${line}" =~ ^[[:space:]]*# ]] && continue
    if [[ "${line}" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val#"${val%%[![:space:]]*}"}"
      val="${val%"${val##*[![:space:]]}"}"
      if [[ "${val}" =~ ^\"(.*)\"$ ]]; then
        val="${BASH_REMATCH[1]}"
        val="${val//\\\"/\"}"
        val="${val//\\\\/\\}"
      elif [[ "${val}" =~ ^\'(.*)\'$ ]]; then
        val="${BASH_REMATCH[1]}"
      fi
      export "${key}=${val}"
    fi
  done < "${file}"
}

load_env_file "${ENV_FILE}"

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

# 2. Ensure executable script permissions & clean Unix line endings without dirtying clean checkouts
cd "${APP_DIR}"
for sf in infra/scripts/*.sh infra/scripts/*.mjs scripts/*.sh; do
  [ -f "${sf}" ] || continue
  grep -q $'\r' "${sf}" 2>/dev/null && sed -i 's/\r$//' "${sf}" || true
  [ -x "${sf}" ] || chmod +x "${sf}" 2>/dev/null || true
done

# 3. Ensure optional Nginx Brotli static module & production runtime deps (including undici) are present
if ! dpkg -s libnginx-mod-http-brotli-static >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnginx-mod-http-brotli-static >/dev/null 2>&1 \
    || echo "NOTE: libnginx-mod-http-brotli-static unavailable; using gzip_static."
fi

if [ ! -d "${APP_DIR}/node_modules/undici" ]; then
  npm install --omit=dev --workspace=@subflow/server --no-audit --no-fund
fi

# 4. Install hardened journald retention (150M max) & Nginx logrotate (14d compressed) without colliding with distro /etc/logrotate.d/nginx
mkdir -p /etc/systemd/journald.conf.d
cat > "/etc/systemd/journald.conf.d/${SERVICE_NAME}.conf" <<'EOF'
[Journal]
SystemMaxUse=150M
MaxRetentionSec=14day
EOF
systemctl restart systemd-journald

if [ -f /etc/logrotate.d/nginx ] && grep -qE '/var/log/nginx/\*\.log' /etc/logrotate.d/nginx 2>/dev/null; then
  rm -f "/etc/logrotate.d/${SERVICE_NAME}"
else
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
fi

# 5. Run idempotent Drizzle migration + seed & scrub bootstrap plaintext password after seeding
NODE_OPTIONS="--max-old-space-size=512" node packages/server/dist/db/migrate.js
ENV_FILE="${ENV_FILE}" NODE_OPTIONS="--max-old-space-size=512" node packages/server/dist/db/seed.js

ENV_DIR="$(dirname "${ENV_FILE}")"
if [ -f "${DATA_DIR}/.setup-locked" ] || { [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [[ "${TELEGRAM_BOT_TOKEN}" != *PENDING_* ]]; }; then
  chown root:"${SERVICE_USER}" "${ENV_DIR}" "${ENV_FILE}" 2>/dev/null || true
  chmod 750 "${ENV_DIR}"
  chmod 640 "${ENV_FILE}"
fi

chown -R "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}"
chmod 750 "${DATA_DIR}"
chmod 700 "${DATA_DIR}/receipts"

# 6. Refresh deployed Nginx CSP hashes cleanly (preserving git checkout) and reload Nginx
if [ -n "${MINIAPP_DOMAIN:-}" ] && [ -f "/etc/nginx/conf.d/${MINIAPP_DOMAIN}.conf" ] && [ -f infra/scripts/emit-csp-hashes.mjs ]; then
  node infra/scripts/emit-csp-hashes.mjs --target "/etc/nginx/conf.d/${MINIAPP_DOMAIN}.conf" || true
fi
if [ -d /etc/nginx/conf.d ] && compgen -G "/etc/nginx/conf.d/*.conf" >/dev/null; then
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
