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
  adminResponseSchema,
  bulkSubscriptionsRequestSchema,
  bulkUpdateSubscriptionsRequestSchema,
  createSubscriptionRequestSchema,
  messageResponseSchema,
  paginatedResponseSchema,
  serviceResponseSchema,
  subscriptionLinksResponseSchema,
  subscriptionResponseSchema,
  validationErrorResponseSchema,
  type SolidLayerAdminResponse,
  type SolidLayerBulkUpdateInput,
  type SolidLayerCreateSubscriptionInput,
  type SolidLayerServiceResponse,
  type SolidLayerSubscription,
} from './schemas.js';

export class SolidLayerApiError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(`SolidLayer API error (${status}): ${message}`);
    this.name = 'SolidLayerApiError';
    this.status = status;
    this.details = details;
  }
}

export interface ISolidLayerClient {
  healthCheck(): Promise<{
    ok: boolean;
    admin?: SolidLayerAdminResponse;
    error?: string;
    status?: number;
    errorCode?: 'timeout' | 'auth' | 'http' | 'network';
  }>;
  listServices(): Promise<SolidLayerServiceResponse[]>;
  listSubscriptions(params?: {
    page?: number;
    limit?: number;
    search?: string;
    usernames?: string;
  }): Promise<{ items: SolidLayerSubscription[]; total: number }>;
  getSubscriptionByUsername(username: string): Promise<SolidLayerSubscription | null>;
  createSubscription(input: SolidLayerCreateSubscriptionInput): Promise<SolidLayerSubscription>;
  updateSubscription(input: SolidLayerBulkUpdateInput): Promise<SolidLayerSubscription>;
  resetSubscriptionUsage(username: string): Promise<SolidLayerSubscription>;
  enableSubscription(username: string): Promise<SolidLayerSubscription>;
  disableSubscription(username: string): Promise<SolidLayerSubscription>;
  revokeSubscription(username: string): Promise<SolidLayerSubscription>;
  getSubscriptionLinks(
    username: string,
  ): Promise<z.infer<typeof subscriptionLinksResponseSchema>>;
}

export class SolidLayerClient implements ISolidLayerClient {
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

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    opts?: { query?: Record<string, string | number | undefined>; body?: unknown },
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
          'X-API-Key': this.apiKey,
          Accept: 'application/json',
          ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      },
      3,
      this.urlPolicy,
    );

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
      const valErr = validationErrorResponseSchema.safeParse(parsedBody);
      if (valErr.success) {
        const fieldMsgs = (valErr.data.errors ?? [])
          .map((e) => (e.field ? `${e.field}: ${e.message}` : e.message))
          .join('; ');
        throw new SolidLayerApiError(
          res.status,
          fieldMsgs ? `${valErr.data.message} (${fieldMsgs})` : valErr.data.message,
          valErr.data,
        );
      }
      const msgErr = messageResponseSchema.safeParse(parsedBody);
      if (msgErr.success) {
        throw new SolidLayerApiError(res.status, msgErr.data.message, msgErr.data);
      }
      throw new SolidLayerApiError(
        res.status,
        typeof parsedBody === 'string' && parsedBody.trim() ? parsedBody.trim() : res.statusText,
      );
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
      'x-api-key': this.apiKey,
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

  async healthCheck(): Promise<{
    ok: boolean;
    admin?: SolidLayerAdminResponse;
    error?: string;
    status?: number;
    errorCode?: 'timeout' | 'auth' | 'http' | 'network';
  }> {
    try {
      const admin = await this.request('GET', this.ep('health', '/api/admins/current'), adminResponseSchema);
      return { ok: true, admin };
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return { ok: false, error: err.message, errorCode: 'timeout' };
      }
      if (err instanceof SolidLayerApiError) {
        return {
          ok: false,
          error: err.message,
          status: err.status,
          errorCode: err.status === 401 || err.status === 403 ? 'auth' : 'http',
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unknown error',
        errorCode: 'network',
      };
    }
  }

  async listServices(): Promise<SolidLayerServiceResponse[]> {
    const data = await this.request(
      'GET',
      this.ep('services', '/api/services'),
      paginatedResponseSchema(serviceResponseSchema),
      { query: { page: 1, limit: 100 } },
    );
    return data.items;
  }

  async listSubscriptions(params?: {
    page?: number;
    limit?: number;
    search?: string;
    usernames?: string;
  }): Promise<{ items: SolidLayerSubscription[]; total: number }> {
    const data = await this.request(
      'GET',
      this.ep('list', '/api/subscriptions'),
      paginatedResponseSchema(subscriptionResponseSchema),
      { query: params },
    );
    return { items: data.items, total: data.total };
  }

  async getSubscriptionByUsername(username: string): Promise<SolidLayerSubscription | null> {
    const res = await this.listSubscriptions({ usernames: username, limit: 10 });
    const target = username.trim().toLowerCase();
    return res.items.find((item) => item.username.toLowerCase() === target) ?? null;
  }

  async createSubscription(
    input: SolidLayerCreateSubscriptionInput,
  ): Promise<SolidLayerSubscription> {
    const validated = createSubscriptionRequestSchema.parse(input);
    const items = await this.request(
      'POST',
      this.ep('create', '/api/subscriptions'),
      z.array(subscriptionResponseSchema).min(1),
      { body: [validated] },
    );
    return items[0]!;
  }

  async updateSubscription(input: SolidLayerBulkUpdateInput): Promise<SolidLayerSubscription> {
    const validated = bulkUpdateSubscriptionsRequestSchema.parse(input);
    const items = await this.request(
      'PUT',
      this.ep('update', '/api/subscriptions'),
      z.array(subscriptionResponseSchema).min(1),
      { body: validated },
    );
    return items[0]!;
  }

  async resetSubscriptionUsage(username: string): Promise<SolidLayerSubscription> {
    const body = bulkSubscriptionsRequestSchema.parse({ usernames: [username] });
    const items = await this.request(
      'POST',
      this.ep('reset', '/api/subscriptions/reset'),
      z.array(subscriptionResponseSchema).min(1),
      { body },
    );
    return items[0]!;
  }

  async enableSubscription(username: string): Promise<SolidLayerSubscription> {
    const body = bulkSubscriptionsRequestSchema.parse({ usernames: [username] });
    const items = await this.request(
      'POST',
      this.ep('enable', '/api/subscriptions/enable'),
      z.array(subscriptionResponseSchema).min(1),
      { body },
    );
    return items[0]!;
  }

  async disableSubscription(username: string): Promise<SolidLayerSubscription> {
    const body = bulkSubscriptionsRequestSchema.parse({ usernames: [username] });
    const items = await this.request(
      'POST',
      this.ep('disable', '/api/subscriptions/disable'),
      z.array(subscriptionResponseSchema).min(1),
      { body },
    );
    return items[0]!;
  }

  async revokeSubscription(username: string): Promise<SolidLayerSubscription> {
    const body = bulkSubscriptionsRequestSchema.parse({ usernames: [username] });
    const items = await this.request(
      'POST',
      this.ep('revoke', '/api/subscriptions/revoke'),
      z.array(subscriptionResponseSchema).min(1),
      { body },
    );
    return items[0]!;
  }

  async getSubscriptionLinks(
    username: string,
  ): Promise<z.infer<typeof subscriptionLinksResponseSchema>> {
    return this.request(
      'GET',
      this.ep('links', '/api/subscriptions/{{username}}/links', { username }),
      subscriptionLinksResponseSchema,
    );
  }
}
