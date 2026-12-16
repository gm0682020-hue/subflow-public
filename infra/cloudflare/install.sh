#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${SUBFLOW_REPO_URL:-https://github.com/gm0682020-hue/subflow-public.git}"
INSTALL_DIR="${SUBFLOW_DIR:-$PWD}"

if [ ! -f "$INSTALL_DIR/package.json" ] || ! grep -q '"@subflow/cf-worker"' "$INSTALL_DIR/package.json" 2>/dev/null; then
  INSTALL_DIR="${SUBFLOW_DIR:-$HOME/subflow}"
  if [ ! -d "$INSTALL_DIR/.git" ]; then
    echo "Cloning SubFlow into $INSTALL_DIR ..."
    git clone "$REPO_URL" "$INSTALL_DIR"
  else
    echo "Updating SubFlow in $INSTALL_DIR ..."
    git -C "$INSTALL_DIR" pull --ff-only
  fi
fi

cd "$INSTALL_DIR"
if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  npm ci --ignore-scripts=false
fi

exec node infra/cloudflare/scripts/install-cloudflare.mjs "$@"
