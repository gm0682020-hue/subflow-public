#!/usr/bin/env node
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { CloudflareApiClient } from '../lib/cf-api.mjs';
import { REPO_ROOT, buildD1SchemaStatements, translateSqliteToD1Payload } from '../lib/d1-sql.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const cur = argv[i];
    if (!cur.startsWith('--')) continue;
    const key = cur.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function readDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function runCmd(cmd) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd: REPO_ROOT, stdio: 'inherit' });
}

const args = parseArgs(process.argv.slice(2));
const nonInteractive = Boolean(args.yes || args.y);
const rl = nonInteractive ? null : readline.createInterface({ input, output });

async function ask(promptText, defaultValue = '') {
  if (!rl) return defaultValue;
  const suffix = defaultValue ? ` [${defaultValue}]` : '';
  const ans = (await rl.question(`${promptText}${suffix}: `)).trim();
  return ans || defaultValue;
}

try {
  console.log('=== SubFlow Cloudflare One-Command Installer ===');
  const dotEnv = readDotEnv(path.join(REPO_ROOT, '.env'));

  let apiToken = args.token || process.env.CLOUDFLARE_API_TOKEN || '';
  if (!apiToken && rl) {
    apiToken = (await rl.question('Cloudflare API Token (Workers Scripts:Edit + D1:Edit): ')).trim();
  }
  if (!apiToken) {
    throw new Error('CLOUDFLARE_API_TOKEN is required.');
  }

  let accountId = args['account-id'] || process.env.CLOUDFLARE_ACCOUNT_ID || '';
  const cf = new CloudflareApiClient({ apiToken, accountId });

  if (!accountId) {
    const accounts = await cf.request('GET', '/accounts');
    if (!Array.isArray(accounts) || accounts.length === 0) {
      throw new Error('No Cloudflare accounts found for this token.');
    }
    if (accounts.length === 1) {
      accountId = accounts[0].id;
      cf.accountId = accountId;
      console.log(`Detected Cloudflare account: ${accounts[0].name} (${accountId})`);
    } else if (rl) {
      console.log('Available Cloudflare accounts:');
      accounts.forEach((a, idx) => console.log(`  ${idx + 1}. ${a.name} (${a.id})`));
      const choice = await ask('Select account number or paste Account ID', '1');
      const idx = Number(choice) - 1;
      accountId = accounts[idx]?.id || choice;
      cf.accountId = accountId;
    } else {
      throw new Error('Multiple accounts found; pass --account-id.');
    }
  }

  const scriptName = String(args['script-name'] || (await ask('Worker script name', 'subflow-panel')));
  const dbName = String(args['db-name'] || (await ask('D1 database name', 'subflow-db')));
  const locationHint = String(args.location || 'weur');

  // 1. Build workspace + cf-worker unless --skip-build
  if (!args['skip-build']) {
    runCmd('npm run build');
    runCmd('npm run cf:build');
  }

  // 2. Ensure D1 database
  let d1Db;
  if (args['db-id']) {
    d1Db = { uuid: String(args['db-id']), name: dbName };
  } else {
    d1Db = await cf.ensureD1Database(dbName, locationHint);
  }
  const databaseId = d1Db.uuid;
  console.log(`D1 Database ready: ${dbName} (${databaseId})`);

  // 3. Import existing VPS SQLite DB or initialize fresh schema
  const defaultVpsDb = path.join(REPO_ROOT, 'data/app.db');
  const defaultReceipts = path.join(REPO_ROOT, 'data/receipts');
  let importDbPath = typeof args['import-db'] === 'string' ? path.resolve(args['import-db']) : '';
  if (!importDbPath && fs.existsSync(defaultVpsDb)) {
    const ans = await ask(`Found local VPS DB (${defaultVpsDb}). Migrate its data to Cloudflare D1? (yes/no)`, 'yes');
    if (ans.toLowerCase().startsWith('y')) {
      importDbPath = defaultVpsDb;
    }
  }

  if (importDbPath && fs.existsSync(importDbPath)) {
    const receiptsDir =
      typeof args['receipts-dir'] === 'string'
        ? path.resolve(args['receipts-dir'])
        : fs.existsSync(defaultReceipts)
          ? defaultReceipts
          : '';
    console.log(`Translating SQLite -> D1 from ${importDbPath}...`);
    const payload = translateSqliteToD1Payload(importDbPath, { receiptsDir: receiptsDir || undefined });
    await cf.d1ImportSql(databaseId, payload.fullSql);
    console.log(`Migrated ${payload.dataInserts.length} rows (${payload.receiptBlobsCount} receipt blobs) to D1.`);
  } else {
    console.log('Initializing fresh SubFlow schema on D1...');
    const { statements } = buildD1SchemaStatements();
    const schemaSql = `${statements.map((s) => `${s};`).join('\n')}\n`;
    await cf.d1ImportSql(databaseId, schemaSql);
  }

  // 4. Upload static assets + deploy Worker
  const assetsDir = path.join(REPO_ROOT, 'packages/cf-worker/dist-assets');
  const workerBundle = path.join(REPO_ROOT, 'packages/cf-worker/dist/worker.js');
  console.log('Uploading static assets...');
  const assetsJwt = await cf.uploadWorkerAssets(scriptName, assetsDir);

  console.log(`Deploying Worker "${scriptName}"...`);
  await cf.deployWorker({
    scriptName,
    workerFilePath: workerBundle,
    assetsJwt,
    databaseId,
    compatibilityDate: '2026-12-16',
    vars: {
      APP_BASE_URL: typeof args['app-url'] === 'string' ? args['app-url'] : dotEnv.APP_BASE_URL || '',
      PANEL_DOMAIN: typeof args['panel-domain'] === 'string' ? args['panel-domain'] : dotEnv.PANEL_DOMAIN || '',
      TRUST_PROXY: 'true',
      ADMIN_ALLOWED_ORIGINS: '',
      TELEGRAM_BOT_TOKEN: dotEnv.TELEGRAM_BOT_TOKEN || '',
    },
  });

  // 5. Put secrets (reuse VPS .env secrets if present so encrypted data stays compatible)
  const adminUser = String(args['admin-user'] || (await ask('Bootstrap admin username (for fresh DB)', 'admin')));
  const adminPass =
    typeof args['admin-pass'] === 'string'
      ? args['admin-pass']
      : !importDbPath && rl
        ? await ask('Bootstrap admin password (min 12 chars)', crypto.randomBytes(10).toString('base64url'))
        : crypto.randomBytes(12).toString('base64url');

  const secrets = {
    ADMIN_SESSION_SECRET: dotEnv.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    MINIAPP_JWT_SECRET: dotEnv.MINIAPP_JWT_SECRET || crypto.randomBytes(32).toString('hex'),
    APP_ENCRYPTION_KEY: dotEnv.APP_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex'),
    BOOTSTRAP_ADMIN_USERNAME: adminUser,
    BOOTSTRAP_ADMIN_PASSWORD: adminPass,
  };
  for (const [name, text] of Object.entries(secrets)) {
    await cf.putWorkerSecret(scriptName, name, text);
  }

  // 6. Enable workers.dev subdomain & save non-secret target config
  const sub = await cf.enableWorkersDevSubdomain(scriptName);
  const subRes = await cf.request('GET', `/accounts/${accountId}/workers/subdomain`).catch(() => null);
  const subName = subRes?.subdomain || 'workers';
  const workersDevUrl = `https://${scriptName}.${subName}.workers.dev`;

  const targetFile = path.join(REPO_ROOT, '.cloudflare-target.json');
  fs.writeFileSync(
    targetFile,
    JSON.stringify(
      {
        accountId,
        databaseId,
        databaseName: dbName,
        scriptName,
        workersDevUrl,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  console.log('\n=== Cloudflare Deployment Complete ===');
  console.log(`Panel URL:     ${workersDevUrl}/panel`);
  console.log(`Health URL:    ${workersDevUrl}/internal/health`);
  console.log(`Target Config: ${targetFile} (non-secret; safe for cf:switch)`);
  if (!importDbPath) {
    console.log(`Admin User:    ${adminUser}`);
    console.log(`Admin Pass:    ${adminPass}`);
  }
  console.log(`Subdomain:     ${JSON.stringify(sub)}`);
} finally {
  rl?.close();
}
