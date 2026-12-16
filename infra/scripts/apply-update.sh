#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/subflow}"
DB_DIR="${DB_DIR:-/var/lib/subflow}"
ENV_FILE="${ENV_FILE:-/etc/subflow/.env}"
SERVICE_USER="${SERVICE_USER:-subflow}"
REQ_FILE="${DB_DIR}/update-request.json"
STATUS_FILE="${DB_DIR}/update-status.json"
MANUAL_MODE=0
if [ "${1:-}" = "--manual" ] || [ "${1:-}" = "--force" ]; then
  MANUAL_MODE=1
fi

if [ "${MANUAL_MODE}" -ne 1 ] && [ ! -f "${REQ_FILE}" ]; then
  if [ -t 0 ] || [ -t 1 ]; then
    echo "No pending ${REQ_FILE} found. Pass --manual to run a manual upgrade directly." >&2
  fi
  exit 0
fi

write_status() {
  local state="$1"
  local message="$2"
  local writer_js='
    const fs = require("node:fs");
    const path = require("node:path");
    const crypto = require("node:crypto");
    const [out, state, message] = process.argv.slice(1);
    const tmp = path.join(path.dirname(out), `.update-status.${crypto.randomBytes(6).toString("hex")}.tmp`);
    const payload = JSON.stringify({ state, message, updatedAt: Date.now() }, null, 2) + "\n";
    fs.writeFileSync(tmp, payload, { flag: "wx", mode: 0o644, encoding: "utf8" });
    fs.renameSync(tmp, out);
  '
  if [ "$(id -u)" -eq 0 ] && id "${SERVICE_USER}" >/dev/null 2>&1; then
    runuser -u "${SERVICE_USER}" -- node -e "${writer_js}" "${STATUS_FILE}" "${state}" "${message}"
  else
    node -e "${writer_js}" "${STATUS_FILE}" "${state}" "${message}"
  fi
}

if [ "$(id -u)" -eq 0 ] && id "${SERVICE_USER}" >/dev/null 2>&1; then
  runuser -u "${SERVICE_USER}" -- rm -f "${REQ_FILE}"
else
  rm -f "${REQ_FILE}"
fi
write_status "running" "در حال دریافت به‌روزرسانی، بکاپ دیتابیس و بیلد نسخه جدید..."

cd "${APP_DIR}"
BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'main')"
if [ "${BRANCH}" = "HEAD" ] || [ -z "${BRANCH}" ]; then
  BRANCH="main"
fi

git checkout -- package-lock.json 2>/dev/null || true

if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null || true)" ]; then
  write_status "failed" "فایل‌های سورس روی سرور تغییر دستی دارند؛ ابتدا وضعیت git را بررسی کنید."
  exit 1
fi

if ! git fetch --depth 1 origin "${BRANCH}"; then
  write_status "failed" "دریافت سورس از گیت‌هاب انجام نشد (git fetch خطا داد)."
  exit 1
fi

if ! git merge --ff-only "origin/${BRANCH}" 2>/dev/null; then
  git reset --hard "origin/${BRANCH}"
fi

chmod +x scripts/*.sh infra/scripts/*.sh 2>/dev/null || true

if ! bash scripts/install.sh --upgrade --non-interactive --env-file "${ENV_FILE}"; then
  write_status "failed" "فرایند ارتقا با خطا متوقف شد؛ وضعیت در journalctl -u subflow-update.service قابل بررسی است."
  exit 1
fi

NEW_VER="$(node -e 'const fs=require("node:fs");try{process.stdout.write(JSON.parse(fs.readFileSync("package.json","utf8")).version||"");}catch{}')"
NEW_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo '')"
write_status "completed" "ارتقا به نسخه ${NEW_VER:-جدید} (${NEW_SHA:-ok}) با موفقیت انجام شد."
