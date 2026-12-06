#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/lib/subflow}"
DB_PATH="${DATABASE_PATH:-${DATA_DIR}/app.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/subflow}"
STATUS_FILE="${BACKUP_STATUS_FILE:-${DATA_DIR}/last-backup.json}"
SERVICE_USER="${SERVICE_USER:-subflow}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
RAW_DB="${BACKUP_DIR}/app-${STAMP}.db"
GZ_FILE="${RAW_DB}.gz"
FINAL_FILE="${GZ_FILE}"

notify_failure() {
  local reason="$1"
  if [ -z "${TELEGRAM_BOT_TOKEN:-}" ]; then
    return 0
  fi
  local chat_ids=""
  local port="${PORT:-3000}"
  chat_ids="$(curl -fsS --max-time 3 "http://127.0.0.1:${port}/internal/alert-target" 2>/dev/null | node -e '
    try { const d = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log((d.allChatIds||[]).join(" ")); } catch {}
  ' || true)"
  if [ -z "${chat_ids}" ] && [ -f "${DB_PATH}" ]; then
    chat_ids="$(node -e '
      const { execFileSync } = require("node:child_process");
      const out = [];
      try {
        const a = execFileSync("sqlite3", ["-readonly", process.argv[1], "SELECT value_json FROM settings WHERE key=\x27admin_alerts_channel\x27;"], { encoding: "utf8" }).trim();
        if (a) { const p = JSON.parse(a); if (p.enabled && p.chatId) out.push(p.chatId); }
      } catch {}
      try {
        const l = execFileSync("sqlite3", ["-readonly", process.argv[1], "SELECT value_json FROM settings WHERE key=\x27admin_notify_chat_ids\x27;"], { encoding: "utf8" }).trim();
        if (l) for (const id of JSON.parse(l)) out.push(String(id));
      } catch {}
      console.log([...new Set(out)].join(" "));
    ' "${DB_PATH}" 2>/dev/null || true)"
  fi
  if [ -z "${chat_ids}" ]; then
    chat_ids="${ADMIN_ALERT_CHANNEL_ID:-${ADMIN_NOTIFY_CHAT_IDS:-${ADMIN_IDS:-}}}"
  fi
  local payload=""
  for cid in ${chat_ids//,/ }; do
    if [[ "${cid}" =~ ^-?[0-9]+$ ]] && [[ ! "${TELEGRAM_BOT_TOKEN}" =~ [[:space:]\"\'] ]]; then
      payload="$(node -e 'console.log(JSON.stringify({ chat_id: Number(process.argv[1]), text: `[Backup Failed] ${process.argv[2]}` }))' "${cid}" "${reason}")"
      printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "${TELEGRAM_BOT_TOKEN}" \
        | curl -fsSL --max-time 10 -K - -X POST -H "Content-Type: application/json" --data-binary "${payload}" >/dev/null 2>&1 || true
    fi
  done
}

on_error() {
  local line="$1"
  rm -f "${RAW_DB}" "${GZ_FILE}"
  notify_failure "SQLite backup failed at line ${line}"
}
trap 'on_error $LINENO' ERR

mkdir -p "${BACKUP_DIR}" "${DATA_DIR}"
chgrp -f "${SERVICE_USER}" "${BACKUP_DIR}" 2>/dev/null || true
chmod 750 "${BACKUP_DIR}"

if [ ! -f "${DB_PATH}" ]; then
  echo "Database not found at ${DB_PATH}" >&2
  exit 1
fi

sqlite3 "${DB_PATH}" ".backup '${RAW_DB}'"
chgrp -f "${SERVICE_USER}" "${RAW_DB}" 2>/dev/null || true
chmod 640 "${RAW_DB}"

INTEGRITY="$(sqlite3 "${RAW_DB}" "PRAGMA integrity_check;")"
if [ "${INTEGRITY}" != "ok" ]; then
  echo "Backup integrity check failed: ${INTEGRITY}" >&2
  rm -f "${RAW_DB}"
  exit 1
fi

gzip -9 -f "${RAW_DB}"
chgrp -f "${SERVICE_USER}" "${GZ_FILE}" 2>/dev/null || true
chmod 640 "${GZ_FILE}"

ENCRYPTED=false
if [ -n "${BACKUP_ENCRYPTION_KEY:-}" ]; then
  ENC_FILE="${GZ_FILE}.enc"
  node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const key = crypto.createHash("sha256").update(process.env.BACKUP_ENCRYPTION_KEY, "utf8").digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plain = fs.readFileSync(process.argv[1]);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    fs.writeFileSync(process.argv[2], Buffer.concat([iv, tag, enc]), { mode: 0o640 });
  ' "${GZ_FILE}" "${ENC_FILE}"
  chgrp -f "${SERVICE_USER}" "${ENC_FILE}" 2>/dev/null || true
  chmod 640 "${ENC_FILE}"
  shred -u "${GZ_FILE}" 2>/dev/null || rm -f "${GZ_FILE}"
  FINAL_FILE="${ENC_FILE}"
  ENCRYPTED=true
fi

SIZE_BYTES="$(stat -c %s "${FINAL_FILE}" 2>/dev/null || wc -c < "${FINAL_FILE}")"
TS_MS="$(date +%s000)"
STATUS_WRITER_JS='
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const [out, tsMs, file, sizeBytes, encrypted] = process.argv.slice(1);
  const tmp = path.join(path.dirname(out), `.last-backup.${crypto.randomBytes(6).toString("hex")}.tmp`);
  const payload = JSON.stringify({
    tsMs: Number(tsMs),
    file,
    sizeBytes: Number(sizeBytes),
    integrity: "ok",
    encrypted: encrypted === "true"
  }) + "\n";
  fs.writeFileSync(tmp, payload, { flag: "wx", mode: 0o644, encoding: "utf8" });
  fs.renameSync(tmp, out);
'
if [ "$(id -u)" -eq 0 ] && id "${SERVICE_USER}" >/dev/null 2>&1; then
  runuser -u "${SERVICE_USER}" -- node -e "${STATUS_WRITER_JS}" "${STATUS_FILE}" "${TS_MS}" "${FINAL_FILE}" "${SIZE_BYTES}" "${ENCRYPTED}"
else
  node -e "${STATUS_WRITER_JS}" "${STATUS_FILE}" "${TS_MS}" "${FINAL_FILE}" "${SIZE_BYTES}" "${ENCRYPTED}"
fi

find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name "app-*.db" -o -name "app-*.db.gz" -o -name "app-*.db.gz.enc" \) -mtime +14 -delete
if [ -d "${BACKUP_DIR}/pre-deploy" ]; then
  find "${BACKUP_DIR}/pre-deploy" -maxdepth 1 -type f -name "app-*.db" -mtime +14 -delete
fi

echo "Backup verified OK: ${FINAL_FILE} (${SIZE_BYTES} bytes, encrypted=${ENCRYPTED})"
