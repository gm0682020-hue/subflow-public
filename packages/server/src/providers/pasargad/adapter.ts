import { UsernameTakenError } from '../../core/domain/errors.js';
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
import { PasarGuardApiError, type IPasarGuardClient } from './client.js';
import { pasargadProviderConfigSchema, type PasarGuardUserResponse } from './schemas.js';

const GB_BYTES = 1024 * 1024 * 1024;

function parseExpireMs(expire: string | number | null | undefined): number | null {
  if (expire === null || expire === undefined || expire === 0) return null;
  if (typeof expire === 'number') {
    return expire > 1_000_000_000_000 ? expire : expire * 1000;
  }
  const trimmed = expire.trim();
  if (!trimmed) return null;
  const isoCandidate =
    /^\d{4}-\d{2}-\d{2}T/.test(trimmed) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)
      ? `${trimmed}Z`
      : trimmed;
  const parsed = Date.parse(isoCandidate);
  return Number.isNaN(parsed) ? null : parsed;
}

function mapUserResult(user: PasarGuardUserResponse): ProviderSubscriptionResult {
  return {
    upstreamId: String(user.id),
    username: user.username,
    subscriptionUrl: user.subscription_url,
    enabled: user.status !== 'disabled',
    usedBytes: user.used_traffic,
    totalBytes: user.data_limit ?? 0,
    expiresAtMs: parseExpireMs(user.expire),
    status: user.status,
  };
}

