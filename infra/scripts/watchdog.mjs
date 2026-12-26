#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DRY_RUN = process.argv.includes('--dry-run');
const ENV_FILE = process.env.ENV_FILE || (fs.existsSync('/etc/subflow/.env') ? '/etc/subflow/.env' : path.resolve('.env'));

function loadEnvFallback() {
  if (!fs.existsSync(ENV_FILE)) return;
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFallback();

const DATA_DIR =
  process.env.DATA_DIR ||
  (process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : '') ||
  (fs.existsSync('/var/lib/subflow') ? '/var/lib/subflow' : path.resolve('data'));
const STATE_FILE = path.join(DATA_DIR, 'watchdog-state.json');
const LAST_BACKUP_FILE = process.env.BACKUP_STATUS_FILE || path.join(DATA_DIR, 'last-backup.json');
const ROOT_DOMAIN = process.env.ROOT_DOMAIN || 'example.com';
const CERT_FILE =
  process.env.TLS_CERT_FILE ||
  (fs.existsSync(`/etc/ssl/cloudflare/${ROOT_DOMAIN}.pem`)
    ? `/etc/ssl/cloudflare/${ROOT_DOMAIN}.pem`
    : fs.existsSync(`/etc/letsencrypt/live/${ROOT_DOMAIN}/fullchain.pem`)
      ? `/etc/letsencrypt/live/${ROOT_DOMAIN}/fullchain.pem`
      : `/etc/ssl/cloudflare/${ROOT_DOMAIN}.pem`);
const SERVICE_NAME = process.env.SERVICE_NAME || process.env.SYSTEMD_SERVICE_NAME || 'subflow.service';
const APP_NAME = process.env.APP_NAME || 'SubFlow';
const PORT = process.env.PORT || '3000';
const COOLDOWN_MS = 60 * 60 * 1000;

function scrub(text) {
  return String(text)
    .replace(/\b\d{8,12}:AA[A-Za-z0-9_-]{25,}\b/g, '[REDACTED]')
    .replace(/\bpg_key_[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\b[a-f0-9]{48,}\b/gi, '[REDACTED]');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { lastAlertAt: {} };
  }
}

function writeState(state) {
  if (DRY_RUN) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
}

function runCmd(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', timeout: 5000 }).trim();
}

function checkService() {
  try {
    const out = runCmd('systemctl', ['is-active', SERVICE_NAME]);
    return { key: 'service', ok: out === 'active', detail: `systemctl=${out}` };
  } catch (err) {
    return { key: 'service', ok: false, detail: `systemctl inactive: ${scrub(err.message)}` };
  }
}

async function checkInternalHealth() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/internal/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { key: 'health_http', ok: false, detail: `HTTP ${res.status}` };
    }
    const json = await res.json();
    const failingProviders = Object.entries(json.providers ?? {})
      .filter(([, p]) => !p.ok)
      .map(([k, p]) => `${k}:${p.circuit?.state ?? 'unknown'}`);
    if (!json.db?.ok || json.db?.journalMode !== 'wal') {
      return { key: 'health_db', ok: false, detail: `db=${JSON.stringify(json.db)}` };
    }
    if (failingProviders.length > 0) {
      const hasOpenCircuit = failingProviders.some((s) => s.endsWith(':open'));
      return {
        key: 'providers',
        ok: false,
        hasOpenCircuit,
        detail: `unhealthy providers: ${failingProviders.join(', ')}`,
      };
    }
    return {
      key: 'health',
      ok: true,
      detail: `wal=ok rss=${Math.round((json.memoryRssBytes ?? 0) / 1048576)}MB`,
    };
  } catch (err) {
    return { key: 'health_http', ok: false, detail: scrub(err.message) };
  }
}

function checkDisk() {
  try {
    const line = runCmd('df', ['-P', '/']).split('\n')[1] ?? '';
    const pctStr = line.trim().split(/\s+/)[4] ?? '0%';
    const pct = Number.parseInt(pctStr.replace('%', ''), 10);
    return {
      key: 'disk',
      ok: Number.isFinite(pct) && pct <= 80,
      detail: `root_disk=${pct}%`,
    };
  } catch (err) {
    return { key: 'disk', ok: false, detail: scrub(err.message) };
  }
}

function checkMemory() {
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const map = {};
    for (const line of meminfo.split('\n')) {
      const m = line.match(/^(\w+):\s+(\d+)\s+kB/);
      if (m) map[m[1]] = Number(m[2]);
    }
    const availMb = Math.round((map.MemAvailable ?? 0) / 1024);
    const swapTotal = map.SwapTotal ?? 0;
    const swapUsedPct =
      swapTotal > 0 ? Math.round(((swapTotal - (map.SwapFree ?? swapTotal)) / swapTotal) * 100) : 0;
    const ok = availMb >= 120 && swapUsedPct <= 75;
    return {
      key: 'memory',
      ok,
      detail: `mem_available=${availMb}MB swap_used=${swapUsedPct}%`,
    };
  } catch (err) {
    return { key: 'memory', ok: false, detail: scrub(err.message) };
  }
}

