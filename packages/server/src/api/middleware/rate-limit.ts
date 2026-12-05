import net from 'node:net';
import type { Context, MiddlewareHandler } from 'hono';

interface Bucket {
  timestamps: number[];
}

export function sanitizeIpCandidate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^\[|\]$/g, '');
  return net.isIP(trimmed) ? trimmed : null;
}

export function extractClientIp(c: Context, trustProxyHeaders = true): string {
  if (trustProxyHeaders) {
    const cf = sanitizeIpCandidate(c.req.header('cf-connecting-ip'));
    if (cf) return cf;
    const realIp = sanitizeIpCandidate(c.req.header('x-real-ip'));
    if (realIp) return realIp;
    const xff = sanitizeIpCandidate(c.req.header('x-forwarded-for')?.split(',')[0]);
    if (xff) return xff;
  }
  return 'unknown';
}

export class SlidingWindowCounter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
  ) {}

  private pruneBucket(bucket: Bucket, now: number): void {
    const cutoff = now - this.windowMs;
    if (bucket.timestamps.length > 0 && bucket.timestamps[0]! <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    }
  }

  private evictStale(now: number): void {
    if (this.buckets.size <= 2000) return;
    const cutoff = now - this.windowMs;
    for (const [k, b] of this.buckets.entries()) {
      if (b.timestamps.every((ts) => ts <= cutoff)) {
        this.buckets.delete(k);
      }
    }
  }

  isLimited(key: string, now = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket) return false;
    this.pruneBucket(bucket, now);
    return bucket.timestamps.length >= this.maxRequests;
  }

  hit(key: string, now = Date.now()): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      this.buckets.set(key, bucket);
    }
    this.pruneBucket(bucket, now);
    if (bucket.timestamps.length >= this.maxRequests) {
      this.evictStale(now);
      return false;
    }
    bucket.timestamps.push(now);
    this.evictStale(now);
    return true;
  }
}

export function createSlidingRateLimiter(opts: {
  windowMs: number;
  maxRequests: number;
  keyFn?: (c: Parameters<MiddlewareHandler>[0]) => string;
}): MiddlewareHandler {
  const counter = new SlidingWindowCounter(opts.windowMs, opts.maxRequests);

  return async (c, next) => {
    const key = opts.keyFn ? opts.keyFn(c) : extractClientIp(c);
    if (!counter.hit(key)) {
      return c.json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }, 429);
    }
    await next();
  };
}
