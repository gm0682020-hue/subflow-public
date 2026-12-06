import { z } from 'zod';
import {
  resolveEndpointPath,
  safeFetchWithRedirectGuard,
  sanitizeExtraHeaders,
  type SafeProviderUrlOptions,
} from '../http-helpers.js';
import type { ExecuteEndpointResult } from '../custom-http/client.js';
import {
  sanaeiClientDetailSchema,
  sanaeiClientTrafficSchema,
  sanaeiClientUsageHistorySchema,
  sanaeiEnvelopeSchema,
  sanaeiHwidDeviceSchema,
  sanaeiInboundOptionSchema,
  sanaeiInboundSchema,
  sanaeiPagedClientsSchema,
  sanaeiPanelSettingsSchema,
  sanaeiServerStatusSchema,
  type SanaeiClientDetail,
  type SanaeiClientTraffic,
  type SanaeiClientUsageHistory,
  type SanaeiHwidDevice,
  type SanaeiInbound,
  type SanaeiInboundOption,
  type SanaeiPagedClients,
  type SanaeiPanelSettings,
  type SanaeiServerStatus,
} from './schemas.js';

export function normalizeSanaeiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const cleanedPath = parsed.pathname
      .replace(/\/+$/, '')
      .replace(/\/panel(?:\/(?:inbounds|settings|clients|xray|overview))?\/?$/i, '');
    return `${parsed.origin}${cleanedPath}`.replace(/\/+$/, '');
  } catch {
    return trimmed
      .replace(/\/+$/, '')
      .replace(/\/panel(?:\/(?:inbounds|settings|clients|xray|overview))?\/?$/i, '')
      .replace(/\/+$/, '');
  }
}

export class SanaeiApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SanaeiApiError';
    this.status = status;
  }
}

export interface SanaeiAddClientPayload {
  client: {
    email: string;
    subId?: string;
    id?: string;
    totalGB: number;
    expiryTime: number;
    limitIp?: number;
    limitHwid?: number;
    reset?: number;
    group?: string;
    tgId?: number | string;
    comment?: string;
    enable: boolean;
    flow?: string;
  };
  inboundIds: number[];
}

export interface ISanaeiClient {
  setTimeoutMs?(ms: number): void;
  getServerStatus(): Promise<SanaeiServerStatus>;
  listInbounds(): Promise<SanaeiInbound[]>;
  listInboundOptions?(): Promise<SanaeiInboundOption[]>;
  getPanelSettings?(): Promise<SanaeiPanelSettings | null>;
  getClientsPagedSummary(): Promise<SanaeiPagedClients | null>;
  getOnlineEmails(): Promise<string[]>;
  getClientByEmail(email: string): Promise<SanaeiClientDetail | null>;
  getClientTraffic(email: string): Promise<SanaeiClientTraffic | null>;
  addClient(payload: SanaeiAddClientPayload): Promise<void>;
  updateClient(email: string, patch: Record<string, unknown>): Promise<void>;
  bulkEnable(emails: string[]): Promise<void>;
  bulkDisable(emails: string[]): Promise<void>;
  resetClientTraffic(email: string): Promise<void>;
  getSubLinks(subId: string): Promise<string[]>;
  getClientLinks(email: string): Promise<string[]>;
  getClientIps?(email: string): Promise<string[]>;
  clearClientIps?(email: string): Promise<void>;
  listClientHwids?(email: string): Promise<SanaeiHwidDevice[]>;
  setClientHwidBlocked?(email: string, deviceId: string | number, blocked: boolean): Promise<void>;
  deleteClientHwid?(email: string, deviceId: string | number): Promise<void>;
  clearClientHwids?(email: string): Promise<void>;
  getClientUsageHistory?(email: string): Promise<SanaeiClientUsageHistory | null>;
  attachClientInbounds?(email: string, inboundIds: number[]): Promise<void>;
  detachClientInbounds?(email: string, inboundIds: number[]): Promise<void>;
  restartXrayService?(): Promise<void>;
  backupToTelegramBot?(): Promise<void>;
}

export class SanaeiClient implements ISanaeiClient {
  private readonly baseUrl: string;
  private readonly apiToken?: string;
  private readonly username?: string;
  private readonly password?: string;
  private readonly urlPolicy?: SafeProviderUrlOptions;
  private timeoutMs: number;
  private cookieJar = new Map<string, string>();
  private csrfToken?: string;
  private loginInFlight: Promise<void> | null = null;

