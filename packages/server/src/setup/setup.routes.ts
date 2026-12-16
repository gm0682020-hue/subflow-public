import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { createRequestIdMiddleware, type RequestIdEnv } from '../api/middleware/request-id.js';
import { createSlidingRateLimiter, extractClientIp, SlidingWindowCounter } from '../api/middleware/rate-limit.js';
import { loadEnv, parseAdminIdsList, type AppEnv } from '../config/env.js';
import { logger, scrubSecretString } from '../core/logging/logger.js';
import { randomHexToken, timingSafeEqualsUtf8 } from '../core/security/crypto.js';
import { openDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';
import { hasAnyAdminUser, seedDatabase } from '../db/seed.js';
import { type SafeProviderUrlOptions } from '../providers/http-helpers.js';
import { PasarGuardClient } from '../providers/pasargad/client.js';
import { SanaeiClient } from '../providers/sanaei/client.js';
import { SolidLayerClient } from '../providers/solidlayer/client.js';
import { isSafeProviderHttpUrl } from '../services/panel.service.js';
import { registerTelegramWebhookAndMenu } from '../services/telegram-setup.js';

export const SETUP_SESSION_COOKIE = 'sf_setup_session';

export interface SetupServerOptions {
  bootstrapToken: string;
  envFilePath: string;
  lockFilePath: string;
  tokenFilePath?: string;
  tokenTtlMs?: number;
  initialLocked?: boolean;
  panelDomain?: string;
  publicUrl?: string;
  isProduction: boolean;
  trustProxyHeaders?: boolean;
  allowLoopbackPanels?: boolean;
  blockedPorts?: number[];
  onSetupCompleted?: (env: AppEnv) => Promise<void> | void;
}

export async function probeTelegramToken(
  token: string,
): Promise<{ ok: boolean; username?: string; botId?: number; detail: string }> {
  const clean = token.trim();
  if (!/^\d{6,14}:[A-Za-z0-9_-]{20,}$/.test(clean)) {
    return { ok: false, detail: 'Invalid Telegram bot token format.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${clean}/getMe`, {
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: { id: number; username?: string };
      description?: string;
    } | null;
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

export async function probeTelegramChannel(
  token: string,
  chatId: string,
): Promise<{ ok: boolean; title?: string; detail: string }> {
  const cleanToken = token.trim();
  const cleanChat = chatId.trim();
  if (!cleanToken || !/^\d{6,14}:[A-Za-z0-9_-]{20,}$/.test(cleanToken)) {
    return { ok: false, detail: 'Provide a valid Telegram Bot Token first.' };
  }
  if (!/^-?\d{5,20}$/.test(cleanChat) && !cleanChat.startsWith('@')) {
    return { ok: false, detail: 'Channel ID must be numeric (e.g. -1001234567890) or @username.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/getChat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cleanChat }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: { title?: string; username?: string };
      description?: string;
    } | null;
    if (!res.ok || !json?.ok) {
      return {
        ok: false,
        detail: scrubSecretString(json?.description || `Telegram HTTP ${res.status} (ensure bot is channel admin)`),
      };
    }
    const title = json.result?.title || json.result?.username || cleanChat;
    return { ok: true, title, detail: `Verified channel: ${title}` };
  } catch (err) {
    return { ok: false, detail: scrubSecretString(err instanceof Error ? err.message : 'Channel check failed') };
  }
}

export async function probeProviderConnection(input: {
  adapterType: 'solidlayer' | 'pasargad' | 'sanaei';
  baseUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
  urlPolicy?: SafeProviderUrlOptions;
}): Promise<{ ok: boolean; detail: string }> {
  if (!isSafeProviderHttpUrl(input.baseUrl, input.urlPolicy)) {
    return {
      ok: false,
      detail: 'Provider URL rejected by SSRF guard (must be valid http/https without embedded credentials or restricted hosts).',
    };
  }
  try {
    if (input.adapterType === 'solidlayer') {
      const client = new SolidLayerClient({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey || '',
        timeoutMs: 8000,
        urlPolicy: input.urlPolicy,
      });
      const hc = await client.healthCheck();
      return hc.ok
        ? { ok: true, detail: `SolidLayer reachable (admin: ${hc.admin?.username ?? 'verified'})` }
        : { ok: false, detail: scrubSecretString(hc.error || 'SolidLayer health check failed') };
    }
    if (input.adapterType === 'pasargad') {
      const client = new PasarGuardClient({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey || '',
        timeoutMs: 8000,
        urlPolicy: input.urlPolicy,
      });
      const admin = await client.getCurrentAdmin();
      return { ok: true, detail: `PasarGuard reachable (admin: ${admin.username})` };
    }
    const client = new SanaeiClient({
      baseUrl: input.baseUrl,
      apiToken: input.apiKey || undefined,
      username: input.username || undefined,
      password: input.password || undefined,
      timeoutMs: 8000,
      urlPolicy: input.urlPolicy,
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

export function writeEnvFileAtomically(
  envFilePath: string,
  updates: Record<string, string>,
  deleteKeys: string[] = [],
): void {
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
  for (const k of deleteKeys) {
    existingMap.delete(k);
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
:root{color-scheme:light dark;--bg:#f8fafc;--card:#ffffff;--muted-bg:#f1f5f9;--fg:#0f172a;--muted:#475569;--bd:#cbd5e1;--acc:#0f766e;--acc-hover:#0d9488;--err:#b91c1c;--err-bg:#fef2f2;--ok:#047857;--ok-bg:#ecfdf5}
@media(prefers-color-scheme:dark){:root{--bg:#0b1120;--card:#111827;--muted-bg:#1e293b;--fg:#f8fafc;--muted:#94a3b8;--bd:#334155;--acc:#14b8a6;--acc-hover:#2dd4bf;--err:#fca5a5;--err-bg:rgba(185,28,28,.16);--ok:#34d399;--ok-bg:rgba(4,120,87,.16)}}
*{box-sizing:border-box}
body{margin:0;padding:24px;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:var(--bg);color:var(--fg);line-height:1.6}
.wrap{max-width:860px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.card{background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:14px}
h1,h2{margin:0}h1{font-size:20px}h2{font-size:15.5px}
.muted{color:var(--muted);font-size:13.5px;margin:0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:640px){.grid{grid-template-columns:1fr}}
label{display:flex;flex-direction:column;gap:5px;font-size:13.5px;font-weight:600}
input,select,textarea{width:100%;padding:9px 11px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit;font-size:14px}
input[dir="ltr"]{direction:ltr;text-align:left}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.check-inline{flex-direction:row;align-items:center;font-weight:500}
.check-inline input{width:auto}
button{padding:9px 15px;border-radius:8px;border:1px solid var(--bd);background:var(--muted-bg);color:var(--fg);cursor:pointer;font-weight:600;font:inherit;font-size:13.5px}
button.primary{background:var(--acc);border-color:var(--acc);color:#fff}
button.primary:hover{background:var(--acc-hover)}
button:disabled{opacity:.6;cursor:not-allowed}
.badge{padding:10px 12px;border-radius:8px;font-size:13.5px;border:1px solid var(--bd);background:var(--muted-bg)}
.badge.ok{color:var(--ok);border-color:var(--ok);background:var(--ok-bg)}
.badge.err{color:var(--err);border-color:var(--err);background:var(--err-bg)}
.code-box{padding:10px 12px;border-radius:8px;background:var(--muted-bg);border:1px dashed var(--bd);font-family:ui-monospace,Consolas,monospace;font-size:13px;direction:ltr;text-align:left;word-break:break-all}
.hide{display:none}
`;

const SETUP_HTML = `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow,noarchive" />
<title>SubFlow Setup</title>
<link rel="stylesheet" href="/setup/app.css" />
</head>
<body>
<main class="wrap">
  <div class="topbar">
    <strong id="brand-header">SubFlow Setup Wizard</strong>
    <div class="row">
      <button type="button" id="lang-fa">فارسی</button>
      <button type="button" id="lang-en">English</button>
    </div>
  </div>

  <section class="card" id="auth-card">
    <h1 id="auth-title">راه‌اندازی اولیه سامانه</h1>
    <p class="muted" id="auth-desc">توکن یک‌بارمصرف راه‌اندازی را از فایل .setup-token روی سرور وارد کنید.</p>
    <div id="auth-msg" class="badge hide"></div>
    <form id="auth-form" class="row">
      <input id="bootstrap-token" dir="ltr" type="password" autocomplete="off" placeholder="Bootstrap Token" required />
      <button type="submit" class="primary" id="auth-submit">باز کردن قفل راه‌اندازی</button>
    </form>
  </section>

  <form id="setup-form" class="wrap hide">
    <section class="card">
      <h1 id="form-title">پیکربندی کامل سرور و ربات</h1>
      <p class="muted" id="form-desc">تنظیمات لازم را وارد کنید؛ مقادیر اختیاری بعداً در پنل ادمین نیز قابل تغییر هستند.</p>
      <div id="setup-msg" class="badge hide"></div>
      <div id="admin-notice" class="badge ok hide"></div>
    </section>

    <section class="card">
      <h2 id="s1-title">۱. هویت فروشگاه و دامنه‌ها</h2>
      <div class="grid">
        <label><span data-k="appName">نام برند / فروشگاه</span> <input name="APP_NAME" value="SubFlow" required /></label>
        <label><span data-k="appTitle">عنوان پنل مدیریت</span> <input name="APP_TITLE" value="SubFlow Admin Panel" required /></label>
        <label><span data-k="prefix">پیشوند نام کاربری کانفیگ (۱-۸ حرف انگلیسی)</span> <input dir="ltr" name="USERNAME_PREFIX" value="sf" /></label>
        <label><span data-k="support">آیدی پشتیبانی</span> <input dir="ltr" name="SUPPORT_CONTACT" placeholder="@support" /></label>
        <label><span data-k="rootDom">دامنه اصلی (ROOT_DOMAIN)</span> <input dir="ltr" name="ROOT_DOMAIN" value="example.com" required /></label>
        <label><span data-k="miniDom">دامنه مینی‌اپ (MINIAPP_DOMAIN)</span> <input dir="ltr" name="MINIAPP_DOMAIN" value="app.example.com" required /></label>
        <label><span data-k="panelDom">دامنه پنل ادمین (PANEL_DOMAIN)</span> <input dir="ltr" name="PANEL_DOMAIN" value="panel.example.com" required /></label>
        <label><span data-k="pubUrl">آدرس عمومی (PUBLIC_URL)</span> <input dir="ltr" name="PUBLIC_URL" value="https://app.example.com" /></label>
        <label><span data-k="locale">زبان پیش‌فرض</span>
          <select name="DEFAULT_LOCALE">
            <option value="fa-IR">فارسی (fa-IR)</option>
            <option value="en-US">English (en-US)</option>
          </select>
        </label>
        <label><span data-k="tz">منطقه زمانی</span> <input dir="ltr" name="TIMEZONE" value="Asia/Tehran" /></label>
      </div>
    </section>

    <section class="card">
      <h2 id="s2-title">۲. ربات تلگرام، کانال‌ها و حساب مدیر</h2>
      <div class="grid">
        <label><span data-k="botToken">توکن ربات تلگرام (اجباری)</span> <input dir="ltr" name="TELEGRAM_BOT_TOKEN" id="tg-token" type="password" autocomplete="off" placeholder="123456789:AA..." /></label>
        <label><span data-k="adminIds">آیدی عددی ادمین‌های تلگرام (با کاما جدا شود)</span> <input dir="ltr" name="ADMIN_IDS" placeholder="100000001" /></label>
        <label><span data-k="adminUser">نام کاربری ورود به پنل ادمین (اجباری در نصب اول)</span> <input dir="ltr" name="BOOTSTRAP_ADMIN_USERNAME" placeholder="admin" /></label>
        <label><span data-k="adminPass">رمز عبور پنل ادمین (حداقل ۱۲ کاراکتر)</span> <input dir="ltr" id="admin-pass-input" name="BOOTSTRAP_ADMIN_PASSWORD" type="password" autocomplete="new-password" /></label>
        <label><span data-k="archChan">آیدی کانال آرشیو رسید (اختیاری)</span> <input dir="ltr" id="archive-chan" name="RECEIPT_ARCHIVE_CHANNEL_ID" placeholder="-1001234567890" /></label>
        <label><span data-k="alertChan">آیدی کانال هشدارهای ادمین (اختیاری)</span> <input dir="ltr" id="alert-chan" name="ADMIN_ALERT_CHANNEL_ID" placeholder="-1001234567890" /></label>
      </div>
      <div id="generated-pass-box" class="code-box hide"></div>
      <div class="row">
        <button type="button" id="probe-tg">تست اتصال ربات</button>
        <button type="button" id="probe-channels">تست کانال‌ها</button>
        <button type="button" id="gen-admin-pass">تولید رمز قوی خودکار</button>
        <label class="check-inline"><input type="checkbox" name="autoGenerateSecrets" checked /> <span data-k="autoSec">تولید خودکار کلیدهای رمزنگاری سرور</span></label>
      </div>
    </section>

    <section class="card">
      <h2 id="s3-title">۳. کارت بانکی اولیه (اختیاری)</h2>
      <div class="grid">
        <label><span data-k="cardNum">شماره کارت</span> <input dir="ltr" name="PAYMENT_CARD_NUMBER" placeholder="603799..." /></label>
        <label><span data-k="cardHolder">نام صاحب کارت</span> <input name="PAYMENT_CARD_HOLDER" placeholder="نام و نام خانوادگی" /></label>
      </div>
    </section>

    <section class="card">
      <h2 id="s4-title">۴. اتصال اولین پنل VPN (اختیاری - قابل افزودن بعداً)</h2>
      <div class="grid">
        <label><span data-k="provType">نوع پنل</span>
          <select id="prov-type" name="probeProviderType">
            <option value="solidlayer">SolidLayer</option>
            <option value="pasargad">PasarGuard</option>
            <option value="sanaei">MH-Sanaei (3x-ui)</option>
          </select>
        </label>
        <label><span data-k="provUrl">آدرس پایه پنل</span> <input dir="ltr" id="prov-url" name="probeProviderUrl" placeholder="https://panel.example.com" /></label>
        <label><span data-k="provKey">کلید API / توکن</span> <input dir="ltr" id="prov-key" name="probeProviderKey" type="password" autocomplete="off" /></label>
        <label><span data-k="provUser">نام کاربری (برای نشست 3x-ui)</span> <input dir="ltr" id="prov-user" name="probeProviderUser" /></label>
        <label><span data-k="provPass">رمز عبور (برای نشست 3x-ui)</span> <input dir="ltr" id="prov-pass" name="probeProviderPass" type="password" autocomplete="off" /></label>
        <label><span data-k="provSub">آدرس پایه سابسکریپشن (اختیاری - 3x-ui)</span> <input dir="ltr" id="prov-sub-url" name="probeProviderSubUrl" placeholder="https://sub.example.com:2096/sub" /></label>
      </div>
      <div class="row"><button type="button" id="probe-prov">تست اتصال پنل</button></div>
    </section>

    <section class="card">
      <div class="row">
        <button type="submit" class="primary" id="save-btn">ذخیره پیکربندی، ثبت وب‌هوک و شروع سرویس</button>
      </div>
      <div id="post-setup-info" class="code-box hide"></div>
    </section>
  </form>
</main>
<script src="/setup/app.js"></script>
</body>
</html>`;

const SETUP_JS = `
(function(){
  let csrf = "";
  const COPY = {
    fa: {
      dir: "rtl", authTitle: "راه‌اندازی اولیه سامانه",
      authDesc: "توکن یک‌بارمصرف راه‌اندازی را از فایل .setup-token روی سرور وارد کنید.",
      authSubmit: "باز کردن قفل راه‌اندازی",
      formTitle: "پیکربندی کامل سرور و ربات",
      formDesc: "تنظیمات لازم را وارد کنید؛ مقادیر اختیاری بعداً در پنل ادمین نیز قابل تغییر هستند.",
      s1: "۱. هویت فروشگاه و دامنه‌ها", s2: "۲. ربات تلگرام، کانال‌ها و حساب مدیر",
      s3: "۳. کارت بانکی اولیه (اختیاری)", s4: "۴. اتصال اولین پنل VPN (اختیاری - قابل افزودن بعداً)",
      probeTg: "تست اتصال ربات", probeChan: "تست کانال‌ها", genPass: "تولید رمز قوی خودکار",
      probeProv: "تست اتصال پنل", saveBtn: "ذخیره پیکربندی، ثبت وب‌هوک و شروع سرویس",
      adminExists: "حساب مدیر قبلاً در دیتابیس ثبت شده؛ می‌توانید فیلدهای رمز مدیر را خالی بگذارید تا تغییر نکند."
    },
    en: {
      dir: "ltr", authTitle: "First-Run System Setup",
      authDesc: "Enter the one-time setup bootstrap token stored in .setup-token on the server.",
      authSubmit: "Unlock Setup",
      formTitle: "Complete Server & Bot Configuration",
      formDesc: "Configure core identity, Telegram bot, admin credentials, and optional card/panel.",
      s1: "1. Store Identity & Domains", s2: "2. Telegram Bot, Channels & Admin Login",
      s3: "3. Initial Bank Card (Optional)", s4: "4. First VPN Panel (Optional)",
      probeTg: "Test Bot Token", probeChan: "Test Channels", genPass: "Generate Strong Password",
      probeProv: "Test Panel Connection", saveBtn: "Save Configuration, Register Webhook & Launch",
      adminExists: "An admin account already exists in SQLite; leave admin credentials blank to keep it unchanged."
    }
  };
  let curLang = "fa";
  const authCard = document.getElementById("auth-card");
  const setupForm = document.getElementById("setup-form");
  const authMsg = document.getElementById("auth-msg");
  const setupMsg = document.getElementById("setup-msg");
  const adminNotice = document.getElementById("admin-notice");
  const genPassBox = document.getElementById("generated-pass-box");
  const postBox = document.getElementById("post-setup-info");

  function setLang(lang) {
    curLang = lang === "en" ? "en" : "fa";
    const c = COPY[curLang];
    document.documentElement.lang = curLang;
    document.documentElement.dir = c.dir;
    document.getElementById("auth-title").textContent = c.authTitle;
    document.getElementById("auth-desc").textContent = c.authDesc;
    document.getElementById("auth-submit").textContent = c.authSubmit;
    document.getElementById("form-title").textContent = c.formTitle;
    document.getElementById("form-desc").textContent = c.formDesc;
    document.getElementById("s1-title").textContent = c.s1;
    document.getElementById("s2-title").textContent = c.s2;
    document.getElementById("s3-title").textContent = c.s3;
    document.getElementById("s4-title").textContent = c.s4;
    document.getElementById("probe-tg").textContent = c.probeTg;
    document.getElementById("probe-channels").textContent = c.probeChan;
    document.getElementById("gen-admin-pass").textContent = c.genPass;
    document.getElementById("probe-prov").textContent = c.probeProv;
    document.getElementById("save-btn").textContent = c.saveBtn;
    if (!adminNotice.classList.contains("hide")) adminNotice.textContent = c.adminExists;
  }

  document.getElementById("lang-fa").addEventListener("click", () => setLang("fa"));
  document.getElementById("lang-en").addEventListener("click", () => setLang("en"));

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
      if (st.hasExistingAdmin) {
        adminNotice.textContent = COPY[curLang].adminExists;
        adminNotice.classList.remove("hide");
      }
      for (const [k, v] of Object.entries(st.defaults || {})) {
        const inp = setupForm.querySelector('[name="' + k + '"]');
        if (inp && typeof v === "string" && v) inp.value = v;
      }
      if (st.defaults && st.defaults.DEFAULT_LOCALE === "en-US") setLang("en");
    } catch {
      authCard.classList.remove("hide");
      setupForm.classList.add("hide");
    }
  }

  const rootInp = setupForm.querySelector('[name="ROOT_DOMAIN"]');
  const miniInp = setupForm.querySelector('[name="MINIAPP_DOMAIN"]');
  const panelInp = setupForm.querySelector('[name="PANEL_DOMAIN"]');
  const pubInp = setupForm.querySelector('[name="PUBLIC_URL"]');
  rootInp.addEventListener("input", () => {
    const r = rootInp.value.trim().replace(/^https?:\\/\\//i, "").replace(/\\/.*$/, "");
    if (!r) return;
    if (miniInp.value === "app.example.com" || miniInp.dataset.auto === "1") {
      miniInp.value = "app." + r;
      miniInp.dataset.auto = "1";
    }
    if (panelInp.value === "panel.example.com" || panelInp.dataset.auto === "1") {
      panelInp.value = "panel." + r;
      panelInp.dataset.auto = "1";
    }
    if (pubInp.value === "https://app.example.com" || pubInp.dataset.auto === "1") {
      pubInp.value = "https://" + miniInp.value.trim();
      pubInp.dataset.auto = "1";
    }
  });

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

  document.getElementById("gen-admin-pass").addEventListener("click", () => {
    const bytes = new Uint8Array(12);
    window.crypto.getRandomValues(bytes);
    const pw = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16) + "A9!";
    document.getElementById("admin-pass-input").value = pw;
    genPassBox.textContent = "Generated Admin Password (save now): " + pw;
    genPassBox.classList.remove("hide");
  });

  document.getElementById("probe-tg").addEventListener("click", async () => {
    try {
      const r = await api("/api/setup/probe/telegram", "POST", { token: document.getElementById("tg-token").value });
      show(setupMsg, r.detail || "Telegram OK", !!r.ok);
    } catch (err) { show(setupMsg, err.message, false); }
  });

  document.getElementById("probe-channels").addEventListener("click", async () => {
    try {
      const token = document.getElementById("tg-token").value;
      const a = document.getElementById("archive-chan").value.trim();
      const b = document.getElementById("alert-chan").value.trim();
      if (!a && !b) return show(setupMsg, "Enter at least one channel ID first.", false);
      const msgs = [];
      let allOk = true;
      if (a) {
        const ra = await api("/api/setup/probe/channel", "POST", { token, chatId: a });
        msgs.push("Archive: " + ra.detail);
        if (!ra.ok) allOk = false;
      }
      if (b) {
        const rb = await api("/api/setup/probe/channel", "POST", { token, chatId: b });
        msgs.push("Alerts: " + rb.detail);
        if (!rb.ok) allOk = false;
      }
      show(setupMsg, msgs.join(" | "), allOk);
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

  setupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById("save-btn");
    saveBtn.disabled = true;
    const fd = new FormData(setupForm);
    const payload = {
      APP_NAME: fd.get("APP_NAME"),
      APP_TITLE: fd.get("APP_TITLE"),
      USERNAME_PREFIX: fd.get("USERNAME_PREFIX"),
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
      RECEIPT_ARCHIVE_CHANNEL_ID: fd.get("RECEIPT_ARCHIVE_CHANNEL_ID"),
      ADMIN_ALERT_CHANNEL_ID: fd.get("ADMIN_ALERT_CHANNEL_ID"),
      PAYMENT_CARD_NUMBER: fd.get("PAYMENT_CARD_NUMBER"),
      PAYMENT_CARD_HOLDER: fd.get("PAYMENT_CARD_HOLDER"),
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
      const extra = [];
      if (res.webhook && res.webhook.detail) extra.push("Webhook: " + res.webhook.detail);
      if (res.domainSyncCommand) extra.push("VPS Nginx Sync: " + res.domainSyncCommand);
      if (extra.length) {
        postBox.textContent = extra.join("\\n");
        postBox.classList.remove("hide");
      }
      show(setupMsg, "Configuration saved and /setup locked. Redirecting...", true);
      setTimeout(() => { window.location.href = res.nextUrl || "/"; }, res.domainSyncCommand ? 3200 : 1400);
    } catch (err) {
      show(setupMsg, err.message || "Failed to complete setup", false);
      saveBtn.disabled = false;
    }
  });

  setLang("fa");
  void loadState();
})();
`;

const completeSetupSchema = z.object({
  APP_NAME: z.string().trim().min(1).default('SubFlow'),
  APP_TITLE: z.string().trim().min(1).default('SubFlow Admin Panel'),
  USERNAME_PREFIX: z.string().trim().regex(/^[a-zA-Z0-9]{1,8}$/).optional().default('sf'),
  DEFAULT_LOCALE: z.string().trim().min(2).default('fa-IR'),
  TIMEZONE: z.string().trim().min(1).default('Asia/Tehran'),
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
  PAYMENT_CARD_NUMBER: z.string().trim().optional().default(''),
  PAYMENT_CARD_HOLDER: z.string().trim().optional().default(''),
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
  autoGenerateSecrets: z.boolean().optional().default(true),
});

function checkExistingAdminSafely(dbPath: string): boolean {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) return false;
  try {
    const conn = openDatabase(dbPath);
    try {
      return hasAnyAdminUser(conn.db);
    } finally {
      conn.close();
    }
  } catch {
    return false;
  }
}

export function createSetupHttpApp(opts: SetupServerOptions): {
  app: Hono<RequestIdEnv>;
  isLocked: () => boolean;
} {
  if (!opts.bootstrapToken || opts.bootstrapToken.length < 32) {
    throw new Error('Setup bootstrap token must be at least 32 characters');
  }

  const app = new Hono<RequestIdEnv>();
  const trustProxy = opts.trustProxyHeaders !== false;
  const setupUrlPolicy: SafeProviderUrlOptions = {
    allowLoopback: opts.allowLoopbackPanels,
    blockedPorts: opts.blockedPorts,
  };
  const tokenExpiresAt = Date.now() + (opts.tokenTtlMs ?? 60 * 60_000);
  let tokenConsumed = false;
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
      if (tokenConsumed || Date.now() > tokenExpiresAt) {
        return { ok: false, status: 401, code: 'TOKEN_EXPIRED', message: 'Setup bootstrap token expired or already used' };
      }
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

  app.get('/internal/health', (c) => c.json({ ok: true, mode: 'setup' }));

  app.get('/', (c) => c.redirect('/setup', 302));

  app.get('/setup/app.css', (c) => c.text(SETUP_CSS, 200, { 'Content-Type': 'text/css; charset=utf-8' }));
  app.get('/setup/app.js', (c) => c.text(SETUP_JS, 200, { 'Content-Type': 'application/javascript; charset=utf-8' }));

  app.get('/setup', (c) => {
    const queryToken = c.req.query('token')?.trim();
    if (queryToken) {
      if (opts.isProduction) {
        return c.text(
          'Query-string setup token authentication is disabled in production. Use the setup login form.',
          400,
        );
      }
      const ip = extractClientIp(c, trustProxy);
      if (badAuthLimiter.isLimited(ip)) {
        return c.text('Too many attempts', 429);
      }
      if (tokenConsumed || Date.now() > tokenExpiresAt) {
        return c.text('Setup token expired or already used', 401);
      }
      if (!timingSafeEqualsUtf8(queryToken, opts.bootstrapToken)) {
        badAuthLimiter.hit(ip);
        return c.text('Invalid setup token', 403);
      }
      tokenConsumed = true;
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
    if (tokenConsumed || Date.now() > tokenExpiresAt) {
      return c.json(
        { error: { code: 'TOKEN_EXPIRED', message: 'Setup bootstrap token expired or already used' } },
        401,
      );
    }
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token || !timingSafeEqualsUtf8(token, opts.bootstrapToken)) {
      badAuthLimiter.hit(ip);
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid setup bootstrap token' } }, 401);
    }
    tokenConsumed = true;
    const { csrfToken } = mintSession(c);
    return c.json({ authenticated: true, csrfToken });
  });

  app.get('/api/setup/state', (c) => {
    const auth = authenticateSetupRequest(c, false);
    if (!auth.ok) {
      return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    }
    const dbPath = process.env.DATABASE_PATH || './data/app.db';
    const hasExistingAdmin = checkExistingAdminSafely(dbPath);
    return c.json({
      configured: false,
      locked,
      hasExistingAdmin,
      csrfToken: auth.csrfToken ?? null,
      defaults: {
        APP_NAME: process.env.APP_NAME || 'SubFlow',
        APP_TITLE: process.env.APP_TITLE || 'SubFlow Admin Panel',
        USERNAME_PREFIX: process.env.USERNAME_PREFIX || 'sf',
        ROOT_DOMAIN: process.env.ROOT_DOMAIN || 'example.com',
        MINIAPP_DOMAIN: process.env.MINIAPP_DOMAIN || 'app.example.com',
        PANEL_DOMAIN: process.env.PANEL_DOMAIN || 'panel.example.com',
        PUBLIC_URL: process.env.PUBLIC_URL || 'https://app.example.com',
        DEFAULT_LOCALE: process.env.DEFAULT_LOCALE || 'fa-IR',
        TIMEZONE: process.env.TIMEZONE || 'Asia/Tehran',
        SUPPORT_CONTACT: process.env.SUPPORT_CONTACT || '',
        ADMIN_IDS: process.env.ADMIN_IDS || '',
        BOOTSTRAP_ADMIN_USERNAME: process.env.BOOTSTRAP_ADMIN_USERNAME || 'admin',
        RECEIPT_ARCHIVE_CHANNEL_ID: process.env.RECEIPT_ARCHIVE_CHANNEL_ID || '',
        ADMIN_ALERT_CHANNEL_ID: process.env.ADMIN_ALERT_CHANNEL_ID || '',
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
    const token =
      typeof body?.token === 'string' && body.token.trim()
        ? body.token.trim()
        : (process.env.TELEGRAM_BOT_TOKEN ?? '');
    const res = await probeTelegramToken(token);
    return c.json(res, res.ok ? 200 : 422);
  });

  app.post('/api/setup/probe/channel', async (c) => {
    const auth = authenticateSetupRequest(c, true);
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown; chatId?: unknown } | null;
    const token =
      typeof body?.token === 'string' && body.token.trim()
        ? body.token.trim()
        : (process.env.TELEGRAM_BOT_TOKEN ?? '');
    const chatId = typeof body?.chatId === 'string' ? body.chatId : '';
    const res = await probeTelegramChannel(token, chatId);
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
      urlPolicy: setupUrlPolicy,
    });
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
    if (d.SOLIDLAYER_BASE_URL && !isSafeProviderHttpUrl(d.SOLIDLAYER_BASE_URL, setupUrlPolicy)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SOLIDLAYER_BASE_URL' } }, 400);
    }
    if (d.PASARGAD_BASE_URL && !isSafeProviderHttpUrl(d.PASARGAD_BASE_URL, setupUrlPolicy)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid PASARGAD_BASE_URL' } }, 400);
    }
    if (d.SANAEI_BASE_URL && !isSafeProviderHttpUrl(d.SANAEI_BASE_URL, setupUrlPolicy)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SANAEI_BASE_URL' } }, 400);
    }
    if (d.SANAEI_SUB_BASE_URL && !isSafeProviderHttpUrl(d.SANAEI_SUB_BASE_URL, setupUrlPolicy)) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid SANAEI_SUB_BASE_URL' } }, 400);
    }
    if (d.BOOTSTRAP_ADMIN_PASSWORD && d.BOOTSTRAP_ADMIN_PASSWORD.length < 12) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Admin password must be at least 12 characters.' } }, 400);
    }
    if (d.PAYMENT_CARD_NUMBER && d.PAYMENT_CARD_NUMBER.replace(/\s+/g, '').length < 8) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Bank card number must be at least 8 digits.' } }, 400);
    }

    const bootstrapUsername = (d.BOOTSTRAP_ADMIN_USERNAME || process.env.BOOTSTRAP_ADMIN_USERNAME || '').trim();
    const bootstrapPassword = d.BOOTSTRAP_ADMIN_PASSWORD || process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
    const dbPathPreview = process.env.DATABASE_PATH || './data/app.db';
    const hasExistingAdmin = checkExistingAdminSafely(dbPathPreview);
    if (!hasExistingAdmin) {
      if (bootstrapUsername.length < 3) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Admin username (min 3 chars) is required for initial setup.' } },
          400,
        );
      }
      if (bootstrapPassword.length < 12) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Admin password (min 12 chars) is required for initial setup.' } },
          400,
        );
      }
    }

    const prevPanelDomain = (process.env.PANEL_DOMAIN ?? '').trim();
    const envUpdates: Record<string, string> = {
      APP_NAME: d.APP_NAME,
      APP_TITLE: d.APP_TITLE,
      USERNAME_PREFIX: d.USERNAME_PREFIX.toLowerCase(),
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
      BOOTSTRAP_ADMIN_USERNAME: bootstrapUsername,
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
    };

    const nextRawEnv: NodeJS.ProcessEnv = { ...process.env, ...envUpdates };
    delete nextRawEnv.BOOTSTRAP_ADMIN_PASSWORD;
    const validatedEnv = loadEnv(nextRawEnv);

    // Initialize DB migrations + seed BEFORE writing scrubbed .env so admin exists even if disk write errors
    const conn = openDatabase(validatedEnv.DATABASE_PATH);
    try {
      runMigrations(conn.db);
      seedDatabase(conn.db, {
        bootstrapAdminUsername: validatedEnv.BOOTSTRAP_ADMIN_USERNAME || undefined,
        bootstrapAdminPassword: bootstrapPassword || undefined,
        bootstrapAdminTelegramId: validatedEnv.BOOTSTRAP_ADMIN_TELEGRAM_ID,
        adminIds: parseAdminIdsList(validatedEnv.ADMIN_IDS),
        supportContact: validatedEnv.SUPPORT_CONTACT || undefined,
        appName: validatedEnv.APP_NAME,
        appTitle: validatedEnv.APP_TITLE,
        usernamePrefix: validatedEnv.USERNAME_PREFIX,
        defaultLocale: validatedEnv.DEFAULT_LOCALE,
        initialCard:
          d.PAYMENT_CARD_NUMBER.trim() && d.PAYMENT_CARD_HOLDER.trim()
            ? { number: d.PAYMENT_CARD_NUMBER, holder: d.PAYMENT_CARD_HOLDER }
            : undefined,
      });
    } finally {
      conn.close();
    }

    // Write .env WITHOUT persisting plaintext BOOTSTRAP_ADMIN_PASSWORD or dead legacy keys
    writeEnvFileAtomically(opts.envFilePath, envUpdates, ['BOOTSTRAP_ADMIN_PASSWORD', 'BOT_NAME', 'MCP_SERVERS_JSON']);
    Object.assign(process.env, envUpdates);
    delete process.env.BOOTSTRAP_ADMIN_PASSWORD;

    fs.mkdirSync(path.dirname(opts.lockFilePath), { recursive: true });
    fs.writeFileSync(opts.lockFilePath, JSON.stringify({ lockedAt: new Date().toISOString() }), { mode: 0o600 });
    if (opts.tokenFilePath && fs.existsSync(opts.tokenFilePath)) {
      fs.unlinkSync(opts.tokenFilePath);
    }

    locked = true;
    tokenConsumed = true;
    sessions.clear();
    deleteCookie(c, SETUP_SESSION_COOKIE, { path: '/' });

    logger.info('setup', 'Initial setup completed and /setup locked', {
      envFile: opts.envFilePath,
      appName: validatedEnv.APP_NAME,
    });

    if (opts.onSetupCompleted) {
      await opts.onSetupCompleted(validatedEnv);
    }

    const webhook = await registerTelegramWebhookAndMenu({
      botToken: validatedEnv.TELEGRAM_BOT_TOKEN,
      miniappDomain: validatedEnv.MINIAPP_DOMAIN,
      publicUrl: validatedEnv.PUBLIC_URL,
      webhookPathSecret: validatedEnv.WEBHOOK_PATH_SECRET,
      webhookSecret: validatedEnv.TELEGRAM_WEBHOOK_SECRET,
      menuLabel: `فروشگاه ${validatedEnv.APP_NAME}`,
    });

    const domainChangedFromPlaceholder =
      validatedEnv.PANEL_DOMAIN !== 'panel.example.com' &&
      (prevPanelDomain === '' || prevPanelDomain === 'panel.example.com');
    const domainSyncCommand =
      domainChangedFromPlaceholder && fs.existsSync('/etc/nginx/conf.d')
        ? `sudo bash /opt/subflow/scripts/install.sh --sync-domains --env-file ${opts.envFilePath}`
        : null;

    return c.json({
      ok: true,
      locked: true,
      nextUrl: '/',
      webhook,
      domainSyncCommand,
    });
  });

  app.notFound((c) => c.body(null, 404));
  return { app, isLocked: () => locked };
}
