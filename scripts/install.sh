#!/usr/bin/env bash
# ==============================================================================
# SubFlow Universal Installer (Ubuntu 22.04 / 24.04 / 26.04, Debian 12+, macOS)
#
# Supports BOTH one-line remote execution (`curl -fsSL ... | sudo bash`) and
# local invocation (`./scripts/install.sh [options]`).
# ==============================================================================
set -euo pipefail

DRY_RUN=0
NON_INTERACTIVE=0
MODE="auto"
ACTION="install"
REPO_URL="${SUBFLOW_REPO_URL:-https://github.com/gm0682020-hue/subflow-public.git}"
REPO_BRANCH="${SUBFLOW_REPO_BRANCH:-main}"
INSTALL_DIR="${SUBFLOW_INSTALL_DIR:-}"
ENV_FILE="${ENV_FILE:-}"
ONBOARD_MODE=""

usage() {
  cat <<'EOF'
SubFlow Universal Installer (Ubuntu 22.04 / 24.04 / 26.04, Debian 12+, macOS)

One-line Quick Install:
  curl -fsSL https://raw.githubusercontent.com/gm0682020-hue/subflow-public/main/scripts/install.sh | sudo bash

Usage:
  install.sh [options]

Options:
  --mode <auto|local|vps>   Target deployment mode (default: auto)
  --install-dir <path>      Target directory (default: /opt/subflow for VPS, ./subflow if piped locally)
  --env-file <path>         Environment file path (default: /etc/subflow/.env for VPS, ./.env for local)
  --repo <url>              Git repository URL when bootstrapping remotely
  --branch <name>           Git branch to clone/update (default: main)
  --setup-web               Defer initial setup to the secure /setup Web UI
  --non-interactive         Accept safe defaults without prompting (enables /setup if unconfigured)
  --upgrade                 Pull latest changes, take SQLite backup, rebuild, migrate, and restart
  --uninstall               Disable systemd units & timers cleanly (preserves DB and .env)
  --doctor                  Run comprehensive diagnostics
  --unlock-setup            Temporarily re-open the /setup UI on the configured instance
  --dry-run                 Simulate planned steps without mutating files or system packages
  --help, -h                Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h)
      usage
      exit 0
      ;;
    --dry-run)
      DRY_RUN=1
      ;;
    --non-interactive|-y)
      NON_INTERACTIVE=1
      ;;
    --mode)
      MODE="${2:-auto}"
      shift
      ;;
    --install-dir)
      INSTALL_DIR="${2:-}"
      shift
      ;;
    --env-file|--target-env)
      ENV_FILE="${2:-}"
      shift
      ;;
    --repo)
      REPO_URL="${2:-${REPO_URL}}"
      shift
      ;;
    --branch)
      REPO_BRANCH="${2:-${REPO_BRANCH}}"
      shift
      ;;
    --setup-web|--defer-web)
      ONBOARD_MODE="web"
      ;;
    --upgrade)
      ACTION="upgrade"
      ;;
    --uninstall)
      ACTION="uninstall"
      ;;
    --doctor)
      ACTION="doctor"
      ;;
    --unlock-setup)
      ACTION="unlock-setup"
      ;;
    *)
      echo "[subflow-install] Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

OS="$(uname -s)"
ARCH="$(uname -m)"
if [ "${MODE}" = "auto" ]; then
  if [ "${OS}" = "Linux" ] && [ "$(id -u)" -eq 0 ] && command -v systemctl >/dev/null 2>&1; then
    MODE="vps"
  else
    MODE="local"
  fi
fi

# Resolve source directory cleanly even when piped via `curl | bash`
SCRIPT_SRC="${BASH_SOURCE[0]:-}"
LOCAL_REPO_ROOT=""
if [ -n "${SCRIPT_SRC}" ] && [ -f "${SCRIPT_SRC}" ]; then
  CANDIDATE_ROOT="$(cd "$(dirname "${SCRIPT_SRC}")/.." && pwd)"
  if [ -f "${CANDIDATE_ROOT}/package.json" ] && [ -d "${CANDIDATE_ROOT}/packages/server" ]; then
    LOCAL_REPO_ROOT="${CANDIDATE_ROOT}"
  fi
fi

if [ -n "${INSTALL_DIR}" ]; then
  APP_DIR="${INSTALL_DIR}"
elif [ -n "${LOCAL_REPO_ROOT}" ]; then
  APP_DIR="${LOCAL_REPO_ROOT}"
elif [ "${MODE}" = "vps" ]; then
  APP_DIR="/opt/subflow"
else
  APP_DIR="$(pwd)/subflow"
fi

if [ -z "${ENV_FILE}" ]; then
  if [ "${MODE}" = "vps" ] && [ "$(id -u)" -eq 0 ]; then
    ENV_FILE="/etc/subflow/.env"
  else
    ENV_FILE="${APP_DIR}/.env"
  fi
fi

if [ "$(id -u)" -eq 0 ] && [ "${DRY_RUN}" -eq 0 ]; then
  LOG_FILE="/var/log/subflow-install.log"
else
  LOG_FILE="${TMPDIR:-/tmp}/subflow-install.log"
fi

