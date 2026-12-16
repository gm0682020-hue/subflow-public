import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { openDatabase } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { users } from '../src/db/schema.js';
import { VpsMigrationService } from '../src/services/vps-migration.service.js';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('VpsMigrationService exports D1 SQL with receipt blobs and imports .sql.gz back cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subflow-mig-test-'));
  const dbPath = path.join(tmpDir, 'app.db');
  const receiptsDir = path.join(tmpDir, 'receipts');
  const backupDir = path.join(tmpDir, 'backups');
  fs.mkdirSync(receiptsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(receiptsDir, 'rcpt_1.png'), SAMPLE_PNG);

  const conn = openDatabase(dbPath);
  try {
    runMigrations(conn.db);
    const now = Date.now();
    await conn.db.insert(users).values({
      id: 900001,
      username: 'bridge_user',
      firstName: 'Bridge',
      walletBalance: 50000,
      createdAt: now,
      updatedAt: now,
    });
    conn.sqlite
      .prepare(
        `INSERT INTO receipts (id, user_id, purpose, amount_toman, image_path, status, created_at)
         VALUES (1, 900001, 'wallet_topup', 50000, 'rcpt_1.png', 'pending', ?)`,
      )
      .run(now);

    const svc = new VpsMigrationService(conn.sqlite, dbPath, receiptsDir, backupDir);
    const status = svc.getStatus();
    assert.equal(status.runtime, 'vps');
    assert.equal(status.tableCounts.users, 1);
    assert.equal(status.receiptBlobsCount, 1);

    const exported = await svc.exportD1Sql({ includeReceipts: true });
    assert.equal(exported.receiptBlobsCount, 1);
    assert.match(exported.sql, /INSERT OR REPLACE INTO `cf_receipt_blobs`/);
    assert.match(exported.sql, /'bridge_user'/);

    // Remove local receipt to prove import restores it from cf_receipt_blobs
    fs.rmSync(path.join(receiptsDir, 'rcpt_1.png'));
    const gzBytes = zlib.gzipSync(Buffer.from(exported.sql, 'utf8'));

    const imported = await svc.importD1Sql({
      bytes: gzBytes,
      fileName: 'test-export.sql.gz',
      adminUserId: null,
      meta: {},
    });
    assert.equal(imported.ok, true);
    assert.equal(imported.extractedReceiptBlobs, 1);
    assert.equal(imported.counts.users, 1);
    assert.deepEqual(fs.readFileSync(path.join(receiptsDir, 'rcpt_1.png')), SAMPLE_PNG);
  } finally {
    conn.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
