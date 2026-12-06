import { UsernameTakenError } from '../../core/domain/errors.js';
import type { SubscriptionStatus } from '../../core/domain/types.js';
import { extractDotPath, renderTemplateString } from '../http-helpers.js';
import { UpstreamHttpError } from '../resilience.js';
import type {
  ProviderCapabilities,
  ProviderCreateInput,
  ProviderHealthResult,
  ProviderLiveStatus,
  ProviderOptionGroup,
  ProviderRenewInput,
  ProviderRenewResult,
  ProviderSubscriptionResult,
  ProviderUpdateLimitsInput,
  VpnProviderAdapter,
} from '../types.js';
import { CustomHttpApiError, type ICustomHttpClient } from './client.js';
import type { CustomHttpEndpointSpec } from './schemas.js';

const GB_BYTES = 1024 * 1024 * 1024;

function parseNumberish(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseExpireMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === 0 || raw === '') return null;
  const num = parseNumberish(raw);
  if (num !== null) {
    if (num <= 0) return null;
    return num > 1_000_000_000_000 ? num : num * 1000;
  }
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function normalizeStatus(raw: unknown, enabled: boolean, usedBytes: number, totalBytes: number, expiresAtMs: number | null): SubscriptionStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'active' || s === 'disabled' || s === 'limited' || s === 'expired' || s === 'on_hold') {
    return s;
  }
  if (s === 'inactive' || s === 'deactive' || s === 'suspended') return 'disabled';
  if (totalBytes > 0 && usedBytes >= totalBytes) return 'limited';
  if (expiresAtMs && expiresAtMs <= Date.now()) return 'expired';
  if (!enabled) return 'disabled';
  return 'active';
}

