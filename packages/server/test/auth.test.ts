import assert from 'node:assert/strict';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { generateHotpCode, generateTotpSecret } from '../src/core/security/totp.js';
import { encryptAtRest, hashPassword } from '../src/core/security/crypto.js';
import { adminUsers } from '../src/db/schema.js';
import { AuthService } from '../src/services/auth.service.js';
import {
  createTestDb,
  TEST_ADMIN_SECRET,
  TEST_BOT_TOKEN,
  TEST_ENCRYPTION_KEY,
  TEST_JWT_SECRET,
} from './helpers/test-env.js';

function createAuth(conn: ReturnType<typeof createTestDb>): AuthService {
  return new AuthService(conn.db, {
    botToken: TEST_BOT_TOKEN,
    miniappJwtSecret: TEST_JWT_SECRET,
    adminSessionSecret: TEST_ADMIN_SECRET,
    appEncryptionKey: TEST_ENCRYPTION_KEY,
  });
}

test('AuthService: runs password verification timing parity on missing usernames', () => {
  const conn = createTestDb();
  try {
    const auth = createAuth(conn);
    let verifyCalls = 0;
    const origVerify = auth.verifyPassword.bind(auth);
    auth.verifyPassword = (pw, hash) => {
      verifyCalls += 1;
      return origVerify(pw, hash);
    };

    const res = auth.startAdminLogin('nonexistent_user', 'wrong-pass-123', { ipAddress: '198.51.100.1' });
    assert.equal(res.outcome, 'invalid_credentials');
    assert.equal(verifyCalls, 1, 'verifyPassword must run dummy scrypt check even when user does not exist');
  } finally {
    conn.close();
  }
});

test('AuthService: challenge token is single-use, expires after 5m, and locks out after 5 invalid TOTP codes', () => {
  const conn = createTestDb();
  try {
    const auth = createAuth(conn);
    const totpSecret = generateTotpSecret();
    conn.db
      .insert(adminUsers)
      .values({
        username: 'totpadmin',
        passwordHash: hashPassword('CorrectAdminPassword!99'),
        isActive: 1,
        totpEnabled: 1,
        totpSecretEnc: encryptAtRest(totpSecret, TEST_ENCRYPTION_KEY),
        createdAt: Date.now(),
      })
      .run();

    const t0 = 1_700_000_000_000;
    const step1 = auth.startAdminLogin('totpadmin', 'CorrectAdminPassword!99', { ipAddress: '198.51.100.2' }, t0);
    assert.equal(step1.outcome, 'totp_required');
    const validCode = generateHotpCode(totpSecret, Math.floor(t0 / 1000 / 30));

    // Expired challenge (> 5m) must fail
    const expired = auth.completeTotpLogin(
      step1.challengeToken,
      validCode,
      { ipAddress: '198.51.100.2' },
      t0 + 5 * 60_000 + 1000,
    );
    assert.equal(expired.outcome, 'invalid_credentials');

    // Valid TOTP succeeds cleanly and consumes challenge (single-use)
    const step2 = auth.startAdminLogin('totpadmin', 'CorrectAdminPassword!99', { ipAddress: '198.51.100.2' }, t0 + 1000);
    assert.equal(step2.outcome, 'totp_required');
    const okLogin = auth.completeTotpLogin(step2.challengeToken, validCode, { ipAddress: '198.51.100.2' }, t0 + 2000);
    assert.equal(okLogin.outcome, 'authenticated');

    // Replaying consumed challenge token must fail
    const nextCode = generateHotpCode(totpSecret, Math.floor((t0 + 35_000) / 1000 / 30));
    const replay = auth.completeTotpLogin(step2.challengeToken, nextCode, { ipAddress: '198.51.100.2' }, t0 + 35_000);
    assert.equal(replay.outcome, 'invalid_credentials');

    // 5 invalid TOTP attempts lock out the account + IP and invalidate challenge
    const step3 = auth.startAdminLogin('totpadmin', 'CorrectAdminPassword!99', { ipAddress: '198.51.100.3' }, t0 + 40_000);
    assert.equal(step3.outcome, 'totp_required');
    for (let i = 1; i <= 4; i++) {
      const fail = auth.completeTotpLogin(
        step3.challengeToken,
        '000000',
        { ipAddress: '198.51.100.3' },
        t0 + 40_000 + i * 100,
      );
      assert.equal(fail.outcome, 'invalid_credentials');
    }
    const fifth = auth.completeTotpLogin(
      step3.challengeToken,
      '000000',
      { ipAddress: '198.51.100.3' },
      t0 + 41_000,
    );
    assert.equal(fifth.outcome, 'locked');

    const adminRow = conn.db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.username, 'totpadmin'))
      .get();
    assert.equal(adminRow?.failedLoginCount, 5);
    assert.ok(adminRow?.lockedUntil && adminRow.lockedUntil > t0 + 41_000);

    // Even from a fresh IP, locked account remains rejected for TOTP completion
    const freshStep = auth.startAdminLogin('totpadmin', 'CorrectAdminPassword!99', { ipAddress: '198.51.100.99' }, t0 + 42_000);
    assert.equal(freshStep.outcome, 'locked');

    // Even if another challenge existed before lockout, locked account blocks completion
    const validLater = generateHotpCode(totpSecret, Math.floor((t0 + 90_000) / 1000 / 30));
    const postLock = auth.completeTotpLogin(step3.challengeToken, validLater, { ipAddress: '198.51.100.99' }, t0 + 90_000);
    assert.equal(postLock.outcome, 'invalid_credentials');
  } finally {
    conn.close();
  }
});
