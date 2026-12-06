import { safeFetchWithRedirectGuard, type SafeProviderUrlOptions } from '../providers/http-helpers.js';

export interface ParsedSubscriptionConfig {
  rawRemark: string;
  name: string;
  protocol: string;
  multiplier: number;
}

export interface MultiplierGroupSummary {
  multiplier: number;
  extraPercent: number;
  count: number;
  labels: string[];
}

export interface SubscriptionConfigSummary {
  totalCount: number;
  baseCount: number;
  baseLabels: string[];
  multiplierGroups: MultiplierGroupSummary[];
  customNoticeFa: string | null;
  noticeHtml: string | null;
  noticeText: string | null;
}

const INFO_HOST_RE = /^127\.0\.0\.1:[12]$/;
const INFO_REMARK_RE = /^(?:👤|🔋|⏳|📅|📊|ℹ️|⚠️|🌐\s+\d)/u;
const PROXY_SCHEME_RE = /^(vless|vmess|trojan|ss|ssr|hysteria2|hy2|tuic|wireguard|wg|hysteria):\/\//i;
const MULTIPLIER_TOKEN_RES = [
  /(?:\(|\[)\s*[x×*]?\s*(\d+(?:\.\d+)?)\s*[x×]?\s*(?:\)|\])/gi,
  /(?:^|[\s|>])(?:x|×)\s*(\d+(?:\.\d+)?)(?=$|[\s|,)[\]])/gi,
  /(?:^|[\s|>])(\d+(?:\.\d+)?)\s*(?:x|×)(?=$|[\s|,)[\]])/gi,
];

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function normalizeConfigLabel(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function extractTrafficMultiplier(rawRemark: string): number {
  const normalized = normalizeConfigLabel(rawRemark);
  if (!normalized) return 1;

  for (const re of MULTIPLIER_TOKEN_RES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(normalized)) !== null) {
      const token = m[0];
      // Require an explicit x/×/* indicator inside brackets/parens so `[1]` or `(2)` index tags are not treated as multipliers.
      if ((token.includes('(') || token.includes('[')) && !/[x×*]/i.test(token)) {
        continue;
      }
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > 0 && val <= 50) {
        return Math.round(val * 100) / 100;
      }
    }
  }
  return 1;
}

function isInfoEntry(remark: string, hostPort?: string): boolean {
  if (hostPort && INFO_HOST_RE.test(hostPort.trim())) {
    return true;
  }
  const clean = normalizeConfigLabel(remark);
  if (!clean) return false;
  return INFO_REMARK_RE.test(clean);
}

function parseVmessUri(line: string): { remark: string; hostPort: string } {
  const body = line.slice('vmess://'.length).split('#')[0]?.trim() ?? '';
  try {
    const decoded = Buffer.from(body, 'base64').toString('utf8');
    const json = JSON.parse(decoded) as { ps?: unknown; add?: unknown; port?: unknown };
    const remark = typeof json.ps === 'string' ? json.ps : '';
    const add = typeof json.add === 'string' ? json.add : '';
    const port = json.port !== undefined && json.port !== null ? String(json.port) : '';
    return { remark, hostPort: add && port ? `${add}:${port}` : '' };
  } catch {
    const hash = line.indexOf('#');
    return {
      remark: hash >= 0 ? safeDecodeUriComponent(line.slice(hash + 1)) : '',
      hostPort: '',
    };
  }
}

function parseProxyUri(line: string): ParsedSubscriptionConfig | null {
  const m = line.match(PROXY_SCHEME_RE);
  if (!m) return null;
  const protocol = m[1]!.toLowerCase();

  let remark = '';
  let hostPort = '';
  if (protocol === 'vmess') {
    const vmess = parseVmessUri(line);
    remark = vmess.remark;
    hostPort = vmess.hostPort;
  } else {
    const hashIdx = line.indexOf('#');
    remark = hashIdx >= 0 ? safeDecodeUriComponent(line.slice(hashIdx + 1)) : '';
    const atIdx = line.indexOf('@');
    if (atIdx >= 0) {
      hostPort = line.slice(atIdx + 1).split('?')[0]?.split('#')[0] ?? '';
    }
  }

  if (isInfoEntry(remark, hostPort)) {
    return null;
  }
  const name = normalizeConfigLabel(remark) || protocol.toUpperCase();
  return {
    rawRemark: remark,
    name,
    protocol,
    multiplier: extractTrafficMultiplier(name),
  };
}

