#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CloudflareApiClient } from '../lib/cf-api.mjs';
import { REPO_ROOT, restoreD1DumpToSqlite, translateSqliteToD1Payload } from '../lib/d1-sql.mjs';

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

const args = parseArgs(process.argv.slice(2));
const target = String(args.to || '').toLowerCase();
if (target !== 'cloudflare' && target !== 'vps') {
  console.error('Usage: node infra/cloudflare/scripts/switch-env.mjs --to <cloudflare|vps> [--db data/app.db] [--receipts-dir data/receipts] [--db-id <uuid>] [--account-id <id>]');
  process.exit(1);
}

const targetCfgPath = path.join(REPO_ROOT, '.cloudflare-target.json');
const savedCfg = fs.existsSync(targetCfgPath)
  ? JSON.parse(fs.readFileSync(targetCfgPath, 'utf8'))
  : {};

const accountId = args['account-id'] || process.env.CLOUDFLARE_ACCOUNT_ID || savedCfg.accountId || '';
const databaseId = args['db-id'] || process.env.CLOUDFLARE_D1_DATABASE_ID || savedCfg.databaseId || '';
const scriptName = args['script-name'] || savedCfg.scriptName || 'subflow-panel';
const apiToken = args.token || process.env.CLOUDFLARE_API_TOKEN || '';

if (!apiToken) {
  throw new Error('CLOUDFLARE_API_TOKEN is required (env or --token).');
}
if (!databaseId) {
  throw new Error('D1 database ID is required (--db-id, CLOUDFLARE_D1_DATABASE_ID, or .cloudflare-target.json).');
}

const dbPath = path.resolve(REPO_ROOT, String(args.db || 'data/app.db'));
const receiptsDir = path.resolve(REPO_ROOT, String(args['receipts-dir'] || 'data/receipts'));
const cf = new CloudflareApiClient({ apiToken, accountId });

if (target === 'cloudflare') {
  console.log('=== Switching Environment: VPS -> Cloudflare ===');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`VPS database not found: ${dbPath}`);
  }
  const payload = translateSqliteToD1Payload(dbPath, {
    receiptsDir: fs.existsSync(receiptsDir) ? receiptsDir : undefined,
  });
  await cf.d1ImportSql(databaseId, payload.fullSql);
  console.log(
    JSON.stringify({
      ok: true,
      direction: 'vps->cloudflare',
      databaseId,
      statementsImported: payload.dataInserts.length + payload.ddlStatements.length,
      receiptBlobsCount: payload.receiptBlobsCount,
    }, null, 2),
  );
  if (args.redeploy) {
    execSync('npm run build && npm run cf:build', { cwd: REPO_ROOT, stdio: 'inherit' });
    const assetsJwt = await cf.uploadWorkerAssets(
      scriptName,
      path.join(REPO_ROOT, 'packages/cf-worker/dist-assets'),
    );
    await cf.deployWorker({
      scriptName,
      workerFilePath: path.join(REPO_ROOT, 'packages/cf-worker/dist/worker.js'),
      assetsJwt,
      databaseId,
    });
  }
  console.log('\nNext: Point your panel/miniapp domain or Telegram webhook to your Cloudflare Worker if switching live traffic.');
} else {
  console.log('=== Switching Environment: Cloudflare -> VPS ===');
  if (fs.existsSync(dbPath)) {
    const backupDir = path.join(path.dirname(dbPath), 'backups/pre-switch');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const prePath = path.join(backupDir, `app-pre-switch-${stamp}.db`);
    fs.copyFileSync(dbPath, prePath);
    console.log(`Created pre-switch backup: ${prePath}`);
  }

  const sqlText = await cf.d1ExportSql(databaseId, { compatibility: 'd1' });
  const restored = restoreD1DumpToSqlite(sqlText, dbPath, { receiptsDir });
  console.log(
    JSON.stringify({
      ok: true,
      direction: 'cloudflare->vps',
      outDbPath: restored.outDbPath,
      extractedBlobs: restored.extractedBlobs,
      tableCounts: restored.tableCounts,
    }, null, 2),
  );
  console.log('\nNext: Restart your VPS SubFlow service (e.g. `systemctl restart subflow`) to load the restored database.');
}