log() {
  local line="[subflow-install] $*"
  echo "${line}"
  if [ "${DRY_RUN}" -eq 0 ] && [ -w "$(dirname "${LOG_FILE}")" ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${line}" >>"${LOG_FILE}" 2>/dev/null || true
  fi
}

run_cmd() {
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

prompt_tty() {
  local question="$1"
  local default_val="${2:-}"
  local ans=""
  if [ "${NON_INTERACTIVE}" -eq 1 ] || { [ ! -t 0 ] && [ ! -r /dev/tty ]; }; then
    echo "${default_val}"
    return 0
  fi
  if [ -r /dev/tty ]; then
    printf "%s" "${question}" >/dev/tty
    IFS= read -r ans </dev/tty || ans=""
  else
    printf "%s" "${question}"
    IFS= read -r ans || ans=""
  fi
  ans="${ans#"${ans%%[![:space:]]*}"}"
  ans="${ans%"${ans##*[![:space:]]}"}"
  if [ -z "${ans}" ]; then
    echo "${default_val}"
  else
    echo "${ans}"
  fi
}

on_err() {
  local line="$1"
  echo "[subflow-install] ERROR at line ${line}. Inspect ${LOG_FILE} or see docs/INSTALL.md." >&2
}
trap 'on_err $LINENO' ERR

DISTRO_ID="unknown"
DISTRO_VER="unknown"
DISTRO_CODENAME="unknown"
if [ "${OS}" = "Linux" ] && [ -f /etc/os-release ]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  DISTRO_ID="${ID:-unknown}"
  DISTRO_VER="${VERSION_ID:-unknown}"
  DISTRO_CODENAME="${VERSION_CODENAME:-unknown}"
fi

log "=== SubFlow Universal Installer ==="
log "Host   : OS=${OS} Distro=${DISTRO_ID}/${DISTRO_VER} (${DISTRO_CODENAME}) Arch=${ARCH}"
log "Mode   : Mode=${MODE} Action=${ACTION}"
log "Paths  : AppDir=${APP_DIR} EnvFile=${ENV_FILE}"
if [ "${DRY_RUN}" -eq 0 ] && [ "${MODE}" = "vps" ]; then
  echo ""
  echo "Workspace & System Layout:"
  echo "  • Source & Build   : ${APP_DIR}"
  echo "  • Secrets & Env    : ${ENV_FILE} (chmod 600/640)"
  echo "  • SQLite Database  : /var/lib/subflow/app.db (WAL + Receipts)"
  echo "  • Daily Backups    : /var/backups/subflow"
  echo "  • Nginx Sites      : /etc/nginx/conf.d/"
  echo "  • Install Log      : ${LOG_FILE}"
  echo ""
fi

wait_for_apt_locks() {
  [ "${DRY_RUN}" -eq 1 ] && return 0
  command -v apt-get >/dev/null 2>&1 || return 0
  local waited=0
  while fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 \
    || fuser /var/lib/apt/lists/lock >/dev/null 2>&1 \
    || pgrep -x unattended-upgr >/dev/null 2>&1; do
    if [ "${waited}" -ge 90 ]; then
      log "WARN: apt lock still busy after 90s; proceeding carefully."
      break
    fi
    if [ "${waited}" -eq 0 ]; then
      log "Waiting for background apt/unattended-upgrades lock..."
    fi
    sleep 3
    waited=$((waited + 3))
  done
}

install_linux_prereqs() {
  [ "${MODE}" = "vps" ] || return 0
  [ "${OS}" = "Linux" ] || return 0
  if [ "$(id -u)" -ne 0 ]; then
    echo "Please re-run with sudo/root for VPS mode installation." >&2
    exit 1
  fi

  case "${DISTRO_ID}" in
    ubuntu)
      case "${DISTRO_VER}" in
        22.04*|24.04*|26.04*) ;;
        *)
          log "WARN: Untested Ubuntu version (${DISTRO_VER}); recommended: 22.04, 24.04, or 26.04."
          ;;
      esac
      ;;
    debian)
      log "Debian ${DISTRO_VER} detected — compatible APT pipeline active."
      ;;
    *)
      if ! command -v apt-get >/dev/null 2>&1; then
        echo "Unsupported Linux distro without apt-get. Use --mode local after installing Node.js >= 22." >&2
        exit 1
      fi
      ;;
  esac

  wait_for_apt_locks
  export DEBIAN_FRONTEND=noninteractive
  log "Installing required system packages (curl, git, sqlite3, nginx, build tools)..."
  run_cmd apt-get update -qq
  run_cmd apt-get install -y -qq \
    ca-certificates curl gnupg git sqlite3 openssl nginx logrotate ufw build-essential python3

  # Optional Brotli static module — present on Ubuntu 24.04, gracefully optional on 22.04/26.04 variants
  if [ "${DRY_RUN}" -eq 0 ]; then
    apt-get install -y -qq libnginx-mod-http-brotli-static >/dev/null 2>&1 \
      || log "NOTE: libnginx-mod-http-brotli-static unavailable on ${DISTRO_ID} ${DISTRO_VER}; gzip_static will be used automatically."
  else
    echo "[dry-run] apt-get install -y -qq libnginx-mod-http-brotli-static || true"
  fi
}