function decodeBase64PayloadIfNeeded(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('://') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return trimmed;
  }
  const compact = trimmed.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    return trimmed;
  }
  try {
    const stdB64 = compact.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(stdB64, 'base64').toString('utf8').trim();
    if (decoded.includes('://') || decoded.startsWith('[') || decoded.startsWith('{')) {
      return decoded;
    }
  } catch {
    // Fall back to raw payload
  }
  return trimmed;
}

export function parseSubscriptionPayload(raw: string): ParsedSubscriptionConfig[] {
  const payload = decodeBase64PayloadIfNeeded(raw);
  if (!payload) return [];

  if (payload.startsWith('[') || payload.startsWith('{')) {
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (!Array.isArray(parsed) && parsed && typeof parsed === 'object') {
        const obj = parsed as { links?: unknown };
        if (Array.isArray(obj.links)) {
          return obj.links
            .filter((item): item is string => typeof item === 'string')
            .map((line) => parseProxyUri(line.trim()))
            .filter((item): item is ParsedSubscriptionConfig => item !== null);
        }
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const out: ParsedSubscriptionConfig[] = [];
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as {
          remarks?: unknown;
          remark?: unknown;
          ps?: unknown;
          name?: unknown;
          outbounds?: Array<{
            protocol?: unknown;
            settings?: { vnext?: Array<{ address?: unknown; port?: unknown }>; servers?: Array<{ address?: unknown; port?: unknown }> };
          }>;
        };
        const rawRemark = String(obj.remarks ?? obj.remark ?? obj.ps ?? obj.name ?? '');
        const primaryOutbound = (obj.outbounds ?? []).find(
          (o) => o && o.protocol !== 'freedom' && o.protocol !== 'blackhole' && o.protocol !== 'dns',
        );
        const firstNext = primaryOutbound?.settings?.vnext?.[0] ?? primaryOutbound?.settings?.servers?.[0];
        const hostPort =
          firstNext?.address && firstNext?.port !== undefined
            ? `${String(firstNext.address)}:${String(firstNext.port)}`
            : '';
        if (isInfoEntry(rawRemark, hostPort)) continue;
        const protocol =
          typeof primaryOutbound?.protocol === 'string' && primaryOutbound.protocol.trim()
            ? primaryOutbound.protocol.trim().toLowerCase()
            : 'proxy';
        const name = normalizeConfigLabel(rawRemark) || protocol.toUpperCase();
        out.push({
          rawRemark,
          name,
          protocol,
          multiplier: extractTrafficMultiplier(name),
        });
      }
      if (out.length > 0) return out;
    } catch {
      // Fall through to line parsing
    }
  }

  return payload
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => parseProxyUri(line))
    .filter((item): item is ParsedSubscriptionConfig => item !== null);
}

/**
 * Collapses contiguous numbered config variants like `NL > Tun [1](x1.7)`,
 * `NL > Tun [2](x1.7)`, `NL > Tun [3](x1.7)` into `NL > Tun [1..3] (x1.7)` for concise notifications.
 */
