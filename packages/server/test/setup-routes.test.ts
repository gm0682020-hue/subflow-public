import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createSetupHttpApp, probeMcpServer } from '../src/setup/setup.routes.js';
import { createTempDir, TEST_BOT_TOKEN } from './helpers/test-env.js';

test('Setup HTTP routes reject stdio MCP commands, reject query-string setup auth in prod, and scrub BOOTSTRAP_ADMIN_PASSWORD from .env', async () => {
  const tmp = createTempDir();
  try {
    const envFilePath = path.join(tmp.dir, '.env');
    const lockFilePath = path.join(tmp.dir, '.setup-locked');
    const dbPath = path.join(tmp.dir, 'test.db');
    const bootstrapToken = 'a'.repeat(48);

    // Keep test DB path targeted inside temp dir
    const prevDbPath = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = dbPath;

    try {
      const directProbe = await probeMcpServer({
        name: 'bad-stdio',
        transport: 'stdio',
        command: 'node',
        args: ['-e', 'process.exit(0)'],
        url: '',
        headers: {},
      });
      assert.equal(directProbe.ok, false);
      assert.match(directProbe.detail, /disabled/i);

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

      // /api/setup/probe/mcp rejects stdio with 400
      const stdioProbeRes = await app.request('/api/setup/probe/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-CSRF-Token': authJson.csrfToken,
          Origin: 'https://panel.example.com',
          Cookie: cookiePair,
        },
        body: JSON.stringify({
          name: 'rce-attempt',
          transport: 'stdio',
          command: 'node',
          args: ['-e', 'console.log(1)'],
        }),
      });
      assert.equal(stdioProbeRes.status, 400);
      const stdioJson = (await stdioProbeRes.json()) as { error?: { code?: string } };
      assert.equal(stdioJson.error?.code, 'STDIO_DISABLED');

      // /api/setup/complete scrubs BOOTSTRAP_ADMIN_PASSWORD from .env while seeding admin cleanly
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
          autoGenerateSecrets: true,
        }),
      });
      assert.equal(completeRes.status, 200);
      const writtenEnv = fs.readFileSync(envFilePath, 'utf8');
      assert.equal(/BOOTSTRAP_ADMIN_PASSWORD/.test(writtenEnv), false);
      assert.equal(/MySuperSecretPassword!99/.test(writtenEnv), false);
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
