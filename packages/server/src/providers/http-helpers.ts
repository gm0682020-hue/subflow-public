import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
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
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(rawHost: string): number[] | null {
  const clean = rawHost.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (!clean || !clean.includes(':')) return null;

  let normalized = clean;
  const lastColon = normalized.lastIndexOf(':');
  const tail = lastColon >= 0 ? normalized.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblIdx = normalized.indexOf('::');
  if (dblIdx !== -1 && normalized.indexOf('::', dblIdx + 2) !== -1) {
    return null;
  }

  let parts: string[] = [];
  if (dblIdx !== -1) {
    const leftRaw = normalized.slice(0, dblIdx);
    const rightRaw = normalized.slice(dblIdx + 2);
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    parts = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  } else {
    parts = normalized.split(':');
  }

  if (parts.length !== 8) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out.push(parseInt(part, 16));
  }
  return out;
}

function isDisallowedIpv6Host(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (!clean.includes(':')) return false;
  const g = expandIpv6Hextets(clean);
  if (!g) return true;

  const isAllZeroPrefix96 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // Unspecified ::/128, Loopback ::1/128, IPv4-compatible ::/96
  if (isAllZeroPrefix96) return true;
  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return true;
  }
  // NAT64 64:ff9b::/96 & local NAT64 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 0x0001) {
      return true;
    }
  }
  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Documentation 2001:db8::/32 & Teredo 2001::/32
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return true;
  // 6to4 carrying private/reserved IPv4
  if (g[0] === 0x2002) {
    const embedded = [(g[1]! >> 8) & 0xff, g[1]! & 0xff, (g[2]! >> 8) & 0xff, g[2]! & 0xff];
    if (isDisallowedIpv4Octets(embedded)) return true;
  }
  // Unique Local fc00::/7
  if ((g[0]! & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10 & deprecated site-local fec0::/10
  if ((g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g[0]! & 0xff00) === 0xff00) return true;

  return false;
}

export type SafeDnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeProviderUrlOptions {
  allowLoopback?: boolean;
  blockedPorts?: number[];
  lookup?: SafeDnsLookupFn;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  extraSensitiveHeaders?: string[];
}

function isExplicitLoopbackHost(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1') return true;
  const g = expandIpv6Hextets(clean);
  if (g) {
    const isV6Loopback =
      g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
    const isV4MappedLoopback =
      g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff && (g[6]! >> 8) === 127;
    return isV6Loopback || isV4MappedLoopback;
  }
  const octets = parseIpv4Octets(clean);
  return Boolean(octets && octets[0] === 127);
}

function isAllowedResolvedIp(
  rawIp: string,
  allowLoopbackForHost: boolean,
): boolean {
  const ip = rawIp.split('%')[0]?.trim().toLowerCase() ?? '';
  const family = net.isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    if (!octets) return false;
    if (allowLoopbackForHost && octets[0] === 127) return true;
    return !isDisallowedIpv4Octets(octets);
  }
  if (family === 6) {
    if (allowLoopbackForHost && isExplicitLoopbackHost(ip)) return true;
    return !isDisallowedIpv6Host(ip);
  }
  return false;
}

/**
 * Resolves DNS and validates that all returned IP addresses are public (or opted-in explicit loopback).
 */
