import { UsernameTakenError } from '../../core/domain/errors.js';
import type { SubscriptionStatus } from '../../core/domain/types.js';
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
import { SolidLayerApiError, type ISolidLayerClient } from './client.js';
import { solidlayerPlanParamsSchema, type SolidLayerSubscription } from './schemas.js';

const GB_BYTES = 1024 * 1024 * 1024;

// SolidLayer's `total_usage` is lifetime cumulative bytes; `POST /api/subscriptions/reset`
// snapshots prior consumption into `reset_usage` rather than zeroing `total_usage`.
function effectiveUsedBytes(sub: SolidLayerSubscription): number {
  return Math.max(0, sub.total_usage - (sub.reset_usage ?? 0));
}

function deriveStatus(sub: SolidLayerSubscription): SubscriptionStatus {
  if (!sub.enabled) return 'disabled';
  if (sub.limit_usage > 0 && effectiveUsedBytes(sub) >= sub.limit_usage) return 'limited';
  if (sub.limit_expire > 0 && sub.limit_expire * 1000 <= Date.now()) return 'expired';
  if (!sub.activated && sub.on_hold_since) return 'on_hold';
  return 'active';
}

function mapResult(sub: SolidLayerSubscription): ProviderSubscriptionResult {
  return {
    upstreamId: sub.username,
    username: sub.username,
    subscriptionUrl: sub.subscription_link,
    enabled: sub.enabled,
    usedBytes: effectiveUsedBytes(sub),
    totalBytes: sub.limit_usage,
    expiresAtMs: sub.limit_expire > 0 ? sub.limit_expire * 1000 : null,
    status: deriveStatus(sub),
  };
}

