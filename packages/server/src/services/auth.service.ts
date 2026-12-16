import crypto from 'node:crypto';
import { and, count, desc, eq, gt, isNull, lt, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { AuthError } from '../core/domain/errors.js';
import {
  decryptAtRest,
  encryptAtRest,
  hashPassword,
  randomHexToken,
  sha256Hex,
  timingSafeEqualsUtf8,
  verifyPassword,
} from '../core/security/crypto.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from '../core/security/totp.js';
import type { AppDatabase } from '../db/index.js';
import { adminLoginAttempts, adminSessions, adminUsers, auditLogs } from '../db/schema.js';

export { AuthError };

const telegramInitUserSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
});

export type VerifiedTelegramInitUser = z.infer<typeof telegramInitUserSchema>;

const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const SESSION_ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const LOCKOUT_15M_THRESHOLD = 5;
const LOCKOUT_60M_THRESHOLD = 10;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const MAX_ACTIVE_CHALLENGES = 10_000;
// Used for constant-time timing parity when username lookup yields no account
const DUMMY_PASSWORD_HASH =
  '00112233445566778899aabbccddeeff:' +
  crypto.scryptSync('subflow-timing-parity', '00112233445566778899aabbccddeeff', 64, {
    N: 16384,
    r: 8,
    p: 1,
  }).toString('hex');

interface TotpChallengeRecord {
  adminId: number;
  expiresAt: number;
  attempts: number;
  invalidated: boolean;
}

export type AdminLoginOutcome =
  | { outcome: 'invalid_credentials' }
  | { outcome: 'locked'; lockedUntilMs: number; alertAdmin: boolean }
  | { outcome: 'totp_required'; challengeToken: string }
  | {
      outcome: 'authenticated';
      rawToken: string;
      csrfToken: string;
      admin: { id: number; username: string; totpEnabled: boolean };
      expiresAt: number;
    };

export class AuthService {
  private readonly adminSessionSecret: string;
  private readonly appEncryptionKey: string;
  private readonly sessionIdleMs: number;
  private readonly sessionAbsoluteMs: number;
  private readonly totpChallenges = new Map<string, TotpChallengeRecord>();

  constructor(
    private readonly db: AppDatabase,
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

  /**
   * Validates Telegram Mini App initData via WebAppData HMAC-SHA256
   * and enforces <= 300s replay protection.
   */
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

    const authDateStr = params.get('auth_date');
    const authDate = authDateStr ? Number(authDateStr) : NaN;
    if (!Number.isInteger(authDate) || authDate <= 0) {
      throw new AuthError('Missing or invalid auth_date');
    }

    const nowSeconds = Math.floor(nowMs / 1000);
    if (nowSeconds - authDate > maxAgeSeconds || authDate - nowSeconds > 30) {
      throw new AuthError('Expired initData');
    }

    const pairs: string[] = [];
    for (const [key, value] of params.entries()) {
      if (key !== 'hash') {
        pairs.push(`${key}=${value}`);
      }
    }
    pairs.sort((a, b) => a.localeCompare(b));
    const dataCheckString = pairs.join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(this.opts.botToken)
      .digest();
    const expectedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    if (!timingSafeEqualsUtf8(receivedHash.toLowerCase(), expectedHash.toLowerCase())) {
      throw new AuthError('Invalid initData signature');
    }

    const userRaw = params.get('user');
    if (!userRaw) {
      throw new AuthError('Missing Telegram user payload');
    }

    let parsedUser: unknown;
    try {
      parsedUser = JSON.parse(userRaw);
    } catch {
      throw new AuthError('Malformed Telegram user JSON');
    }

    const userResult = telegramInitUserSchema.safeParse(parsedUser);
    if (!userResult.success) {
      throw new AuthError('Invalid Telegram user schema');
    }

    const startParam = params.get('start_param')?.trim() || undefined;
    return { user: userResult.data, authDate, startParam };
  }

