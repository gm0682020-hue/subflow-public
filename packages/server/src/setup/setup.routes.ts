import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { createRequestIdMiddleware, type RequestIdEnv } from '../api/middleware/request-id.js';
import { createSlidingRateLimiter, extractClientIp, SlidingWindowCounter } from '../api/middleware/rate-limit.js';
import { loadEnv, type AppEnv } from '../config/env.js';
import { logger, scrubSecretString } from '../core/logging/logger.js';
import { randomHexToken, timingSafeEqualsUtf8 } from '../core/security/crypto.js';
import { openDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';
import { seedDatabase } from '../db/seed.js';
import { PasarGuardClient } from '../providers/pasargad/client.js';
import { SanaeiClient } from '../providers/sanaei/client.js';
import { SolidLayerClient } from '../providers/solidlayer/client.js';
import { isSafeProviderHttpUrl } from '../services/panel.service.js';

export const SETUP_SESSION_COOKIE = 'sf_setup_session';

const ALLOWED_MCP_STDIO_COMMANDS = new Set(['node', 'npx', 'uvx', 'python', 'python3', 'docker']);
const UNSAFE_ARG_RE = /[;&|`$><\r\n]/;

export interface SetupServerOptions {
  bootstrapToken: string;
  envFilePath: string;
  lockFilePath: string;
  initialLocked?: boolean;
  panelDomain?: string;
  publicUrl?: string;
  isProduction: boolean;
  trustProxyHeaders?: boolean;
  onSetupCompleted?: (env: AppEnv) => Promise<void> | void;
}

const mcpServerSchema = z.object({
  name: z.string().trim().min(1).max(64),
  transport: z.enum(['stdio', 'sse', 'streamable-http']),
  command: z.string().trim().max(64).optional().default(''),
  args: z.array(z.string().max(256)).max(16).optional().default([]),
  url: z.string().trim().max(512).optional().default(''),
  headers: z.record(z.string().max(128), z.string().max(512)).optional().default({}),
});

export type McpServerConfig = z.infer<typeof mcpServerSchema>;

export function validateSafeMcpStdio(command: string, args: string[]): { ok: true; bin: string } | { ok: false; error: string } {
  const cleanCmd = command.trim();
  if (!cleanCmd || cleanCmd.includes('/') || cleanCmd.includes('\\') || cleanCmd.includes('..')) {
    return { ok: false, error: 'MCP stdio command must be a bare allowlisted binary name (no path separators).' };
  }
  if (!ALLOWED_MCP_STDIO_COMMANDS.has(cleanCmd)) {
    return {
      ok: false,
      error: `MCP stdio command "${cleanCmd}" is not in the safe allowlist (${Array.from(ALLOWED_MCP_STDIO_COMMANDS).join(', ')}).`,
    };
  }
  for (const arg of args) {
    if (UNSAFE_ARG_RE.test(arg)) {
      return { ok: false, error: 'MCP stdio arguments contain disallowed shell metacharacters.' };
    }
  }
  return { ok: true, bin: cleanCmd };
}

export async function probeMcpServer(input: McpServerConfig): Promise<{ ok: boolean; detail: string; toolsCount?: number }> {
  const parsed = mcpServerSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, detail: parsed.error.issues[0]?.message ?? 'Invalid MCP configuration' };
  }
  const cfg = parsed.data;

  if (cfg.transport === 'stdio') {
    const check = validateSafeMcpStdio(cfg.command, cfg.args);
    if (!check.ok) {
      return { ok: false, detail: check.error };
    }
    return new Promise((resolve) => {
      const safeEnv: Record<string, string> = {};
      if (process.env.PATH) safeEnv.PATH = process.env.PATH;
      if (process.env.HOME) safeEnv.HOME = process.env.HOME;
      if (process.env.USERPROFILE) safeEnv.USERPROFILE = process.env.USERPROFILE;
      if (process.env.SystemRoot) safeEnv.SystemRoot = process.env.SystemRoot;

      const child = spawn(check.bin, cfg.args, {
        shell: false,
        env: safeEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let settled = false;
      let buffer = '';
      let errBuffer = '';

      const finish = (ok: boolean, detail: string, toolsCount?: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        resolve({ ok, detail: scrubSecretString(detail), ...(toolsCount !== undefined ? { toolsCount } : {}) });
      };

      const timer = setTimeout(() => {
        finish(false, 'MCP stdio probe timed out after 8000ms');
      }, 8000);

      child.on('error', (err) => {
        finish(false, `Failed to spawn ${check.bin}: ${err.message}`);
      });

      child.stderr.on('data', (chunk) => {
        if (errBuffer.length < 1024) errBuffer += String(chunk);
      });

      child.stdout.on('data', (chunk) => {
        buffer += String(chunk);
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed) as { id?: number; result?: { tools?: unknown[]; serverInfo?: { name?: string } }; error?: { message?: string } };
            if (msg.id === 1 && msg.result) {
              child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
              child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
            } else if (msg.id === 2 && msg.result) {
              const tools = Array.isArray(msg.result.tools) ? msg.result.tools : [];
              finish(true, `Connected via stdio (${tools.length} tools discovered)`, tools.length);
            } else if (msg.error) {
              finish(false, msg.error.message || 'MCP server returned error');
            }
          } catch {
            // ignore non-JSON stdout lines
          }
        }
      });

      child.on('exit', (code) => {
        if (!settled) {
          finish(false, `MCP stdio exited (code=${code ?? 'unknown'}): ${errBuffer.trim().slice(0, 200)}`);
        }
      });

      const initReq = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'subflow-setup', version: '2.0.0' },
        },
      };
      child.stdin.write(`${JSON.stringify(initReq)}\n`);
    });
  }

  // SSE / Streamable HTTP transport
  if (!isSafeProviderHttpUrl(cfg.url)) {
    return { ok: false, detail: 'MCP URL must be a valid public http(s) URL without embedded credentials or internal hosts.' };
  }

  try {
    const reqHeaders: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...cfg.headers,
    };

    if (cfg.transport === 'streamable-http') {
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'subflow-setup', version: '2.0.0' },
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { ok: false, detail: `MCP HTTP endpoint returned ${res.status}` };
      }
      return { ok: true, detail: `Streamable HTTP MCP reachable (HTTP ${res.status})` };
    }

    const res = await fetch(cfg.url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream', ...cfg.headers },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { ok: false, detail: `MCP SSE endpoint returned HTTP ${res.status}` };
    }
    await res.body?.cancel().catch(() => {});
    return { ok: true, detail: `MCP SSE endpoint reachable (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, detail: scrubSecretString(err instanceof Error ? err.message : 'MCP connection failed') };
  }
}

