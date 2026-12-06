#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-./.env}"
if [ ! -f "${ENV_FILE}" ] && [ -f "/etc/subflow/.env" ]; then
  ENV_FILE="/etc/subflow/.env"
fi

if [ ! -f "${ENV_FILE}" ] || [ -L "${ENV_FILE}" ]; then
  echo "Missing or symlinked ${ENV_FILE}. Pass ENV_FILE=/path/to/.env" >&2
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

if [[ "${TELEGRAM_BOT_TOKEN:-}" == *PENDING_* ]] || [ -z "${TELEGRAM_BOT_TOKEN:-}" ]; then
  echo "TELEGRAM_BOT_TOKEN is not configured in ${ENV_FILE}" >&2
  exit 1
fi

if [[ "${TELEGRAM_BOT_TOKEN}" =~ [[:space:]\"\'] ]]; then
  echo "Invalid characters in TELEGRAM_BOT_TOKEN" >&2
  exit 1
fi

TARGET_HOST="${MINIAPP_DOMAIN:-}"
if [ -z "${TARGET_HOST}" ] && [ -n "${PUBLIC_URL:-}" ]; then
  TARGET_HOST="${PUBLIC_URL#https://}"
  TARGET_HOST="${TARGET_HOST#http://}"
  TARGET_HOST="${TARGET_HOST%%/*}"
fi

if [ -z "${TARGET_HOST}" ]; then
  echo "Missing MINIAPP_DOMAIN or PUBLIC_URL in ${ENV_FILE}" >&2
  exit 1
fi

MENU_LABEL="${BOT_MENU_LABEL:-}"
if [ -z "${MENU_LABEL}" ] && [ -n "${DATABASE_PATH:-}" ] && [ -f "${DATABASE_PATH}" ] && command -v sqlite3 >/dev/null 2>&1; then
  DB_BOT_TEXTS="$(sqlite3 "${DATABASE_PATH}" "SELECT value_json FROM settings WHERE key='bot_texts' LIMIT 1;" 2>/dev/null || true)"
  DB_BRAND_NAME="$(sqlite3 "${DATABASE_PATH}" "SELECT value_json FROM settings WHERE key='brand_name' LIMIT 1;" 2>/dev/null || true)"
  MENU_LABEL="$(node -e '
    try {
      const bt = process.argv[1] ? JSON.parse(process.argv[1]) : {};
      const bn = process.argv[2] ? JSON.parse(process.argv[2]) : "";
      const txt = String(bt.menu_button_label || bt.shop_button_label || bn || "").trim();
      if (txt) process.stdout.write(txt);
    } catch {}
  ' "${DB_BOT_TEXTS}" "${DB_BRAND_NAME}" 2>/dev/null || true)"
fi
if [ -z "${MENU_LABEL}" ]; then
  if [ -n "${APP_NAME:-}" ]; then
    MENU_LABEL="فروشگاه ${APP_NAME}"
  else
    MENU_LABEL="Shop"
  fi
fi
WEBHOOK_URL="https://${TARGET_HOST}/wh/${WEBHOOK_PATH_SECRET}"
API_BASE="https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}"

tg_curl_post() {
  local endpoint="$1"
  local payload="$2"
  printf 'url = "%s/%s"\n' "${API_BASE}" "${endpoint}" \
    | curl -fsSL -K - -X POST -H "Content-Type: application/json" --data-binary "${payload}"
}

tg_curl_get() {
  local endpoint="$1"
  printf 'url = "%s/%s"\n' "${API_BASE}" "${endpoint}" \
    | curl -fsSL -K -
}

SET_WEBHOOK_JSON="$(node -e '
  console.log(JSON.stringify({
    url: process.argv[1],
    secret_token: process.argv[2],
    max_connections: 30,
    drop_pending_updates: false,
    allowed_updates: ["message", "callback_query"]
  }));
' "${WEBHOOK_URL}" "${TELEGRAM_WEBHOOK_SECRET:-}")"

SET_MENU_JSON="$(node -e '
  console.log(JSON.stringify({
    menu_button: {
      type: "web_app",
      text: process.argv[1],
      web_app: { url: "https://" + process.argv[2] }
    }
  }));
' "${MENU_LABEL}" "${TARGET_HOST}")"

echo "=== Registering Telegram Webhook (target: https://${TARGET_HOST}/wh/[REDACTED]) ==="
tg_curl_post "setWebhook" "${SET_WEBHOOK_JSON}" | sed -E 's|/wh/[A-Za-z0-9_-]+|/wh/[REDACTED]|g'
echo ""

echo "=== Registering Bot Menu Button (WebApp) ==="
tg_curl_post "setChatMenuButton" "${SET_MENU_JSON}"
echo ""

echo "=== Verifying getWebhookInfo ==="
tg_curl_get "getWebhookInfo" | sed -E 's|/wh/[A-Za-z0-9_-]+|/wh/[REDACTED]|g'
echo ""