  signMiniAppToken(userId: number, ttlSeconds = 1800, nowMs = Date.now()): string {
    const exp = Math.floor(nowMs / 1000) + ttlSeconds;
    const payload = Buffer.from(JSON.stringify({ sub: userId, exp }), 'utf8').toString(
      'base64url',
    );
    const sig = crypto
      .createHmac('sha256', this.opts.miniappJwtSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyMiniAppToken(token: string, nowMs = Date.now()): { userId: number } {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new AuthError('Invalid bearer token');
    }

    const [payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.opts.miniappJwtSecret)
      .update(payload)
      .digest('base64url');

    if (!timingSafeEqualsUtf8(sig, expectedSig)) {
      throw new AuthError('Invalid bearer token signature');
    }

    let decoded: { sub?: unknown; exp?: unknown };
    try {
      decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new AuthError('Malformed token payload');
    }

    if (
      typeof decoded.sub !== 'number' ||
      !Number.isInteger(decoded.sub) ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Math.floor(nowMs / 1000)
    ) {
      throw new AuthError('Expired or invalid token');
    }

    return { userId: decoded.sub };
  }

  signCardTicketToken(
    input: {
      userId: number;
      cardId: number | null;
      cardNumber: string;
      cardHolder: string;
    },
    ttlSeconds = 7200,
    nowMs = Date.now(),
  ): string {
    const exp = Math.floor(nowMs / 1000) + ttlSeconds;
    const payload = Buffer.from(
      JSON.stringify({
        purpose: 'card_ticket',
        userId: input.userId,
        cardId: input.cardId,
        cardNumber: input.cardNumber,
        cardHolder: input.cardHolder,
        exp,
      }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.opts.miniappJwtSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyCardTicketToken(
    token: string,
    expectedUserId: number,
    nowMs = Date.now(),
  ): { cardId: number | null; cardNumber: string; cardHolder: string } | null {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.opts.miniappJwtSecret)
      .update(payload)
      .digest('base64url');
    if (!timingSafeEqualsUtf8(sig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        purpose?: unknown;
        userId?: unknown;
        cardId?: unknown;
        cardNumber?: unknown;
        cardHolder?: unknown;
        exp?: unknown;
      };
      if (
        decoded.purpose !== 'card_ticket' ||
        decoded.userId !== expectedUserId ||
        typeof decoded.cardNumber !== 'string' ||
        typeof decoded.cardHolder !== 'string' ||
        typeof decoded.exp !== 'number' ||
        decoded.exp < Math.floor(nowMs / 1000)
      ) {
        return null;
      }
      return {
        cardId: typeof decoded.cardId === 'number' && Number.isInteger(decoded.cardId) ? decoded.cardId : null,
        cardNumber: decoded.cardNumber,
        cardHolder: decoded.cardHolder,
      };
    } catch {
      return null;
    }
  }

  verifyPassword(password: string, storedHash: string): boolean {
    return verifyPassword(password, storedHash);
  }

  private pruneExpiredChallenges(nowMs: number): void {
    if (this.totpChallenges.size <= 500) return;
    for (const [jti, rec] of this.totpChallenges.entries()) {
      if (rec.invalidated || rec.expiresAt <= nowMs || rec.attempts >= CHALLENGE_MAX_ATTEMPTS) {
        this.totpChallenges.delete(jti);
      }
    }
    while (this.totpChallenges.size > MAX_ACTIVE_CHALLENGES) {
      const oldest = this.totpChallenges.keys().next().value;
      if (!oldest) break;
      this.totpChallenges.delete(oldest);
    }
  }

  private signChallengeToken(adminId: number, nowMs = Date.now()): string {
    this.pruneExpiredChallenges(nowMs);
    const jti = randomHexToken(16);
    const expiresAt = nowMs + CHALLENGE_TTL_MS;
    this.totpChallenges.set(jti, {
      adminId,
      expiresAt,
      attempts: 0,
      invalidated: false,
    });
    const exp = Math.floor(expiresAt / 1000);
    const payload = Buffer.from(
      JSON.stringify({ sub: adminId, purpose: 'totp_pending', jti, exp }),
      'utf8',
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.adminSessionSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyChallengeToken(
    token: string,
    nowMs = Date.now(),
  ): { adminId: number; jti: string } | null {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.adminSessionSecret)
      .update(payload)
      .digest('base64url');
    if (!timingSafeEqualsUtf8(sig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        sub?: unknown;
        purpose?: unknown;
        jti?: unknown;
        exp?: unknown;
      };
      if (
        decoded.purpose !== 'totp_pending' ||
        typeof decoded.sub !== 'number' ||
        !Number.isInteger(decoded.sub) ||
        typeof decoded.jti !== 'string' ||
        !decoded.jti ||
        typeof decoded.exp !== 'number' ||
        decoded.exp < Math.floor(nowMs / 1000)
      ) {
        return null;
      }
      const record = this.totpChallenges.get(decoded.jti);
      if (
        !record ||
        record.adminId !== decoded.sub ||
        record.invalidated ||
        record.expiresAt <= nowMs ||
        record.attempts >= CHALLENGE_MAX_ATTEMPTS
      ) {
        this.totpChallenges.delete(decoded.jti);
        return null;
      }
      return { adminId: decoded.sub, jti: decoded.jti };
    } catch {
      return null;
    }
  }

  private createAdminSessionRow(
    admin: { id: number; username: string; totpEnabled: number },
    meta: { ipAddress?: string; userAgent?: string },
    nowMs = Date.now(),
  ) {
    const rawToken = randomHexToken(32);
    const tokenHash = sha256Hex(rawToken);
    const csrfToken = randomHexToken(32);
    const expiresAt = nowMs + this.sessionAbsoluteMs;

    this.db
      .insert(adminSessions)
      .values({
        id: tokenHash,
        adminUserId: admin.id,
        csrfToken,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        lastActivityAt: nowMs,
        expiresAt,
        createdAt: nowMs,
      })
      .run();

    return {
      rawToken,
      csrfToken,
      admin: { id: admin.id, username: admin.username, totpEnabled: admin.totpEnabled === 1 },
      expiresAt,
    };
  }

  private recordLoginAttempt(ip: string, username: string, succeeded: boolean, nowMs: number): void {
    this.db
      .insert(adminLoginAttempts)
      .values({
        ipAddress: ip,
        username,
        attemptedAt: nowMs,
        succeeded: succeeded ? 1 : 0,
      })
      .run();
  }

  private countRecentIpFailures(ip: string, windowMs: number, nowMs: number): number {
    const row = this.db
      .select({ total: count() })
      .from(adminLoginAttempts)
      .where(
        and(
          eq(adminLoginAttempts.ipAddress, ip),
          eq(adminLoginAttempts.succeeded, 0),
          gt(adminLoginAttempts.attemptedAt, nowMs - windowMs),
        ),
      )
      .get();
    return row?.total ?? 0;
  }

  private recordAdminLockoutFailure(
    admin: { id: number; username: string; failedLoginCount: number } | undefined,
    attemptUsername: string,
    meta: { ipAddress?: string; userAgent?: string },
    ipFail15: number,
    ipFail60: number,
    nowMs: number,
  ): AdminLoginOutcome {
    const ip = meta.ipAddress || 'unknown';
    this.recordLoginAttempt(ip, attemptUsername, false, nowMs);
    const nextIp15 = ipFail15 + 1;
    const nextIp60 = ipFail60 + 1;
    let alertAdmin = false;

    if (admin) {
      const nextFails = admin.failedLoginCount + 1;
      let lockedUntil: number | null = null;
      if (nextFails >= LOCKOUT_60M_THRESHOLD) {
        lockedUntil = nowMs + 60 * 60_000;
        alertAdmin = true;
      } else if (nextFails >= LOCKOUT_15M_THRESHOLD) {
        lockedUntil = nowMs + 15 * 60_000;
      }

      this.db
        .update(adminUsers)
        .set({ failedLoginCount: nextFails, lockedUntil })
        .where(eq(adminUsers.id, admin.id))
        .run();

      if (lockedUntil) {
        this.db
          .insert(auditLogs)
          .values({
            adminUserId: admin.id,
            action: 'admin.login_lockout',
            targetType: 'admin_user',
            targetId: String(admin.id),
            ipAddress: ip,
            userAgent: meta.userAgent ?? null,
            payloadJson: JSON.stringify({ failedCount: nextFails, lockedUntil }),
            createdAt: nowMs,
          })
          .run();
        return { outcome: 'locked', lockedUntilMs: lockedUntil, alertAdmin };
      }
    }

    if (nextIp60 >= LOCKOUT_60M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 60 * 60_000, alertAdmin: true };
    }
    if (nextIp15 >= LOCKOUT_15M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 15 * 60_000, alertAdmin: false };
    }
    return { outcome: 'invalid_credentials' };
  }

  startAdminLogin(
    username: string,
    password: string,
    meta: { ipAddress?: string; userAgent?: string },
    nowMs = Date.now(),
  ): AdminLoginOutcome {
    const ip = meta.ipAddress || 'unknown';
    const ipFail15 = this.countRecentIpFailures(ip, 15 * 60_000, nowMs);
    const ipFail60 = this.countRecentIpFailures(ip, 60 * 60_000, nowMs);
    if (ipFail60 >= LOCKOUT_60M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 60 * 60_000, alertAdmin: false };
    }
    if (ipFail15 >= LOCKOUT_15M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 15 * 60_000, alertAdmin: false };
    }

    const admin = this.db
      .select()
      .from(adminUsers)
      .where(and(eq(adminUsers.username, username), eq(adminUsers.isActive, 1)))
      .get();

    // Always execute scrypt verification to prevent timing-based username enumeration
    const passwordValid = this.verifyPassword(
      password,
      admin ? admin.passwordHash : DUMMY_PASSWORD_HASH,
    );

    if (admin?.lockedUntil && admin.lockedUntil > nowMs) {
      return { outcome: 'locked', lockedUntilMs: admin.lockedUntil, alertAdmin: false };
    }

    if (!admin || !passwordValid) {
      return this.recordAdminLockoutFailure(admin, username, meta, ipFail15, ipFail60, nowMs);
    }

    this.recordLoginAttempt(ip, username, true, nowMs);
    this.db
      .update(adminUsers)
      .set({ failedLoginCount: 0, lockedUntil: null })
      .where(eq(adminUsers.id, admin.id))
      .run();

    if (admin.totpEnabled === 1 && admin.totpSecretEnc) {
      return {
        outcome: 'totp_required',
        challengeToken: this.signChallengeToken(admin.id, nowMs),
      };
    }

    return {
      outcome: 'authenticated',
      ...this.createAdminSessionRow(admin, meta, nowMs),
    };
  }

