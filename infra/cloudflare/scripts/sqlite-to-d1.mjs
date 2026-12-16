#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CloudflareApiClient } from '../lib/cf-api.mjs';
import {
  buildD1SchemaStatements,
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

function printHelp() {
  console.log(`Usage: node infra/cloudflare/scripts/sqlite-to-d1.mjs [options]

Options:
  --db <path>              Source SQLite database (e.g. /var/lib/subflow/app.db)
  --receipts-dir <path>    Optional receipts directory to bundle images (<=900KB) into D1
  --out <path.sql>         Write D1-compatible SQL file to disk
  --schema-only            Generate/apply schema only (no data migration)
  --apply                  Push schema & data directly to remote Cloudflare D1 via API
  --database-name <name>   Cloudflare D1 database name (default: subflow-db)
  --database-id <uuid>     Cloudflare D1 database UUID (overrides lookup by name)
  --account-id <id>        Cloudflare account ID (or CLOUDFLARE_ACCOUNT_ID env)
  --token <token>          Cloudflare API token (or CLOUDFLARE_API_TOKEN env)
`);
}

async function applyStatementsBatched(cf, dbId, statements, chunkSize = 25) {
  for (let i = 0; i < statements.length; i += chunkSize) {
    const slice = statements.slice(i, i + chunkSize).map((sql) => ({ sql }));
    await cf.d1Batch(dbId, slice);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    printHelp();
    process.exit(0);
  }

  const schemaOnly = Boolean(args['schema-only']);
  if (!schemaOnly && !args.db) {
    printHelp();
    throw new Error('Provide --db <path/to/app.db> or --schema-only');
  }

  let sqlText = '';
  let summary = {};
  let paramBatches = null;

  if (schemaOnly) {
    const { migrations, statements } = buildD1SchemaStatements();
    const lines = [
      '-- SubFlow D1 Schema Only',
      ...statements.map((s) => `${s};`),
      ...migrations.map(
        (m) => `INSERT OR IGNORE INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES ('${m.hash}', ${m.when});`,
      ),
    ];
    sqlText = `${lines.join('\n')}\n`;
    summary = { mode: 'schema-only', ddlStatements: statements.length, migrations: migrations.length };
  } else {
    const res = translateSqliteToD1Payload(String(args.db), {
      receiptsDir: typeof args['receipts-dir'] === 'string' ? args['receipts-dir'] : undefined,
    });
    sqlText = res.fullSqlText;
    paramBatches = res;
    summary = {
      mode: 'full-sqlite-to-d1',
      sourceDb: path.resolve(String(args.db)),
      ddlStatements: res.ddlStatements.length,
      totalRows: Object.values(res.tableCounts).reduce((a, b) => a + b, 0),
      receiptBlobsBundled: res.receiptBlobsCount,
      tableCounts: res.tableCounts,
    };
  }

  if (typeof args.out === 'string' && args.out.trim()) {
    const outPath = path.resolve(args.out.trim());
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, sqlText, 'utf8');
    summary.outSqlFile = outPath;
    summary.outSqlBytes = Buffer.byteLength(sqlText, 'utf8');
  }

  if (args.apply) {
    const cf = new CloudflareApiClient({
      token: typeof args.token === 'string' ? args.token : undefined,
      accountId: typeof args['account-id'] === 'string' ? args['account-id'] : undefined,
    });
    const dbName = typeof args['database-name'] === 'string' ? args['database-name'] : 'subflow-db';
    let dbId = typeof args['database-id'] === 'string' ? args['database-id'].trim() : '';
    if (!dbId) {
      const dbMeta = await cf.ensureD1Database(dbName);
      dbId = dbMeta.uuid;
    }

    if (schemaOnly || Buffer.byteLength(sqlText, 'utf8') > 512_000) {
      await cf.d1ImportSql(dbId, sqlText);
    } else if (paramBatches) {
      // Drop + DDL + ordered parametrized inserts cleanly via D1 batch
      await applyStatementsBatched(cf, dbId, paramBatches.dropStatements, 30);
      await applyStatementsBatched(cf, dbId, paramBatches.ddlStatements, 20);
      if (paramBatches.dataBatches.length > 0) {
        for (let i = 0; i < paramBatches.dataBatches.length; i += 40) {
          await cf.d1Batch(dbId, paramBatches.dataBatches.slice(i, i + 40));
        }
      }
    }
    summary.appliedToD1 = { databaseId: dbId, databaseName: dbName };
  }

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
