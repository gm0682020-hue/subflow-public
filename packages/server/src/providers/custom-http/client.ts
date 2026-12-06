import type { z } from 'zod';
import {
  extractDotPath,
  resolveEndpointPath,
  safeFetchWithRedirectGuard,
  sanitizeExtraHeaders,
  substituteJsonBodyTemplate,
  substitutePathTemplate,
  type SafeProviderUrlOptions,
} from '../http-helpers.js';
import {
  customHttpConfigSchema,
  type CustomHttpConfig,
  type CustomHttpEndpointSpec,
  type ExecutePanelEndpointInput,
} from './schemas.js';

export class CustomHttpApiError extends Error {
  readonly status: number;
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'CustomHttpApiError';
    this.status = status;
    this.body = body;
  }
}

export interface CustomHttpClientConfig {
  baseUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
  extraHeaders?: Record<string, string>;
  customHttp?: z.input<typeof customHttpConfigSchema>;
  timeoutMs?: number;
  urlPolicy?: SafeProviderUrlOptions;
}

export interface ExecuteEndpointResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  headers: Record<string, string>;
  body: unknown;
  rawText: string;
}

export interface ICustomHttpClient {
  readonly config: CustomHttpConfig;
  readonly baseUrl: string;
  setTimeoutMs(ms: number): void;
  callEndpoint(
    spec: CustomHttpEndpointSpec,
    vars?: Record<string, unknown>,
  ): Promise<unknown>;
  executeRawEndpoint(input: ExecutePanelEndpointInput): Promise<ExecuteEndpointResult>;
}

export class CustomHttpClient implements ICustomHttpClient {
  readonly baseUrl: string;
  readonly config: CustomHttpConfig;
  private readonly apiKey: string;
  private readonly username: string;
  private readonly password: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly urlPolicy?: SafeProviderUrlOptions;
  private timeoutMs: number;
  private cookieJar = new Map<string, string>();
  private csrfToken?: string;
  private sessionToken?: string;
  private loginInFlight: Promise<void> | null = null;