  completeTotpLogin(
    challengeToken: string,
    codeOrRecovery: string,
    meta: { ipAddress?: string; userAgent?: string },
    nowMs = Date.now(),
  ): AdminLoginOutcome {
    const ip = meta.ipAddress || 'unknown';
    const ipFail15 = this.countRecentIpFailures(ip, 15 * 60_000, nowMs);
    const ipFail60 = this.countRecentIpFailures(ip, 60 * 60_000, nowMs);
    if (ipFail60 >= LOCKOUT_60M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 60 * 60_000, alertAdmin: false };
    }
    if (ipFail15 >= LOCKOUT_15M_THRESHOLD) {
      return { outcome: 'locked', lockedUntilMs: nowMs + 15 * 60_000, alertAdmin: false };
    }

    const parsed = this.verifyChallengeToken(challengeToken, nowMs);
    if (!parsed) {
      return { outcome: 'invalid_credentials' };
    }

    const challenge = this.totpChallenges.get(parsed.jti);
    if (
      !challenge ||
      challenge.invalidated ||
      challenge.expiresAt <= nowMs ||
      challenge.attempts >= CHALLENGE_MAX_ATTEMPTS
    ) {
      this.totpChallenges.delete(parsed.jti);
      return { outcome: 'invalid_credentials' };
    }

