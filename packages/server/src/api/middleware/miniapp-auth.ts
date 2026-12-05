import type { MiddlewareHandler } from 'hono';
import type { AuthService } from '../../services/auth.service.js';
import type { UserService } from '../../services/user.service.js';

export type MiniAppEnv = {
  Variables: {
    reqId: string;
    userId: number;
  };
};

export function createMiniAppAuthMiddleware(
  authService: AuthService,
  userService: UserService,
): MiddlewareHandler<MiniAppEnv> {
  return async (c, next) => {
    const header = c.req.header('authorization');
    if (!header || !header.startsWith('Bearer ')) {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    }

    const token = header.slice('Bearer '.length).trim();
    try {
      const { userId } = authService.verifyMiniAppToken(token);
      const user = userService.getById(userId);
      if (!user || user.isBanned === 1) {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403);
      }
      c.set('userId', userId);
      await next();
    } catch {
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);
    }
  };
}
