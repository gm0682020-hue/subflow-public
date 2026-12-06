import { z } from 'zod';
import {
  resolveEndpointPath,
  safeFetchWithRedirectGuard,
  sanitizeExtraHeaders,
  type SafeProviderUrlOptions,
} from '../http-helpers.js';
import type { ExecuteEndpointResult } from '../custom-http/client.js';
import type { ExecutePanelEndpointInput } from '../custom-http/schemas.js';
import {
  pasargadAdminDetailsSchema,
  pasargadErrorSchema,
  pasargadGroupsSimpleSchema,
  pasargadUserCreateRequestSchema,
  pasargadUserModifyRequestSchema,
  pasargadUserResponseSchema,
  pasargadUsersListResponseSchema,
  type PasarGuardAdminDetails,
  type PasarGuardUserCreateInput,
  type PasarGuardUserModifyInput,
  type PasarGuardUserResponse,
} from './schemas.js';

export class PasarGuardApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(`PasarGuard API error (${status}): ${message}`);
    this.name = 'PasarGuardApiError';
    this.status = status;
  }
}

export interface IPasarGuardClient {
  getCurrentAdmin(): Promise<PasarGuardAdminDetails>;
  listGroupsSimple(): Promise<Array<{ id: number; name: string }>>;
  createUser(input: PasarGuardUserCreateInput): Promise<PasarGuardUserResponse>;
  getUserById(userId: number): Promise<PasarGuardUserResponse | null>;
  getUserByUsername(username: string): Promise<PasarGuardUserResponse | null>;
  listUsers(params?: {
    search?: string;
    limit?: number;
    offset?: number;
    load_sub?: boolean;
  }): Promise<{ users: PasarGuardUserResponse[]; total: number }>;
  modifyUserById(userId: number, input: PasarGuardUserModifyInput): Promise<PasarGuardUserResponse>;
  resetUserUsageById(userId: number): Promise<PasarGuardUserResponse>;
  setUserDisabledById(userId: number, disabled: boolean): Promise<PasarGuardUserResponse>;
}

export class PasarGuardClient implements IPasarGuardClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private timeoutMs: number;
  private readonly urlPolicy?: SafeProviderUrlOptions;

  constructor(opts: {
    baseUrl: string;
    apiKey: string;
    timeoutMs?: number;
    urlPolicy?: SafeProviderUrlOptions;
  }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.urlPolicy = opts.urlPolicy;
  }

  setTimeoutMs(ms: number): void {
    this.timeoutMs = Math.max(2000, Math.min(60_000, Math.trunc(ms)));
  }

  private authHeaders(useBearer = false): Record<string, string> {
    const tok = this.apiKey.trim();
    if (/^bearer\s+/i.test(tok)) {
      return { Authorization: tok };
    }
    if (useBearer) {
      return { Authorization: `Bearer ${tok}` };
    }
    return { 'X-API-Key': tok };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    opts?: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      retriedBearer?: boolean;
    },
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (opts?.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v !== undefined && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const res = await safeFetchWithRedirectGuard(
      url.toString(),
      {
        method,
        headers: {
          ...this.extraHeaders,
          ...this.authHeaders(Boolean(opts?.retriedBearer)),
          Accept: 'application/json',
          ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      },
      3,
      this.urlPolicy,
    );

    if (
      res.status === 401 &&
      !opts?.retriedBearer &&
      !/^bearer\s+/i.test(this.apiKey.trim()) &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(this.apiKey.trim())
    ) {
      return this.request(method, path, schema, { ...opts, retriedBearer: true });
    }

    const contentType = res.headers.get('content-type') ?? '';
    const rawText = await res.text();
    let parsedBody: unknown = rawText;
    if (contentType.includes('application/json') && rawText.length > 0) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = rawText;
      }
    }

    if (!res.ok) {
      const errObj = pasargadErrorSchema.safeParse(parsedBody);
      const detail = errObj.success
        ? typeof errObj.data.detail === 'string'
          ? errObj.data.detail
          : JSON.stringify(errObj.data.detail)
        : typeof parsedBody === 'string' && parsedBody.trim()
          ? parsedBody.trim()
          : res.statusText;
      throw new PasarGuardApiError(res.status, detail);
    }

    return schema.parse(parsedBody);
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

  async executeRawEndpoint(input: ExecutePanelEndpointInput): Promise<ExecuteEndpointResult> {
    const relPath = resolveEndpointPath(undefined, 'raw', input.path);
    const url = new URL(`${this.baseUrl}${relPath}`);
    if (input.query) {
      for (const [k, v] of Object.entries(input.query)) {
        url.searchParams.set(k, String(v));
      }
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.authHeaders(),
      ...this.extraHeaders,
      ...sanitizeExtraHeaders(input.headers),
    };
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

  getCurrentAdmin(): Promise<PasarGuardAdminDetails> {
    return this.request('GET', this.ep('health', '/api/admin'), pasargadAdminDetailsSchema);
  }

  async listGroupsSimple(): Promise<Array<{ id: number; name: string }>> {
    const res = await this.request('GET', this.ep('groups', '/api/groups/simple'), pasargadGroupsSimpleSchema, {
      query: { all: true },
    });
    return res.groups;
  }

  createUser(input: PasarGuardUserCreateInput): Promise<PasarGuardUserResponse> {
    const body = pasargadUserCreateRequestSchema.parse(input);
    return this.request('POST', this.ep('create', '/api/user'), pasargadUserResponseSchema, { body });
  }

  async getUserById(userId: number): Promise<PasarGuardUserResponse | null> {
    try {
      return await this.request(
        'GET',
        this.ep('getById', '/api/user/by-id/{{id}}', { id: userId }),
        pasargadUserResponseSchema,
      );
    } catch (err) {
      if (err instanceof PasarGuardApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async getUserByUsername(username: string): Promise<PasarGuardUserResponse | null> {
    try {
      return await this.request(
        'GET',
        this.ep('getByUsername', '/api/user/by-username/{{username}}', { username }),
        pasargadUserResponseSchema,
      );
    } catch (err) {
      if (err instanceof PasarGuardApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  listUsers(params?: {
    search?: string;
    limit?: number;
    offset?: number;
    load_sub?: boolean;
  }): Promise<{ users: PasarGuardUserResponse[]; total: number }> {
    return this.request('GET', this.ep('list', '/api/users'), pasargadUsersListResponseSchema, {
      query: { load_sub: true, ...params },
    });
  }

  modifyUserById(
    userId: number,
    input: PasarGuardUserModifyInput,
  ): Promise<PasarGuardUserResponse> {
    const body = pasargadUserModifyRequestSchema.parse(input);
    return this.request(
      'PUT',
      this.ep('update', '/api/user/by-id/{{id}}', { id: userId }),
      pasargadUserResponseSchema,
      { body },
    );
  }

  resetUserUsageById(userId: number): Promise<PasarGuardUserResponse> {
    return this.request(
      'POST',
      this.ep('reset', '/api/user/by-id/{{id}}/reset', { id: userId }),
      pasargadUserResponseSchema,
    );
  }

  setUserDisabledById(userId: number, disabled: boolean): Promise<PasarGuardUserResponse> {
    return this.request(
      'PUT',
      this.ep('disabled', '/api/user/by-id/{{id}}/disabled', { id: userId }),
      pasargadUserResponseSchema,
      { body: { disabled } },
    );
  }
}
