#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CloudflareApiClient } from '../lib/cf-api.mjs';
import {
  buildD1SchemaStatements,
  REPO_ROOT,
  translateSqliteToD1Payload,
} from '../lib/d1-sql.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function runNpm(args) {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmBin, args, { cwd: REPO_ROOT, stdio: 'inherit' });
}

function printHelp() {
  console.log(`Usage: node infra/cloudflare/scripts/deploy-cloudflare.mjs [options]

Options:
  --worker-name <name>     Worker script name (default: subflow-panel)
  --database-name <name>   Cloudflare D1 database name (default: subflow-db)
  --database-id <uuid>     Existing D1 database UUID (optional)
  --from-sqlite <path>     Migrate full VPS SQLite app.db into D1 during deploy
  --receipts-dir <path>    Bundle receipt images (<=900KB) from VPS receipts folder
  --schema-only            Ensure D1 schema tables exist without overwriting data
  --skip-build             Skip workspace frontend + worker build
  --admin-user <user>      Bootstrap admin username (when DB has no admin_users)
  --admin-pass <pass>      Bootstrap admin password
  --bot-token <token>      Optional TELEGRAM_BOT_TOKEN secret
  --panel-domain <host>    Optional custom panel domain
  --miniapp-domain <host>  Optional custom miniapp domain
  --account-id <id>        Cloudflare account ID (or CLOUDFLARE_ACCOUNT_ID env)
  --token <token>          Cloudflare API token (or CLOUDFLARE_API_TOKEN env)
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    printHelp();
    process.exit(0);
  }

  const workerName = typeof args['worker-name'] === 'string' ? args['worker-name'] : 'subflow-panel';
  const dbName = typeof args['database-name'] === 'string' ? args['database-name'] : 'subflow-db';

  if (!args['skip-build']) {
    console.log('[1/6] Building @subflow/web-miniapp, @subflow/web-admin, and @subflow/cf-worker...');
    runNpm(['run', 'build', '--workspace=@subflow/web-miniapp']);
    runNpm(['run', 'build', '--workspace=@subflow/web-admin']);
    runNpm(['run', 'build', '--workspace=@subflow/cf-worker']);
  }

  const cf = new CloudflareApiClient({
    token: typeof args.token === 'string' ? args.token : undefined,
    accountId: typeof args['account-id'] === 'string' ? args['account-id'] : undefined,
  });
  const accountId = await cf.resolveAccountId();

  console.log(`[2/6] Ensuring Cloudflare D1 database "${dbName}" in account ${accountId}...`);
  let databaseId = typeof args['database-id'] === 'string' ? args['database-id'].trim() : '';
  if (!databaseId) {
    const dbMeta = await cf.ensureD1Database(dbName);
    databaseId = dbMeta.uuid;
  }

  if (typeof args['from-sqlite'] === 'string' && args['from-sqlite'].trim()) {
    console.log(`[3/6] Translating & importing SQLite database ${args['from-sqlite']} into D1 ${databaseId}...`);
    const payload = translateSqliteToD1Payload(args['from-sqlite'].trim(), {
      receiptsDir: typeof args['receipts-dir'] === 'string' ? args['receipts-dir'] : undefined,
    });
    for (let i = 0; i < payload.dropStatements.length; i += 25) {
      await cf.d1Batch(databaseId, payload.dropStatements.slice(i, i + 25).map((sql) => ({ sql })));
    }
    for (let i = 0; i < payload.ddlStatements.length; i += 20) {
      await cf.d1Batch(databaseId, payload.ddlStatements.slice(i, i + 20).map((sql) => ({ sql })));
    }
    for (let i = 0; i < payload.dataBatches.length; i += 40) {
      await cf.d1Batch(databaseId, payload.dataBatches.slice(i, i + 40));
    }
  } else {
    console.log(`[3/6] Ensuring D1 schema migrations (0000..0014 + CF tables) on ${databaseId}...`);
    const existing = await cf
      .d1Query(databaseId, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_users'`)
      .catch(() => []);
    const hasTables = Array.isArray(existing) && existing[0]?.results?.length > 0;
    if (!hasTables) {
      const { migrations, statements } = buildD1SchemaStatements();
      for (let i = 0; i < statements.length; i += 20) {
        await cf.d1Batch(databaseId, statements.slice(i, i + 20).map((sql) => ({ sql })));
      }
      await cf.d1Batch(
        databaseId,
        migrations.map((m) => ({
          sql: `INSERT OR IGNORE INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES (?, ?)`,
          params: [m.hash, m.when],
        })),
      );
    }
  }

  console.log('[4/6] Uploading Workers Static Assets...');
  const assetsDir = path.join(REPO_ROOT, 'packages/cf-worker/dist-assets');
  const assetsRes = await cf.uploadWorkerAssets(workerName, assetsDir);

  console.log('[5/6] Deploying Worker bundle + bindings + observability...');
  const workerJsPath = path.join(REPO_ROOT, 'packages/cf-worker/dist/worker.js');
  const todayCompat = new Date().toISOString().slice(0, 10);
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: todayCompat,
    compatibility_flags: ['nodejs_compat'],
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      logs: { enabled: true, head_sampling_rate: 1, invocation_logs: true },
      traces: { enabled: true, head_sampling_rate: 1 },
    },
    assets: {
      config: {
        run_worker_first: ['/*', '!/assets/*'],
      },
    },
    bindings: [
      { type: 'd1', name: 'DB', id: databaseId },
      { type: 'assets', name: 'ASSETS' },
      { type: 'plain_text', name: 'APP_NAME', text: process.env.APP_NAME || 'SubFlow' },
      { type: 'plain_text', name: 'APP_TITLE', text: process.env.APP_TITLE || 'پنل مدیریت SubFlow' },
      { type: 'plain_text', name: 'DEFAULT_LOCALE', text: process.env.DEFAULT_LOCALE || 'fa-IR' },
      { type: 'plain_text', name: 'NODE_ENV', text: 'production' },
      ...(typeof args['panel-domain'] === 'string'
        ? [{ type: 'plain_text', name: 'PANEL_DOMAIN', text: args['panel-domain'].trim() }]
        : []),
      ...(typeof args['miniapp-domain'] === 'string'
        ? [{ type: 'plain_text', name: 'MINIAPP_DOMAIN', text: args['miniapp-domain'].trim() }]
        : []),
    ],
  };

  await cf.deployWorker({
    scriptName: workerName,
    workerJsPath,
    metadata,
    assetsJwt: assetsRes.completionJwt,
  });

  console.log('[6/6] Syncing secrets and enabling workers.dev route...');
  const secretsToSet = {
    ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    MINIAPP_JWT_SECRET: process.env.MINIAPP_JWT_SECRET || crypto.randomBytes(32).toString('hex'),
    APP_ENCRYPTION_KEY: process.env.APP_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex'),
    ...(typeof args['bot-token'] === 'string' && args['bot-token'].trim()
      ? { TELEGRAM_BOT_TOKEN: args['bot-token'].trim() }
      : {}),
    ...(typeof args['admin-user'] === 'string' && args['admin-user'].trim()
      ? { BOOTSTRAP_ADMIN_USERNAME: args['admin-user'].trim() }
      : {}),
    ...(typeof args['admin-pass'] === 'string' && args['admin-pass'].trim()
      ? { BOOTSTRAP_ADMIN_PASSWORD: args['admin-pass'].trim() }
      : {}),
  };
  for (const [k, v] of Object.entries(secretsToSet)) {
    await cf.putWorkerSecret(workerName, k, v);
  }

  const workersDevUrl = await cf.enableWorkersDevSubdomain(workerName);
  let healthOk = false;
  if (workersDevUrl) {
    const hRes = await fetch(`${workersDevUrl}/internal/health`).catch(() => null);
    healthOk = Boolean(hRes?.ok);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        workerName,
        databaseId,
        assetsUploaded: assetsRes.assetCount,
        workersDevUrl,
        panelUrl: workersDevUrl ? `${workersDevUrl}/panel` : null,
        healthOk,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