export class CustomHttpAdapter implements VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  private readonly subscriptionUrlTemplate: string;

  constructor(
    private readonly client: ICustomHttpClient,
    meta?: {
      instanceKey?: string;
      displayName?: string;
      subscriptionUrlTemplate?: string;
    },
  ) {
    const eps = this.client.config.endpoints ?? {};
    this.subscriptionUrlTemplate =
      meta?.subscriptionUrlTemplate?.trim() ||
      this.client.config.subscriptionUrlTemplate?.trim() ||
      '';
    this.capabilities = {
      providerKey: meta?.instanceKey?.trim() || 'custom_http',
      adapterType: 'custom_http',
      displayName: meta?.displayName?.trim() || 'Custom REST API',
      customPackageStrategy: 'native_arbitrary',
      renewalStrategy: 'composite_in_place',
      preservesSubscriptionUrlOnRenew: true,
      supportsResetLink: Boolean(eps.revokeLink),
      supportsExternalReferenceLookup: Boolean(eps.get),
      supportsAccountLifecycleFields: Boolean(eps.updateLimits || eps.enable || eps.disable || eps.resetUsage),
      fallbackNotes:
        'Dynamic REST API adapter driven by custom endpoint specs, JSON body templates, and dot-path extractors.',
    };
  }

  private get endpoints() {
    return this.client.config.endpoints ?? {};
  }

  private get extractors() {
    return this.client.config.extractors;
  }

  private unwrapPayload(raw: unknown, spec?: CustomHttpEndpointSpec): Record<string, unknown> {
    const dataPath = spec?.responseDataPath?.trim() || this.extractors.dataPath?.trim();
    const unwrapped = dataPath ? extractDotPath(raw, dataPath) : raw;
    if (Array.isArray(unwrapped)) {
      return (unwrapped[0] && typeof unwrapped[0] === 'object' ? unwrapped[0] : {}) as Record<string, unknown>;
    }
    if (unwrapped && typeof unwrapped === 'object') {
      return unwrapped as Record<string, unknown>;
    }
    return {};
  }

  private extractSubscription(
    raw: unknown,
    spec: CustomHttpEndpointSpec | undefined,
    fallback: { upstreamId?: string; username?: string; trafficBytes?: number; expiresAtMs?: number | null } = {},
  ): ProviderSubscriptionResult {
    const obj = this.unwrapPayload(raw, spec);
    const ex = this.extractors;

    const rawId =
      extractDotPath(obj, ex.idPath) ??
      extractDotPath(obj, 'id') ??
      extractDotPath(obj, 'uuid') ??
      extractDotPath(obj, ex.usernamePath) ??
      fallback.upstreamId ??
      fallback.username ??
      '';
    const upstreamId = String(rawId || fallback.upstreamId || fallback.username || '').trim();
    const rawUsername = extractDotPath(obj, ex.usernamePath) ?? fallback.username ?? upstreamId;
    const username = String(rawUsername || upstreamId).trim();

    let subUrlRaw =
      extractDotPath(obj, ex.subscriptionUrlPath) ??
      extractDotPath(obj, 'subscription_url') ??
      extractDotPath(obj, 'subscriptionUrl') ??
      extractDotPath(obj, 'link') ??
      extractDotPath(obj, 'url');
    let subscriptionUrl = typeof subUrlRaw === 'string' ? subUrlRaw.trim() : '';

    if (!subscriptionUrl && this.subscriptionUrlTemplate) {
      subscriptionUrl = renderTemplateString(this.subscriptionUrlTemplate, {
        baseUrl: this.client.baseUrl,
        id: upstreamId,
        upstreamId,
        username,
        subId: upstreamId,
      }).trim();
    }
    if (subscriptionUrl.startsWith('/')) {
      subscriptionUrl = `${this.client.baseUrl}${subscriptionUrl}`;
    }

    const usedBytes =
      parseNumberish(extractDotPath(obj, ex.usedBytesPath)) ??
      parseNumberish(extractDotPath(obj, 'used_traffic')) ??
      parseNumberish(extractDotPath(obj, 'usedBytes')) ??
      0;

    const totalBytes =
      parseNumberish(extractDotPath(obj, ex.totalBytesPath)) ??
      parseNumberish(extractDotPath(obj, 'data_limit')) ??
      parseNumberish(extractDotPath(obj, 'totalBytes')) ??
      fallback.trafficBytes ??
      0;

    const expiresAtMs =
      parseExpireMs(extractDotPath(obj, ex.expiresAtPath)) ??
      parseExpireMs(extractDotPath(obj, 'expiresAt')) ??
      fallback.expiresAtMs ??
      null;

    const rawEnabled = extractDotPath(obj, ex.enabledPath);
    const rawStatus = extractDotPath(obj, ex.statusPath);
    const enabled =
      typeof rawEnabled === 'boolean'
        ? rawEnabled
        : typeof rawStatus === 'string'
          ? !['disabled', 'inactive', 'deactive', 'suspended'].includes(rawStatus.trim().toLowerCase())
          : true;

    return {
      upstreamId: upstreamId || username,
      username: username || upstreamId,
      subscriptionUrl: subscriptionUrl || `${this.client.baseUrl}/${encodeURIComponent(username || upstreamId)}`,
      enabled,
      usedBytes: Math.max(0, Math.round(usedBytes)),
      totalBytes: Math.max(0, Math.round(totalBytes)),
      expiresAtMs,
      status: normalizeStatus(rawStatus, enabled, usedBytes, totalBytes, expiresAtMs),
    };
  }

  private buildCreateVars(input: ProviderCreateInput): Record<string, unknown> {
    const nowMs = Date.now();
    const expiresAtMs = nowMs + input.durationSeconds * 1000;
    const flatConfig: Record<string, unknown> = {};
    if (input.providerConfig && typeof input.providerConfig === 'object') {
      for (const [k, v] of Object.entries(input.providerConfig)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          flatConfig[k] = v;
        }
      }
    }
    const durationDays = Math.max(1, Math.round(input.durationSeconds / 86400));
    return {
      ...flatConfig,
      username: input.username,
      trafficGb: input.trafficGb,
      trafficBytes: Math.round(input.trafficGb * GB_BYTES),
      durationDays,
      durationSeconds: input.durationSeconds,
      expiresAtMs,
      expiresAtSec: Math.floor(expiresAtMs / 1000),
      note: input.note,
      telegramId: input.telegramId,
    };
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    const start = Date.now();
    const spec: CustomHttpEndpointSpec = this.endpoints.health ??
      this.endpoints.listOptions ?? {
        method: 'GET',
        path: '/',
      };
    await this.client.callEndpoint(spec, {});
    return {
      ok: true,
      latencyMs: Math.max(0, Date.now() - start),
      detail: `${spec.method} ${spec.path} (${this.client.config.authMode})`,
    };
  }

  async findByExternalRef(externalRef: string): Promise<ProviderSubscriptionResult | null> {
    const spec = this.endpoints.get;
    if (!spec) return null;
    try {
      const raw = await this.client.callEndpoint(spec, {
        upstreamId: externalRef,
        username: externalRef,
        id: externalRef,
      });
      return this.extractSubscription(raw, spec, { upstreamId: externalRef, username: externalRef });
    } catch (err) {
      if (err instanceof CustomHttpApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async checkUsernameAvailable(username: string): Promise<boolean> {
    if (!this.endpoints.get) return true;
    const found = await this.findByExternalRef(username);
    return found === null;
  }

  async createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    const spec = this.endpoints.create;
    if (!spec) {
      throw new UpstreamHttpError(400, 'اندپوینت ساخت اشتراک (create) برای این API تعریف نشده است.');
    }
    const vars = this.buildCreateVars(input);
    try {
      const raw = await this.client.callEndpoint(spec, vars);
      return this.extractSubscription(raw, spec, {
        username: input.username,
        upstreamId: input.username,
        trafficBytes: Math.round(input.trafficGb * GB_BYTES),
        expiresAtMs: Number(vars.expiresAtMs),
      });
    } catch (err) {
      if (
        err instanceof CustomHttpApiError &&
        (err.status === 409 || /already|duplicate|exists|taken|in use/i.test(err.message))
      ) {
        throw new UsernameTakenError();
      }
      throw err;
    }
  }

  async renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    const spec = this.endpoints.renew ?? this.endpoints.updateLimits;
    if (!spec) {
      throw new UpstreamHttpError(400, 'اندپوینت تمدید (renew) برای این API تعریف نشده است.');
    }
    const nowMs = Date.now();
    const expiresAtMs = nowMs + input.durationDays * 86_400_000;
    const raw = await this.client.callEndpoint(spec, {
      upstreamId: input.upstreamId,
      username: input.upstreamId,
      id: input.upstreamId,
      trafficGb: input.trafficGb,
      trafficBytes: Math.round(input.trafficGb * GB_BYTES),
      durationDays: input.durationDays,
      durationSeconds: input.durationDays * 86400,
      addDays: input.durationDays,
      addGb: input.trafficGb,
      totalDays: input.durationDays,
      totalGb: input.trafficGb,
      expiresAtMs,
      expiresAtSec: Math.floor(expiresAtMs / 1000),
      note: input.note,
    });
    const subscription = this.extractSubscription(raw, spec, {
      upstreamId: input.upstreamId,
      username: input.upstreamId,
      trafficBytes: Math.round(input.trafficGb * GB_BYTES),
      expiresAtMs,
    });
    return {
      subscription,
      replacedSubscriptionUrl: false,
    };
  }

  async getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus> {
    const spec = this.endpoints.get;
    if (!spec) {
      throw new UpstreamHttpError(400, 'اندپوینت استعلام وضعیت (get) برای این API تعریف نشده است.');
    }
    const raw = await this.client.callEndpoint(spec, {
      upstreamId,
      username: upstreamId,
      id: upstreamId,
    });
    const mapped = this.extractSubscription(raw, spec, { upstreamId });
    return {
      upstreamId: mapped.upstreamId,
      status: mapped.status,
      usedBytes: mapped.usedBytes,
      totalBytes: mapped.totalBytes,
      expiresAtMs: mapped.expiresAtMs,
      subscriptionUrl: mapped.subscriptionUrl,
    };
  }

  async enableSubscription(upstreamId: string): Promise<void> {
    if (!this.endpoints.enable) {
      throw new UpstreamHttpError(400, 'اندپوینت فعال‌سازی (enable) تعریف نشده است.');
    }
    await this.client.callEndpoint(this.endpoints.enable, {
      upstreamId,
      username: upstreamId,
      id: upstreamId,
      enabled: true,
    });
  }

  async disableSubscription(upstreamId: string): Promise<void> {
    if (!this.endpoints.disable) {
      throw new UpstreamHttpError(400, 'اندپوینت غیرفعال‌سازی (disable) تعریف نشده است.');
    }
    await this.client.callEndpoint(this.endpoints.disable, {
      upstreamId,
      username: upstreamId,
      id: upstreamId,
      enabled: false,
    });
  }

  async resetUsage(upstreamId: string): Promise<void> {
    if (!this.endpoints.resetUsage) {
      throw new UpstreamHttpError(400, 'اندپوینت ریست مصرف (resetUsage) تعریف نشده است.');
    }
    await this.client.callEndpoint(this.endpoints.resetUsage, {
      upstreamId,
      username: upstreamId,
      id: upstreamId,
    });
  }

  async updateSubscriptionLimits(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult> {
    const spec = this.endpoints.updateLimits ?? this.endpoints.renew;
    if (!spec) {
      throw new UpstreamHttpError(400, 'اندپوینت ویرایش حجم/زمان (updateLimits) تعریف نشده است.');
    }
    const raw = await this.client.callEndpoint(spec, {
      upstreamId: input.upstreamId,
      username: input.upstreamId,
      id: input.upstreamId,
      totalGb: input.totalGb,
      addGb: input.addGb,
      totalDays: input.totalDays,
      addDays: input.addDays,
      trafficBytes: input.totalGb !== undefined ? Math.round(input.totalGb * GB_BYTES) : undefined,
      note: input.note,
    });
    return this.extractSubscription(raw, spec, { upstreamId: input.upstreamId });
  }

  async revokeSubscriptionLink(upstreamId: string): Promise<ProviderSubscriptionResult> {
    const spec = this.endpoints.revokeLink;
    if (!spec) {
      throw new UpstreamHttpError(400, 'اندپوینت تغییر لینک (revokeLink) تعریف نشده است.');
    }
    const raw = await this.client.callEndpoint(spec, {
      upstreamId,
      username: upstreamId,
      id: upstreamId,
    });
    return this.extractSubscription(raw, spec, { upstreamId });
  }

  async listOptions(): Promise<ProviderOptionGroup[]> {
    const spec = this.endpoints.listOptions;
    if (!spec) return [];
    const raw = await this.client.callEndpoint(spec, {});
    const path = spec.responseDataPath?.trim() || this.extractors.optionsListPath;
    const candidate = Array.isArray(raw) ? raw : extractDotPath(raw, path) ?? extractDotPath(raw, 'data');
    if (!Array.isArray(candidate)) return [];
    const out: ProviderOptionGroup[] = [];
    for (const item of candidate) {
      if (!item || typeof item !== 'object') continue;
      const idVal = extractDotPath(item, this.extractors.optionIdPath) ?? extractDotPath(item, 'id');
      const nameVal = extractDotPath(item, this.extractors.optionNamePath) ?? extractDotPath(item, 'name');
      const numId = parseNumberish(idVal);
      if (numId !== null && numId >= 0) {
        out.push({
          id: numId,
          name: String(nameVal ?? `#${numId}`),
        });
      }
    }
    return out;
  }

  setTimeoutMs(ms: number): void {
    this.client.setTimeoutMs(ms);
  }
}
