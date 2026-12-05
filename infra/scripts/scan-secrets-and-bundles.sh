#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${ROOT_DIR}"

FAIL=0

echo "=== 1. Scanning source files for accidental secrets ==="
if grep -rnE 'pg_key_[a-f0-9-]{36}|[0-9]{8,12}:AA[A-Za-z0-9_-]{30,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----' \
  --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=docs --exclude-dir=scratch --exclude-dir=tests \
  --exclude='logger.ts' --exclude='scan-secrets-and-bundles.sh' \
  packages/ infra/ tools/ scripts/ 2>/dev/null; then
  echo "ERROR: Potential secret literal found in source tree!" >&2
  FAIL=1
fi

echo "=== 2. Scanning compiled frontend bundles for unauthenticated leaks & inline styles ==="
for DIST_DIR in packages/web-miniapp/dist packages/web-admin/dist; do
  if [ ! -d "${DIST_DIR}" ]; then
    echo "ERROR: Missing build output ${DIST_DIR}. Run npm run build first." >&2
    exit 1
  fi

  if grep -rniE 'fa-IR|solidlayer|pasargad|vless|vmess|trojan|xray|shadowsocks|fonts\.googleapis\.com|unpkg\.com|jsdelivr\.net|cloudflareinsights' "${DIST_DIR}" 2>/dev/null; then
    echo "ERROR: Forbidden vendor/brand/locale/CDN string leaked in ${DIST_DIR}" >&2
    FAIL=1
  fi

  if node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = process.argv[1];
    let bad = 0;
    function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(html|js|css)$/i.test(e.name)) {
          const txt = fs.readFileSync(p, "utf8");
          if (/[\u0600-\u06FF]/.test(txt)) {
            console.error("Persian/Arabic Unicode char found in unauthenticated asset:", p);
            bad = 1;
          }
          if (/\bstyle\s*=|javascript:/i.test(txt)) {
            console.error("Inline style= or javascript: found in built asset:", p);
            bad = 1;
          }
        }
      }
    }
    walk(dir);
    process.exit(bad);
  ' "${DIST_DIR}"; then
    :
  else
    FAIL=1
  fi
done

echo "=== 3. Verifying bundle budgets, pre-compressed siblings & Nginx CSP hashes ==="
if ! node infra/scripts/emit-csp-hashes.mjs --check; then
  FAIL=1
fi

if grep -rn "unsafe-inline" infra/nginx/ 2>/dev/null; then
  echo "ERROR: Forbidden unsafe-inline found in Nginx configs!" >&2
  FAIL=1
fi

if [ "${FAIL}" -ne 0 ]; then
  echo "SCAN FAILED" >&2
  exit 1
fi

echo "SCAN PASSED: 0 leaked secrets, 0 unauthenticated bundle leaks, CSP hashes & budgets verified."
