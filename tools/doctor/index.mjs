#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ARG_ALIASES = {
  '-help': '--help',
  '/?': '--help',
  '-dryrun': '--dry-run',
  '-envfile': '--env-file',
  '-targetenv': '--target-env',
  '-json': '--json',
};
const args = process.argv.slice(2).map((a) => ARG_ALIASES[a.toLowerCase()] || a);
const hasFlag = (f) => args.includes(f);
const getArg = (f, fb) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fb;
};

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`SubFlow Diagnostics (doctor)

Usage:
  node tools/doctor/index.mjs [options]

Options:
  --target-env <path> Path to .env (default: ./.env or /etc/subflow/.env)
  --dry-run           Skip live network/API probes
  --json              Emit machine-readable JSON only
  --help, -h          Show this help
`);
  process.exit(0);
}

const DRY_RUN = hasFlag('--dry-run');
const JSON_OUT = hasFlag('--json');
const defaultEnv = fs.existsSync('.env') ? '.env' : fs.existsSync('/etc/subflow/.env') ? '/etc/subflow/.env' : '.env';
const ENV_FILE = path.resolve(
  getArg('--target-env', '') ||
    getArg('--env-file', '') ||
    process.env.ENV_FILE ||
    defaultEnv,
);

function parseEnv(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    map.set(k, v);
  }
  return map;
}