ensure_node_22() {
  local need_install=0
  if ! command -v node >/dev/null 2>&1; then
    need_install=1
  else
    local major
    major="$(node -p 'process.versions.node.split(".")[0]')"
    if [ "${major}" -lt 22 ]; then
      log "Found Node.js $(node -v), upgrading to Node.js 22 LTS..."
      need_install=1
    fi
  fi

  if [ "${need_install}" -eq 1 ]; then
    if [ "${OS}" = "Linux" ] && [ "$(id -u)" -eq 0 ] && command -v apt-get >/dev/null 2>&1; then
      wait_for_apt_locks
      log "Installing Node.js 22.x LTS from NodeSource APT repository..."
      if [ "${DRY_RUN}" -eq 1 ]; then
        echo "[dry-run] Configure NodeSource 22.x keyring and apt-get install -y nodejs"
      else
        mkdir -p /etc/apt/keyrings
        curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
          | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
        echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
          >/etc/apt/sources.list.d/nodesource.list
        apt-get update -qq
        apt-get install -y -qq nodejs
      fi
    else
      echo "Node.js >= 22 is required. Install from https://nodejs.org/ and retry." >&2
      exit 1
    fi
  fi
  if command -v node >/dev/null 2>&1; then
    log "Node.js $(node -v) ready."
  fi
}

