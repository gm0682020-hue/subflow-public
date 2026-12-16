import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/index.js';
import { bankCards } from '../src/db/schema.js';
import { createSetupHttpApp } from '../src/setup/setup.routes.js';
import { createTempDir, TEST_BOT_TOKEN } from './helpers/test-env.js';

test('Setup HTTP routes reject query-string setup auth in prod, require admin credentials on fresh DB, seed initial card, and scrub BOOTSTRAP_ADMIN_PASSWORD from .env', async () => {
  const tmp = createTempDir();
  try {
    const envFilePath = path.join(tmp.dir, '.env');
    const lockFilePath = path.join(tmp.dir, '.setup-locked');
    const dbPath = path.join(tmp.dir, 'test.db');
    const bootstrapToken = 'a'.repeat(48);

    const prevDbPath = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = dbPath;

    try {
      const { app } = createSetupHttpApp({
        bootstrapToken,
        envFilePath,
        lockFilePath,
        panelDomain: 'panel.example.com',
        publicUrl: 'https://app.example.com',
        isProduction: true,
        trustProxyHeaders: true,
      });

      // Production GET /setup?token=... must be rejected cleanly
      const queryRes = await app.request(`/setup?token=${bootstrapToken}`);
      assert.equal(queryRes.status, 400);
      assert.equal(queryRes.headers.get('set-cookie'), null);

      // Auth via POST /api/setup/auth issues HttpOnly; SameSite=Strict; Secure cookie (single-use)
      const authRes = await app.request('/api/setup/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Origin: 'https://panel.example.com',
        },
        body: JSON.stringify({ token: bootstrapToken }),
      });
      assert.equal(authRes.status, 200);
      const setCookieHdr = authRes.headers.get('set-cookie') ?? '';
      assert.match(setCookieHdr, /HttpOnly/i);
      assert.match(setCookieHdr, /SameSite=Strict/i);
      assert.match(setCookieHdr, /Secure/i);
      const cookiePair = setCookieHdr.split(';')[0]!;
      const authJson = (await authRes.json()) as { csrfToken: string };

      // Replay of same bootstrapToken at /api/setup/auth fails (single-use)
      const replayRes = await app.request('/api/setup/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Origin: 'https://panel.example.com',
        },
        body: JSON.stringify({ token: bootstrapToken }),
      });
      assert.equal(replayRes.status, 401);

      // Missing admin credentials on fresh DB must fail cleanly rather than locking panel without admins
      const missingAdminRes = await app.request('/api/setup/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-CSRF-Token': authJson.csrfToken,
          Origin: 'https://panel.example.com',
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
          BOOTSTRAP_ADMIN_USERNAME: '',
          BOOTSTRAP_ADMIN_PASSWORD: '',
          autoGenerateSecrets: true,
        }),
      });
      assert.equal(missingAdminRes.status, 400);

      // /api/setup/probe/channel validates channel ID format before making external calls
      const badChannelRes = await app.request('/api/setup/probe/channel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-CSRF-Token': authJson.csrfToken,
          Origin: 'https://panel.example.com',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ token: TEST_BOT_TOKEN, chatId: 'invalid' }),
      });
      assert.equal(badChannelRes.status, 422);

      // /api/setup/complete scrubs BOOTSTRAP_ADMIN_PASSWORD from .env while seeding admin & initial card cleanly
      const completeRes = await app.request('/api/setup/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-CSRF-Token': authJson.csrfToken,
          Origin: 'https://panel.example.com',
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
          BOOTSTRAP_ADMIN_USERNAME: 'admin',
          BOOTSTRAP_ADMIN_PASSWORD: 'MySuperSecretPassword!99',
          PAYMENT_CARD_NUMBER: '6037997100001111',
          PAYMENT_CARD_HOLDER: 'Test Holder',
          autoGenerateSecrets: true,
        }),
      });
      assert.equal(completeRes.status, 200);
      const writtenEnv = fs.readFileSync(envFilePath, 'utf8');
      assert.equal(/BOOTSTRAP_ADMIN_PASSWORD/.test(writtenEnv), false);
      assert.equal(/MySuperSecretPassword!99/.test(writtenEnv), false);
      assert.equal(/MCP_SERVERS_JSON/.test(writtenEnv), false);

      const dbConn = openDatabase(dbPath);
      try {
        const cards = dbConn.db.select().from(bankCards).all();
        assert.equal(cards.length, 1);
        assert.equal(cards[0]?.cardNumber, '6037997100001111');
      } finally {
        dbConn.close();
      }
    } finally {
      if (prevDbPath === undefined) {
        delete process.env.DATABASE_PATH;
      } else {
        process.env.DATABASE_PATH = prevDbPath;
      }
    }
  } finally {
    tmp.cleanup();
  }
});
