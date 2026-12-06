import crypto from 'node:crypto';
import { UsernameTakenError } from '../../core/domain/errors.js';
import type { SubscriptionStatus } from '../../core/domain/types.js';
import { renderTemplateString } from '../http-helpers.js';
import { UpstreamHttpError } from '../resilience.js';
import type {
  ProviderCapabilities,
  ProviderCreateInput,
  ProviderExtendedTelemetry,
  ProviderHealthResult,
  ProviderLiveStatus,
  ProviderOptionGroup,
  ProviderRenewInput,
  ProviderRenewResult,
  ProviderSubscriptionResult,
  ProviderUpdateLimitsInput,
  VpnProviderAdapter,
} from '../types.js';
import { SanaeiApiError, type ISanaeiClient } from './client.js';
import {
  sanaeiProviderConfigSchema,
  type SanaeiClientDetail,
  type SanaeiClientTraffic,
  type SanaeiClientUsageHistory,
  type SanaeiHwidDevice,
} from './schemas.js';

const GB_BYTES = 1024 * 1024 * 1024;

function generateSubId(): string {
  return crypto
    .randomBytes(12)
    .toString('base64url')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
    .slice(0, 16)
    .padEnd(16, '0');
}

function deriveStatus(params: {
  enabled: boolean;
  usedBytes: number;
  totalBytes: number;
  rawExpiryTime: number;
}): SubscriptionStatus {
  const { enabled, usedBytes, totalBytes, rawExpiryTime } = params;
  if (totalBytes > 0 && usedBytes >= totalBytes) return 'limited';
  if (rawExpiryTime > 0 && rawExpiryTime <= Date.now()) return 'expired';
  if (!enabled) return 'disabled';
  if (rawExpiryTime < 0) return 'on_hold';
  return 'active';
}

export interface SanaeiClientDiagnostics {
  email: string;
  inboundIds: number[];
  isOnline: boolean;
  connectedIps: string[];
  hwids: SanaeiHwidDevice[];
  usageHistory: SanaeiClientUsageHistory | null;
  limitIp: number;
  limitHwid: number;
  group: string;
  flow: string;
  autoResetDays: number;
}