ensure_low_ram_swap() {
  [ "${OS}" = "Linux" ] || return 0
  [ "$(id -u)" -eq 0 ] || return 0
  local mem_kb swap_kb
  mem_kb="$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  swap_kb="$(awk '/SwapTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  if [ "${mem_kb}" -gt 0 ] && [ "${mem_kb}" -lt 1500000 ] && [ "${swap_kb}" -eq 0 ]; then
    if [ -f /swapfile ]; then
      log "Swapfile exists; enabling /swapfile..."
      run_cmd swapon /swapfile || true
      return 0
    fi
    local free_mb
    free_mb="$(df -m / | awk 'NR==2 {print $4}')"
    if [ "${free_mb:-0}" -ge 3072 ]; then
      log "Low-RAM host detected ($((mem_kb / 1024)) MB RAM, 0 swap). Provisioning 1 GB swapfile for safe Vite builds..."
      if [ "${DRY_RUN}" -eq 1 ]; then
        echo "[dry-run] create 1G /swapfile, mkswap, swapon, append fstab"
      else
        fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
        chmod 600 /swapfile
        mkswap /swapfile >/dev/null
        swapon /swapfile
        if ! grep -q '^/swapfile ' /etc/fstab; then
          echo '/swapfile none swap sw 0 0' >>/etc/fstab
        fi
      fi
    fi
  fi
}

prepare_repo() {
  if [ -n "${LOCAL_REPO_ROOT}" ] && [ "${ACTION}" = "install" ]; then
    cd "${APP_DIR}"
    return 0
  fi

  if [ -d "${APP_DIR}/.git" ]; then
    cd "${APP_DIR}"
    if [ "${ACTION}" = "upgrade" ]; then
      log "Updating repository in ${APP_DIR} (${REPO_BRANCH})..."
      run_cmd git fetch origin "${REPO_BRANCH}"
      run_cmd git pull --ff-only origin "${REPO_BRANCH}" || log "WARN: git pull skipped (local modifications present)."
    fi
    return 0
  fi

  log "Cloning SubFlow (${REPO_BRANCH}) into ${APP_DIR}..."
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "[dry-run] git clone --depth 1 --branch ${REPO_BRANCH} ${REPO_URL} ${APP_DIR}"
    return 0
  fi
  mkdir -p "$(dirname "${APP_DIR}")"
  git clone --depth 1 --branch "${REPO_BRANCH}" "${REPO_URL}" "${APP_DIR}"
  cd "${APP_DIR}"
}

check_nginx_brotli_supported() {
  if [ -f /etc/nginx/modules-enabled/50-mod-http-brotli-static.conf ] \
    || grep -rqi 'brotli' /etc/nginx/modules-enabled/ 2>/dev/null \
    || nginx -V 2>&1 | grep -qi 'brotli'; then
    return 0
  fi
  return 1
}

backup_existing_sqlite() {
  local db_target="./data/app.db"
  if [ -f "${ENV_FILE}" ]; then
    local from_env
    from_env="$(grep -E '^DATABASE_PATH=' "${ENV_FILE}" | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
    [ -n "${from_env}" ] && db_target="${from_env}"
  elif [ "${MODE}" = "vps" ]; then
    db_target="/var/lib/subflow/app.db"
  fi

  if [ -f "${db_target}" ]; then
    local bak_dir="/var/backups/subflow/pre-install"
    [ "${MODE}" != "vps" ] && bak_dir="${APP_DIR}/data/backups"
    local bak_file="${bak_dir}/app-$(date -u +%Y%m%d-%H%M%S).db"
    log "Existing SQLite DB detected (${db_target}); taking verified online backup..."
    if [ "${DRY_RUN}" -eq 1 ]; then
      echo "[dry-run] sqlite3 ${db_target} .backup ${bak_file}"
    else
      mkdir -p "${bak_dir}"
      sqlite3 "${db_target}" ".backup '${bak_file}'"
      chmod 600 "${bak_file}"
      if [ "$(sqlite3 "${bak_file}" "PRAGMA integrity_check;")" != "ok" ]; then
        echo "[subflow-install] Backup integrity check failed!" >&2
        exit 1
      fi
      log "Backup verified: ${bak_file}"
    fi
  fi
}

# Handle quick non-build actions when repository is present
if [ "${ACTION}" = "doctor" ]; then
  [ -d "${APP_DIR}" ] && cd "${APP_DIR}"
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "[dry-run] node tools/doctor/index.mjs -- --dry-run --target-env ${ENV_FILE}"
  else
    node tools/doctor/index.mjs -- --target-env "${ENV_FILE}"
  fi
  exit 0
fi

if [ "${ACTION}" = "unlock-setup" ]; then
  [ -d "${APP_DIR}" ] && cd "${APP_DIR}"
  run_cmd node packages/server/dist/unlock-setup.js --env-file "${ENV_FILE}"
  exit 0
fi

if [ "${ACTION}" = "uninstall" ]; then
  log "Disabling SubFlow systemd units & timers (preserving SQLite data and ${ENV_FILE})..."
  if [ "${MODE}" = "vps" ] && command -v systemctl >/dev/null 2>&1; then
    for unit in subflow.service subflow-backup.timer subflow-watchdog.timer subflow-cf-sync.timer subflow-update.path subflow-update.service; do
      run_cmd systemctl disable --now "${unit}" || true
    done
    run_cmd rm -f /etc/systemd/system/subflow*.service /etc/systemd/system/subflow*.timer /etc/systemd/system/subflow*.path
    run_cmd systemctl daemon-reload || true
  fi
  log "Uninstall complete. Database, backups, and ${ENV_FILE} were safely preserved."
  exit 0
fi

ensure_tls_certificate() {
  local root_dom="$1"
  local mini_dom="$2"
  local panel_dom="$3"

  if [ -f "/etc/ssl/cloudflare/${root_dom}.pem" ] && [ -f "/etc/ssl/cloudflare/${root_dom}.key" ]; then
    TLS_CERT="/etc/ssl/cloudflare/${root_dom}.pem"
    TLS_KEY="/etc/ssl/cloudflare/${root_dom}.key"
    log "Using existing Cloudflare Origin Certificate: ${TLS_CERT}"
    return 0
  fi
  if [ -f "/etc/letsencrypt/live/${mini_dom}/fullchain.pem" ] && [ -f "/etc/letsencrypt/live/${mini_dom}/privkey.pem" ]; then
    TLS_CERT="/etc/letsencrypt/live/${mini_dom}/fullchain.pem"
    TLS_KEY="/etc/letsencrypt/live/${mini_dom}/privkey.pem"
    log "Using existing Let's Encrypt certificate: ${TLS_CERT}"
    return 0
  fi
  if [ -f "/etc/ssl/subflow/${root_dom}.pem" ] && [ -f "/etc/ssl/subflow/${root_dom}.key" ]; then
    TLS_CERT="/etc/ssl/subflow/${root_dom}.pem"
    TLS_KEY="/etc/ssl/subflow/${root_dom}.key"
    log "Using existing SubFlow TLS certificate: ${TLS_CERT}"
    return 0
  fi

  local ssl_choice="1"
  if [ "${NON_INTERACTIVE}" -eq 0 ] && [ "${root_dom}" != "example.com" ]; then
    echo ""
    echo "TLS / HTTPS Origin Certificate options for ${root_dom}:"
    echo "  [1] Auto-generate self-signed SAN origin cert now (Recommended with Cloudflare SSL: Full)"
    echo "  [2] Provide paths to Cloudflare Origin Certificate (.pem and .key)"
    echo "  [3] Request Let's Encrypt certificate via certbot (requires DNS pointed directly to this IP)"
    ssl_choice="$(prompt_tty "Choose TLS option [1/2/3] (default 1): " "1")"
  fi

  if [ "${ssl_choice}" = "2" ]; then
    local in_cert in_key
    in_cert="$(prompt_tty "Path to certificate PEM file: " "/etc/ssl/cloudflare/${root_dom}.pem")"
    in_key="$(prompt_tty "Path to private key file: " "/etc/ssl/cloudflare/${root_dom}.key")"
    if [ -f "${in_cert}" ] && [ -f "${in_key}" ]; then
      TLS_CERT="${in_cert}"
      TLS_KEY="${in_key}"
      return 0
    fi
    log "WARN: Provided certificate paths not found; falling back to auto-generated origin certificate."
  elif [ "${ssl_choice}" = "3" ]; then
    if ! command -v certbot >/dev/null 2>&1; then
      wait_for_apt_locks
      apt-get install -y -qq certbot >/dev/null 2>&1 || true
    fi
    if command -v certbot >/dev/null 2>&1; then
      mkdir -p /var/www/letsencrypt
      if certbot certonly --webroot -w /var/www/letsencrypt --non-interactive --agree-tos \
        --register-unsafely-without-email -d "${mini_dom}" -d "${panel_dom}" -d "${root_dom}" 2>/dev/null; then
        TLS_CERT="/etc/letsencrypt/live/${mini_dom}/fullchain.pem"
        TLS_KEY="/etc/letsencrypt/live/${mini_dom}/privkey.pem"
        log "Obtained Let's Encrypt certificate: ${TLS_CERT}"
        return 0
      fi
    fi
    log "WARN: Certbot challenge did not succeed; falling back to auto-generated origin certificate."
  fi

  mkdir -p /etc/ssl/subflow
  TLS_CERT="/etc/ssl/subflow/${root_dom}.pem"
  TLS_KEY="/etc/ssl/subflow/${root_dom}.key"
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -keyout "${TLS_KEY}" -out "${TLS_CERT}" \
    -subj "/CN=${root_dom}" \
    -addext "subjectAltName=DNS:${root_dom},DNS:*.${root_dom},DNS:${mini_dom},DNS:${panel_dom}" >/dev/null 2>&1
  chmod 644 "${TLS_CERT}"
  chmod 600 "${TLS_KEY}"
  log "Generated self-signed SAN origin certificate at ${TLS_CERT} (use Cloudflare SSL: Full)."
}

is_local_port_in_use() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | grep -qE "[:.]${port}[[:space:]]" && return 0
  fi
  if command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1 && return 0
  fi
  return 1
}