export async function probeTelegramToken(token: string): Promise<{ ok: boolean; username?: string; botId?: number; detail: string }> {
  const clean = token.trim();
  if (!/^\d{6,14}:[A-Za-z0-9_-]{20,}$/.test(clean)) {
    return { ok: false, detail: 'Invalid Telegram bot token format.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${clean}/getMe`, {
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: { id: number; username?: string }; description?: string } | null;
    if (!res.ok || !json?.ok || !json.result) {
      return { ok: false, detail: scrubSecretString(json?.description || `Telegram HTTP ${res.status}`) };
    }
    return {
      ok: true,
      botId: json.result.id,
      username: json.result.username,
      detail: `Connected to @${json.result.username ?? json.result.id}`,
    };
  } catch (err) {
    return { ok: false, detail: scrubSecretString(err instanceof Error ? err.message : 'Telegram connection failed') };
  }
}

export async function probeProviderConnection(input: {
  adapterType: 'solidlayer' | 'pasargad' | 'sanaei';
  baseUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
}): Promise<{ ok: boolean; detail: string }> {
  if (!isSafeProviderHttpUrl(input.baseUrl)) {
    return { ok: false, detail: 'Provider URL rejected by SSRF guard (must be public http/https without embedded credentials).' };
  }
  try {
    if (input.adapterType === 'solidlayer') {
      const client = new SolidLayerClient({ baseUrl: input.baseUrl, apiKey: input.apiKey || '', timeoutMs: 8000 });
      const hc = await client.healthCheck();
      return hc.ok
        ? { ok: true, detail: `SolidLayer reachable (admin: ${hc.admin?.username ?? 'verified'})` }
        : { ok: false, detail: scrubSecretString(hc.error || 'SolidLayer health check failed') };
    }
    if (input.adapterType === 'pasargad') {
      const client = new PasarGuardClient({ baseUrl: input.baseUrl, apiKey: input.apiKey || '', timeoutMs: 8000 });
      const admin = await client.getCurrentAdmin();
      return { ok: true, detail: `PasarGuard reachable (admin: ${admin.username})` };
    }
    const client = new SanaeiClient({
      baseUrl: input.baseUrl,
      apiToken: input.apiKey || undefined,
      username: input.username || undefined,
      password: input.password || undefined,
      timeoutMs: 8000,
    });
    const status = await client.getServerStatus();
    return { ok: true, detail: `3x-ui Sanaei reachable (xray: ${status.xray?.state ?? 'ok'})` };
  } catch (err) {
    return { ok: false, detail: scrubSecretString(err instanceof Error ? err.message : 'Provider probe failed') };
  }
}