function cmdVersion(bin, versionArgs = ['--version']) {
  if (!/^[a-zA-Z0-9._-]+$/.test(bin)) return null;
  const probeBins = [
    bin,
    ...(process.platform !== 'win32' ? [`/usr/sbin/${bin}`, `/sbin/${bin}`] : []),
  ];
  for (const candidate of probeBins) {
    try {
      const res = spawnSync(candidate, versionArgs, {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!res.error && res.status === 0) {
        const combined = (res.stdout || res.stderr || '').trim();
        if (combined) return combined.split(/\r?\n/)[0];
      }
    } catch {
      // try next candidate
    }
  }
  if (process.platform === 'win32') {
    try {
      const candidates = execFileSync('where.exe', [bin], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const exeTarget = candidates.find((p) => /\.exe$/i.test(p));
      if (exeTarget) {
        return execFileSync(exeTarget, versionArgs, {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
          .trim()
          .split(/\r?\n/)[0];
      }
      const cmdTarget = candidates.find((p) => /\.(cmd|bat)$/i.test(p));
      if (cmdTarget) {
        return execFileSync('cmd.exe', ['/d', '/c', cmdTarget, ...versionArgs], {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
          .trim()
          .split(/\r?\n/)[0];
      }
    } catch {
      return null;
    }
  }
  return null;
}

function checkPortFree(host, port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    sock.setTimeout(1500);
    sock.on('connect', () => {
      sock.destroy();
      resolve({ listening: true });
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve({ listening: false });
    });
    sock.on('error', () => {
      resolve({ listening: false });
    });
  });
}

async function main() {
  const checks = [];
  const push = (name, status, detail) => checks.push({ name, status, detail });

  // 1. Node version
  const major = Number(process.versions.node.split('.')[0]);
  push('node_runtime', major >= 22 ? 'PASS' : 'FAIL', `Node.js ${process.versions.node} (required >= 22)`);

  // 2. Core & optional tooling
  for (const [bin, req, vArgs] of [
    ['npm', true, ['--version']],
    ['git', true, ['--version']],
    ['curl', false, ['--version']],
    ['sqlite3', false, ['--version']],
    ['nginx', false, ['-v']],
    ['cloudflared', false, ['--version']],
    ['cf', false, ['--version']],
    ['wrangler', false, ['--version']],
  ]) {
    const v = cmdVersion(bin, vArgs);
    push(`bin_${bin}`, v ? 'PASS' : req ? 'FAIL' : 'WARN', v || 'not found in PATH');
  }

  // 3. Build artifacts
  const buildFiles = [
    'packages/server/dist/index.js',
    'packages/web-miniapp/dist/index.html',
    'packages/web-admin/dist/index.html',
  ];
  const missingBuilds = buildFiles.filter((f) => !fs.existsSync(f));
  push(
    'build_artifacts',
    missingBuilds.length === 0 ? 'PASS' : 'WARN',
    missingBuilds.length === 0 ? 'All 3 workspace dist builds present' : `Missing: ${missingBuilds.join(', ')} (run npm run build)`,
  );

  // 4. .gitignore hygiene
  const gi = fs.existsSync('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '';
  const hasGiSecrets = ['.env', '*.db', '*.key', '.deploy-state.json'].every((p) => gi.includes(p));
  push('gitignore_hygiene', hasGiSecrets ? 'PASS' : 'FAIL', hasGiSecrets ? 'Sensitive patterns excluded' : 'Missing sensitive ignore rules');

  // 5. .env & secret presence (strictly redacted)
  const envMap = parseEnv(ENV_FILE);
  if (!fs.existsSync(ENV_FILE)) {
    push('env_file', 'WARN', `${ENV_FILE} not found (run scripts/configure.* or start in /setup mode)`);
  } else {
    let permNote = 'present';
    if (process.platform !== 'win32') {
      const mode = fs.statSync(ENV_FILE).mode & 0o777;
      permNote = `mode ${mode.toString(8)}`;
      push('env_permissions', (mode & 0o027) === 0 ? 'PASS' : 'WARN', `${ENV_FILE} (${permNote})`);
    } else {
      push('env_permissions', 'PASS', `${ENV_FILE} present (Windows ACL)`);
    }

    const requiredKeys = [
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_WEBHOOK_SECRET',
      'WEBHOOK_PATH_SECRET',
      'MINIAPP_JWT_SECRET',
      'ADMIN_SESSION_SECRET',
      'APP_ENCRYPTION_KEY',
    ];
    const missingKeys = requiredKeys.filter((k) => !(envMap.get(k) || process.env[k] || '').trim());
    push(
      'required_secrets',
      missingKeys.length === 0 ? 'PASS' : 'WARN',
      missingKeys.length === 0 ? 'All required secret keys set (redacted)' : `Missing/empty: ${missingKeys.join(', ')}`,
    );
  }

  // 6. Local service / port check
  const host = envMap.get('HOST') || process.env.HOST || '127.0.0.1';
  const port = Number(envMap.get('PORT') || process.env.PORT || 3000);
  const portState = await checkPortFree(host === '0.0.0.0' ? '127.0.0.1' : host, port);
  if (portState.listening && !DRY_RUN) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/internal/health`, { signal: AbortSignal.timeout(3000) });
      push('local_server_health', res.ok ? 'PASS' : 'WARN', `Port ${port} active; /internal/health HTTP ${res.status}`);
    } catch {
      push('local_server_health', 'WARN', `Port ${port} active (Setup Mode or non-health service)`);
    }
  } else {
    push('local_server_port', 'PASS', portState.listening ? `Port ${port} active (dry-run)` : `Port ${port} is free`);
  }

  // 7. Live Telegram & Domain HTTPS probes
  const tgToken = (envMap.get('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!DRY_RUN && tgToken) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${tgToken}/getMe`, { signal: AbortSignal.timeout(5000) });
      const j = await r.json();
      push('telegram_connectivity', r.ok && j?.ok ? 'PASS' : 'FAIL', j?.ok ? `Bot @${j.result?.username}` : 'Telegram getMe failed');
    } catch (err) {
      push('telegram_connectivity', 'WARN', err instanceof Error ? err.message : 'Telegram unreachable');
    }
  } else {
    push('telegram_connectivity', 'WARN', DRY_RUN ? 'Skipped in --dry-run' : 'TELEGRAM_BOT_TOKEN not configured');
  }

  const miniDomain = (envMap.get('MINIAPP_DOMAIN') || '').trim();
  if (!DRY_RUN && miniDomain && !miniDomain.endsWith('example.com')) {
    try {
      const r = await fetch(`https://${miniDomain}`, { signal: AbortSignal.timeout(5000) });
      push('https_domain_health', r.status < 500 ? 'PASS' : 'WARN', `https://${miniDomain} -> HTTP ${r.status}`);
    } catch (err) {
      push('https_domain_health', 'WARN', `https://${miniDomain} unreachable (${err instanceof Error ? err.message : 'err'})`);
    }
  }

  const failCount = checks.filter((c) => c.status === 'FAIL').length;
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: failCount === 0, checks }, null, 2));
  } else {
    console.log('=== SubFlow Doctor Diagnostics ===');
    for (const c of checks) {
      console.log(`[${c.status}] ${c.name}: ${c.detail}`);
    }
    console.log(`Summary: ${checks.length - failCount}/${checks.length} non-failing checks.`);
  }
  process.exit(failCount > 0 ? 1 : 0);
}

void main();
