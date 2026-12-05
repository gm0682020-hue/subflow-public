import type { SubscriptionStatus } from '../core/domain/types.js';

export type RenewalStrategy =
  | 'native_in_place'
  | 'composite_in_place'
  | 'replacement_with_warning';

export type CustomPackageStrategy =
  | 'native_arbitrary'
  | 'quantized_mapping'
  | 'fixed_only';

export type ProviderAdapterType = 'solidlayer' | 'pasargad' | 'sanaei' | 'custom_http';

export interface ProviderCapabilities {
  providerKey: string;
  adapterType?: ProviderAdapterType;
  displayName: string;
  customPackageStrategy: CustomPackageStrategy;
  renewalStrategy: RenewalStrategy;
  preservesSubscriptionUrlOnRenew: boolean;
  supportsResetLink?: boolean;
  supportsExternalReferenceLookup: boolean;
  planOptionField?: 'services' | 'group_ids' | 'inbound_ids';
  supportsAccountLifecycleFields?: boolean;
  fallbackNotes: string;
}

export interface ProviderExtendedTelemetry {
  panelVersion?: string | null;
  engineState?: string | null;
  engineVersion?: string | null;
  cpuPercent?: number | null;
  cpuCores?: number | null;
  memUsedBytes?: number | null;
  memTotalBytes?: number | null;
  diskUsedBytes?: number | null;
  diskTotalBytes?: number | null;
  uptimeSeconds?: number | null;
  onlineCount?: number | null;
  totalClients?: number | null;
  activeClients?: number | null;
  depletedClients?: number | null;
  expiringClients?: number | null;
  disabledClients?: number | null;
  inboundsCount?: number | null;
}

export interface ProviderCreateInput {
  externalRef: string;
  username: string;
  trafficGb: number;
  durationSeconds: number;
  note: string;
  telegramId: number;
  providerConfig: Record<string, unknown>;
}

export interface ProviderRenewInput {
  upstreamId: string;
  orderRef: string;
  trafficGb: number;
  durationDays: number;
  note: string;
  providerConfig: Record<string, unknown>;
}

export interface ProviderUpdateLimitsInput {
  upstreamId: string;
  totalGb?: number;
  addGb?: number;
  totalDays?: number;
  addDays?: number;
  note?: string;
}

export interface ProviderSubscriptionResult {
  upstreamId: string;
  username: string;
  subscriptionUrl: string;
  enabled: boolean;
  usedBytes: number;
  totalBytes: number;
  expiresAtMs: number | null;
  status: SubscriptionStatus;
}

export interface ProviderRenewResult {
  subscription: ProviderSubscriptionResult;
  replacedSubscriptionUrl: boolean;
}

export interface ProviderLiveStatus {
  upstreamId: string;
  status: SubscriptionStatus;
  usedBytes: number;
  totalBytes: number;
  expiresAtMs: number | null;
  subscriptionUrl: string;
}

export interface ProviderHealthResult {
  ok: boolean;
  latencyMs: number;
  detail?: string;
}

export interface ProviderOptionGroup {
  id: number | string;
  name: string;
}

export interface ProviderResellerStats {
  username: string;
  role?: string | null;
  status?: string | null;
  activeCount?: number | null;
  limitCount?: number | null;
  usedBytes?: number | null;
  limitBytes?: number | null;
}

export interface VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  healthCheck(): Promise<ProviderHealthResult>;
  createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult>;
  renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult>;
  getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus>;
  findByExternalRef?(externalRef: string): Promise<ProviderSubscriptionResult | null>;
  checkUsernameAvailable?(username: string): Promise<boolean>;
  enableSubscription?(upstreamId: string): Promise<void>;
  disableSubscription?(upstreamId: string): Promise<void>;
  resetUsage?(upstreamId: string): Promise<void>;
  updateSubscriptionLimits?(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult>;
  revokeSubscriptionLink?(upstreamId: string): Promise<ProviderSubscriptionResult>;
  listOptions?(): Promise<ProviderOptionGroup[]>;
  setTimeoutMs?(ms: number): void;
  getResellerStats?(): Promise<ProviderResellerStats | null>;
  getExtendedTelemetry?(): Promise<ProviderExtendedTelemetry | null>;
}
