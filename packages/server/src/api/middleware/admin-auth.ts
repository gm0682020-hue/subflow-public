import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AuthService } from '../../services/auth.service.js';

export const ADMIN_SESSION_COOKIE = 'sf_admin_session';
export const LEGACY_ADMIN_SESSION_COOKIE = 'nd_admin_session';

export function getAdminSessionCookie(c: Parameters<typeof getCookie>[0]): string | undefined {
  return getCookie(c, ADMIN_SESSION_COOKIE) ?? getCookie(c, LEGACY_ADMIN_SESSION_COOKIE);
}

export type AdminEnv = {
  Variables: {
    reqId: string;
    admin: { id: number; username: string; csrfToken: string; totpEnabled: boolean };
    adminToken: string;
  };
};

export function createAdminAuthMiddleware(
  authService: AuthService,
): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const token = getAdminSessionCookie(c);
    if (!token) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    }

    const admin = authService.verifyAdminSession(token);
    if (!admin) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    }

    c.set('admin', admin);
    c.set('adminToken', token);
    await next();
  };
}