function checkTlsCert() {
  try {
    if (!fs.existsSync(CERT_FILE)) {
      return { key: 'tls_cert', ok: false, detail: 'cert file missing' };
    }
    const out = runCmd('openssl', ['x509', '-in', CERT_FILE, '-enddate', '-noout']);
    const dateStr = out.replace(/^notAfter=/i, '').trim();
    const expMs = Date.parse(dateStr);
    const daysLeft = Math.floor((expMs - Date.now()) / 86_400_000);
    return {
      key: 'tls_cert',
      ok: Number.isFinite(daysLeft) && daysLeft >= 14,
      detail: `cert_days_left=${daysLeft}`,
    };
  } catch (err) {
    return { key: 'tls_cert', ok: false, detail: scrub(err.message) };
  }
}

function checkBackupFreshness() {
  try {
    if (!fs.existsSync(LAST_BACKUP_FILE)) {
      return { key: 'backup', ok: false, detail: 'last-backup.json missing' };
    }
    const meta = JSON.parse(fs.readFileSync(LAST_BACKUP_FILE, 'utf8'));
    const ageHours = Math.round((Date.now() - Number(meta.tsMs ?? 0)) / 3_600_000);
    const ok = meta.integrity === 'ok' && Number.isFinite(ageHours) && ageHours <= 26;
    return {
      key: 'backup',
      ok,
      detail: `backup_age=${ageHours}h integrity=${meta.integrity}`,
    };
  } catch (err) {
    return { key: 'backup', ok: false, detail: scrub(err.message) };
  }
}

async function resolveAlertChatIds() {
  const out = [];
  const seen = new Set();
  const addId = (raw) => {
    const clean = String(raw ?? '').trim();
    if (/^-?\d{4,20}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };

  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/internal/alert-target`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const json = await res.json();
      if (json.primaryAlertChatId) addId(json.primaryAlertChatId);
      for (const id of json.allChatIds ?? []) addId(id);
      if (out.length > 0) return out;
    }
  } catch {
    // Fall through to read-only SQLite lookup when app is down
  }

  const dbPath = process.env.DATABASE_PATH || path.join(DATA_DIR, 'app.db');
  try {
    if (fs.existsSync(dbPath)) {
      const alertJson = execFileSync(
        'sqlite3',
        ['-readonly', dbPath, "SELECT value_json FROM settings WHERE key='admin_alerts_channel';"],
        { encoding: 'utf8', timeout: 3000 },
      ).trim();
      if (alertJson) {
        const parsed = JSON.parse(alertJson);
        if (parsed.enabled && parsed.chatId) addId(parsed.chatId);
      }
      const listJson = execFileSync(
        'sqlite3',
        ['-readonly', dbPath, "SELECT value_json FROM settings WHERE key='admin_notify_chat_ids';"],
        { encoding: 'utf8', timeout: 3000 },
      ).trim();
      if (listJson) {
        for (const id of JSON.parse(listJson)) addId(id);
      }
      if (out.length > 0) return out;
    }
  } catch {
    // Fall through to .env fallback
  }

  const envRaw =
    process.env.ADMIN_ALERT_CHANNEL_ID ||
    process.env.ADMIN_NOTIFY_CHAT_IDS ||
    process.env.ADMIN_IDS ||
    '';
  for (const part of envRaw.split(',')) addId(part);
  return out;
}

async function sendTelegramAlert(message) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  const chatIds = await resolveAlertChatIds();

  for (const chatId of chatIds) {
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: scrub(message).slice(0, 3500),
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // Never throw on alerting errors or print token
    }
  }
}

async function main() {
  const checks = [
    checkService(),
    await checkInternalHealth(),
    checkDisk(),
    checkMemory(),
    checkTlsCert(),
    checkBackupFreshness(),
  ];

  const failures = checks.filter((c) => !c.ok);
  const state = readState();
  const prevProviderStreak = Number(state.providerFailStreak ?? 0);
  const providerFail = checks.find((c) => c.key === 'providers' && !c.ok);
  const nextProviderStreak = providerFail ? prevProviderStreak + 1 : 0;
  state.providerFailStreak = nextProviderStreak;
  const now = Date.now();
  const toAlert = [];

  for (const f of failures) {
    // Avoid paging on a single transient closed-circuit probe blip; alert immediately if circuit is open or after 2 consecutive runs.
    if (f.key === 'providers' && !f.hasOpenCircuit && nextProviderStreak < 2) {
      continue;
    }
    const last = Number(state.lastAlertAt?.[f.key] ?? 0);
    if (now - last >= COOLDOWN_MS) {
      toAlert.push(f);
      state.lastAlertAt = { ...(state.lastAlertAt ?? {}), [f.key]: now };
    }
  }

  if (toAlert.length > 0 && !DRY_RUN) {
    const alertId = crypto.randomBytes(4).toString('hex');
    const summary = toAlert.map((f) => `- [${f.key}] ${f.detail}`).join('\n');
    await sendTelegramAlert(`🚨 ${APP_NAME} Watchdog Alert (${alertId})\n${summary}`);
  }
  if (!DRY_RUN && (toAlert.length > 0 || prevProviderStreak !== nextProviderStreak)) {
    writeState(state);
  }

  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      dryRun: DRY_RUN,
      ok: failures.length === 0,
      checks,
      alertsSent: DRY_RUN ? 0 : toAlert.length,
    }),
  );
  if (failures.length > 0 && !DRY_RUN) {
    process.exitCode = 1;
  }
}

void main();