export class PasarGuardAdapter implements VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;

  constructor(
    private readonly client: IPasarGuardClient,
    meta?: { instanceKey?: string; displayName?: string },
  ) {
    this.capabilities = {
      providerKey: meta?.instanceKey?.trim() || 'pasargad',
      adapterType: 'pasargad',
      displayName: meta?.displayName?.trim() || 'PasarGuard',
      customPackageStrategy: 'native_arbitrary',
      renewalStrategy: 'composite_in_place',
      preservesSubscriptionUrlOnRenew: true,
      supportsResetLink: false,
      supportsExternalReferenceLookup: true,
      planOptionField: 'group_ids',
      supportsAccountLifecycleFields: true,
      fallbackNotes:
        'Custom days/GB natively via POST /api/user; in-place renew via POST /api/user/by-id/{id}/reset + PUT /api/user/by-id/{id} preserving proxy_settings and subscription_url.',
    };
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    const start = Date.now();
    const admin = await this.client.getCurrentAdmin();
    const latencyMs = Math.max(0, Date.now() - start);
    if (admin.is_disabled || admin.status !== 'active') {
      throw new UpstreamHttpError(503, `PasarGuard operator ${admin.username} is ${admin.status}`);
    }
    return {
      ok: true,
      latencyMs,
      detail: `operator:${admin.username}`,
    };
  }

  async findByExternalRef(externalRef: string): Promise<ProviderSubscriptionResult | null> {
    const byName = await this.client.getUserByUsername(externalRef);
    if (byName) return mapUserResult(byName);
    const list = await this.client.listUsers({
      search: externalRef,
      limit: 10,
      load_sub: true,
    });
    const exact = list.users.find(
      (u) => u.username === externalRef || u.note === externalRef,
    );
    return exact ? mapUserResult(exact) : null;
  }

  async checkUsernameAvailable(username: string): Promise<boolean> {
    const existing = await this.client.getUserByUsername(username);
    if (existing !== null) return false;
    if (typeof this.client.listUsers === 'function') {
      const target = username.trim().toLowerCase();
      try {
        const listed = await this.client.listUsers({
          search: username,
          limit: 25,
          load_sub: false,
        });
        if (listed.users.some((u) => u.username.toLowerCase() === target)) {
          return false;
        }
      } catch {
        // Fallback when upstream query param search is restricted or slow
      }
    }
    return true;
  }

  async createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    const cfg = pasargadProviderConfigSchema.parse(input.providerConfig);
    const nowSec = Math.floor(Date.now() / 1000);
    const dataLimitBytes = input.trafficGb * GB_BYTES;

    const payload =
      cfg.initial_status === 'on_hold'
        ? {
            username: input.username,
            status: 'on_hold' as const,
            data_limit: dataLimitBytes,
            data_limit_reset_strategy: cfg.data_limit_reset_strategy,
            on_hold_expire_duration: input.durationSeconds,
            group_ids: cfg.group_ids,
            note: input.note,
            ...(cfg.hwid_limit !== null && cfg.hwid_limit !== undefined
              ? { hwid_limit: cfg.hwid_limit }
              : {}),
          }
        : {
            username: input.username,
            status: 'active' as const,
            data_limit: dataLimitBytes,
            data_limit_reset_strategy: cfg.data_limit_reset_strategy,
            expire: nowSec + input.durationSeconds,
            group_ids: cfg.group_ids,
            note: input.note,
            ...(cfg.hwid_limit !== null && cfg.hwid_limit !== undefined
              ? { hwid_limit: cfg.hwid_limit }
              : {}),
          };

    try {
      const created = await this.client.createUser(payload);
      return mapUserResult(created);
    } catch (err) {
      if (
        err instanceof PasarGuardApiError &&
        (err.status === 409 || /already|duplicate|exists|taken|in use/i.test(err.message))
      ) {
        throw new UsernameTakenError();
      }
      throw err;
    }
  }

  private async resolveUser(upstreamId: string): Promise<PasarGuardUserResponse> {
    const numericId = Number(upstreamId);
    const found = Number.isInteger(numericId) && numericId > 0
      ? await this.client.getUserById(numericId)
      : await this.client.getUserByUsername(upstreamId);
    if (!found) {
      throw new UpstreamHttpError(404, `PasarGuard user ${upstreamId} not found`);
    }
    return found;
  }

  async renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    const cfg = pasargadProviderConfigSchema.parse(input.providerConfig);
    const current = await this.resolveUser(input.upstreamId);

    await this.client.resetUserUsageById(current.id);

    const nowSec = Math.floor(Date.now() / 1000);
    const curExpireMs = parseExpireMs(current.expire);
    const curExpireSec = curExpireMs ? Math.floor(curExpireMs / 1000) : 0;
    const baseExpireSec = curExpireSec > nowSec ? curExpireSec : nowSec;
    const nextExpireSec = baseExpireSec + input.durationDays * 86400;
    const keepOnHold = current.status === 'on_hold';
    const nextOnHoldDuration =
      (current.on_hold_expire_duration ?? 0) + input.durationDays * 86400;

    const updated = await this.client.modifyUserById(current.id, {
      ...(keepOnHold
        ? {
            status: 'on_hold' as const,
            on_hold_expire_duration: nextOnHoldDuration,
          }
        : {
            status: 'active' as const,
            expire: nextExpireSec,
          }),
      data_limit: input.trafficGb * GB_BYTES,
      data_limit_reset_strategy: cfg.data_limit_reset_strategy,
      group_ids: cfg.group_ids,
      note: input.note,
      ...(cfg.hwid_limit !== null && cfg.hwid_limit !== undefined
        ? { hwid_limit: cfg.hwid_limit }
        : {}),
    });

    return {
      subscription: mapUserResult(updated),
      replacedSubscriptionUrl: false,
    };
  }

  async getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus> {
    const user = await this.resolveUser(upstreamId);
    const mapped = mapUserResult(user);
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
    const user = await this.resolveUser(upstreamId);
    await this.client.setUserDisabledById(user.id, false);
  }

  async disableSubscription(upstreamId: string): Promise<void> {
    const user = await this.resolveUser(upstreamId);
    await this.client.setUserDisabledById(user.id, true);
  }

  async resetUsage(upstreamId: string): Promise<void> {
    const user = await this.resolveUser(upstreamId);
    await this.client.resetUserUsageById(user.id);
  }

  async updateSubscriptionLimits(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult> {
    const current = await this.resolveUser(input.upstreamId);
    const nowSec = Math.floor(Date.now() / 1000);

    let nextDataLimit: number | undefined;
    if (input.totalGb !== undefined) {
      nextDataLimit = Math.max(0, Math.round(input.totalGb * GB_BYTES));
    } else if (input.addGb !== undefined) {
      nextDataLimit = Math.max(0, (current.data_limit ?? 0) + Math.round(input.addGb * GB_BYTES));
    }

    const isOnHold = current.status === 'on_hold';
    let expirePatch: Record<string, unknown> = {};
    if (isOnHold) {
      if (input.totalDays !== undefined) {
        expirePatch = {
          status: 'on_hold' as const,
          on_hold_expire_duration: Math.max(86400, Math.round(input.totalDays * 86400)),
        };
      } else if (input.addDays !== undefined) {
        expirePatch = {
          status: 'on_hold' as const,
          on_hold_expire_duration: Math.max(
            86400,
            (current.on_hold_expire_duration ?? 0) + Math.round(input.addDays * 86400),
          ),
        };
      }
    } else {
      if (input.totalDays !== undefined) {
        expirePatch = {
          expire: input.totalDays <= 0 ? null : nowSec + Math.round(input.totalDays * 86400),
        };
      } else if (input.addDays !== undefined) {
        const curExpireMs = parseExpireMs(current.expire);
        const curExpireSec = curExpireMs ? Math.floor(curExpireMs / 1000) : 0;
        const baseExpireSec = curExpireSec > nowSec ? curExpireSec : nowSec;
        expirePatch = {
          expire: Math.max(nowSec, baseExpireSec + Math.round(input.addDays * 86400)),
        };
      }
    }

    const updated = await this.client.modifyUserById(current.id, {
      ...expirePatch,
      ...(nextDataLimit !== undefined ? { data_limit: nextDataLimit } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });

    return mapUserResult(updated);
  }

  async listOptions(): Promise<ProviderOptionGroup[]> {
    const groups = await this.client.listGroupsSimple();
    return groups.map((g) => ({ id: g.id, name: g.name }));
  }

  setTimeoutMs(ms: number): void {
    if ('setTimeoutMs' in this.client && typeof this.client.setTimeoutMs === 'function') {
      this.client.setTimeoutMs(ms);
    }
  }

  async getResellerStats() {
    try {
      const admin = await this.client.getCurrentAdmin();
      return {
        username: admin.username,
        status: admin.is_disabled ? 'disabled' : admin.is_limited ? 'limited' : admin.status,
        activeCount: admin.total_users,
        usedBytes: admin.used_traffic,
        limitBytes: admin.data_limit ?? null,
      };
    } catch {
      return null;
    }
  }
}