export class SolidLayerAdapter implements VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;

  constructor(
    private readonly client: ISolidLayerClient,
    meta?: { instanceKey?: string; displayName?: string },
  ) {
    this.capabilities = {
      providerKey: meta?.instanceKey?.trim() || 'solidlayer',
      adapterType: 'solidlayer',
      displayName: meta?.displayName?.trim() || 'SolidLayer',
      customPackageStrategy: 'native_arbitrary',
      renewalStrategy: 'composite_in_place',
      preservesSubscriptionUrlOnRenew: true,
      supportsResetLink: true,
      supportsExternalReferenceLookup: true,
      planOptionField: 'services',
      supportsAccountLifecycleFields: false,
      fallbackNotes:
        'Custom days/GB natively via POST /api/subscriptions; in-place renew via POST /reset + PUT /api/subscriptions preserving link.',
    };
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    const start = Date.now();
    const res = await this.client.healthCheck();
    const latencyMs = Math.max(0, Date.now() - start);
    if (!res.ok) {
      if (res.errorCode === 'timeout') {
        const timeoutErr = new Error(res.error ?? 'SolidLayer health check timed out');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
      throw new UpstreamHttpError(res.status ?? 503, res.error ?? 'SolidLayer health failed');
    }
    return {
      ok: true,
      latencyMs,
      detail: res.admin ? `account:${res.admin.username}` : 'ok',
    };
  }

  async findByExternalRef(externalRef: string): Promise<ProviderSubscriptionResult | null> {
    const sub = await this.client.getSubscriptionByUsername(externalRef);
    return sub ? mapResult(sub) : null;
  }

  async checkUsernameAvailable(username: string): Promise<boolean> {
    const existing = await this.client.getSubscriptionByUsername(username);
    return existing === null;
  }

  async createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    const params = solidlayerPlanParamsSchema.parse(input.providerConfig);
    const nowSec = Math.floor(Date.now() / 1000);
    try {
      const created = await this.client.createSubscription({
        username: input.username,
        services: params.services.length > 0 ? params.services : undefined,
        limit_usage: input.trafficGb * GB_BYTES,
        limit_expire: nowSec + input.durationSeconds,
        on_hold_timeout_days: params.on_hold_timeout_days,
        expiry_grace_days: params.expiry_grace_days,
        limited_grace_days: params.limited_grace_days,
        note: input.note,
        telegram_id: String(input.telegramId),
      });
      return mapResult(created);
    } catch (err) {
      if (
        err instanceof SolidLayerApiError &&
        (err.status === 409 || /already|duplicate|exists|taken|in use/i.test(err.message))
      ) {
        throw new UsernameTakenError();
      }
      throw err;
    }
  }

  async renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    const params = solidlayerPlanParamsSchema.parse(input.providerConfig);
    const current = await this.client.getSubscriptionByUsername(input.upstreamId);
    if (!current) {
      throw new UpstreamHttpError(404, `Upstream subscription ${input.upstreamId} not found`);
    }

    await this.client.resetSubscriptionUsage(input.upstreamId);
    const nowSec = Math.floor(Date.now() / 1000);
    const baseExpire = current.limit_expire > nowSec ? current.limit_expire : nowSec;
    const nextExpire = baseExpire + input.durationDays * 86400;

    const updated = await this.client.updateSubscription({
      usernames: [input.upstreamId],
      enabled: true,
      limit_usage: input.trafficGb * GB_BYTES,
      limit_expire: nextExpire,
      services: params.services.length > 0 ? params.services : undefined,
      expiry_grace_days: params.expiry_grace_days,
      limited_grace_days: params.limited_grace_days,
      note: input.note,
    });

    return {
      subscription: mapResult(updated),
      replacedSubscriptionUrl: false,
    };
  }

  async getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus> {
    const live = await this.client.getSubscriptionByUsername(upstreamId);
    if (!live) {
      throw new UpstreamHttpError(404, `Subscription ${upstreamId} not found`);
    }
    const mapped = mapResult(live);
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
    await this.client.enableSubscription(upstreamId);
  }

  async disableSubscription(upstreamId: string): Promise<void> {
    await this.client.disableSubscription(upstreamId);
  }

  async resetUsage(upstreamId: string): Promise<void> {
    await this.client.resetSubscriptionUsage(upstreamId);
  }

  async updateSubscriptionLimits(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult> {
    const current = await this.client.getSubscriptionByUsername(input.upstreamId);
    if (!current) {
      throw new UpstreamHttpError(404, `Upstream subscription ${input.upstreamId} not found`);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let nextLimitUsage: number | undefined;
    if (input.totalGb !== undefined) {
      nextLimitUsage = Math.max(0, Math.round(input.totalGb * GB_BYTES));
    } else if (input.addGb !== undefined) {
      nextLimitUsage = Math.max(0, current.limit_usage + Math.round(input.addGb * GB_BYTES));
    }

    let nextExpire: number | undefined;
    if (input.totalDays !== undefined) {
      nextExpire = input.totalDays <= 0 ? 0 : nowSec + Math.round(input.totalDays * 86400);
    } else if (input.addDays !== undefined) {
      const baseExpire = current.limit_expire > nowSec ? current.limit_expire : nowSec;
      nextExpire = Math.max(nowSec, baseExpire + Math.round(input.addDays * 86400));
    }

    const updated = await this.client.updateSubscription({
      usernames: [input.upstreamId],
      ...(nextLimitUsage !== undefined ? { limit_usage: nextLimitUsage } : {}),
      ...(nextExpire !== undefined ? { limit_expire: nextExpire } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });

    return mapResult(updated);
  }

  async revokeSubscriptionLink(upstreamId: string): Promise<ProviderSubscriptionResult> {
    const sub = await this.client.revokeSubscription(upstreamId);
    return mapResult(sub);
  }

  async listOptions(): Promise<ProviderOptionGroup[]> {
    const services = await this.client.listServices();
    return services.map((s) => ({ id: s.id, name: s.name }));
  }

  setTimeoutMs(ms: number): void {
    if ('setTimeoutMs' in this.client && typeof this.client.setTimeoutMs === 'function') {
      this.client.setTimeoutMs(ms);
    }
  }

  async getResellerStats() {
    try {
      const res = await this.client.healthCheck();
      if (!res.ok || !res.admin) return null;
      return {
        username: res.admin.username,
        role: res.admin.role ?? null,
        status: res.admin.enabled === false ? 'disabled' : 'active',
        activeCount: res.admin.subscription_count ?? res.admin.user_count ?? null,
        limitCount: res.admin.user_limit ?? null,
        usedBytes: res.admin.current_usage ?? null,
        limitBytes: res.admin.usage_limit ?? null,
      };
    } catch {
      return null;
    }
  }
}
