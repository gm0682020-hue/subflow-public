import net from 'node:net';
import type { Context, MiddlewareHandler } from 'hono';

interface Bucket {
  timestamps: number[];
}

export function sanitizeIpCandidate(raw: string | undefined): string | null {
  if (!raw) return null;
  let trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (net.isIP(v4) === 4) {
      trimmed = v4;
    }
  }
  return net.isIP(trimmed) ? trimmed : null;
}

export function extractClientIp(c: Context, trustProxyHeaders = true): string {
  const socketIp = sanitizeIpCandidate(
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
      ?.remoteAddress,
  );
  if (trustProxyHeaders) {
    const realIp = sanitizeIpCandidate(c.req.header('x-real-ip'));
    if (realIp) return realIp;
    const xff = sanitizeIpCandidate(c.req.header('x-forwarded-for')?.split(',')[0]);
    if (xff) return xff;
    return socketIp ?? 'unknown';
  }
  return socketIp ?? 'unknown';
}

export class SlidingWindowCounter {
  private readonly buckets = new Map<string, Bucket>();
  private lastPruneAt = 0;

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    private readonly maxKeys = 10_000,
  ) {}

  private pruneBucket(bucket: Bucket, now: number): void {
    const cutoff = now - this.windowMs;
    if (bucket.timestamps.length > 0 && bucket.timestamps[0]! <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    }
  }

  private evictStale(now: number, force = false): void {
    const pruneInterval = Math.min(this.windowMs, 30_000);
    if (!force && (this.buckets.size <= 2000 || now - this.lastPruneAt < pruneInterval)) {
      return;
    }
    this.lastPruneAt = now;
    const cutoff = now - this.windowMs;
    for (const [k, b] of this.buckets.entries()) {
      if (b.timestamps.every((ts) => ts <= cutoff)) {
        this.buckets.delete(k);
      }
    }
    const maxCap = force ? Math.max(0, this.maxKeys - 1) : this.maxKeys;
    while (this.buckets.size > maxCap) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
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
      if (this.buckets.size >= this.maxKeys) {
        this.evictStale(now, true);
      }
      bucket = { timestamps: [] };
      this.buckets.set(key, bucket);
    } else {
      // Refresh insertion order for bounded LRU-style eviction
      this.buckets.delete(key);
      this.buckets.set(key, bucket);
    }
    this.pruneBucket(bucket, now);
    if (bucket.timestamps.length >= this.maxRequests) {
      this.evictStale(now, false);
      return false;
    }
    bucket.timestamps.push(now);
    this.evictStale(now, false);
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