function maskHint(val?: string): string | null {
  const s = (val ?? '').trim();
  if (!s) return null;
  if (s.length <= 8) return '***';
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function formatEnvValue(val: string): string {
  const clean = String(val ?? '').replace(/\r?\n/g, '');
  if (/[\s#'"`]/.test(clean)) {
    return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return clean;
}

export function writeEnvFileAtomically(envFilePath: string, updates: Record<string, string>): void {
  const existingMap = new Map<string, string>();
  if (fs.existsSync(envFilePath)) {
    const lines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const k = trimmed.slice(0, eq).trim();
        let v = trimmed.slice(eq + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        existingMap.set(k, v);
      }
    }
  }

  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) {
      existingMap.set(k, v);
    }
  }

  const orderedLines = [
    '# SubFlow Environment Configuration (generated securely; chmod 600)',
    ...Array.from(existingMap.entries()).map(([k, v]) => `${k}=${formatEnvValue(v)}`),
    '',
  ];

  fs.mkdirSync(path.dirname(envFilePath), { recursive: true });
  const tmpPath = `${envFilePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, orderedLines.join('\n'), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpPath, envFilePath);
  try {
    fs.chmodSync(envFilePath, 0o600);
  } catch {
    // Windows ignores POSIX chmod
  }
}

const SETUP_CSS = `
:root{color-scheme:light dark;--bg:#f8fafc;--card:#fff;--fg:#0f172a;--muted:#475569;--bd:#cbd5e1;--acc:#0f766e;--err:#b91c1c;--ok:#047857}
@media(prefers-color-scheme:dark){:root{--bg:#0b1120;--card:#111827;--fg:#f8fafc;--muted:#94a3b8;--bd:#334155;--acc:#14b8a6;--err:#fca5a5;--ok:#34d399}}
*{box-sizing:border-box}
body{margin:0;padding:24px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);line-height:1.5}
.wrap{max-width:780px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.card{background:var(--card);border:1px solid var(--bd);border-radius:10px;padding:18px;display:flex;flex-direction:column;gap:12px}
h1,h2{margin:0}h1{font-size:20px}h2{font-size:15px}
.muted{color:var(--muted);font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media(max-width:640px){.grid{grid-template-columns:1fr}}
label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:500}
input,select,textarea{width:100%;padding:9px 10px;border:1px solid var(--bd);border-radius:7px;background:transparent;color:var(--fg);font:inherit}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
button{padding:9px 14px;border-radius:7px;border:1px solid var(--bd);background:transparent;color:var(--fg);cursor:pointer;font-weight:600}
button.primary{background:var(--acc);border-color:var(--acc);color:#fff}
.badge{padding:8px 10px;border-radius:7px;font-size:13px;border:1px solid var(--bd)}
.badge.ok{color:var(--ok);border-color:var(--ok)}
.badge.err{color:var(--err);border-color:var(--err)}
.hide{display:none}
`;

const SETUP_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow,noarchive" />
<title>First-Run Setup</title>
<link rel="stylesheet" href="/setup/app.css" />
</head>
<body>
<main class="wrap">
  <section class="card" id="auth-card">
    <h1>First-Run Setup</h1>
    <p class="muted">Enter the one-time setup bootstrap token printed in the server terminal logs.</p>
    <div id="auth-msg" class="badge hide"></div>
    <form id="auth-form" class="row">
      <input id="bootstrap-token" type="password" autocomplete="off" placeholder="Bootstrap Token" required />
      <button type="submit" class="primary">Unlock Setup</button>
    </form>
  </section>
  <form id="setup-form" class="wrap hide">
    <section class="card">
      <h1>System Configuration</h1>
      <p class="muted">Secrets already set on the server are masked; leave blank to preserve or auto-generate.</p>
      <div id="setup-msg" class="badge hide"></div>
    </section>
    <section class="card">
      <h2>1. Identity &amp; Domains</h2>
      <div class="grid">
        <label>App Name <input name="APP_NAME" value="SubFlow" required /></label>
        <label>Admin Panel Title <input name="APP_TITLE" value="SubFlow Admin Panel" required /></label>
        <label>Bot Display Name <input name="BOT_NAME" value="SubFlow Bot" required /></label>
        <label>Root Domain <input name="ROOT_DOMAIN" value="example.com" required /></label>
        <label>Mini App Domain <input name="MINIAPP_DOMAIN" value="app.example.com" required /></label>
        <label>Admin Panel Domain <input name="PANEL_DOMAIN" value="panel.example.com" required /></label>
        <label>Public URL <input name="PUBLIC_URL" value="https://app.example.com" /></label>
        <label>Support Contact <input name="SUPPORT_CONTACT" placeholder="@support" /></label>
        <label>Default Locale <input name="DEFAULT_LOCALE" value="fa-IR" /></label>
        <label>Timezone <input name="TIMEZONE" value="UTC" /></label>
      </div>
    </section>
    <section class="card">
      <h2>2. Telegram Bot &amp; Admin Bootstrap</h2>
      <div class="grid">
        <label>Telegram Bot Token <input name="TELEGRAM_BOT_TOKEN" id="tg-token" type="password" autocomplete="off" placeholder="123456789:AA..." /></label>
        <label>Admin Numeric IDs (comma-separated) <input name="ADMIN_IDS" placeholder="100000001" /></label>
        <label>Admin Panel Username <input name="BOOTSTRAP_ADMIN_USERNAME" placeholder="admin" /></label>
        <label>Admin Panel Password (min 12 chars) <input name="BOOTSTRAP_ADMIN_PASSWORD" type="password" autocomplete="new-password" /></label>
      </div>
      <div class="row">
        <button type="button" id="probe-tg">Test Telegram Token</button>
        <label class="row"><input type="checkbox" name="autoGenerateSecrets" checked /> Auto-generate missing cryptographic keys</label>
      </div>
    </section>
    <section class="card">
      <h2>3. Upstream Panel Provider (Optional)</h2>
      <div class="grid">
        <label>Provider Type
          <select id="prov-type" name="probeProviderType">
            <option value="solidlayer">SolidLayer</option>
            <option value="pasargad">PasarGuard</option>
            <option value="sanaei">MH-Sanaei (3x-ui)</option>
          </select>
        </label>
        <label>Panel Base URL <input id="prov-url" name="probeProviderUrl" placeholder="https://panel.example.com" /></label>
        <label>API Key / Token <input id="prov-key" name="probeProviderKey" type="password" autocomplete="off" /></label>
        <label>Username (for 3x-ui session) <input id="prov-user" name="probeProviderUser" /></label>
        <label>Password (for 3x-ui session) <input id="prov-pass" name="probeProviderPass" type="password" autocomplete="off" /></label>
        <label>Subscription Base URL (optional, 3x-ui) <input id="prov-sub-url" name="probeProviderSubUrl" placeholder="https://sub.example.com:2096/sub" /></label>
      </div>
      <div class="row"><button type="button" id="probe-prov">Test Panel Connection</button></div>
    </section>
    <section class="card">
      <h2>4. MCP Server Connection (Optional)</h2>
      <div class="grid">
        <label>Server Name <input id="mcp-name" placeholder="tools-server" /></label>
        <label>Transport
          <select id="mcp-transport">
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
            <option value="stdio">stdio (allowlisted bins)</option>
          </select>
        </label>
        <label>Endpoint URL (HTTP/SSE) <input id="mcp-url" placeholder="https://mcp.example.com/mcp" /></label>
        <label>Allowlisted Binary (stdio) <input id="mcp-cmd" placeholder="npx" /></label>
        <label>Arguments (space-separated) <input id="mcp-args" placeholder="-y @modelcontextprotocol/server-filesystem ." /></label>
      </div>
      <div class="row"><button type="button" id="probe-mcp">Test MCP Connection</button></div>
    </section>
    <section class="card">
      <div class="row">
        <button type="submit" class="primary">Save Configuration &amp; Lock Setup</button>
      </div>
    </section>
  </form>
</main>
<script src="/setup/app.js"></script>
</body>
</html>`;

const SETUP_JS = `
(function(){
  let csrf = "";
  const authCard = document.getElementById("auth-card");
  const setupForm = document.getElementById("setup-form");
  const authMsg = document.getElementById("auth-msg");
  const setupMsg = document.getElementById("setup-msg");

  function show(el, text, ok) {
    el.textContent = text;
    el.className = "badge " + (ok ? "ok" : "err");
  }

  async function api(url, method, body) {
    const res = await fetch(url, {
      method: method || "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        ...(csrf ? { "X-CSRF-Token": csrf } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || ("HTTP " + res.status));
    return data;
  }

  async function loadState() {
    try {
      const st = await api("/api/setup/state");
      if (st.csrfToken) csrf = st.csrfToken;
      authCard.classList.add("hide");
      setupForm.classList.remove("hide");
      for (const [k, v] of Object.entries(st.defaults || {})) {
        const inp = setupForm.querySelector('[name="' + k + '"]');
        if (inp && typeof v === "string" && v) inp.value = v;
      }
    } catch {
      authCard.classList.remove("hide");
      setupForm.classList.add("hide");
    }
  }

  document.getElementById("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const tok = document.getElementById("bootstrap-token").value;
      const res = await api("/api/setup/auth", "POST", { token: tok });
      csrf = res.csrfToken || "";
      await loadState();
    } catch (err) {
      show(authMsg, err.message || "Invalid token", false);
    }
  });

  document.getElementById("probe-tg").addEventListener("click", async () => {
    try {
      const r = await api("/api/setup/probe/telegram", "POST", { token: document.getElementById("tg-token").value });
      show(setupMsg, r.detail || "Telegram OK", !!r.ok);
    } catch (err) { show(setupMsg, err.message, false); }
  });

  document.getElementById("probe-prov").addEventListener("click", async () => {
    try {
      const r = await api("/api/setup/probe/provider", "POST", {
        adapterType: document.getElementById("prov-type").value,
        baseUrl: document.getElementById("prov-url").value,
        apiKey: document.getElementById("prov-key").value,
        username: document.getElementById("prov-user").value,
        password: document.getElementById("prov-pass").value
      });
      show(setupMsg, r.detail || "Provider check completed", !!r.ok);
    } catch (err) { show(setupMsg, err.message, false); }
  });

  document.getElementById("probe-mcp").addEventListener("click", async () => {
    try {
      const argsRaw = document.getElementById("mcp-args").value.trim();
      const r = await api("/api/setup/probe/mcp", "POST", {
        name: document.getElementById("mcp-name").value || "mcp-1",
        transport: document.getElementById("mcp-transport").value,
        url: document.getElementById("mcp-url").value,
        command: document.getElementById("mcp-cmd").value,
        args: argsRaw ? argsRaw.split(/\\s+/) : []
      });
      show(setupMsg, r.detail || "MCP probe completed", !!r.ok);
    } catch (err) { show(setupMsg, err.message, false); }
  });

  setupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(setupForm);
    const payload = {
      APP_NAME: fd.get("APP_NAME"),
      APP_TITLE: fd.get("APP_TITLE"),
      BOT_NAME: fd.get("BOT_NAME"),
      ROOT_DOMAIN: fd.get("ROOT_DOMAIN"),
      MINIAPP_DOMAIN: fd.get("MINIAPP_DOMAIN"),
      PANEL_DOMAIN: fd.get("PANEL_DOMAIN"),
      PUBLIC_URL: fd.get("PUBLIC_URL"),
      SUPPORT_CONTACT: fd.get("SUPPORT_CONTACT"),
      DEFAULT_LOCALE: fd.get("DEFAULT_LOCALE"),
      TIMEZONE: fd.get("TIMEZONE"),
      TELEGRAM_BOT_TOKEN: fd.get("TELEGRAM_BOT_TOKEN"),
      ADMIN_IDS: fd.get("ADMIN_IDS"),
      BOOTSTRAP_ADMIN_USERNAME: fd.get("BOOTSTRAP_ADMIN_USERNAME"),
      BOOTSTRAP_ADMIN_PASSWORD: fd.get("BOOTSTRAP_ADMIN_PASSWORD"),
      autoGenerateSecrets: fd.get("autoGenerateSecrets") === "on"
    };
    const pType = String(fd.get("probeProviderType") || "");
    const pUrl = String(fd.get("probeProviderUrl") || "").trim();
    const pKey = String(fd.get("probeProviderKey") || "").trim();
    const pUser = String(fd.get("probeProviderUser") || "").trim();
    const pPass = String(fd.get("probeProviderPass") || "");
    const pSubUrl = String(fd.get("probeProviderSubUrl") || "").trim();
    if (pType === "solidlayer" && pUrl && pKey) {
      payload.SOLIDLAYER_BASE_URL = pUrl;
      payload.SOLIDLAYER_API_KEY = pKey;
    } else if (pType === "pasargad" && pUrl && pKey) {
      payload.PASARGAD_BASE_URL = pUrl;
      payload.PASARGAD_API_KEY = pKey;
    } else if (pType === "sanaei" && pUrl && (pKey || (pUser && pPass))) {
      payload.SANAEI_BASE_URL = pUrl;
      if (pKey) payload.SANAEI_API_KEY = pKey;
      if (pUser) payload.SANAEI_USERNAME = pUser;
      if (pPass) payload.SANAEI_PASSWORD = pPass;
      if (pSubUrl) payload.SANAEI_SUB_BASE_URL = pSubUrl;
    }
    try {
      const res = await api("/api/setup/complete", "POST", payload);
      show(setupMsg, "Configuration saved and /setup permanently locked. Reloading...", true);
      setTimeout(() => { window.location.href = res.nextUrl || "/"; }, 1200);
    } catch (err) {
      show(setupMsg, err.message || "Failed to complete setup", false);
    }
  });

  void loadState();
})();
`;

const completeSetupSchema = z.object({
  APP_NAME: z.string().trim().min(1).default('SubFlow'),
  APP_TITLE: z.string().trim().min(1).default('SubFlow Admin Panel'),
  BOT_NAME: z.string().trim().min(1).default('SubFlow Bot'),
  DEFAULT_LOCALE: z.string().trim().min(2).default('fa-IR'),
  TIMEZONE: z.string().trim().min(1).default('UTC'),
  SUPPORT_CONTACT: z.string().trim().optional().default(''),
  ROOT_DOMAIN: z.string().trim().min(1).default('example.com'),
  MINIAPP_DOMAIN: z.string().trim().min(1).default('app.example.com'),
  PANEL_DOMAIN: z.string().trim().min(1).default('panel.example.com'),
  PUBLIC_URL: z.string().trim().optional().default(''),
  TELEGRAM_BOT_TOKEN: z.string().trim().optional().default(''),
  TELEGRAM_WEBHOOK_SECRET: z.string().trim().optional().default(''),
  WEBHOOK_PATH_SECRET: z.string().trim().optional().default(''),
  MINIAPP_JWT_SECRET: z.string().trim().optional().default(''),
  ADMIN_SESSION_SECRET: z.string().trim().optional().default(''),
  APP_ENCRYPTION_KEY: z.string().trim().optional().default(''),
  BACKUP_ENCRYPTION_KEY: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_USERNAME: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional().default(''),
  BOOTSTRAP_ADMIN_TELEGRAM_ID: z.coerce.number().int().positive().optional(),
  ADMIN_IDS: z.string().trim().optional().default(''),
  SOLIDLAYER_BASE_URL: z.string().trim().optional().default(''),
  SOLIDLAYER_API_KEY: z.string().trim().optional().default(''),
  PASARGAD_BASE_URL: z.string().trim().optional().default(''),
  PASARGAD_API_KEY: z.string().trim().optional().default(''),
  SANAEI_BASE_URL: z.string().trim().optional().default(''),
  SANAEI_API_KEY: z.string().trim().optional().default(''),
  SANAEI_USERNAME: z.string().trim().optional().default(''),
  SANAEI_PASSWORD: z.string().optional().default(''),
  SANAEI_SUB_BASE_URL: z.string().trim().optional().default(''),
  RECEIPT_ARCHIVE_CHANNEL_ID: z.string().trim().optional().default(''),
  ADMIN_ALERT_CHANNEL_ID: z.string().trim().optional().default(''),
  MCP_SERVERS: z.array(mcpServerSchema).optional(),
  autoGenerateSecrets: z.boolean().optional().default(true),
});

export function createSetupHttpApp(opts: SetupServerOptions): {
  app: Hono<RequestIdEnv>;
  isLocked: () => boolean;
} {
  if (!opts.bootstrapToken || opts.bootstrapToken.length < 32) {
    throw new Error('Setup bootstrap token must be at least 32 characters');
  }

  const app = new Hono<RequestIdEnv>();
  const trustProxy = opts.trustProxyHeaders !== false;
  let locked = Boolean(opts.initialLocked);

  const sessions = new Map<string, { csrfToken: string; expiresAt: number }>();
  const badAuthLimiter = new SlidingWindowCounter(15 * 60_000, 10);
  const setupRateLimiter = createSlidingRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyFn: (c) => extractClientIp(c, trustProxy),
  });

  app.use('*', createRequestIdMiddleware());
  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store, private');
    c.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none';",
    );
  });

  // Permanent 404 lockdown check
  app.use('*', async (c, next) => {
    if (locked) {
      return c.body(null, 404);
    }
    await next();
  });

  const isAllowedSetupOrigin = (c: Context): boolean => {
    const originHeader = c.req.header('origin');
    const refererHeader = c.req.header('referer');
    let candidate = originHeader;
    if (!candidate && refererHeader) {
      try {
        candidate = new URL(refererHeader).origin;
      } catch {
        candidate = undefined;
      }
    }
    if (!candidate) {
      return !opts.isProduction;
    }
    try {
      const candidateUrl = new URL(candidate);
      const reqHost = c.req.header('host');
      if (reqHost && candidateUrl.host === reqHost) return true;
      if (opts.panelDomain && candidate === `https://${opts.panelDomain}`) return true;
      if (opts.publicUrl && candidate === new URL(opts.publicUrl).origin) return true;
      if (!opts.isProduction && (candidateUrl.hostname === 'localhost' || candidateUrl.hostname === '127.0.0.1')) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  const mintSession = (c: Context): { sessionId: string; csrfToken: string } => {
    const sessionId = randomHexToken(32);
    const csrfToken = randomHexToken(32);
    sessions.set(sessionId, { csrfToken, expiresAt: Date.now() + 2 * 3600_000 });
    setCookie(c, SETUP_SESSION_COOKIE, sessionId, {
      httpOnly: true,
      secure: opts.isProduction,
      sameSite: 'Strict',
      path: '/',
      maxAge: 7200,
    });
    return { sessionId, csrfToken };
  };

  const authenticateSetupRequest = (
    c: Context,
    requireMutatingCsrf: boolean,
  ): { ok: true; csrfToken?: string } | { ok: false; status: 401 | 403 | 429; code: string; message: string } => {
    const ip = extractClientIp(c, trustProxy);
    if (badAuthLimiter.isLimited(ip)) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many failed setup attempts' };
    }

    if (requireMutatingCsrf) {
      if (c.req.header('x-requested-with') !== 'fetch') {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Missing fetch header' };
      }
      if (!isAllowedSetupOrigin(c)) {
        return { ok: false, status: 403, code: 'INVALID_ORIGIN', message: 'Invalid origin' };
      }
    }

    const authHeader = c.req.header('authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const directToken = bearer || c.req.header('x-setup-token')?.trim();
    if (directToken) {
      if (!timingSafeEqualsUtf8(directToken, opts.bootstrapToken)) {
        badAuthLimiter.hit(ip);
        return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Invalid setup token' };
      }
      return { ok: true };
    }

    const sid = getCookie(c, SETUP_SESSION_COOKIE);
    if (!sid) {
      return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Setup authentication required' };
    }
    const sess = sessions.get(sid);
    if (!sess || sess.expiresAt <= Date.now()) {
      sessions.delete(sid);
      return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Setup session expired' };
    }

    if (requireMutatingCsrf) {
      const csrfHeader = c.req.header('x-csrf-token') ?? '';
      if (!csrfHeader || !timingSafeEqualsUtf8(csrfHeader, sess.csrfToken)) {
        return { ok: false, status: 403, code: 'INVALID_CSRF', message: 'Invalid CSRF token' };
      }
    }

    return { ok: true, csrfToken: sess.csrfToken };
  };

  app.get('/', (c) => c.redirect('/setup', 302));

  app.get('/setup/app.css', (c) => c.text(SETUP_CSS, 200, { 'Content-Type': 'text/css; charset=utf-8' }));
  app.get('/setup/app.js', (c) => c.text(SETUP_JS, 200, { 'Content-Type': 'application/javascript; charset=utf-8' }));

  app.get('/setup', (c) => {
    const queryToken = c.req.query('token')?.trim();
    if (queryToken) {
      const ip = extractClientIp(c, trustProxy);
      if (badAuthLimiter.isLimited(ip)) {
        return c.text('Too many attempts', 429);
      }
      if (!timingSafeEqualsUtf8(queryToken, opts.bootstrapToken)) {
        badAuthLimiter.hit(ip);
        return c.text('Invalid setup token', 403);
      }
      mintSession(c);
      return c.redirect('/setup', 302);
    }
    return c.html(SETUP_HTML);
  });

  app.use('/api/setup/*', setupRateLimiter);

  app.post('/api/setup/auth', async (c) => {
    const ip = extractClientIp(c, trustProxy);
    if (badAuthLimiter.isLimited(ip)) {
      return c.json({ error: { code: 'RATE_LIMITED', message: 'Too many failed attempts' } }, 429);
    }
    if (c.req.header('x-requested-with') !== 'fetch' || !isAllowedSetupOrigin(c)) {
      return c.json({ error: { code: 'FORBIDDEN', message: 'Origin check failed' } }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token || !timingSafeEqualsUtf8(token, opts.bootstrapToken)) {
      badAuthLimiter.hit(ip);
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid setup bootstrap token' } }, 401);
    }
    const { csrfToken } = mintSession(c);
    return c.json({ authenticated: true, csrfToken });
  });

  app.get('/api/setup/state', (c) => {
    const auth = authenticateSetupRequest(c, false);
    if (!auth.ok) {
      return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    }
    return c.json({
      configured: false,
      locked,
      csrfToken: auth.csrfToken ?? null,
      defaults: {
        APP_NAME: process.env.APP_NAME || 'SubFlow',
        APP_TITLE: process.env.APP_TITLE || 'SubFlow Admin Panel',
        BOT_NAME: process.env.BOT_NAME || 'SubFlow Bot',
        ROOT_DOMAIN: process.env.ROOT_DOMAIN || 'example.com',
        MINIAPP_DOMAIN: process.env.MINIAPP_DOMAIN || 'app.example.com',
        PANEL_DOMAIN: process.env.PANEL_DOMAIN || 'panel.example.com',
        PUBLIC_URL: process.env.PUBLIC_URL || 'https://app.example.com',
        DEFAULT_LOCALE: process.env.DEFAULT_LOCALE || 'fa-IR',
        TIMEZONE: process.env.TIMEZONE || 'UTC',
        SUPPORT_CONTACT: process.env.SUPPORT_CONTACT || '',
      },
      secretsStatus: {
        telegramBotToken: { configured: Boolean(process.env.TELEGRAM_BOT_TOKEN), hint: maskHint(process.env.TELEGRAM_BOT_TOKEN) },
        miniappJwtSecret: { configured: Boolean(process.env.MINIAPP_JWT_SECRET), hint: maskHint(process.env.MINIAPP_JWT_SECRET) },
        adminSessionSecret: { configured: Boolean(process.env.ADMIN_SESSION_SECRET), hint: maskHint(process.env.ADMIN_SESSION_SECRET) },
        appEncryptionKey: { configured: Boolean(process.env.APP_ENCRYPTION_KEY), hint: maskHint(process.env.APP_ENCRYPTION_KEY) },
        solidlayerApiKey: { configured: Boolean(process.env.SOLIDLAYER_API_KEY), hint: maskHint(process.env.SOLIDLAYER_API_KEY) },
        pasargadApiKey: { configured: Boolean(process.env.PASARGAD_API_KEY), hint: maskHint(process.env.PASARGAD_API_KEY) },
      },
    });
  });

  app.post('/api/setup/probe/telegram', async (c) => {
    const auth = authenticateSetupRequest(c, true);
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' && body.token.trim()
      ? body.token.trim()
      : (process.env.TELEGRAM_BOT_TOKEN ?? '');
    const res = await probeTelegramToken(token);
    return c.json(res, res.ok ? 200 : 422);
  });

  app.post('/api/setup/probe/provider', async (c) => {
    const auth = authenticateSetupRequest(c, true);
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const body = (await c.req.json().catch(() => null)) as {
      adapterType?: string;
      baseUrl?: string;
      apiKey?: string;
      username?: string;
      password?: string;
    } | null;
    if (
      !body ||
      (body.adapterType !== 'solidlayer' && body.adapterType !== 'pasargad' && body.adapterType !== 'sanaei') ||
      typeof body.baseUrl !== 'string'
    ) {
      return c.json({ ok: false, detail: 'Invalid provider payload' }, 400);
    }
    const res = await probeProviderConnection({
      adapterType: body.adapterType,
      baseUrl: body.baseUrl.trim(),
      apiKey: body.apiKey,
      username: body.username,
      password: body.password,
    });
    return c.json(res, res.ok ? 200 : 422);
  });

  app.post('/api/setup/probe/mcp', async (c) => {
    const auth = authenticateSetupRequest(c, true);
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const body = await c.req.json().catch(() => null);
    const parsed = mcpServerSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, detail: parsed.error.issues[0]?.message ?? 'Invalid MCP config' }, 400);
    }
    const res = await probeMcpServer(parsed.data);
    return c.json(res, res.ok ? 200 : 422);
  });

  app.post('/api/setup/complete', async (c) => {
    const auth = authenticateSetupRequest(c, true);
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);

    const body = await c.req.json().catch(() => null);
    const parsed = completeSetupSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Invalid configuration payload' } },
        400,
      );
    }

    const d = parsed.data;
    const genIfEmpty = (incoming: string, fallbackEnv: string | undefined, minLen: number): string => {
      const cand = incoming.trim() || (fallbackEnv ?? '').trim();
      if (cand.length >= minLen) return cand;
      return d.autoGenerateSecrets ? randomHexToken(32) : cand;
    };

    const tgToken = d.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!tgToken || tgToken.length < 10) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'TELEGRAM_BOT_TOKEN is required (min 10 chars).' } }, 400);
    }
    if (d.SOLIDLAYER_BASE_URL && !isSafeProviderHttpUrl(d.SOLIDLAYER_BASE_URL)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SOLIDLAYER_BASE_URL' } }, 400);
    }
    if (d.PASARGAD_BASE_URL && !isSafeProviderHttpUrl(d.PASARGAD_BASE_URL)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid PASARGAD_BASE_URL' } }, 400);
    }
    if (d.SANAEI_BASE_URL && !isSafeProviderHttpUrl(d.SANAEI_BASE_URL)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SANAEI_BASE_URL' } }, 400);
    }
    if (d.SANAEI_SUB_BASE_URL && !isSafeProviderHttpUrl(d.SANAEI_SUB_BASE_URL)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SANAEI_SUB_BASE_URL' } }, 400);
    }
    if (d.BOOTSTRAP_ADMIN_PASSWORD && d.BOOTSTRAP_ADMIN_PASSWORD.length < 12) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Admin password must be at least 12 characters.' } }, 400);
    }

    const envUpdates: Record<string, string> = {
      APP_NAME: d.APP_NAME,
      APP_TITLE: d.APP_TITLE,
      BOT_NAME: d.BOT_NAME,
      DEFAULT_LOCALE: d.DEFAULT_LOCALE,
      TIMEZONE: d.TIMEZONE,
      SUPPORT_CONTACT: d.SUPPORT_CONTACT,
      ROOT_DOMAIN: d.ROOT_DOMAIN,
      MINIAPP_DOMAIN: d.MINIAPP_DOMAIN,
      PANEL_DOMAIN: d.PANEL_DOMAIN,
      PUBLIC_URL: d.PUBLIC_URL || `https://${d.MINIAPP_DOMAIN}`,
      TELEGRAM_BOT_TOKEN: tgToken,
      TELEGRAM_WEBHOOK_SECRET: genIfEmpty(d.TELEGRAM_WEBHOOK_SECRET, process.env.TELEGRAM_WEBHOOK_SECRET, 16),
      WEBHOOK_PATH_SECRET: genIfEmpty(d.WEBHOOK_PATH_SECRET, process.env.WEBHOOK_PATH_SECRET, 16),
      MINIAPP_JWT_SECRET: genIfEmpty(d.MINIAPP_JWT_SECRET, process.env.MINIAPP_JWT_SECRET, 32),
      ADMIN_SESSION_SECRET: genIfEmpty(d.ADMIN_SESSION_SECRET, process.env.ADMIN_SESSION_SECRET, 32),
      APP_ENCRYPTION_KEY: genIfEmpty(d.APP_ENCRYPTION_KEY, process.env.APP_ENCRYPTION_KEY, 32),
      BACKUP_ENCRYPTION_KEY: d.BACKUP_ENCRYPTION_KEY || process.env.BACKUP_ENCRYPTION_KEY || '',
      BOOTSTRAP_ADMIN_USERNAME: d.BOOTSTRAP_ADMIN_USERNAME || process.env.BOOTSTRAP_ADMIN_USERNAME || '',
      BOOTSTRAP_ADMIN_PASSWORD: d.BOOTSTRAP_ADMIN_PASSWORD || process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
      ...(d.BOOTSTRAP_ADMIN_TELEGRAM_ID ? { BOOTSTRAP_ADMIN_TELEGRAM_ID: String(d.BOOTSTRAP_ADMIN_TELEGRAM_ID) } : {}),
      ADMIN_IDS: d.ADMIN_IDS || process.env.ADMIN_IDS || '',
      ...(d.SOLIDLAYER_BASE_URL ? { SOLIDLAYER_BASE_URL: d.SOLIDLAYER_BASE_URL } : {}),
      ...(d.SOLIDLAYER_API_KEY ? { SOLIDLAYER_API_KEY: d.SOLIDLAYER_API_KEY } : {}),
      ...(d.PASARGAD_BASE_URL ? { PASARGAD_BASE_URL: d.PASARGAD_BASE_URL } : {}),
      ...(d.PASARGAD_API_KEY ? { PASARGAD_API_KEY: d.PASARGAD_API_KEY } : {}),
      ...(d.SANAEI_BASE_URL ? { SANAEI_BASE_URL: d.SANAEI_BASE_URL } : {}),
      ...(d.SANAEI_API_KEY ? { SANAEI_API_KEY: d.SANAEI_API_KEY } : {}),
      ...(d.SANAEI_USERNAME ? { SANAEI_USERNAME: d.SANAEI_USERNAME } : {}),
      ...(d.SANAEI_PASSWORD ? { SANAEI_PASSWORD: d.SANAEI_PASSWORD } : {}),
      ...(d.SANAEI_SUB_BASE_URL ? { SANAEI_SUB_BASE_URL: d.SANAEI_SUB_BASE_URL } : {}),
      ...(d.RECEIPT_ARCHIVE_CHANNEL_ID ? { RECEIPT_ARCHIVE_CHANNEL_ID: d.RECEIPT_ARCHIVE_CHANNEL_ID } : {}),
      ...(d.ADMIN_ALERT_CHANNEL_ID ? { ADMIN_ALERT_CHANNEL_ID: d.ADMIN_ALERT_CHANNEL_ID } : {}),
      ...(d.MCP_SERVERS ? { MCP_SERVERS_JSON: JSON.stringify(d.MCP_SERVERS) } : {}),
    };

    const nextRawEnv: NodeJS.ProcessEnv = { ...process.env, ...envUpdates };
    const validatedEnv = loadEnv(nextRawEnv);

    writeEnvFileAtomically(opts.envFilePath, envUpdates);
    Object.assign(process.env, envUpdates);

    // Initialize DB migrations + seed idempotently
    const conn = openDatabase(validatedEnv.DATABASE_PATH);
    try {
      runMigrations(conn.db);
      seedDatabase(conn.db, {
        bootstrapAdminUsername: validatedEnv.BOOTSTRAP_ADMIN_USERNAME || undefined,
        bootstrapAdminPassword: validatedEnv.BOOTSTRAP_ADMIN_PASSWORD || undefined,
        bootstrapAdminTelegramId: validatedEnv.BOOTSTRAP_ADMIN_TELEGRAM_ID,
        supportContact: validatedEnv.SUPPORT_CONTACT || undefined,
      });
    } finally {
      conn.close();
    }

    fs.mkdirSync(path.dirname(opts.lockFilePath), { recursive: true });
    fs.writeFileSync(opts.lockFilePath, JSON.stringify({ lockedAt: new Date().toISOString() }), { mode: 0o600 });

    locked = true;
    sessions.clear();
    deleteCookie(c, SETUP_SESSION_COOKIE, { path: '/' });

    logger.info('setup', 'Initial setup completed and /setup locked', {
      envFile: opts.envFilePath,
      appName: validatedEnv.APP_NAME,
    });

    if (opts.onSetupCompleted) {
      await opts.onSetupCompleted(validatedEnv);
    }

    return c.json({
      ok: true,
      locked: true,
      nextUrl: '/',
    });
  });

  app.notFound((c) => c.body(null, 404));
  return { app, isLocked: () => locked };
}