export function compactConfigLabels(labels: string[], maxItems = 8): string[] {
  const unique = Array.from(new Set(labels.map((l) => l.trim()).filter(Boolean)));
  const rangeGroups = new Map<string, { prefix: string; suffix: string; nums: number[] }>();
  const orderedKeys: Array<{ type: 'single'; label: string } | { type: 'group'; key: string }> = [];

  for (const label of unique) {
    const m = label.match(/^(.*?)\[(\d+)\](.*)$/);
    if (!m) {
      orderedKeys.push({ type: 'single', label });
      continue;
    }
    const prefix = m[1]!;
    const num = Number(m[2]);
    const suffix = m[3]!;
    const key = `${prefix}\0${suffix}`;
    let grp = rangeGroups.get(key);
    if (!grp) {
      grp = { prefix, suffix, nums: [] };
      rangeGroups.set(key, grp);
      orderedKeys.push({ type: 'group', key });
    }
    grp.nums.push(num);
  }

  const collapsed: string[] = [];
  for (const entry of orderedKeys) {
    if (entry.type === 'single') {
      collapsed.push(entry.label);
      continue;
    }
    const grp = rangeGroups.get(entry.key)!;
    const sorted = Array.from(new Set(grp.nums)).sort((a, b) => a - b);
    const isContiguous =
      sorted.length > 1 && sorted.every((val, idx) => idx === 0 || val === sorted[idx - 1]! + 1);
    if (isContiguous) {
      const rangeToken = `[${sorted[0]}..${sorted[sorted.length - 1]}]`;
      collapsed.push(`${grp.prefix}${rangeToken}${grp.suffix ? ` ${grp.suffix.trim()}` : ''}`.trim());
    } else {
      for (const n of sorted) {
        collapsed.push(`${grp.prefix}[${n}]${grp.suffix}`.trim());
      }
    }
  }

  if (collapsed.length <= maxItems) {
    return collapsed;
  }
  const head = collapsed.slice(0, maxItems);
  head.push(`و ${collapsed.length - maxItems} مورد دیگر`);
  return head;
}

export function summarizeParsedConfigs(
  configs: ParsedSubscriptionConfig[],
  customNoticeFa?: string | null,
): SubscriptionConfigSummary {
  const custom = customNoticeFa?.trim() ? customNoticeFa.trim() : null;
  const baseConfigs = configs.filter((c) => c.multiplier <= 1);
  const byMult = new Map<number, ParsedSubscriptionConfig[]>();
  for (const cfg of configs) {
    if (cfg.multiplier <= 1) continue;
    const list = byMult.get(cfg.multiplier) ?? [];
    list.push(cfg);
    byMult.set(cfg.multiplier, list);
  }

  const baseLabels = compactConfigLabels(baseConfigs.map((c) => c.name), 8);
  const multiplierGroups: MultiplierGroupSummary[] = Array.from(byMult.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([multiplier, list]) => ({
      multiplier,
      extraPercent: Math.max(0, Math.round((multiplier - 1) * 100)),
      count: list.length,
      labels: compactConfigLabels(list.map((c) => c.name), 8),
    }));

  const htmlLines: string[] = [];
  const plainLines: string[] = [];

  if (configs.length > 0) {
    htmlLines.push(`📋 <b>راهنمای کانفیگ‌های اشتراک شما (${configs.length} کانفیگ فعال):</b>`);
    plainLines.push(`راهنمای کانفیگ‌های اشتراک شما (${configs.length} کانفیگ فعال):`);

    if (multiplierGroups.length > 0) {
      if (baseConfigs.length > 0) {
        const listStr = baseLabels.join(' ، ');
        htmlLines.push(
          `• <b>عادی بدون ضریب (${baseConfigs.length} مورد — نرخ پایه ۱×):</b> ${escapeHtml(listStr)}`,
        );
        plainLines.push(
          `• عادی بدون ضریب (${baseConfigs.length} مورد — نرخ پایه ۱×): ${listStr}`,
        );
      }

      for (const grp of multiplierGroups) {
        const listStr = grp.labels.join(' ، ');
        const extraDesc =
          grp.extraPercent > 0 ? ` — ${grp.extraPercent}٪ مصرف بیشتر` : '';
        htmlLines.push(
          `• <b>تونل ضریب ${grp.multiplier}× (${grp.count} مورد${extraDesc}):</b> ${escapeHtml(listStr)}`,
        );
        plainLines.push(
          `• تونل ضریب ${grp.multiplier}× (${grp.count} مورد${extraDesc}): ${listStr}`,
        );
      }

      const exampleMult = multiplierGroups[0]!;
      const warningPlain =
        `⚠️ توجه: فقط کانفیگ‌های بدون ضریب (یا x1) با نرخ اصلی حجم شما محاسبه می‌شوند؛ استفاده از کانفیگ‌های تونل دارای علامت ضریب (مثل x${exampleMult.multiplier}) معادل ${exampleMult.extraPercent}٪ حجم بیشتری مصرف می‌کند.`;
      htmlLines.push(escapeHtml(warningPlain));
      plainLines.push(warningPlain);
    } else {
      const sampleStr =
        baseConfigs.length <= 6
          ? ` (${baseLabels.join(' ، ')})`
          : '';
      htmlLines.push(
        `• همه کانفیگ‌های این اشتراک بدون ضریب اضافه (نرخ پایه ۱×) محاسبه می‌شوند${escapeHtml(sampleStr)}.`,
      );
      plainLines.push(
        `• همه کانفیگ‌های این اشتراک بدون ضریب اضافه (نرخ پایه ۱×) محاسبه می‌شوند${sampleStr}.`,
      );
    }
  }

  if (custom) {
    htmlLines.push(`ℹ️ ${escapeHtml(custom)}`);
    plainLines.push(`ℹ️ ${custom}`);
  }

  return {
    totalCount: configs.length,
    baseCount: baseConfigs.length,
    baseLabels,
    multiplierGroups,
    customNoticeFa: custom,
    noticeHtml: htmlLines.length > 0 ? htmlLines.join('\n') : null,
    noticeText: plainLines.length > 0 ? plainLines.join('\n') : null,
  };
}

