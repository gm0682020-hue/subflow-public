import type { MiddlewareHandler } from 'hono';
import { timingSafeEqualsUtf8 } from '../../core/security/crypto.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyAllowedOrigin(
  originHeader: string | undefined,
  refererHeader: string | undefined,
  opts: { panelDomain: string; isProduction: boolean; extraAllowedOrigins?: string[] },
): boolean {
  const allowedOrigins = new Set([
    `https://${opts.panelDomain}`,
    ...(opts.extraAllowedOrigins ?? []),
  ]);
  let candidateOrigin = originHeader;
  if (!candidateOrigin && refererHeader) {
    try {
      candidateOrigin = new URL(refererHeader).origin;
    } catch {
      candidateOrigin = undefined;
    }
  }

  if (opts.isProduction) {
    return Boolean(candidateOrigin && allowedOrigins.has(candidateOrigin));
  }

  if (!candidateOrigin) return true;
  return (
    allowedOrigins.has(candidateOrigin) ||
    candidateOrigin.startsWith('http://localhost') ||
    candidateOrigin.startsWith('http://127.0.0.1')
  );
}

export function createAdminCsrfMiddleware(opts: {
  panelDomain: string;
  isProduction: boolean;
  requireSessionCsrf?: boolean;
}): MiddlewareHandler<{
  Variables: {
    admin?: { id: number; username: string; csrfToken: string; totpEnabled: boolean };
  };
}> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (MUTATING_METHODS.has(method)) {
      const xrw = c.req.header('x-requested-with');
      if (xrw !== 'fetch') {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403);
      }
      if (!verifyAllowedOrigin(c.req.header('origin'), c.req.header('referer'), opts)) {
        return c.json({ error: { code: 'INVALID_ORIGIN', message: 'Invalid origin' } }, 403);
      }

      if (opts.requireSessionCsrf !== false) {
        const admin = c.get('admin');
        const csrfHeader = c.req.header('x-csrf-token') ?? '';
        if (!admin || !csrfHeader || !timingSafeEqualsUtf8(csrfHeader, admin.csrfToken)) {
          return c.json({ error: { code: 'INVALID_CSRF', message: 'Invalid CSRF token' } }, 403);
        }
      }
    }

    await next();
  };
}