pick_free_backend_port() {
  local start_port="${1:-3000}"
  local cand="${start_port}"
  while [ "${cand}" -le 3099 ]; do
    if ! is_local_port_in_use "${cand}"; then
      echo "${cand}"
      return 0
    fi
    cand=$((cand + 1))
  done
  echo "${start_port}"
}

configure_nginx_vhosts() {
  local root_dom="$1"
  local mini_dom="$2"
  local panel_dom="$3"
  local backend_port="$4"
  local https_port="${SUBFLOW_HTTPS_PORT:-443}"

  ensure_tls_certificate "${root_dom}" "${mini_dom}" "${panel_dom}"

  if [ ! -f /etc/nginx/conf.d/01-cloudflare-realip.inc ]; then
    bash infra/scripts/sync-cloudflare-ips.sh || {
      echo "# Cloudflare real-ip fallback" >/etc/nginx/conf.d/01-cloudflare-realip.inc
    }
  fi

  mkdir -p /etc/nginx/conf.d /var/www/letsencrypt
  local has_brotli=0
  if check_nginx_brotli_supported; then
    has_brotli=1
  fi

  if command -v ss >/dev/null 2>&1 && [ "${https_port}" = "443" ]; then
    local non_nginx_443
    non_nginx_443="$(ss -ltnp 'sport = :443' 2>/dev/null | grep -v 'nginx' | grep -E 'LISTEN|users:' || true)"
    if [ -n "${non_nginx_443}" ]; then
      log "WARN: Port 443 is held by another service (such as 3x-ui/Xray Reality or Caddy)."
      log "      If nginx reload fails, set SUBFLOW_HTTPS_PORT=8444 (or add an Xray fallback -> 127.0.0.1:8444)."
    fi
  fi

  local has_external_realip=0
  if grep -Rqs --exclude="00-subflow-common.conf" "real_ip_header" /etc/nginx/ 2>/dev/null; then
    has_external_realip=1
    log "Detected existing Nginx real_ip_header (coexistence mode); avoiding duplicate directive."
  fi

  local has_external_default_server=0
  if grep -RqsE --exclude="99-subflow-catchall.conf" --exclude="00-subflow-common.conf" --exclude="default" \
    "listen[[:space:]]+[^;]*default_server" /etc/nginx/conf.d /etc/nginx/sites-enabled 2>/dev/null; then
    has_external_default_server=1
    log "Detected pre-existing default_server vhost (coexistence mode); skipping SubFlow catch-all server."
  fi

  local has_external_root_vhost=0
  if grep -RqsE --exclude="${root_dom}.conf" \
    "server_name[[:space:]]+[^;]*\b${root_dom}\b" /etc/nginx/conf.d /etc/nginx/sites-enabled 2>/dev/null; then
    has_external_root_vhost=1
    log "Preserving pre-existing Nginx vhost serving ${root_dom} (coexistence mode)."
  fi

  render_nginx_file() {
    local src="$1"
    local dst="$2"
    [ -f "${src}" ] || return 0
    cp "${src}" "${dst}"
    sed -i "s|/etc/nginx/conf.d/01-cloudflare-realip.inc|/etc/nginx/conf.d/01-cloudflare-realip.inc|g" "${dst}"
    sed -i "s|127.0.0.1:3000|127.0.0.1:${backend_port}|g" "${dst}"
    sed -i "s|/opt/subflow|${APP_DIR}|g" "${dst}"
    sed -i "s|/etc/ssl/cloudflare/example.com.pem|${TLS_CERT}|g" "${dst}"
    sed -i "s|/etc/ssl/cloudflare/example.com.key|${TLS_KEY}|g" "${dst}"
    sed -i "s|app.example.com|${mini_dom}|g" "${dst}"
    sed -i "s|panel.example.com|${panel_dom}|g" "${dst}"
    sed -i "s|www.example.com|www.${root_dom}|g" "${dst}"
    sed -i "s|example.com|${root_dom}|g" "${dst}"
    if [ "${https_port}" != "443" ]; then
      sed -i "s|listen 443 ssl|listen ${https_port} ssl|g" "${dst}"
      sed -i "s|listen \[::\]:443 ssl|listen [::]:${https_port} ssl|g" "${dst}"
    fi
    if [ "${has_brotli}" -eq 0 ]; then
      sed -i '/brotli_static/d' "${dst}"
    fi
  }

  render_nginx_file "infra/nginx/00-subflow-common.conf" "/etc/nginx/conf.d/00-subflow-common.conf"
  if [ "${has_external_realip}" -eq 1 ]; then
    sed -i '/real_ip_header/d;/real_ip_recursive/d;/01-cloudflare-realip\.inc/d' "/etc/nginx/conf.d/00-subflow-common.conf"
  fi
  if [ "${has_external_root_vhost}" -eq 0 ]; then
    render_nginx_file "infra/nginx/example.com.conf" "/etc/nginx/conf.d/${root_dom}.conf"
  fi
  render_nginx_file "infra/nginx/app.example.com.conf" "/etc/nginx/conf.d/${mini_dom}.conf"
  render_nginx_file "infra/nginx/panel.example.com.conf" "/etc/nginx/conf.d/${panel_dom}.conf"

  if [ "${has_external_default_server}" -eq 0 ]; then
    render_nginx_file "infra/nginx/99-subflow-catchall.conf" "/etc/nginx/conf.d/99-subflow-catchall.conf"
    if [ -L /etc/nginx/sites-enabled/default ] || [ -f /etc/nginx/sites-enabled/default ]; then
      if grep -qiE 'Welcome to nginx|/var/www/html' /etc/nginx/sites-enabled/default 2>/dev/null \
        && ! grep -qiE 'pasargad|marzban|x-ui|3x-ui|proxy_pass' /etc/nginx/sites-enabled/default 2>/dev/null; then
        rm -f /etc/nginx/sites-enabled/default
      fi
    fi
  else
    rm -f /etc/nginx/conf.d/99-subflow-catchall.conf
  fi

  if nginx -t; then
    systemctl enable nginx >/dev/null 2>&1 || true
    systemctl reload nginx 2>/dev/null || systemctl restart nginx
    log "Nginx configured and reloaded for ${mini_dom} & ${panel_dom} (backend 127.0.0.1:${backend_port})."
  else
    log "WARN: nginx -t reported an issue. Check /etc/nginx/conf.d/ and TLS paths."
  fi
}