interface CacheEntry {
  expiresAt: number;
  configs: ParsedSubscriptionConfig[];
}

const INSPECT_CACHE = new Map<string, CacheEntry>();
const INSPECT_CACHE_TTL_MS = 60_000;
const INSPECT_CACHE_MAX_ENTRIES = 100;

async function fetchSubscriptionConfigs(
  subscriptionUrl: string,
  opts: {
    urlPolicy?: SafeProviderUrlOptions;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ParsedSubscriptionConfig[]> {
  const cached = INSPECT_CACHE.get(subscriptionUrl);
  if (cached && cached.expiresAt > Date.now() && !opts.fetchImpl) {
    return cached.configs;
  }

  const timeoutMs = Math.max(1000, Math.min(10_000, opts.timeoutMs ?? 2500));
  const policy: SafeProviderUrlOptions = opts.fetchImpl
    ? { ...opts.urlPolicy, fetchImpl: opts.fetchImpl }
    : (opts.urlPolicy ?? {});

  for (const ua of ['v2rayN/6.0', 'Happ/1.0']) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
    let reachedServer = false;
    try {
      const res = await safeFetchWithRedirectGuard(
        subscriptionUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'text/plain, application/json, */*',
            'User-Agent': ua,
          },
          signal: ctrl.signal,
        },
        3,
        policy,
      );
      reachedServer = true;
      if (!res.ok) continue;
      const body = (await res.text()).slice(0, 512 * 1024);
      const configs = parseSubscriptionPayload(body);
      if (configs.length > 0) {
        if (!opts.fetchImpl) {
          if (INSPECT_CACHE.size >= INSPECT_CACHE_MAX_ENTRIES) {
            const oldestKey = INSPECT_CACHE.keys().next().value;
            if (oldestKey) INSPECT_CACHE.delete(oldestKey);
          }
          INSPECT_CACHE.set(subscriptionUrl, {
            expiresAt: Date.now() + INSPECT_CACHE_TTL_MS,
            configs,
          });
        }
        return configs;
      }
    } catch {
      // Non-fatal: delivery must still succeed even if subscription link inspection fails or times out.
      // Break immediately on DNS/network/timeout failure instead of waiting a second timeout on another UA.
      if (!reachedServer) break;
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

export async function inspectSubscriptionConfigs(
  subscriptionUrl: string,
  opts: {
    customNoticeFa?: string | null;
    urlPolicy?: SafeProviderUrlOptions;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<SubscriptionConfigSummary> {
  let configs: ParsedSubscriptionConfig[] = [];
  if (/^https?:\/\//i.test(subscriptionUrl.trim())) {
    configs = await fetchSubscriptionConfigs(subscriptionUrl.trim(), opts);
  }
  return summarizeParsedConfigs(configs, opts.customNoticeFa);
}
