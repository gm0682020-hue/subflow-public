#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-./.env}"
if [ ! -f "${ENV_FILE}" ] && [ -f "/etc/subflow/.env" ]; then
  ENV_FILE="/etc/subflow/.env"
fi

if [ ! -f "${ENV_FILE}" ]; then
  echo "Missing ${ENV_FILE}. Pass ENV_FILE=/path/to/.env" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

if [[ "${TELEGRAM_BOT_TOKEN:-}" == *PENDING_* ]] || [ -z "${TELEGRAM_BOT_TOKEN:-}" ]; then
  echo "TELEGRAM_BOT_TOKEN is not configured in ${ENV_FILE}" >&2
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

MENU_LABEL="${BOT_MENU_LABEL:-Shop}"
WEBHOOK_URL="https://${TARGET_HOST}/wh/${WEBHOOK_PATH_SECRET}"
API_BASE="https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}"

echo "=== Registering Telegram Webhook (target: https://${TARGET_HOST}/wh/[REDACTED]) ==="
curl -fsSL -X POST "${API_BASE}/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{
    \"url\": \"${WEBHOOK_URL}\",
    \"secret_token\": \"${TELEGRAM_WEBHOOK_SECRET}\",
    \"max_connections\": 30,
    \"drop_pending_updates\": false,
    \"allowed_updates\": [\"message\", \"callback_query\"]
  }" | sed -E 's|/wh/[A-Za-z0-9_-]+|/wh/[REDACTED]|g'
echo ""

echo "=== Registering Bot Menu Button (WebApp) ==="
curl -fsSL -X POST "${API_BASE}/setChatMenuButton" \
  -H "Content-Type: application/json" \
  -d "{
    \"menu_button\": {
      \"type\": \"web_app\",
      \"text\": \"${MENU_LABEL}\",
      \"web_app\": { \"url\": \"https://${TARGET_HOST}\" }
    }
  }"
echo ""

echo "=== Verifying getWebhookInfo ==="
curl -fsSL "${API_BASE}/getWebhookInfo" | sed -E 's|/wh/[A-Za-z0-9_-]+|/wh/[REDACTED]|g'
echo ""