export async function resolveAndValidateSafeUrl(
  rawUrl: string,
  opts?: SafeProviderUrlOptions,
): Promise<{ url: URL; addresses: Array<{ address: string; family: 4 | 6 }> }> {
  if (!isSafeProviderHttpUrl(rawUrl, opts)) {
    throw new AppError(
      'SSRF_BLOCKED',
      'آدرس مقصد به دلیل محدودیت امنیتی شبکه داخلی یا نامعتبر مسدود شد.',
      400,
    );
  }

  const u = new URL(rawUrl.trim());
  const host = u.hostname.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  const targetPort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if ((opts?.blockedPorts ?? []).includes(targetPort)) {
    throw new AppError('SSRF_BLOCKED', 'دسترسی به پورت مسدودشده مجاز نیست.', 400);
  }

  const literalFamily = net.isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    return { url: u, addresses: [{ address: host, family: literalFamily }] };
  }

  const lookupFn: SafeDnsLookupFn =
    opts?.lookup ?? ((hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true }));

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookupFn(host);
  } catch {
    throw new AppError('DNS_RESOLUTION_FAILED', 'خطا در تفکیک نام دامنه میزبان مقصد.', 400);
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new AppError('DNS_RESOLUTION_FAILED', 'رکورد IP برای دامنه مقصد یافت نشد.', 400);
  }

  const allowLoopbackForHost = Boolean(opts?.allowLoopback && isExplicitLoopbackHost(host));
  const verified: Array<{ address: string; family: 4 | 6 }> = [];
  for (const entry of resolved) {
    const cleanAddr = entry.address.split('%')[0]?.trim() ?? '';
    const family = net.isIP(cleanAddr);
    if ((family !== 4 && family !== 6) || !isAllowedResolvedIp(cleanAddr, allowLoopbackForHost)) {
      throw new AppError(
        'SSRF_BLOCKED',
        'آدرس IP تفکیک‌شده در محدوده شبکه خصوصی یا غیرمجاز قرار دارد.',
        400,
      );
    }
    verified.push({ address: cleanAddr, family });
  }

  return { url: u, addresses: verified };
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

const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'x-csrf-token',
  'x-auth-token',
  'api-key',
]);

/**
 * Executes HTTP requests with SSRF DNS resolution pinning, redirect: 'manual',
 * cross-origin redirect SSRF checks, and sensitive header stripping.
 */
export async function safeFetchWithRedirectGuard(
  targetUrl: string,
  init: RequestInit,
  maxRedirects = 3,
  urlPolicy?: SafeProviderUrlOptions,
): Promise<Response> {
  const initialOrigin = new URL(targetUrl).origin;
  let currentUrl = targetUrl;
  let currentHeaders = new Headers(init.headers);
  const extraSensitive = new Set(
    (urlPolicy?.extraSensitiveHeaders ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean),
  );

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resolved = await resolveAndValidateSafeUrl(currentUrl, urlPolicy);

    if (new URL(currentUrl).origin !== initialOrigin) {
      const stripped = new Headers();
      currentHeaders.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (!SENSITIVE_REDIRECT_HEADERS.has(lower) && !extraSensitive.has(lower)) {
          stripped.append(key, value);
        }
      });
      currentHeaders = stripped;
    }

    let res: Response;
    if (urlPolicy?.fetchImpl) {
      res = await urlPolicy.fetchImpl(currentUrl, {
        ...init,
        headers: currentHeaders,
        redirect: 'manual',
      });
    } else {
      const pinnedAddresses = resolved.addresses;
      const dispatcher = new Agent({
        keepAliveTimeout: 10,
        keepAliveMaxTimeout: 10,
        connect: {
          lookup: (
            _hostname: string,
            options: dns.LookupOptions,
            callback: (
              err: NodeJS.ErrnoException | null,
              address: string | dns.LookupAddress[],
              family?: number,
            ) => void,
          ) => {
            if (options?.all) {
              callback(null, pinnedAddresses);
            } else {
              const first = pinnedAddresses[0]!;
              callback(null, first.address, first.family);
            }
          },
        },
      });
      try {
        res = (await undiciFetch(currentUrl, {
          ...(init as unknown as Parameters<typeof undiciFetch>[1]),
          headers: Object.fromEntries(currentHeaders.entries()),
          redirect: 'manual',
          dispatcher,
        })) as unknown as Response;
      } finally {
        void dispatcher.close().catch(() => {});
      }
    }

    if (res.status < 300 || res.status >= 400) {
      return res;
    }

    const location = res.headers.get('location');
    if (!location) {
      return res;
    }

    await res.body?.cancel().catch(() => {});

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