  constructor(opts: {
    baseUrl: string;
    apiToken?: string;
    username?: string;
    password?: string;
    timeoutMs?: number;
    urlPolicy?: SafeProviderUrlOptions;
  }) {
    this.baseUrl = normalizeSanaeiBaseUrl(opts.baseUrl);
    this.apiToken = opts.apiToken?.trim() || undefined;
    this.username = opts.username?.trim() || undefined;
    this.password = opts.password || undefined;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.urlPolicy = opts.urlPolicy;
  }

  setTimeoutMs(ms: number): void {
    this.timeoutMs = Math.max(2000, Math.min(60_000, Math.trunc(ms)));
  }

  private buildCookieHeader(): string {
    return Array.from(this.cookieJar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private captureCookies(res: Response): void {
    const headersObj = res.headers as Headers & { getSetCookie?: () => string[] };
    const rawCookies =
      typeof headersObj.getSetCookie === 'function'
        ? headersObj.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];
    for (const raw of rawCookies) {
      const pair = raw.split(';')[0]?.trim();
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        const name = pair.slice(0, eqIdx).trim();
        const val = pair.slice(eqIdx + 1).trim();
        this.cookieJar.set(name, val);
      }
    }
  }

  private async fetchCsrfToken(): Promise<void> {
    if (this.apiToken || this.cookieJar.size === 0) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), Math.min(this.timeoutMs, 6000));
    try {
      const res = await safeFetchWithRedirectGuard(
        `${this.baseUrl}/csrf-token`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: this.buildCookieHeader(),
          },
          signal: ctrl.signal,
        },
        3,
        this.urlPolicy,
      );
      this.captureCookies(res);
      if (!res.ok) return;
      const hdrTok = res.headers.get('x-csrf-token')?.trim();
      if (hdrTok) {
        this.csrfToken = hdrTok;
      }
      const raw = await res.text();
      try {
        const rawJson = JSON.parse(raw) as Record<string, unknown>;
        if (typeof rawJson?.csrfToken === 'string' && rawJson.csrfToken.trim()) {
          this.csrfToken = rawJson.csrfToken.trim();
          return;
        }
        const env = sanaeiEnvelopeSchema.parse(rawJson);
        if (env.success) {
          if (typeof env.obj === 'string' && env.obj.trim()) {
            this.csrfToken = env.obj.trim();
          } else if (env.obj && typeof env.obj === 'object') {
            const objRec = env.obj as Record<string, unknown>;
            const tok =
              (typeof objRec.csrfToken === 'string' && objRec.csrfToken) ||
              (typeof objRec.token === 'string' && objRec.token) ||
              '';
            if (tok.trim()) {
              this.csrfToken = tok.trim();
            }
          }
        }
      } catch {
        // Older 3x-ui versions without /csrf-token
      }
    } catch {
      // Optional for legacy cookie sessions
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureSessionCookie(forceRefresh = false): Promise<void> {
    if (this.apiToken && !forceRefresh) return;
    if (!forceRefresh && this.cookieJar.size > 0) return;
    if (!this.username || !this.password) {
      if (!this.apiToken) {
        throw new SanaeiApiError(401, 'Sanaei credentials missing (apiToken or username/password required)');
      }
      return;
    }
    if (this.loginInFlight) {
      await this.loginInFlight;
      return;
    }

    this.loginInFlight = (async () => {
      this.cookieJar.clear();
      this.csrfToken = undefined;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), this.timeoutMs);
      try {
        const res = await safeFetchWithRedirectGuard(
          `${this.baseUrl}${this.ep('login', '/login')}`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...this.extraHeaders,
            },
            body: JSON.stringify({
              username: this.username,
              password: this.password,
            }),
            signal: ctrl.signal,
          },
          3,
          this.urlPolicy,
        );
        this.captureCookies(res);
        const text = await res.text();
        let parsed: z.infer<typeof sanaeiEnvelopeSchema> | null = null;
        try {
          parsed = sanaeiEnvelopeSchema.parse(JSON.parse(text));
        } catch {
          parsed = null;
        }
        if (!res.ok || !parsed?.success) {
          throw new SanaeiApiError(
            res.status === 200 ? 401 : res.status,
            parsed?.msg || `Sanaei login failed (HTTP ${res.status})`,
          );
        }
        await this.fetchCsrfToken();
      } finally {
        clearTimeout(timer);
        this.loginInFlight = null;
      }
    })();

    await this.loginInFlight;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    apiPath: string,
    objSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
    opts?: { body?: unknown; allowNullObj?: boolean; retryAuth?: boolean },
  ): Promise<T> {
    await this.ensureSessionCookie(false);

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.extraHeaders,
    };
    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    } else if (this.cookieJar.size > 0) {
      headers.Cookie = this.buildCookieHeader();
      if (method !== 'GET' && this.csrfToken) {
        headers['X-CSRF-Token'] = this.csrfToken;
      }
    }
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), this.timeoutMs);
    let res: Response;
    let rawText: string;
    try {
      res = await safeFetchWithRedirectGuard(
        `${this.baseUrl}${apiPath}`,
        {
          method,
          headers,
          body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal: ctrl.signal,
        },
        3,
        this.urlPolicy,
      );
      this.captureCookies(res);
      rawText = await res.text();
    } finally {
      clearTimeout(timer);
    }

    const canRetrySession =
      !opts?.retryAuth && Boolean(this.username && this.password) && !this.apiToken;

    if (res.status === 401 || res.status === 403) {
      if (canRetrySession) {
        await this.ensureSessionCookie(true);
        return this.request(method, apiPath, objSchema, { ...opts, retryAuth: true });
      }
      throw new SanaeiApiError(res.status, `Sanaei auth failed (${res.status})`);
    }

    let envelope: z.infer<typeof sanaeiEnvelopeSchema>;
    try {
      envelope = sanaeiEnvelopeSchema.parse(JSON.parse(rawText));
    } catch {
      if (canRetrySession && /<html|login|csrf/i.test(rawText)) {
        await this.ensureSessionCookie(true);
        return this.request(method, apiPath, objSchema, { ...opts, retryAuth: true });
      }
      throw new SanaeiApiError(res.ok ? 502 : res.status, `Sanaei invalid response on ${apiPath}`);
    }

    if (!res.ok || !envelope.success) {
      const msg = envelope.msg || `Sanaei error ${res.status}`;
      if (canRetrySession && /auth|login|session|unauthorized|expired|csrf/i.test(msg)) {
        await this.ensureSessionCookie(true);
        return this.request(method, apiPath, objSchema, { ...opts, retryAuth: true });
      }
      const inferredStatus =
        res.status !== 200
          ? res.status
          : /not found|missing|does not exist/i.test(msg)
            ? 404
            : /duplicate|already|exists|unique|taken/i.test(msg)
              ? 409
              : 400;
      throw new SanaeiApiError(inferredStatus, msg);
    }

    if (opts?.allowNullObj && (envelope.obj === null || envelope.obj === undefined)) {
      return null as T;
    }

    return objSchema.parse(envelope.obj);
  }

  async getServerStatus(): Promise<SanaeiServerStatus> {
    return this.request('GET', this.ep('status', '/panel/api/server/status'), sanaeiServerStatusSchema);
  }

  async listInbounds(): Promise<SanaeiInbound[]> {
    const res = await this.request(
      'GET',
      this.ep('inboundsList', '/panel/api/inbounds/list'),
      z.array(sanaeiInboundSchema).nullable(),
      { allowNullObj: true },
    );
    return res ?? [];
  }

  async listInboundOptions(): Promise<SanaeiInboundOption[]> {
    try {
      const res = await this.request(
        'GET',
        this.ep('inboundsOptions', '/panel/api/inbounds/options'),
        z.array(sanaeiInboundOptionSchema).nullable(),
        { allowNullObj: true },
      );
      return res ?? [];
    } catch (err) {
      if (err instanceof SanaeiApiError && (err.status === 404 || err.status === 405)) {
        const legacy = await this.listInbounds();
        return legacy.map((ib) => ({
          id: ib.id,
          enable: ib.enable,
          remark: ib.remark,
          tag: ib.tag,
          port: ib.port,
          protocol: ib.protocol,
          tlsFlowCapable: ib.protocol === 'vless',
          ssMethod: '',
        }));
      }
      throw err;
    }
  }

  async getPanelSettings(): Promise<SanaeiPanelSettings | null> {
    try {
      return await this.request(
        'POST',
        this.ep('settings', '/panel/api/setting/all'),
        sanaeiPanelSettingsSchema.nullable(),
        { allowNullObj: true },
      );
    } catch {
      return null;
    }
  }

  async getClientsPagedSummary(): Promise<SanaeiPagedClients | null> {
    try {
      return await this.request(
        'GET',
        this.ep('clientsPaged', '/panel/api/clients/list/paged?page=1&pageSize=1'),
        sanaeiPagedClientsSchema.nullable(),
        { allowNullObj: true },
      );
    } catch {
      return null;
    }
  }

  async getOnlineEmails(): Promise<string[]> {
    try {
      const arr = await this.request(
        'POST',
        this.ep('onlines', '/panel/api/clients/onlines'),
        z.array(z.string()).nullable(),
        { allowNullObj: true },
      );
      return arr ?? [];
    } catch {
      return [];
    }
  }

  async getClientByEmail(email: string): Promise<SanaeiClientDetail | null> {
    try {
      const raw = await this.request(
        'GET',
        this.ep('clientGet', '/panel/api/clients/get/{{email}}', { email }),
        z.unknown().nullable(),
        { allowNullObj: true },
      );
      if (!raw || typeof raw !== 'object') return null;
      if ('client' in raw) {
        return sanaeiClientDetailSchema.parse(raw);
      }
      if ('email' in raw) {
        return sanaeiClientDetailSchema.parse({ client: raw, inboundIds: [] });
      }
      return null;
    } catch (err) {
      if (err instanceof SanaeiApiError && err.status === 404) return null;
      throw err;
    }
  }

  async getClientTraffic(email: string): Promise<SanaeiClientTraffic | null> {
    try {
      return await this.request(
        'GET',
        this.ep('clientTraffic', '/panel/api/clients/traffic/{{email}}', { email }),
        sanaeiClientTrafficSchema.nullable(),
        { allowNullObj: true },
      );
    } catch (err) {
      if (err instanceof SanaeiApiError && err.status === 404) return null;
      throw err;
    }
  }

  async addClient(payload: SanaeiAddClientPayload): Promise<void> {
    await this.request('POST', this.ep('clientAdd', '/panel/api/clients/add'), z.unknown().nullable(), {
      body: payload,
      allowNullObj: true,
    });
  }

  async updateClient(email: string, patch: Record<string, unknown>): Promise<void> {
    await this.request(
      'POST',
      this.ep('clientUpdate', '/panel/api/clients/update/{{email}}', { email }),
      z.unknown().nullable(),
      { body: patch, allowNullObj: true },
    );
  }

  async bulkEnable(emails: string[]): Promise<void> {
    await this.request('POST', this.ep('bulkEnable', '/panel/api/clients/bulkEnable'), z.unknown().nullable(), {
      body: { emails },
      allowNullObj: true,
    });
  }

  async bulkDisable(emails: string[]): Promise<void> {
    await this.request('POST', this.ep('bulkDisable', '/panel/api/clients/bulkDisable'), z.unknown().nullable(), {
      body: { emails },
      allowNullObj: true,
    });
  }

  async resetClientTraffic(email: string): Promise<void> {
    await this.request(
      'POST',
      this.ep('resetTraffic', '/panel/api/clients/resetTraffic/{{email}}', { email }),
      z.unknown().nullable(),
      { allowNullObj: true },
    );
  }

  async getSubLinks(subId: string): Promise<string[]> {
    try {
      const res = await this.request(
        'GET',
        this.ep('subLinks', '/panel/api/clients/subLinks/{{subId}}', { subId }),
        z.array(z.string()).nullable(),
        { allowNullObj: true },
      );
      return res ?? [];
    } catch {
      return [];
    }
  }

  async getClientLinks(email: string): Promise<string[]> {
    try {
      const res = await this.request(
        'GET',
        this.ep('clientLinks', '/panel/api/clients/links/{{email}}', { email }),
        z.array(z.string()).nullable(),
        { allowNullObj: true },
      );
      return res ?? [];
    } catch {
      return [];
    }
  }

  async getClientIps(email: string): Promise<string[]> {
    try {
      const res = await this.request(
        'POST',
        `/panel/api/clients/ips/${encodeURIComponent(email)}`,
        z.array(z.string()).nullable(),
        { allowNullObj: true },
      );
      return res ?? [];
    } catch {
      return [];
    }
  }

  async clearClientIps(email: string): Promise<void> {
    await this.request(
      'POST',
      `/panel/api/clients/clearIps/${encodeURIComponent(email)}`,
      z.unknown().nullable(),
      { allowNullObj: true },
    );
  }

  async listClientHwids(email: string): Promise<SanaeiHwidDevice[]> {
    try {
      const res = await this.request(
        'POST',
        `/panel/api/clients/hwids/${encodeURIComponent(email)}`,
        z.array(sanaeiHwidDeviceSchema).nullable(),
        { allowNullObj: true },
      );
      return res ?? [];
    } catch {
      return [];
    }
  }

  async setClientHwidBlocked(email: string, deviceId: string | number, blocked: boolean): Promise<void> {
    await this.request(
      'POST',
      `/panel/api/clients/hwids/${encodeURIComponent(email)}/${encodeURIComponent(String(deviceId))}/block`,
      z.unknown().nullable(),
      { body: { blocked }, allowNullObj: true },
    );
  }

  async deleteClientHwid(email: string, deviceId: string | number): Promise<void> {
    await this.request(
      'DELETE',
      `/panel/api/clients/hwids/${encodeURIComponent(email)}/${encodeURIComponent(String(deviceId))}`,
      z.unknown().nullable(),
      { allowNullObj: true },
    );
  }

  async clearClientHwids(email: string): Promise<void> {
    await this.request(
      'DELETE',
      `/panel/api/clients/hwids/${encodeURIComponent(email)}`,
      z.unknown().nullable(),
      { allowNullObj: true },
    );
  }

  async getClientUsageHistory(email: string): Promise<SanaeiClientUsageHistory | null> {
    try {
      return await this.request(
        'GET',
        `/panel/api/clients/usageHistory/${encodeURIComponent(email)}`,
        sanaeiClientUsageHistorySchema.nullable(),
        { allowNullObj: true },
      );
    } catch {
      return null;
    }
  }

  async attachClientInbounds(email: string, inboundIds: number[]): Promise<void> {
    await this.request(
      'POST',
      `/panel/api/clients/${encodeURIComponent(email)}/attach`,
      z.unknown().nullable(),
      { body: { inboundIds }, allowNullObj: true },
    );
  }

  async detachClientInbounds(email: string, inboundIds: number[]): Promise<void> {
    await this.request(
      'POST',
      `/panel/api/clients/${encodeURIComponent(email)}/detach`,
      z.unknown().nullable(),
      { body: { inboundIds }, allowNullObj: true },
    );
  }

  async restartXrayService(): Promise<void> {
    await this.request('POST', '/panel/api/server/restartXrayService', z.unknown().nullable(), {
      allowNullObj: true,
    });
  }

  async backupToTelegramBot(): Promise<void> {
    await this.request('POST', '/panel/api/backuptotgbot', z.unknown().nullable(), {
      allowNullObj: true,
    });
  }

  private extraHeaders: Record<string, string> = {};
  private endpointOverrides: Record<string, string> = {};

  setCustomOverrides(opts: {
    extraHeaders?: Record<string, string>;
    endpoints?: Record<string, string>;
  }): void {
    this.extraHeaders = sanitizeExtraHeaders(opts.extraHeaders);
    this.endpointOverrides = opts.endpoints ?? {};
  }

  private ep(key: string, defaultPath: string, vars?: Record<string, string | number>): string {
    return resolveEndpointPath(this.endpointOverrides, key, defaultPath, vars);
  }

  async executeRawEndpoint(input: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    query?: Record<string, string | number | boolean>;
    headers?: Record<string, string>;
    body?: unknown;
  }): Promise<ExecuteEndpointResult> {
    await this.ensureSessionCookie(false);
    const relPath = resolveEndpointPath(undefined, 'raw', input.path);
    const url = new URL(`${this.baseUrl}${relPath}`);
    if (input.query) {
      for (const [k, v] of Object.entries(input.query)) {
        url.searchParams.set(k, String(v));
      }
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.extraHeaders,
      ...sanitizeExtraHeaders(input.headers),
    };
    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    } else if (this.cookieJar.size > 0) {
      headers.Cookie = this.buildCookieHeader();
      if (input.method !== 'GET' && this.csrfToken) {
        headers['X-CSRF-Token'] = this.csrfToken;
      }
    }
    let encodedBody: string | undefined;
    if (input.body !== undefined && input.method !== 'GET') {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      encodedBody = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
    }
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), this.timeoutMs);
    let res: Response;
    let rawText: string;
    try {
      res = await safeFetchWithRedirectGuard(
        url.toString(),
        {
          method: input.method,
          headers,
          body: encodedBody,
          signal: ctrl.signal,
        },
        3,
        this.urlPolicy,
      );
      this.captureCookies(res);
      rawText = await res.text();
    } finally {
      clearTimeout(timer);
    }
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (k.toLowerCase() !== 'set-cookie') responseHeaders[k] = v;
    });
    let parsedBody: unknown = null;
    if (rawText) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = rawText;
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: Math.max(0, Date.now() - started),
      headers: responseHeaders,
      body: parsedBody,
      rawText: rawText.slice(0, 65536),
    };
  }
}
