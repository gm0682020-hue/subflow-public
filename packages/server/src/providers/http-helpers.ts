import { AppError } from '../core/domain/errors.js';

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
]);

const FORBIDDEN_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa'];

const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
]);

const UNSAFE_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseIpv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isDisallowedIpv4Octets(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isDisallowedIpv6Host(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (!clean.includes(':')) return false;
  if (clean === '::' || clean === '::1' || clean === '0:0:0:0:0:0:0:1' || clean === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(clean) || /^f[cd][0-9a-f]{2}$/i.test(clean)) return true;

  const v4MappedDotted = clean.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4MappedDotted?.[1]) {
    const octets = parseIpv4Octets(v4MappedDotted[1]);
    return octets ? isDisallowedIpv4Octets(octets) : true;
  }

  const v4MappedHex = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex?.[1] && v4MappedHex?.[2]) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    const octets = [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
    return isDisallowedIpv4Octets(octets);
  }
  return false;
}

export interface SafeProviderUrlOptions {
  allowLoopback?: boolean;
  blockedPorts?: number[];
}

function isExplicitLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:1' ||
    host === '::ffff:127.0.0.1' ||
    host === '::ffff:7f00:1'
  );
}

/**
 * Validates that a remote provider URL is public HTTP(S) without embedded credentials or private/loopback hosts.
 * Loopback addresses are only allowed when explicitly opted in (with optional self-port exclusion).
 */
export function isSafeProviderHttpUrl(rawUrl: string, opts?: SafeProviderUrlOptions): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
    if (!host) return false;
    if (opts?.allowLoopback && isExplicitLoopbackHost(host)) {
      const targetPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      return !(opts.blockedPorts ?? []).includes(targetPort);
    }
    if (FORBIDDEN_HOSTNAMES.has(host)) return false;
    if (FORBIDDEN_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx))) return false;
    const octets = parseIpv4Octets(host);
    if (octets) {
      return !isDisallowedIpv4Octets(octets);
    }
    if (host.includes(':')) {
      return !isDisallowedIpv6Host(host);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes hop-by-hop headers and CRLF control sequences from operator-configured HTTP headers.
 */
export function sanitizeExtraHeaders(raw?: Record<string, string> | null): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!key || !/^[a-zA-Z0-9-]+$/.test(key)) continue;
    if (FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
    const val = String(v ?? '').replace(/[\r\n]/g, '').trim();
    if (val) {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

/**
 * Substitutes {{key}} placeholders into a relative URL path safely using encodeURIComponent.
 */
export function substitutePathTemplate(
  rawTemplate: string,
  vars: Record<string, string | number | undefined> = {},
): string {
  const replaced = rawTemplate.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, key: string) => {
    const val = vars[key];
    return val === undefined ? '' : encodeURIComponent(String(val));
  });
  const trimmed = replaced.trim();
  if (!trimmed || trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) {
    throw new AppError('INVALID_ENDPOINT_PATH', 'مسیر اندپوینت باید نسبی و بدون اسکیما باشد.', 400);
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new AppError('INVALID_ENDPOINT_PATH', 'مسیر اندپوینت نامعتبر است.', 400);
  }
  return normalized;
}

/**
 * Selects an overridden relative path when present in customEndpoints, falling back to defaultPath.
 */
export function resolveEndpointPath(
  overrides: Record<string, string> | undefined,
  key: string,
  defaultPath: string,
  vars: Record<string, string | number | undefined> = {},
): string {
  const candidate = overrides?.[key]?.trim() || defaultPath;
  return substitutePathTemplate(candidate, vars);
}

/**
 * Interpolates {{key}} tokens into non-URL template strings such as subscription URLs.
 */
export function renderTemplateString(
  template: string,
  vars: Record<string, string | number | undefined> = {},
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, key: string) => {
    const val = vars[key];
    return val === undefined ? '' : String(val);
  });
}

/**
 * Recursively substitutes {{key}} placeholders inside JSON body templates while preserving primitive types.
 */
export function substituteJsonBodyTemplate(
  template: unknown,
  vars: Record<string, unknown> = {},
): unknown {
  if (typeof template === 'string') {
    const exactMatch = template.match(/^\{\{([a-zA-Z0-9_]+)\}\}$/);
    if (exactMatch?.[1]) {
      const val = vars[exactMatch[1]];
      return val === undefined ? null : val;
    }
    return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, key: string) => {
      const val = vars[key];
      return val === undefined || val === null ? '' : String(val);
    });
  }
  if (Array.isArray(template)) {
    return template.map((item) => substituteJsonBodyTemplate(item, vars));
  }
  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      if (UNSAFE_PATH_KEYS.has(k)) continue;
      out[k] = substituteJsonBodyTemplate(v, vars);
    }
    return out;
  }
  return template;
}

/**
 * Reads a nested property via dot/bracket path while blocking prototype-pollution segments.
 */
export function extractDotPath(obj: unknown, dotPath?: string | null): unknown {
  if (!dotPath || !dotPath.trim()) return undefined;
  const rawSegments = dotPath
    .trim()
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((s) => s.length > 0);
  if (rawSegments.some((seg) => UNSAFE_PATH_KEYS.has(seg))) {
    return undefined;
  }
  let curr: unknown = obj;
  for (const seg of rawSegments) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= curr.length) return undefined;
      curr = curr[idx];
      continue;
    }
    if (typeof curr !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(curr, seg)) return undefined;
    curr = (curr as Record<string, unknown>)[seg];
  }
  return curr;
}

/**
 * Executes fetch with redirect: 'manual' and validates cross-origin redirects against SSRF rules.
 */
export async function safeFetchWithRedirectGuard(
  targetUrl: string,
  init: RequestInit,
  maxRedirects = 3,
  urlPolicy?: SafeProviderUrlOptions,
): Promise<Response> {
  const initialOrigin = new URL(targetUrl).origin;
  let currentUrl = targetUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
    });

    if (res.status < 300 || res.status >= 400) {
      return res;
    }

    const location = res.headers.get('location');
    if (!location) {
      return res;
    }

    const nextUrl = new URL(location, currentUrl).toString();
    const parsedNext = new URL(nextUrl);
    if (parsedNext.protocol !== 'http:' && parsedNext.protocol !== 'https:') {
      throw new AppError('SSRF_REDIRECT_BLOCKED', 'تغییر مسیر به پروتکل غیرمجاز مسدود شد.', 400);
    }
    if (parsedNext.origin !== initialOrigin && !isSafeProviderHttpUrl(nextUrl, urlPolicy)) {
      throw new AppError('SSRF_REDIRECT_BLOCKED', 'تغییر مسیر به آدرس داخلی یا نامعتبر مسدود شد.', 400);
    }
    currentUrl = nextUrl;
  }

  throw new AppError('TOO_MANY_REDIRECTS', 'تعداد تغییر مسیرهای سرور پنل بیش از حد مجاز است.', 502);
}
