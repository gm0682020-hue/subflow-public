#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CloudflareApiClient } from '../lib/cf-api.mjs';
import { restoreD1DumpToSqlite } from '../lib/d1-sql.mjs';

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

function printHelp() {
  console.log(`Usage: node infra/cloudflare/scripts/d1-to-sqlite.mjs [options]

Options:
  --out <path.db>          Target SQLite WAL database path (e.g. ./restored-app.db)
  --receipts-dir <path>    Optional folder to restore receipt images from cf_receipt_blobs
  --sql-file <path.sql>    Use local exported D1 .sql file instead of calling remote API
  --out-sql <path.sql>     Also save downloaded D1 SQL dump to disk
  --keep-cf-tables         Keep Cloudflare-only helper tables in output SQLite DB
  --database-name <name>   Cloudflare D1 database name (default: subflow-db)
  --database-id <uuid>     Cloudflare D1 database UUID
  --account-id <id>        Cloudflare account ID (or CLOUDFLARE_ACCOUNT_ID env)
  --token <token>          Cloudflare API token (or CLOUDFLARE_API_TOKEN env)
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h || !args.out) {
    printHelp();
    process.exit(args.help || args.h ? 0 : 1);
  }

  let sqlText = '';
  if (typeof args['sql-file'] === 'string' && args['sql-file'].trim()) {
    sqlText = fs.readFileSync(path.resolve(args['sql-file'].trim()), 'utf8');
  } else {
    const cf = new CloudflareApiClient({
      token: typeof args.token === 'string' ? args.token : undefined,
      accountId: typeof args['account-id'] === 'string' ? args['account-id'] : undefined,
    });
    const dbName = typeof args['database-name'] === 'string' ? args['database-name'] : 'subflow-db';
    let dbId = typeof args['database-id'] === 'string' ? args['database-id'].trim() : '';
    if (!dbId) {
      const acc = await cf.resolveAccountId();
      const list = await cf.request('GET', `/accounts/${acc}/d1/database`);
      const match = Array.isArray(list) ? list.find((d) => d.name === dbName) : null;
      if (!match) {
        throw new Error(`D1 database "${dbName}" not found in account ${acc}`);
      }
      dbId = match.uuid;
    }
    sqlText = await cf.d1ExportSql(dbId, { compatibility: 'd1' });
  }

  if (typeof args['out-sql'] === 'string' && args['out-sql'].trim()) {
    const sqlOut = path.resolve(args['out-sql'].trim());
    fs.mkdirSync(path.dirname(sqlOut), { recursive: true });
    fs.writeFileSync(sqlOut, sqlText, 'utf8');
  }

  const restored = restoreD1DumpToSqlite(sqlText, String(args.out), {
    receiptsDir: typeof args['receipts-dir'] === 'string' ? args['receipts-dir'] : undefined,
    keepCfTables: Boolean(args['keep-cf-tables']),
  });

  console.log(JSON.stringify(restored, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
