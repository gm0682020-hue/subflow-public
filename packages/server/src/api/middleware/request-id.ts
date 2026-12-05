import crypto from 'node:crypto';
import type { MiddlewareHandler } from 'hono';

export type RequestIdEnv = {
  Variables: {
    reqId: string;
  };
};

export function createRequestIdMiddleware(): MiddlewareHandler<RequestIdEnv> {
  return async (c, next) => {
    const reqId = c.req.header('x-request-id') || crypto.randomUUID();
    c.set('reqId', reqId);
    await next();
    c.header('X-Request-Id', reqId);
  };
}