export class SanaeiAdapter implements VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  private readonly subscriptionBaseUrl: string;
  private readonly subscriptionUrlTemplate: string;
  private readonly defaultInboundId?: number;
  private readonly defaultFlow?: string;
  private discoveredSubBaseUrl: string | null = null;
  private settingsChecked = false;

  constructor(
    private readonly client: ISanaeiClient,
    meta?: {
      instanceKey?: string;
      displayName?: string;
      subscriptionBaseUrl?: string;
      subscriptionUrlTemplate?: string;
      defaultInboundId?: number;
      defaultFlow?: string;
    },
  ) {
    this.capabilities = {
      providerKey: meta?.instanceKey?.trim() || 'sanaei',
      adapterType: 'sanaei',
      displayName: meta?.displayName?.trim() || '3x-ui (Sanaei)',
      customPackageStrategy: 'native_arbitrary',
      renewalStrategy: 'composite_in_place',
      preservesSubscriptionUrlOnRenew: true,
      supportsResetLink: true,
      supportsExternalReferenceLookup: true,
      planOptionField: 'inbound_ids',
      supportsAccountLifecycleFields: true,
      fallbackNotes:
        '3x-ui MH-Sanaei OpenAPI v3: /inbounds/options, auto /setting/all subURI discovery, custom days/GB/group/IP/HWID via /clients/add, in-place renew via resetTraffic + update/{email}, link revoke via subId rotation.',
    };
    this.subscriptionBaseUrl = (meta?.subscriptionBaseUrl ?? '').trim().replace(/\/+$/, '');
    this.subscriptionUrlTemplate = (meta?.subscriptionUrlTemplate ?? '').trim();
    this.defaultInboundId = meta?.defaultInboundId;
    this.defaultFlow = meta?.defaultFlow?.trim() || undefined;
  }

  async discoverSubscriptionBaseUrl(): Promise<string> {
    if (this.subscriptionBaseUrl) return this.subscriptionBaseUrl;
    if (this.settingsChecked) return this.discoveredSubBaseUrl ?? '';
    this.settingsChecked = true;
    try {
      const settings = await this.client.getPanelSettings?.();
      if (!settings) return '';
      const uri = settings.subURI?.trim().replace(/\/+$/, '');
      if (uri) {
        this.discoveredSubBaseUrl = uri;
        return uri;
      }
      if (settings.subEnable && settings.subDomain?.trim()) {
        const hasTls = Boolean(settings.subCertFile?.trim() && settings.subKeyFile?.trim());
        const scheme = hasTls ? 'https' : 'http';
        const port = settings.subPort && settings.subPort > 0 ? settings.subPort : 2096;
        const portPart = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80) ? '' : `:${port}`;
        const rawPath = (settings.subPath || '/sub/').trim();
        const normPath = `/${rawPath.replace(/^\/+|\/+$/g, '')}`;
        const derived = `${scheme}://${settings.subDomain.trim()}${portPart}${normPath === '/' ? '' : normPath}`;
        this.discoveredSubBaseUrl = derived;
        return derived;
      }
    } catch {
      // Ignore discovery errors
    }
    return '';
  }

  private async resolveSubscriptionUrl(email: string, subId: string): Promise<string> {
    const cleanSubId = subId.trim();
    if (this.subscriptionUrlTemplate) {
      const baseUrl = await this.discoverSubscriptionBaseUrl();
      const rendered = renderTemplateString(this.subscriptionUrlTemplate, {
        baseUrl,
        email,
        username: email,
        upstreamId: email,
        subId: cleanSubId,
        id: cleanSubId || email,
      }).trim();
      if (rendered) {
        return rendered;
      }
    }
    const baseUrl = await this.discoverSubscriptionBaseUrl();
    if (baseUrl && cleanSubId) {
      return `${baseUrl}/${cleanSubId}`;
    }
    if (cleanSubId) {
      const subLinks = await this.client.getSubLinks(cleanSubId);
      if (subLinks.length > 0) {
        return subLinks.join('\n');
      }
    }
    const directLinks = await this.client.getClientLinks(email);
    if (directLinks.length > 0) {
      return directLinks.join('\n');
    }
    return cleanSubId ? `sub://${cleanSubId}` : `client://${email}`;
  }

  private async mapClient(
    detail: SanaeiClientDetail,
    traffic: SanaeiClientTraffic | null,
  ): Promise<ProviderSubscriptionResult> {
    const c = detail.client;
    const usedBytes = traffic
      ? (traffic.up ?? 0) + (traffic.down ?? 0)
      : (detail.usedTraffic ?? 0);
    const totalBytes = traffic?.total && traffic.total > 0 ? traffic.total : (c.totalGB ?? 0);
    const rawExpiryTime =
      traffic?.expiryTime !== undefined ? traffic.expiryTime : (c.expiryTime ?? 0);
    const enabled = traffic?.enable !== undefined ? traffic.enable : c.enable;
    const subId = c.subId || traffic?.subId || '';
    const expiresAtMs = rawExpiryTime > 0 ? rawExpiryTime : null;
    const subscriptionUrl = await this.resolveSubscriptionUrl(c.email, subId);

    return {
      upstreamId: c.email,
      username: c.email,
      subscriptionUrl,
      enabled,
      usedBytes,
      totalBytes,
      expiresAtMs,
      status: deriveStatus({ enabled, usedBytes, totalBytes, rawExpiryTime }),
    };
  }

  private async resolveTargetInbounds(configured: number[]): Promise<number[]> {
    const valid = configured.filter((id) => Number.isInteger(id) && id > 0);
    if (valid.length > 0) return valid;
    if (this.defaultInboundId && this.defaultInboundId > 0) {
      return [this.defaultInboundId];
    }
    const all = this.client.listInboundOptions
      ? await this.client.listInboundOptions()
      : await this.client.listInbounds();
    const enabled = all.filter((ib) => ib.enable).map((ib) => ib.id);
    if (enabled.length > 0) return [enabled[0]!];
    if (all.length > 0) return [all[0]!.id];
    throw new UpstreamHttpError(400, 'هیچ inbound فعالی در پنل صناعی تعریف نشده است.');
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    const start = Date.now();
    const status = await this.client.getServerStatus();
    const latencyMs = Math.max(0, Date.now() - start);
    const xrayState = status.xray?.state ?? 'unknown';
    const ver = status.panelVersion ? `v${status.panelVersion}` : 'ok';
    return {
      ok: xrayState === 'running' || xrayState === 'unknown',
      latencyMs,
      detail: `3x-ui ${ver}, xray=${xrayState}`,
    };
  }

  async findByExternalRef(externalRef: string): Promise<ProviderSubscriptionResult | null> {
    const detail = await this.client.getClientByEmail(externalRef);
    if (!detail) return null;
    const traffic = await this.client.getClientTraffic(detail.client.email);
    return this.mapClient(detail, traffic);
  }

  async checkUsernameAvailable(username: string): Promise<boolean> {
    const existing = await this.client.getClientByEmail(username);
    return existing === null;
  }

  async createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    const cfg = sanaeiProviderConfigSchema.parse(input.providerConfig);
    const inboundIds = await this.resolveTargetInbounds(cfg.inbound_ids);
    const totalGB = Math.max(0, Math.round(input.trafficGb * GB_BYTES));
    const durationMs = Math.max(60_000, Math.round(input.durationSeconds * 1000));
    const expiryTime = cfg.initial_status === 'on_hold' ? -durationMs : Date.now() + durationMs;
    const subId = generateSubId();
    const flow = cfg.flow?.trim() || this.defaultFlow || undefined;

    try {
      await this.client.addClient({
        client: {
          email: input.username,
          subId,
          totalGB,
          expiryTime,
          limitIp: cfg.limit_ip,
          limitHwid: cfg.limit_hwid,
          ...(cfg.auto_reset_days > 0 ? { reset: cfg.auto_reset_days } : {}),
          ...(cfg.group ? { group: cfg.group } : {}),
          tgId: input.telegramId,
          comment: input.note,
          enable: true,
          ...(flow ? { flow } : {}),
        },
        inboundIds,
      });
    } catch (err) {
      if (
        err instanceof SanaeiApiError &&
        (err.status === 409 || /already|duplicate|exists|unique|taken|in use/i.test(err.message))
      ) {
        throw new UsernameTakenError();
      }
      throw err;
    }

    const detail = await this.client.getClientByEmail(input.username);
    if (detail) {
      const traffic = await this.client.getClientTraffic(detail.client.email);
      return this.mapClient(detail, traffic);
    }

    const subscriptionUrl = await this.resolveSubscriptionUrl(input.username, subId);
    return {
      upstreamId: input.username,
      username: input.username,
      subscriptionUrl,
      enabled: true,
      usedBytes: 0,
      totalBytes: totalGB,
      expiresAtMs: expiryTime > 0 ? expiryTime : null,
      status: cfg.initial_status === 'on_hold' ? 'on_hold' : 'active',
    };
  }

  async renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    const detail = await this.client.getClientByEmail(input.upstreamId);
    if (!detail) {
      throw new UpstreamHttpError(404, `3x-ui client ${input.upstreamId} not found`);
    }

    await this.client.resetClientTraffic(input.upstreamId);

    const nowMs = Date.now();
    const addMs = Math.max(86_400_000, Math.round(input.durationDays * 86_400_000));
    const curExpiry = detail.client.expiryTime ?? 0;
    const nextExpiry =
      curExpiry < 0
        ? -(Math.abs(curExpiry) + addMs)
        : Math.max(nowMs, curExpiry) + addMs;

    await this.client.updateClient(input.upstreamId, {
      email: detail.client.email,
      totalGB: Math.max(0, Math.round(input.trafficGb * GB_BYTES)),
      expiryTime: nextExpiry,
      enable: true,
      ...(input.note?.trim() ? { comment: input.note.trim() } : {}),
    });

    const refreshed = await this.client.getClientByEmail(input.upstreamId);
    const traffic = await this.client.getClientTraffic(input.upstreamId);
    if (!refreshed) {
      throw new UpstreamHttpError(502, `Failed to reload 3x-ui client ${input.upstreamId} after renew`);
    }
    return {
      subscription: await this.mapClient(refreshed, traffic),
      replacedSubscriptionUrl: false,
    };
  }

  async getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus> {
    const detail = await this.client.getClientByEmail(upstreamId);
    if (!detail) {
      throw new UpstreamHttpError(404, `3x-ui client ${upstreamId} not found`);
    }
    const traffic = await this.client.getClientTraffic(upstreamId);
    const mapped = await this.mapClient(detail, traffic);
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
    await this.client.bulkEnable([upstreamId]);
  }

  async disableSubscription(upstreamId: string): Promise<void> {
    await this.client.bulkDisable([upstreamId]);
  }

  async resetUsage(upstreamId: string): Promise<void> {
    await this.client.resetClientTraffic(upstreamId);
  }

  async updateSubscriptionLimits(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult> {
    const detail = await this.client.getClientByEmail(input.upstreamId);
    if (!detail) {
      throw new UpstreamHttpError(404, `3x-ui client ${input.upstreamId} not found`);
    }

    const patch: Record<string, unknown> = { email: detail.client.email, enable: true };
    if (input.totalGb !== undefined) {
      patch.totalGB = Math.max(0, Math.round(input.totalGb * GB_BYTES));
    } else if (input.addGb !== undefined) {
      patch.totalGB = Math.max(0, (detail.client.totalGB ?? 0) + Math.round(input.addGb * GB_BYTES));
    }

    const nowMs = Date.now();
    const curExpiry = detail.client.expiryTime ?? 0;
    if (input.totalDays !== undefined) {
      patch.expiryTime = input.totalDays <= 0 ? 0 : nowMs + Math.round(input.totalDays * 86_400_000);
    } else if (input.addDays !== undefined) {
      const addMs = Math.round(input.addDays * 86_400_000);
      if (curExpiry < 0) {
        patch.expiryTime = -Math.max(86_400_000, Math.abs(curExpiry) + addMs);
      } else {
        const base = curExpiry > nowMs ? curExpiry : nowMs;
        patch.expiryTime = Math.max(nowMs, base + addMs);
      }
    }

    if (input.note !== undefined) {
      patch.comment = input.note;
    }

    await this.client.updateClient(input.upstreamId, patch);
    const refreshed = await this.client.getClientByEmail(input.upstreamId);
    const traffic = await this.client.getClientTraffic(input.upstreamId);
    if (!refreshed) {
      throw new UpstreamHttpError(502, `Failed to reload 3x-ui client ${input.upstreamId}`);
    }
    return this.mapClient(refreshed, traffic);
  }

  async revokeSubscriptionLink(upstreamId: string): Promise<ProviderSubscriptionResult> {
    const detail = await this.client.getClientByEmail(upstreamId);
    if (!detail) {
      throw new UpstreamHttpError(404, `3x-ui client ${upstreamId} not found`);
    }
    const nextSubId = generateSubId();
    await this.client.updateClient(upstreamId, {
      email: detail.client.email,
      subId: nextSubId,
    });
    const refreshed = await this.client.getClientByEmail(upstreamId);
    const traffic = await this.client.getClientTraffic(upstreamId);
    if (!refreshed) {
      throw new UpstreamHttpError(502, `Failed to reload 3x-ui client ${upstreamId}`);
    }
    return this.mapClient(refreshed, traffic);
  }

  async listOptions(): Promise<ProviderOptionGroup[]> {
    const inbounds = this.client.listInboundOptions
      ? await this.client.listInboundOptions()
      : await this.client.listInbounds();
    return inbounds.map((ib) => ({
      id: ib.id,
      name: `#${ib.id} ${ib.remark || ib.tag || ib.protocol} (${ib.protocol}:${ib.port})${ib.enable ? '' : ' [off]'}`,
    }));
  }

  setTimeoutMs(ms: number): void {
    if (this.client.setTimeoutMs) {
      this.client.setTimeoutMs(ms);
    }
  }

  async getExtendedTelemetry(): Promise<ProviderExtendedTelemetry | null> {
    try {
      const [status, paged, onlines, inbounds] = await Promise.all([
        this.client.getServerStatus(),
        this.client.getClientsPagedSummary(),
        this.client.getOnlineEmails(),
        this.client.listInboundOptions
          ? this.client.listInboundOptions()
          : this.client.listInbounds(),
      ]);
      const sum = paged?.summary;
      return {
        panelVersion: status.panelVersion ?? null,
        engineState: status.xray?.state ?? null,
        engineVersion: status.xray?.version ?? null,
        cpuPercent: status.cpu ?? null,
        cpuCores: status.cpuCores ?? status.logicalPro ?? null,
        memUsedBytes: status.mem?.current ?? null,
        memTotalBytes: status.mem?.total ?? null,
        diskUsedBytes: status.disk?.current ?? null,
        diskTotalBytes: status.disk?.total ?? null,
        uptimeSeconds: status.uptime ?? null,
        onlineCount: sum?.onlineCount ?? onlines.length,
        totalClients: sum?.total ?? paged?.total ?? null,
        activeClients: sum?.active ?? null,
        depletedClients: sum?.depletedCount ?? null,
        expiringClients: sum?.expiringCount ?? null,
        disabledClients: sum?.deactiveCount ?? null,
        inboundsCount: inbounds.length,
      };
    } catch {
      return null;
    }
  }

  async getClientDiagnostics(email: string): Promise<SanaeiClientDiagnostics | null> {
    const detail = await this.client.getClientByEmail(email);
    if (!detail) return null;
    const [onlines, ips, hwids, usageHistory] = await Promise.all([
      this.client.getOnlineEmails().catch(() => [] as string[]),
      this.client.getClientIps
        ? this.client.getClientIps(email).catch(() => [] as string[])
        : Promise.resolve([] as string[]),
      this.client.listClientHwids
        ? this.client.listClientHwids(email).catch(() => [])
        : Promise.resolve([]),
      this.client.getClientUsageHistory
        ? this.client.getClientUsageHistory(email).catch(() => null)
        : Promise.resolve(null),
    ]);
    return {
      email: detail.client.email,
      inboundIds: detail.inboundIds,
      isOnline: onlines.includes(detail.client.email),
      connectedIps: ips,
      hwids,
      usageHistory,
      limitIp: detail.client.limitIp ?? 0,
      limitHwid: detail.client.limitHwid ?? 0,
      group: detail.client.group ?? '',
      flow: detail.client.flow ?? '',
      autoResetDays: detail.client.reset ?? 0,
    };
  }

  async clearClientIps(email: string): Promise<void> {
    await this.client.clearClientIps?.(email);
  }

  async setClientHwidBlocked(email: string, deviceId: string | number, blocked: boolean): Promise<void> {
    await this.client.setClientHwidBlocked?.(email, deviceId, blocked);
  }

  async deleteClientHwid(email: string, deviceId: string | number): Promise<void> {
    await this.client.deleteClientHwid?.(email, deviceId);
  }

  async restartXray(): Promise<void> {
    await this.client.restartXrayService?.();
  }

  async backupToTelegram(): Promise<void> {
    await this.client.backupToTelegramBot?.();
  }
}