# Fresh install / upgrade flow
log "[1/8] Checking Linux OS prerequisites & APT packages..."
install_linux_prereqs

log "[2/8] Ensuring Node.js 22+ LTS and memory swap guard..."
ensure_node_22
ensure_low_ram_swap

log "[3/8] Preparing repository files in ${APP_DIR}..."
prepare_repo

if [ "${DRY_RUN}" -eq 0 ]; then
  sed -i 's/\r$//' scripts/*.sh infra/scripts/*.sh infra/scripts/*.mjs 2>/dev/null || true
  chmod +x scripts/*.sh infra/scripts/*.sh infra/scripts/*.mjs 2>/dev/null || true
fi

if [ "${MODE}" = "vps" ] && [ -f "${ENV_FILE}" ] && [ "${ACTION}" = "install" ]; then
  existing_choice="$(prompt_tty "Existing configuration found at ${ENV_FILE}. [U]pgrade safely (keep DB/.env) or [Q]uit? [U/q]: " "U")"
  if [[ "${existing_choice}" =~ ^[qQ] ]]; then
    log "Aborted cleanly at user request."
    exit 0
  fi
  ACTION="upgrade"
fi

log "[4/8] Service & credentials configuration (${ENV_FILE})..."
if [ "${ACTION}" = "install" ]; then
  if [ "${NON_INTERACTIVE}" -eq 1 ] || [ "${ONBOARD_MODE}" = "web" ]; then
    if [ "${DRY_RUN}" -eq 1 ]; then
      echo "[dry-run] node tools/configure/index.mjs -- --non-interactive --defer-web --target-env ${ENV_FILE}"
    elif [ ! -f "${ENV_FILE}" ]; then
      node tools/configure/index.mjs -- --non-interactive --defer-web --target-env "${ENV_FILE}"
    fi
  else
    if [ "${DRY_RUN}" -eq 1 ]; then
      echo "[dry-run] node tools/configure/index.mjs -- --target-env ${ENV_FILE}"
    elif [ -r /dev/tty ]; then
      node tools/configure/index.mjs -- --target-env "${ENV_FILE}" </dev/tty
    else
      node tools/configure/index.mjs -- --target-env "${ENV_FILE}"
    fi
  fi

  if [ "${MODE}" = "vps" ] && [ "${DRY_RUN}" -eq 0 ] && [ -f "${ENV_FILE}" ]; then
    set_env_default() {
      local k="$1" v="$2"
      if ! grep -qE "^${k}=" "${ENV_FILE}"; then
        echo "${k}=${v}" >>"${ENV_FILE}"
      fi
    }
    FREE_BACKEND_PORT="$(pick_free_backend_port 3000)"
    if [ "${FREE_BACKEND_PORT}" != "3000" ]; then
      log "Port 3000 already in use (coexistence mode); selecting free local backend port ${FREE_BACKEND_PORT}."
    fi
    set_env_default "NODE_ENV" "production"
    set_env_default "HOST" "127.0.0.1"
    set_env_default "PORT" "${FREE_BACKEND_PORT}"
    set_env_default "DATABASE_PATH" "/var/lib/subflow/app.db"
    set_env_default "RECEIPTS_DIR" "/var/lib/subflow/receipts"
    set_env_default "BACKUP_DIR" "/var/backups/subflow"
    set_env_default "BACKUP_STATUS_FILE" "/var/lib/subflow/last-backup.json"
    ENV_DIR="$(dirname "${ENV_FILE}")"
    if grep -qE '^TELEGRAM_BOT_TOKEN=.+' "${ENV_FILE}"; then
      chown root:subflow "${ENV_DIR}" "${ENV_FILE}" 2>/dev/null || true
      chmod 750 "${ENV_DIR}"
      chmod 640 "${ENV_FILE}"
    else
      chown subflow:subflow "${ENV_DIR}" "${ENV_FILE}" 2>/dev/null || true
      chmod 700 "${ENV_DIR}"
      chmod 600 "${ENV_FILE}"
    fi
  fi
fi

log "[5/8] Installing Node dependencies, building server & frontend bundles, and verifying CSP hashes..."
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=640}"
if [ "${DRY_RUN}" -eq 1 ]; then
  echo "[dry-run] npm ci --no-audit --no-fund && npm run build && node infra/scripts/emit-csp-hashes.mjs --write"
else
  npm ci --no-audit --no-fund || npm install --no-audit --no-fund
  npm run build
  node infra/scripts/emit-csp-hashes.mjs --write
fi

# Determine DB target and run forward migrations cleanly
DB_TARGET="./data/app.db"
if [ "${MODE}" = "vps" ]; then
  DB_TARGET="/var/lib/subflow/app.db"
fi
if [ -f "${ENV_FILE}" ]; then
  DB_FROM_ENV="$(grep -E '^DATABASE_PATH=' "${ENV_FILE}" | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
  [ -n "${DB_FROM_ENV}" ] && DB_TARGET="${DB_FROM_ENV}"
fi
DB_DIR="$(dirname "${DB_TARGET}")"

log "[6/8] Backing up existing database (if any) & running SQLite WAL migrations..."
backup_existing_sqlite

if [ "${MODE}" = "vps" ] && [ "$(id -u)" -eq 0 ]; then
  if ! id subflow >/dev/null 2>&1; then
    run_cmd useradd --system --no-create-home --shell /usr/sbin/nologin subflow
  fi
  ENV_DIR="$(dirname "${ENV_FILE}")"
  run_cmd mkdir -p "${DB_DIR}/receipts" /var/backups/subflow/pre-deploy "${ENV_DIR}" /var/www/letsencrypt
  run_cmd chown -R subflow:subflow "${DB_DIR}" /var/backups/subflow
  run_cmd chmod 750 "${DB_DIR}"
  run_cmd chmod 700 "${DB_DIR}/receipts"
  if [ -f "${ENV_FILE}" ]; then
    if grep -qE '^TELEGRAM_BOT_TOKEN=.+' "${ENV_FILE}"; then
      run_cmd chown root:subflow "${ENV_DIR}" "${ENV_FILE}"
      run_cmd chmod 750 "${ENV_DIR}"
      run_cmd chmod 640 "${ENV_FILE}"
    else
      run_cmd chown subflow:subflow "${ENV_DIR}" "${ENV_FILE}"
      run_cmd chmod 700 "${ENV_DIR}"
      run_cmd chmod 600 "${ENV_FILE}"
    fi
  fi
fi

if [ "${DRY_RUN}" -eq 1 ]; then
  echo "[dry-run] DATABASE_PATH=${DB_TARGET} node packages/server/dist/db/migrate.js"
else
  mkdir -p "${DB_DIR}"
  DATABASE_PATH="${DB_TARGET}" node packages/server/dist/db/migrate.js
  if [ "${MODE}" = "vps" ] && [ "$(id -u)" -eq 0 ]; then
    chown -R subflow:subflow "${DB_DIR}"
  fi
fi

# Read runtime domains & port from ENV_FILE for Nginx & health verification
read_env_key() {
  local key="$1" def="$2"
  if [ -f "${ENV_FILE}" ]; then
    local val
    val="$(grep -E "^${key}=" "${ENV_FILE}" 2>/dev/null | tail -n1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g' || true)"
    [ -n "${val}" ] && echo "${val}" && return 0
  fi
  echo "${def}"
}

CONF_ROOT_DOMAIN="$(read_env_key ROOT_DOMAIN example.com)"
CONF_MINI_DOMAIN="$(read_env_key MINIAPP_DOMAIN "app.${CONF_ROOT_DOMAIN}")"
CONF_PANEL_DOMAIN="$(read_env_key PANEL_DOMAIN "panel.${CONF_ROOT_DOMAIN}")"
CONF_PORT="$(read_env_key PORT 3000)"
CONF_ADMIN_USER="$(read_env_key BOOTSTRAP_ADMIN_USERNAME admin)"
CONF_BOT_TOKEN="$(read_env_key TELEGRAM_BOT_TOKEN "")"

# VPS Nginx, TLS, Systemd, Firewall & Health verification
if [ "${MODE}" = "vps" ] && [ "$(id -u)" -eq 0 ]; then
  log "[7/8] Configuring Nginx reverse proxy, TLS certificate, Cloudflare IPs & firewall..."
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "[dry-run] Configure Nginx vhosts (${CONF_MINI_DOMAIN}, ${CONF_PANEL_DOMAIN}), TLS cert, UFW 22/80/443"
  else
    configure_nginx_vhosts "${CONF_ROOT_DOMAIN}" "${CONF_MINI_DOMAIN}" "${CONF_PANEL_DOMAIN}" "${CONF_PORT}"
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
      ufw allow OpenSSH >/dev/null 2>&1 || true
      ufw allow 'Nginx Full' >/dev/null 2>&1 || ufw allow 80/tcp >/dev/null 2>&1 || true
      ufw allow 443/tcp >/dev/null 2>&1 || true
    fi
  fi

  log "[8/8] Installing hardened systemd units, starting service, webhook & diagnostics..."
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "[dry-run] Install systemd units/timers, start subflow.service, verify health & webhook"
  else
    ENV_DIR="$(dirname "${ENV_FILE}")"
    cp infra/systemd/*.service /etc/systemd/system/
    cp infra/systemd/*.timer /etc/systemd/system/
    cp infra/systemd/*.path /etc/systemd/system/ 2>/dev/null || true
    for svc_file in /etc/systemd/system/subflow*.service /etc/systemd/system/subflow*.path; do
      [ -f "${svc_file}" ] || continue
      sed -i "s|/etc/subflow/.env|${ENV_FILE}|g" "${svc_file}"
      sed -i "s|/opt/subflow|${APP_DIR}|g" "${svc_file}"
      sed -i "s|/var/lib/subflow|${DB_DIR}|g" "${svc_file}"
      sed -i "s|ReadWritePaths=${DB_DIR} /var/backups/subflow /etc/subflow|ReadWritePaths=${DB_DIR} /var/backups/subflow ${ENV_DIR}|g" "${svc_file}"
    done
    systemctl daemon-reload
    systemctl enable subflow.service subflow-backup.timer subflow-watchdog.timer subflow-cf-sync.timer
    systemctl enable --now subflow-update.path >/dev/null 2>&1 || true
    systemctl restart subflow.service
    systemctl start subflow-backup.timer subflow-watchdog.timer subflow-cf-sync.timer || true

    HEALTH_OK=0
    for _ in $(seq 1 20); do
      if curl -fsS "http://127.0.0.1:${CONF_PORT}/internal/health" >/dev/null 2>&1; then
        HEALTH_OK=1
        log "Health check PASSED on http://127.0.0.1:${CONF_PORT}/internal/health"
        break
      fi
      sleep 1
    done
    if [ "${HEALTH_OK}" -eq 0 ]; then
      log "WARN: Local health endpoint did not respond within 20s; check: journalctl -u subflow.service -n 50"
    fi

    if [ -n "${CONF_BOT_TOKEN}" ] && [ "${CONF_MINI_DOMAIN}" != "app.example.com" ]; then
      log "Registering Telegram webhook & Mini App menu button for https://${CONF_MINI_DOMAIN}..."
      ENV_FILE="${ENV_FILE}" bash infra/scripts/register-webhook.sh || \
        log "WARN: Webhook registration failed (verify DNS points to this server, then run: ENV_FILE=${ENV_FILE} bash ${APP_DIR}/infra/scripts/register-webhook.sh)."
    fi

    SETUP_HINT="$(journalctl -u subflow.service -n 30 --no-pager 2>/dev/null | grep -E 'Setup Mode|/setup\?token=' || true)"
  fi
fi

log "Running diagnostic verification (tools/doctor)..."
if [ "${DRY_RUN}" -eq 1 ]; then
  echo "[dry-run] node tools/doctor/index.mjs -- --dry-run --target-env ${ENV_FILE}"
else
  node tools/doctor/index.mjs -- --target-env "${ENV_FILE}" || true
fi

echo ""
echo "=================================================================="
echo " SubFlow Installation / Upgrade Complete!"
echo "=================================================================="
if [ "${MODE}" = "vps" ]; then
  echo "  • Admin Dashboard : https://${CONF_PANEL_DOMAIN}"
  echo "  • Telegram MiniApp: https://${CONF_MINI_DOMAIN}"
  if [ -n "${SETUP_HINT:-}" ]; then
    echo "  • Browser Setup   : Finish setup securely via Web UI:"
    echo "    ${SETUP_HINT}"
    echo "    (Or SSH tunnel: ssh -L ${CONF_PORT}:127.0.0.1:${CONF_PORT} root@<VPS_IP>)"
  else
    echo "  • Admin Username  : ${CONF_ADMIN_USER}"
  fi
  echo "  • Next in Browser : Sign in -> Settings -> 1. Initial Setup -> 2. APIs"
  echo "                      (Add 3x-ui / SolidLayer / PasarGuard / Custom API)"
  echo "  • Service Status  : systemctl status subflow.service"
  echo "  • Live Logs       : journalctl -u subflow.service -f"
  echo "  • Diagnostics     : bash ${APP_DIR}/scripts/doctor.sh --target-env ${ENV_FILE}"
else
  echo "  • Start locally   : cd ${APP_DIR} && npm start"
fi
echo "=================================================================="