    const admin = this.db
      .select()
      .from(adminUsers)
      .where(and(eq(adminUsers.id, parsed.adminId), eq(adminUsers.isActive, 1)))
      .get();

    if (!admin || admin.totpEnabled !== 1 || !admin.totpSecretEnc) {
      this.totpChallenges.delete(parsed.jti);
      return { outcome: 'invalid_credentials' };
    }

    if (admin.lockedUntil && admin.lockedUntil > nowMs) {
      challenge.invalidated = true;
      this.totpChallenges.delete(parsed.jti);
      return { outcome: 'locked', lockedUntilMs: admin.lockedUntil, alertAdmin: false };
    }

    challenge.attempts += 1;

    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const totpCheck = verifyTotpCode({
      secretBase32,
      code: codeOrRecovery,
      nowMs,
      lastUsedStep: admin.lastUsedTotpStep,
    });

    if (totpCheck.valid && totpCheck.matchedStep !== null) {
      challenge.invalidated = true;
      this.totpChallenges.delete(parsed.jti);
      this.recordLoginAttempt(ip, admin.username, true, nowMs);
      this.db
        .update(adminUsers)
        .set({ lastUsedTotpStep: totpCheck.matchedStep, failedLoginCount: 0, lockedUntil: null })
        .where(eq(adminUsers.id, admin.id))
        .run();
      return {
        outcome: 'authenticated',
        ...this.createAdminSessionRow(admin, meta, nowMs),
      };
    }