  constructor(opts: CustomHttpClientConfig) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.config = customHttpConfigSchema.parse(opts.customHttp ?? {});
    this.apiKey = (opts.apiKey ?? '').trim();
    this.username = (opts.username ?? '').trim();
    this.password = opts.password ?? '';
    this.extraHeaders = sanitizeExtraHeaders(opts.extraHeaders);
    this.timeoutMs = opts.timeoutMs ?? this.config.timeoutMs ?? 12000;
    const customHdr = this.config.authHeaderName?.trim();
    this.urlPolicy = opts.urlPolicy
      ? {
          ...opts.urlPolicy,
          ...(customHdr
            ? {
                extraSensitiveHeaders: [
                  ...(opts.urlPolicy.extraSensitiveHeaders ?? []),
                  customHdr,
                ],
              }
            : {}),
        }
      : customHdr
        ? { extraSensitiveHeaders: [customHdr] }
        : undefined;
  }

  setTimeoutMs(ms: number): void {
    this.timeoutMs = ms;
  }

  private captureCookies(res: Response): void {
    const hdrs = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies: string[] =
      typeof hdrs.getSetCookie === 'function'
        ? hdrs.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (name && val) {
        this.cookieJar.set(name, val);
      }
    }
    const nextCsrf = res.headers.get('x-csrf-token')?.trim();
    if (nextCsrf) {
      this.csrfToken = nextCsrf;
    }
  }

  private buildCookieHeader(): string {
    return Array.from(this.cookieJar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private async ensureAuth(forceRefresh = false): Promise<void> {
    const mode = this.config.authMode;
    if (mode !== 'cookie_login' && mode !== 'token_login') return;
    if (!forceRefresh && mode === 'cookie_login' && this.cookieJar.size > 0) return;
    if (!forceRefresh && mode === 'token_login' && this.sessionToken) return;
    if (!this.username || !this.password) {
      throw new CustomHttpApiError(401, 'Username and password required for login auth mode');
    }
    if (this.loginInFlight) {
      await this.loginInFlight;
      return;
    }

    const loginCfg = this.config.login ?? {
      path: '/login',
      usernameField: 'username',
      passwordField: 'password',
      tokenPath: 'token',
    };

    this.loginInFlight = (async () => {
      this.cookieJar.clear();
      this.sessionToken = undefined;
      this.csrfToken = undefined;
      const ctrl = new AbortController();
      const timer = setTimeout(
        () => ctrl.abort(new DOMException('Timeout', 'TimeoutError')),
        this.timeoutMs,
      );
      try {
        const loginPath = resolveEndpointPath(undefined, 'login', loginCfg.path);
        const res = await safeFetchWithRedirectGuard(
          `${this.baseUrl}${loginPath}`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...this.extraHeaders,
            },
            body: JSON.stringify({
              [loginCfg.usernameField]: this.username,
              [loginCfg.passwordField]: this.password,
            }),
            signal: ctrl.signal,
          },
          3,
          this.urlPolicy,
        );
        this.captureCookies(res);
        const raw = await res.text();
        let jsonBody: unknown = null;
        try {
          jsonBody = raw ? JSON.parse(raw) : null;
        } catch {
          jsonBody = null;
        }
        if (!res.ok) {
          throw new CustomHttpApiError(res.status, `Custom HTTP login failed (${res.status})`, jsonBody);
        }
        if (mode === 'token_login') {
          const candidates = [
            loginCfg.tokenPath,
            'token',
            'access_token',
            'data.token',
            'data.access_token',
            'obj.token',
          ];
          let extracted = '';
          for (const candidate of candidates) {
            const val = extractDotPath(jsonBody, candidate);
            if (typeof val === 'string' && val.trim()) {
              extracted = val.trim();
              break;
            }
          }
          if (!extracted) {
            throw new CustomHttpApiError(401, 'Login response missing auth token');
          }
          this.sessionToken = extracted;
        }
      } finally {
        clearTimeout(timer);
        this.loginInFlight = null;
      }
    })();

    await this.loginInFlight;
  }

  private applyAuthHeadersAndUrl(
    url: URL,
    headers: Record<string, string>,
    method: string,
  ): void {
    const mode = this.config.authMode;
    if (mode === 'bearer' && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    } else if (mode === 'header' && this.apiKey) {
      const hdrName = this.config.authHeaderName?.trim() || 'X-API-Key';
      headers[hdrName] = this.apiKey;
    } else if (mode === 'query' && this.apiKey) {
      const qName = this.config.authQueryParam?.trim() || 'api_key';
      url.searchParams.set(qName, this.apiKey);
    } else if (mode === 'basic' && this.username) {
      const encoded = Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64');
      headers.Authorization = `Basic ${encoded}`;
    } else if (mode === 'token_login' && this.sessionToken) {
      headers.Authorization = `Bearer ${this.sessionToken}`;
    } else if (mode === 'cookie_login' && this.cookieJar.size > 0) {
      headers.Cookie = this.buildCookieHeader();
      if (method !== 'GET' && this.csrfToken) {
        headers['X-CSRF-Token'] = this.csrfToken;
      }
    }
  }

  private async dispatch(
    input: {
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      query?: Record<string, string | number | boolean>;
      headers?: Record<string, string>;
      body?: unknown;
    },
    retryAuth = false,
  ): Promise<ExecuteEndpointResult> {
    await this.ensureAuth(false);

    const relPath = substitutePathTemplate(input.path, {});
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
    this.applyAuthHeadersAndUrl(url, headers, input.method);

    let encodedBody: string | undefined;
    if (input.body !== undefined && input.method !== 'GET') {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      encodedBody = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
    }

    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(
      () => ctrl.abort(new DOMException('Timeout', 'TimeoutError')),
      this.timeoutMs,
    );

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

    const canRefreshLogin =
      !retryAuth &&
      (this.config.authMode === 'cookie_login' || this.config.authMode === 'token_login') &&
      Boolean(this.username && this.password);

    if ((res.status === 401 || res.status === 403) && canRefreshLogin) {
      await this.ensureAuth(true);
      return this.dispatch(input, true);
    }

    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (k.toLowerCase() !== 'set-cookie') {
        responseHeaders[k] = v;
      }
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

  async executeRawEndpoint(input: ExecutePanelEndpointInput): Promise<ExecuteEndpointResult> {
    return this.dispatch({
      method: input.method,
      path: input.path,
      query: input.query,
      headers: input.headers,
      body: input.body,
    });
  }

  async callEndpoint(
    spec: CustomHttpEndpointSpec,
    vars: Record<string, unknown> = {},
  ): Promise<unknown> {
    const stringVars: Record<string, string | number | undefined> = {};
    for (const [k, v] of Object.entries(vars)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        stringVars[k] = typeof v === 'boolean' ? String(v) : v;
      }
    }
    const resolvedPath = substitutePathTemplate(spec.path, stringVars);
    const resolvedQuery: Record<string, string> = {};
    if (spec.queryParams) {
      for (const [k, rawTpl] of Object.entries(spec.queryParams)) {
        const rendered = substituteJsonBodyTemplate(rawTpl, vars);
        if (rendered !== null && rendered !== undefined && rendered !== '') {
          resolvedQuery[k] = String(rendered);
        }
      }
    }
    const resolvedBody =
      spec.bodyTemplate !== undefined ? substituteJsonBodyTemplate(spec.bodyTemplate, vars) : undefined;

    const result = await this.dispatch({
      method: spec.method,
      path: resolvedPath,
      query: Object.keys(resolvedQuery).length > 0 ? resolvedQuery : undefined,
      headers: spec.headers,
      body: resolvedBody,
    });

    if (!result.ok) {
      const msg =
        (typeof result.body === 'object' &&
          result.body !== null &&
          ('message' in result.body || 'msg' in result.body || 'detail' in result.body) &&
          String(
            (result.body as Record<string, unknown>).message ??
              (result.body as Record<string, unknown>).msg ??
              (result.body as Record<string, unknown>).detail ??
              '',
          )) ||
        result.rawText ||
        `HTTP ${result.status}`;
      throw new CustomHttpApiError(result.status, msg.slice(0, 300), result.body);
    }

    return result.body;
  }
}
