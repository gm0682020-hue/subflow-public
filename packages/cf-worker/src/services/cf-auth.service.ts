import crypto from 'node:crypto';
import { and, count, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import QRCode from 'qrcode';
import { AuthError } from '../../../server/src/core/domain/errors.js';
import {
  decryptAtRest,
  encryptAtRest,
  randomHexToken,
  sha256Hex,
  timingSafeEqualsUtf8,
} from '../../../server/src/core/security/crypto.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from '../../../server/src/core/security/totp.js';
import {
  adminLoginAttempts,
  adminSessions,
  adminUsers,
  auditLogs,
} from '../../../server/src/db/schema.js';
import type { AdminLoginOutcome, VerifiedTelegramInitUser } from '../../../server/src/services/auth.service.js';
import { firstRow, type AppD1Database } from '../db/d1.js';

export { AuthError };

const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const SESSION_ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const LOCKOUT_15M_THRESHOLD = 5;
const LOCKOUT_60M_THRESHOLD = 10;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const DUMMY_PASSWORD_HASH =
  '00112233445566778899aabbccddeeff:' +
  'e41db4221df7e1b2f35b6a0c8d71c77f62c98d735c3e160d677fa9c9f0185f5e539cf0a3919c30a0a7a8f29e04fbcf29bcbbff3e3c9c951dc68033d0cc61eb2e';

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = await scryptAsync(password, salt);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export class CfAuthService {
  private readonly adminSessionSecret: string;
  private readonly appEncryptionKey: string;
  private readonly sessionIdleMs: number;
  private readonly sessionAbsoluteMs: number;

  constructor(
    private readonly db: AppD1Database,
    private readonly opts: {
      botToken: string;
      miniappJwtSecret: string;
      adminSessionSecret?: string;
      appEncryptionKey?: string;
      adminSessionTtlMs?: number;
      adminIdleTtlMs?: number;
    },
  ) {
    this.adminSessionSecret = opts.adminSessionSecret ?? opts.miniappJwtSecret;
    this.appEncryptionKey = opts.appEncryptionKey ?? opts.miniappJwtSecret;
    this.sessionAbsoluteMs = opts.adminSessionTtlMs ?? SESSION_ABSOLUTE_TIMEOUT_MS;
    this.sessionIdleMs = opts.adminIdleTtlMs ?? SESSION_IDLE_TIMEOUT_MS;
  }

  verifyTelegramInitData(
    initData: string,
    nowMs = Date.now(),
    maxAgeSeconds = 300,
  ): { user: VerifiedTelegramInitUser; authDate: number; startParam?: string } {
    if (!initData || typeof initData !== 'string') {
      throw new AuthError('Missing initData');
    }
    const params = new URLSearchParams(initData);
    const receivedHash = params.get('hash');
    if (!receivedHash || !/^[0-9a-f]{64}$/i.test(receivedHash)) {
      throw new AuthError('Invalid initData hash format');
    }
    const authDate = Number(params.get('auth_date'));
    if (!Number.isInteger(authDate) || authDate <= 0) {
      throw new AuthError('Missing or invalid auth_date');
    }
    const nowSeconds = Math.floor(nowMs / 1000);
    if (nowSeconds - authDate > maxAgeSeconds || authDate - nowSeconds > 30) {
      throw new AuthError('Expired initData');
    }
    const pairs: string[] = [];
    for (const [k, v] of params.entries()) {
      if (k !== 'hash') pairs.push(`${k}=${v}`);
    }
    pairs.sort((a, b) => a.localeCompare(b));
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(this.opts.botToken).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(pairs.join('\n')).digest('hex');
    if (!timingSafeEqualsUtf8(receivedHash.toLowerCase(), expectedHash.toLowerCase())) {
      throw new AuthError('Invalid initData signature');
    }
    const userRaw = params.get('user');
    if (!userRaw) throw new AuthError('Missing Telegram user payload');
    const parsedUser = JSON.parse(userRaw) as VerifiedTelegramInitUser;
    if (!parsedUser || !Number.isInteger(parsedUser.id) || parsedUser.id <= 0) {
      throw new AuthError('Invalid Telegram user schema');
    }
    return { user: parsedUser, authDate, startParam: params.get('start_param')?.trim() || undefined };
  }

  signMiniAppToken(userId: number, ttlSeconds = 1800, nowMs = Date.now()): string {
    const exp = Math.floor(nowMs / 1000) + ttlSeconds;
    const payload = Buffer.from(JSON.stringify({ sub: userId, exp }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.opts.miniappJwtSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyMiniAppToken(token: string, nowMs = Date.now()): { userId: number } {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) throw new AuthError('Invalid bearer token');
    const expected = crypto.createHmac('sha256', this.opts.miniappJwtSecret).update(payload).digest('base64url');
    if (!timingSafeEqualsUtf8(sig, expected)) throw new AuthError('Invalid bearer token signature');
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: number; exp?: number };
    if (typeof decoded.sub !== 'number' || typeof decoded.exp !== 'number' || decoded.exp < Math.floor(nowMs / 1000)) {
      throw new AuthError('Expired or invalid token');
    }
    return { userId: decoded.sub };
  }

  private signAdminSessionToken(sessionId: string): string {
    const sig = crypto.createHmac('sha256', this.adminSessionSecret).update(sessionId).digest('base64url');
    return `${sessionId}.${sig}`;
  }

  private extractSessionId(rawToken: string): string | null {
    const parts = rawToken.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const expectedSig = crypto.createHmac('sha256', this.adminSessionSecret).update(parts[0]).digest('base64url');
    if (!timingSafeEqualsUtf8(parts[1], expectedSig)) return null;
    return parts[0];
  }

  private async recordAttempt(ipAddress: string, username: string, succeeded: boolean, nowMs: number) {
    await this.db.insert(adminLoginAttempts).values({
      ipAddress,
      username,
      attemptedAt: nowMs,
      succeeded: succeeded ? 1 : 0,
    });
  }

  private async isIpBlocked(ipAddress: string, nowMs: number): Promise<boolean> {
    if (!ipAddress || ipAddress === 'unknown') return false;
    const rows = await this.db
      .select({ total: count() })
      .from(adminLoginAttempts)
      .where(
        and(
          eq(adminLoginAttempts.ipAddress, ipAddress),
          eq(adminLoginAttempts.succeeded, 0),
          gt(adminLoginAttempts.attemptedAt, nowMs - 15 * 60 * 1000),
        ),
      );
    return (firstRow(rows)?.total ?? 0) >= LOCKOUT_15M_THRESHOLD * 3;
  }

  private async createChallengeToken(adminId: number, nowMs = Date.now()): Promise<string> {
    const token = randomHexToken(16);
    const expiresAt = nowMs + CHALLENGE_TTL_MS;
    await this.db.$raw.batch([
      this.db.$raw.prepare(`DELETE FROM cf_totp_challenges WHERE expires_at <= ?`).bind(nowMs),
      this.db.$raw
        .prepare(
          `INSERT INTO cf_totp_challenges (token, admin_id, expires_at, attempts, invalidated, created_at)
           VALUES (?, ?, ?, 0, 0, ?)`,
        )
        .bind(token, adminId, expiresAt, nowMs),
    ]);
    return token;
  }

  async ensureBootstrapAdmin(username?: string, password?: string, telegramUserId?: number): Promise<void> {
    if (!username || !password) return;
    const countRows = await this.db.select({ total: count() }).from(adminUsers);
    if ((firstRow(countRows)?.total ?? 0) > 0) return;
    const hash = await hashPasswordAsync(password);
    await this.db.insert(adminUsers).values({
      username,
      passwordHash: hash,
      telegramUserId: telegramUserId ?? null,
      isActive: 1,
      createdAt: Date.now(),
    });
  }

  async startAdminLogin(
    username: string,
    password: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
    nowMs = Date.now(),
  ): Promise<AdminLoginOutcome> {
    const ipAddress = meta.ipAddress ?? 'unknown';
    if (await this.isIpBlocked(ipAddress, nowMs)) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 15 * 60 * 1000, alertAdmin: false };
    }

    const adminRows = await this.db.select().from(adminUsers).where(eq(adminUsers.username, username));
    const admin = firstRow(adminRows);
    if (!admin || admin.isActive !== 1) {
      await verifyPasswordAsync(password, DUMMY_PASSWORD_HASH).catch(() => false);
      await this.recordAttempt(ipAddress, username, false, nowMs);
      return { outcome: 'invalid_credentials' };
    }

    if (admin.lockedUntil && admin.lockedUntil > nowMs) {
      return { outcome: 'locked', lockedUntilMs: admin.lockedUntil, alertAdmin: false };
    }

    const ok = await verifyPasswordAsync(password, admin.passwordHash);
    if (!ok) {
      const nextFails = (admin.failedLoginCount ?? 0) + 1;
      let lockedUntil: number | null = null;
      if (nextFails >= LOCKOUT_60M_THRESHOLD) lockedUntil = nowMs + 60 * 60 * 1000;
      else if (nextFails >= LOCKOUT_15M_THRESHOLD) lockedUntil = nowMs + 15 * 60 * 1000;
      await this.db
        .update(adminUsers)
        .set({ failedLoginCount: nextFails, lockedUntil })
        .where(eq(adminUsers.id, admin.id));
      await this.recordAttempt(ipAddress, username, false, nowMs);
      if (lockedUntil) {
        return { outcome: 'locked', lockedUntilMs: lockedUntil, alertAdmin: nextFails === LOCKOUT_15M_THRESHOLD };
      }
      return { outcome: 'invalid_credentials' };
    }

    await this.db
      .update(adminUsers)
      .set({ failedLoginCount: 0, lockedUntil: null })
      .where(eq(adminUsers.id, admin.id));

    if (admin.totpEnabled === 1) {
      const challengeToken = await this.createChallengeToken(admin.id, nowMs);
      return { outcome: 'totp_required', challengeToken };
    }

    await this.recordAttempt(ipAddress, username, true, nowMs);
    const created = await this.createAdminSession(admin.id, meta, nowMs);
    return {
      outcome: 'authenticated',
      rawToken: created.rawToken,
      csrfToken: created.csrfToken,
      admin: { id: admin.id, username: admin.username, totpEnabled: false },
      expiresAt: created.expiresAt,
    };
  }

  async completeTotpLogin(
    challengeToken: string,
    codeOrRecovery: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
    nowMs = Date.now(),
  ): Promise<
    | { outcome: 'invalid_or_expired' }
    | {
        outcome: 'authenticated';
        rawToken: string;
        csrfToken: string;
        admin: { id: number; username: string; totpEnabled: boolean };
        expiresAt: number;
      }
  > {
    const rec = await this.db.$raw
      .prepare(`SELECT token, admin_id, expires_at, attempts, invalidated FROM cf_totp_challenges WHERE token = ?`)
      .bind(challengeToken)
      .first<{
        token: string;
        admin_id: number;
        expires_at: number;
        attempts: number;
        invalidated: number;
      }>();
    if (!rec || rec.invalidated === 1 || rec.expires_at <= nowMs || rec.attempts >= CHALLENGE_MAX_ATTEMPTS) {
      return { outcome: 'invalid_or_expired' };
    }
    const admin = firstRow(await this.db.select().from(adminUsers).where(eq(adminUsers.id, rec.admin_id)));
    if (!admin || admin.isActive !== 1 || admin.totpEnabled !== 1 || !admin.totpSecretEnc) {
      return { outcome: 'invalid_or_expired' };
    }

    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const totpCheck = verifyTotpCode({
      secretBase32,
      code: codeOrRecovery,
      nowMs,
      lastUsedStep: admin.lastUsedTotpStep,
    });
    let verified = false;
    if (totpCheck.valid && totpCheck.matchedStep !== null) {
      await this.db.update(adminUsers).set({ lastUsedTotpStep: totpCheck.matchedStep }).where(eq(adminUsers.id, admin.id));
      verified = true;
    } else if (admin.recoveryCodesJson) {
      const candidateHash = sha256Hex(codeOrRecovery.trim().toUpperCase());
      const storedHashes = JSON.parse(admin.recoveryCodesJson) as string[];
      const matchIdx = storedHashes.findIndex((h) => timingSafeEqualsUtf8(h, candidateHash));
      if (matchIdx >= 0) {
        storedHashes.splice(matchIdx, 1);
        await this.db
          .update(adminUsers)
          .set({ recoveryCodesJson: JSON.stringify(storedHashes) })
          .where(eq(adminUsers.id, admin.id));
        verified = true;
      }
    }

    if (!verified) {
      const nextAtt = rec.attempts + 1;
      await this.db.$raw
        .prepare(`UPDATE cf_totp_challenges SET attempts = ?, invalidated = ? WHERE token = ?`)
        .bind(nextAtt, nextAtt >= CHALLENGE_MAX_ATTEMPTS ? 1 : 0, challengeToken)
        .run();
      await this.recordAttempt(meta.ipAddress ?? 'unknown', admin.username, false, nowMs);
      return { outcome: 'invalid_or_expired' };
    }

    await this.db.$raw
      .prepare(`UPDATE cf_totp_challenges SET invalidated = 1 WHERE token = ?`)
      .bind(challengeToken)
      .run();
    await this.recordAttempt(meta.ipAddress ?? 'unknown', admin.username, true, nowMs);
    const created = await this.createAdminSession(admin.id, meta, nowMs);
    return {
      outcome: 'authenticated',
      rawToken: created.rawToken,
      csrfToken: created.csrfToken,
      admin: { id: admin.id, username: admin.username, totpEnabled: true },
      expiresAt: created.expiresAt,
    };
  }

  async createAdminSession(
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
    nowMs = Date.now(),
  ) {
    const sessionId = randomHexToken(32);
    const csrfToken = randomHexToken(32);
    const expiresAt = nowMs + this.sessionAbsoluteMs;
    await this.db.insert(adminSessions).values({
      id: sessionId,
      adminUserId,
      csrfToken,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
      expiresAt,
      lastActivityAt: nowMs,
      createdAt: nowMs,
    });
    return { sessionId, rawToken: this.signAdminSessionToken(sessionId), csrfToken, expiresAt };
  }

  async verifyAdminSession(rawToken: string, nowMs = Date.now()) {
    const sessionId = this.extractSessionId(rawToken);
    if (!sessionId) return null;
    const rows = await this.db
      .select({
        sessionId: adminSessions.id,
        adminUserId: adminSessions.adminUserId,
        csrfToken: adminSessions.csrfToken,
        expiresAt: adminSessions.expiresAt,
        lastActivityAt: adminSessions.lastActivityAt,
        revokedAt: adminSessions.revokedAt,
        username: adminUsers.username,
        isActive: adminUsers.isActive,
        totpEnabled: adminUsers.totpEnabled,
      })
      .from(adminSessions)
      .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.adminUserId))
      .where(eq(adminSessions.id, sessionId));

    const row = firstRow(rows);
    if (!row || row.isActive !== 1 || row.revokedAt) return null;
    if (row.expiresAt <= nowMs || nowMs - row.lastActivityAt > this.sessionIdleMs) {
      await this.db.update(adminSessions).set({ revokedAt: nowMs }).where(eq(adminSessions.id, sessionId));
      return null;
    }

    if (nowMs - row.lastActivityAt >= 60_000) {
      await this.db.update(adminSessions).set({ lastActivityAt: nowMs }).where(eq(adminSessions.id, sessionId));
    }

    return {
      id: row.adminUserId,
      username: row.username,
      sessionId: row.sessionId,
      csrfToken: row.csrfToken,
      totpEnabled: row.totpEnabled === 1,
    };
  }

  async revokeSession(rawToken: string, nowMs = Date.now()): Promise<void> {
    const sid = this.extractSessionId(rawToken);
    if (!sid) return;
    await this.db.update(adminSessions).set({ revokedAt: nowMs }).where(eq(adminSessions.id, sid));
  }

  async revokeAllSessionsForAdmin(adminUserId: number, nowMs = Date.now()): Promise<number> {
    const res = await this.db.$raw
      .prepare(`UPDATE admin_sessions SET revoked_at = ? WHERE admin_user_id = ? AND revoked_at IS NULL`)
      .bind(nowMs, adminUserId)
      .run();
    return Number(res.meta?.changes ?? 0);
  }

  async listActiveSessions(adminUserId: number, currentRawToken?: string, nowMs = Date.now()) {
    const currentSid = currentRawToken ? this.extractSessionId(currentRawToken) : null;
    const rows = await this.db
      .select()
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.adminUserId, adminUserId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, nowMs),
        ),
      )
      .orderBy(desc(adminSessions.lastActivityAt));

    return rows.map((r) => ({
      sessionId: r.id,
      sessionIdPrefix: `${r.id.slice(0, 8)}…`,
      ipAddress: r.ipAddress,
      userAgent: r.userAgent,
      createdAt: r.createdAt,
      lastActivityAt: r.lastActivityAt,
      expiresAt: r.expiresAt,
      isCurrent: currentSid === r.id,
    }));
  }

  async revokeSessionByPrefix(adminUserId: number, idPrefix: string, nowMs = Date.now()): Promise<boolean> {
    const active = await this.db
      .select()
      .from(adminSessions)
      .where(and(eq(adminSessions.adminUserId, adminUserId), isNull(adminSessions.revokedAt)));
    const target = active.find((s) => s.id === idPrefix || s.id.startsWith(idPrefix));
    if (!target) return false;
    await this.db.update(adminSessions).set({ revokedAt: nowMs }).where(eq(adminSessions.id, target.id));
    return true;
  }

  async setupTotp(adminUserId: number) {
    const admin = firstRow(await this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)));
    if (!admin) throw new AuthError('Admin user not found');
    const secretBase32 = generateTotpSecret();
    const encrypted = encryptAtRest(secretBase32, this.appEncryptionKey);
    await this.db
      .update(adminUsers)
      .set({ totpSecretEnc: encrypted, totpEnabled: 0 })
      .where(eq(adminUsers.id, adminUserId));
    const otpauthUri = buildOtpAuthUri({ issuer: 'SubFlow Admin', accountName: admin.username, secretBase32 });
    const qrSvg = await QRCode.toString(otpauthUri, { type: 'svg', margin: 1, width: 200 });
    return { secretBase32, otpauthUri, qrSvg };
  }

  async enableTotp(adminUserId: number, code: string, meta: { ipAddress?: string; userAgent?: string } = {}) {
    const admin = firstRow(await this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)));
    if (!admin || !admin.totpSecretEnc) throw new AuthError('TOTP setup has not been started');
    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const check = verifyTotpCode({
      secretBase32,
      code,
      nowMs: Date.now(),
      lastUsedStep: admin.lastUsedTotpStep,
    });
    if (!check.valid || check.matchedStep === null) throw new AuthError('کد TOTP وارد شده نامعتبر است.');
    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = recoveryCodes.map((c) => sha256Hex(c));
    const now = Date.now();
    await this.db.$raw.batch([
      this.db.$raw
        .prepare(`UPDATE admin_users SET totp_enabled = 1, last_used_totp_step = ?, recovery_codes_json = ? WHERE id = ?`)
        .bind(check.matchedStep, JSON.stringify(recoveryHashes), adminUserId),
      this.db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
           VALUES (?, 'admin.totp.enable', 'admin_user', ?, ?, ?, ?, ?)`,
        )
        .bind(adminUserId, String(adminUserId), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ ok: true }), now),
    ]);
    return { recoveryCodes };
  }

  async disableTotp(
    adminUserId: number,
    password: string,
    codeOrRecovery: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const admin = firstRow(await this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)));
    if (!admin || !(await verifyPasswordAsync(password, admin.passwordHash))) {
      throw new AuthError('رمز عبور فعلی اشتباه است.');
    }
    if (admin.totpEnabled !== 1 || !admin.totpSecretEnc) throw new AuthError('TOTP فعال نیست.');
    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const check = verifyTotpCode({ secretBase32, code: codeOrRecovery, nowMs: Date.now() });
    let ok = check.valid;
    if (!ok && admin.recoveryCodesJson) {
      const h = sha256Hex(codeOrRecovery.trim().toUpperCase());
      ok = (JSON.parse(admin.recoveryCodesJson) as string[]).some((x) => timingSafeEqualsUtf8(x, h));
    }
    if (!ok) throw new AuthError('کد TOTP یا کد بازیابی نامعتبر است.');
    const now = Date.now();
    await this.db.$raw.batch([
      this.db.$raw
        .prepare(`UPDATE admin_users SET totp_enabled = 0, totp_secret_enc = NULL, recovery_codes_json = NULL WHERE id = ?`)
        .bind(adminUserId),
      this.db.$raw
        .prepare(`UPDATE admin_sessions SET revoked_at = ? WHERE admin_user_id = ? AND revoked_at IS NULL`)
        .bind(now, adminUserId),
      this.db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
           VALUES (?, 'admin.totp.disable', 'admin_user', ?, ?, ?, ?, ?)`,
        )
        .bind(adminUserId, String(adminUserId), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ disabled: true }), now),
    ]);
  }

  async changePassword(
    adminUserId: number,
    currentPassword: string,
    newPassword: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    if (newPassword.length < 10) throw new AuthError('رمز عبور جدید باید حداقل ۱۰ کاراکتر باشد.');
    const admin = firstRow(await this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)));
    if (!admin || !(await verifyPasswordAsync(currentPassword, admin.passwordHash))) {
      throw new AuthError('رمز عبور فعلی اشتباه است.');
    }
    const nextHash = await hashPasswordAsync(newPassword);
    const now = Date.now();
    await this.db.$raw.batch([
      this.db.$raw.prepare(`UPDATE admin_users SET password_hash = ? WHERE id = ?`).bind(nextHash, adminUserId),
      this.db.$raw
        .prepare(`UPDATE admin_sessions SET revoked_at = ? WHERE admin_user_id = ? AND revoked_at IS NULL`)
        .bind(now, adminUserId),
      this.db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
           VALUES (?, 'admin.password.change', 'admin_user', ?, ?, ?, ?, ?)`,
        )
        .bind(adminUserId, String(adminUserId), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ changed: true }), now),
    ]);
  }

  async listRecentLoginAttempts(limit = 50) {
    return this.db
      .select()
      .from(adminLoginAttempts)
      .orderBy(desc(adminLoginAttempts.attemptedAt), desc(adminLoginAttempts.id))
      .limit(Math.max(1, Math.min(200, limit)));
  }

  async purgeStaleAuthRecords(nowMs = Date.now()): Promise<void> {
    await this.db
      .delete(adminLoginAttempts)
      .where(lt(adminLoginAttempts.attemptedAt, nowMs - 30 * 86_400_000));
  }
}

export { auditLogs };