    // Check one-time recovery codes
    if (admin.recoveryCodesJson) {
      const hashes = JSON.parse(admin.recoveryCodesJson) as string[];
      const matchIdx = hashes.findIndex((h) => verifyPassword(codeOrRecovery.trim().toUpperCase(), h));
      if (matchIdx >= 0) {
        challenge.invalidated = true;
        this.totpChallenges.delete(parsed.jti);
        this.recordLoginAttempt(ip, admin.username, true, nowMs);
        const remaining = hashes.filter((_, idx) => idx !== matchIdx);
        this.db
          .update(adminUsers)
          .set({ recoveryCodesJson: JSON.stringify(remaining), failedLoginCount: 0, lockedUntil: null })
          .where(eq(adminUsers.id, admin.id))
          .run();
        return {
          outcome: 'authenticated',
          ...this.createAdminSessionRow(admin, meta, nowMs),
        };
      }
    }

    const failureOutcome = this.recordAdminLockoutFailure(
      admin,
      admin.username,
      meta,
      ipFail15,
      ipFail60,
      nowMs,
    );
    if (failureOutcome.outcome === 'locked' || challenge.attempts >= CHALLENGE_MAX_ATTEMPTS) {
      challenge.invalidated = true;
      this.totpChallenges.delete(parsed.jti);
    }
    return failureOutcome;
  }

  /**
   * Legacy single-step wrapper preserved for callers/tests when TOTP is disabled.
   */
  authenticateAdmin(
    username: string,
    password: string,
    meta: { ipAddress?: string; userAgent?: string },
  ): { rawToken: string; csrfToken: string; admin: { id: number; username: string }; expiresAt: number } | null {
    const res = this.startAdminLogin(username, password, meta);
    if (res.outcome !== 'authenticated') return null;
    return {
      rawToken: res.rawToken,
      csrfToken: res.csrfToken,
      admin: { id: res.admin.id, username: res.admin.username },
      expiresAt: res.expiresAt,
    };
  }

  verifyAdminSession(
    rawToken: string,
    nowMs = Date.now(),
  ): { id: number; username: string; csrfToken: string; totpEnabled: boolean } | null {
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);

    const row = this.db
      .select({
        sessionId: adminSessions.id,
        adminId: adminUsers.id,
        username: adminUsers.username,
        totpEnabled: adminUsers.totpEnabled,
        csrfToken: adminSessions.csrfToken,
        lastActivityAt: adminSessions.lastActivityAt,
        expiresAt: adminSessions.expiresAt,
      })
      .from(adminSessions)
      .innerJoin(adminUsers, eq(adminSessions.adminUserId, adminUsers.id))
      .where(
        and(
          eq(adminSessions.id, tokenHash),
          eq(adminUsers.isActive, 1),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, nowMs),
        ),
      )
      .get();

    if (!row) return null;
    if (nowMs - row.lastActivityAt > this.sessionIdleMs) {
      this.db
        .update(adminSessions)
        .set({ revokedAt: nowMs })
        .where(eq(adminSessions.id, row.sessionId))
        .run();
      return null;
    }

    this.db
      .update(adminSessions)
      .set({ lastActivityAt: nowMs })
      .where(eq(adminSessions.id, row.sessionId))
      .run();

    return {
      id: row.adminId,
      username: row.username,
      csrfToken: row.csrfToken,
      totpEnabled: row.totpEnabled === 1,
    };
  }

  revokeAdminSession(rawToken: string): void {
    if (!rawToken) return;
    const tokenHash = sha256Hex(rawToken);
    this.db
      .update(adminSessions)
      .set({ revokedAt: Date.now() })
      .where(eq(adminSessions.id, tokenHash))
      .run();
  }

  revokeAllAdminSessions(adminUserId: number): number {
    const res = this.db
      .update(adminSessions)
      .set({ revokedAt: Date.now() })
      .where(and(eq(adminSessions.adminUserId, adminUserId), isNull(adminSessions.revokedAt)))
      .run();
    return res.changes;
  }

  listActiveAdminSessions(adminUserId: number, currentRawToken?: string) {
    const currentHash = currentRawToken ? sha256Hex(currentRawToken) : null;
    const now = Date.now();
    const rows = this.db
      .select({
        id: adminSessions.id,
        ipAddress: adminSessions.ipAddress,
        userAgent: adminSessions.userAgent,
        createdAt: adminSessions.createdAt,
        lastActivityAt: adminSessions.lastActivityAt,
        expiresAt: adminSessions.expiresAt,
      })
      .from(adminSessions)
      .where(
        and(
          eq(adminSessions.adminUserId, adminUserId),
          isNull(adminSessions.revokedAt),
          gt(adminSessions.expiresAt, now),
        ),
      )
      .orderBy(desc(adminSessions.lastActivityAt))
      .all();

    return rows.map((r) => ({
      sessionIdPrefix: r.id.slice(0, 12),
      sessionId: r.id,
      ipAddress: r.ipAddress,
      userAgent: r.userAgent,
      createdAt: r.createdAt,
      lastActivityAt: r.lastActivityAt,
      expiresAt: r.expiresAt,
      isCurrent: currentHash === r.id,
    }));
  }

  revokeAdminSessionById(sessionId: string, adminUserId: number): boolean {
    const res = this.db
      .update(adminSessions)
      .set({ revokedAt: Date.now() })
      .where(
        and(
          eq(adminSessions.id, sessionId),
          eq(adminSessions.adminUserId, adminUserId),
          isNull(adminSessions.revokedAt),
        ),
      )
      .run();
    return res.changes > 0;
  }

  getAdminById(adminUserId: number) {
    return this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)).get() ?? null;
  }

  beginTotpEnrollment(adminUserId: number, issuer = 'AdminPanel') {
    const admin = this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)).get();
    if (!admin) throw new Error('Admin not found');
    const secretBase32 = generateTotpSecret();
    const enc = encryptAtRest(secretBase32, this.appEncryptionKey);
    this.db
      .update(adminUsers)
      .set({ totpSecretEnc: enc, totpEnabled: 0 })
      .where(eq(adminUsers.id, adminUserId))
      .run();

    return {
      secretBase32,
      otpauthUri: buildOtpAuthUri({
        issuer,
        accountName: admin.username,
        secretBase32,
      }),
    };
  }

  confirmTotpEnrollment(
    adminUserId: number,
    code: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): { recoveryCodes: string[] } {
    const admin = this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)).get();
    if (!admin || !admin.totpSecretEnc) {
      throw new AuthError('TOTP setup not initialized', 'TOTP_NOT_INITIALIZED');
    }

    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const check = verifyTotpCode({ secretBase32, code });
    if (!check.valid || check.matchedStep === null) {
      throw new AuthError('Invalid authenticator code', 'INVALID_TOTP');
    }

    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = recoveryCodes.map((c) => hashPassword(c));

    this.db
      .update(adminUsers)
      .set({
        totpEnabled: 1,
        lastUsedTotpStep: check.matchedStep,
        recoveryCodesJson: JSON.stringify(recoveryHashes),
      })
      .where(eq(adminUsers.id, adminUserId))
      .run();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'admin.totp_enable',
        targetType: 'admin_user',
        targetId: String(adminUserId),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        payloadJson: '{}',
        createdAt: Date.now(),
      })
      .run();

    return { recoveryCodes };
  }

  disableTotp(
    adminUserId: number,
    password: string,
    code: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): void {
    const admin = this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)).get();
    if (!admin || !this.verifyPassword(password, admin.passwordHash)) {
      throw new AuthError('Invalid password', 'INVALID_CREDENTIALS');
    }
    if (admin.totpEnabled !== 1 || !admin.totpSecretEnc) {
      throw new AuthError('TOTP is not enabled', 'TOTP_NOT_ENABLED');
    }
    const secretBase32 = decryptAtRest(admin.totpSecretEnc, this.appEncryptionKey);
    const check = verifyTotpCode({
      secretBase32,
      code,
      lastUsedStep: admin.lastUsedTotpStep,
    });
    if (!check.valid) {
      throw new AuthError('Invalid authenticator code', 'INVALID_TOTP');
    }

    this.db
      .update(adminUsers)
      .set({
        totpEnabled: 0,
        totpSecretEnc: null,
        recoveryCodesJson: null,
        lastUsedTotpStep: null,
      })
      .where(eq(adminUsers.id, adminUserId))
      .run();

    this.revokeAllAdminSessions(adminUserId);

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'admin.totp_disable',
        targetType: 'admin_user',
        targetId: String(adminUserId),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        payloadJson: '{}',
        createdAt: Date.now(),
      })
      .run();
  }

  getAdminByTelegramId(telegramUserId: number): { id: number; username: string } | null {
    const admin = this.db
      .select({ id: adminUsers.id, username: adminUsers.username })
      .from(adminUsers)
      .where(and(eq(adminUsers.telegramUserId, telegramUserId), eq(adminUsers.isActive, 1)))
      .get();
    return admin ?? null;
  }

  changePassword(
    adminUserId: number,
    currentPassword: string,
    newPassword: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): void {
    const admin = this.db.select().from(adminUsers).where(eq(adminUsers.id, adminUserId)).get();
    if (!admin || !this.verifyPassword(currentPassword, admin.passwordHash)) {
      throw new AuthError('رمز عبور فعلی اشتباه است.', 'INVALID_CREDENTIALS');
    }
    if (newPassword.length < 10) {
      throw new AuthError('رمز عبور جدید باید حداقل ۱۰ کاراکتر باشد.', 'WEAK_PASSWORD');
    }

    const nextHash = hashPassword(newPassword);
    this.db
      .update(adminUsers)
      .set({ passwordHash: nextHash })
      .where(eq(adminUsers.id, adminUserId))
      .run();

    this.revokeAllAdminSessions(adminUserId);

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'admin.password_change',
        targetType: 'admin_user',
        targetId: String(adminUserId),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        payloadJson: '{}',
        createdAt: Date.now(),
      })
      .run();
  }

  purgeExpiredSessions(nowMs = Date.now()): number {
    const revokedCutoff = nowMs - 86_400_000;
    const res = this.db
      .delete(adminSessions)
      .where(or(lte(adminSessions.expiresAt, nowMs), lt(adminSessions.revokedAt, revokedCutoff)))
      .run();
    return res.changes;
  }

  listLoginAttempts(limit = 50) {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 200);
    return this.db
      .select({
        id: adminLoginAttempts.id,
        ipAddress: adminLoginAttempts.ipAddress,
        username: adminLoginAttempts.username,
        attemptedAt: adminLoginAttempts.attemptedAt,
        succeeded: adminLoginAttempts.succeeded,
      })
      .from(adminLoginAttempts)
      .orderBy(desc(adminLoginAttempts.attemptedAt), desc(adminLoginAttempts.id))
      .limit(safeLimit)
      .all();
  }
}
