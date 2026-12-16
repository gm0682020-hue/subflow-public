import { AppError } from '../core/domain/errors.js';
import {
  ResilientProviderProxy,
  type CircuitSnapshot,
} from './resilience.js';
import type {
  ProviderCapabilities,
  ProviderHealthResult,
  VpnProviderAdapter,
} from './types.js';

export class ProviderRegistry {
  private readonly providers = new Map<string, ResilientProviderProxy>();
  private readonly lastHealthSnapshots = new Map<string, ProviderHealthResult & { checkedAt: number }>();
  private activeHealthProbe: Promise<Record<string, RegistryHealthEntry>> | null = null;

  constructor(
    private readonly opts: {
      onCircuitStateChange?: (snapshot: CircuitSnapshot) => void;
    } = {},
  ) {}

  register(adapter: VpnProviderAdapter): void {
    const key = adapter.capabilities.providerKey;
    const wrapped =
      adapter instanceof ResilientProviderProxy
        ? adapter
        : new ResilientProviderProxy(adapter, {
            onStateChange: this.opts.onCircuitStateChange,
          });
    this.providers.set(key, wrapped);
  }

  has(providerKey: string): boolean {
    return this.providers.has(providerKey);
  }

  unregister(providerKey: string): boolean {
    return this.providers.delete(providerKey);
  }

  keys(): string[] {
    return Array.from(this.providers.keys());
  }

  get(providerKey: string): ResilientProviderProxy {
    const found = this.providers.get(providerKey);
    if (!found) {
      throw new AppError(
        'PROVIDER_NOT_REGISTERED',
        `ارائه‌دهنده "${providerKey}" پیکربندی نشده است.`,
        503,
      );
    }
    return found;
  }

  listCapabilities(): Array<
    ProviderCapabilities & { circuit: CircuitSnapshot; killSwitch: boolean; recentErrors: Array<{ ts: number; code: string; message: string }> }
  > {
    return Array.from(this.providers.values()).map((p) => ({
      ...p.capabilities,
      circuit: p.getCircuitSnapshot(),
      killSwitch: p.isKillSwitched(),
      recentErrors: p.getRecentErrors(),
    }));
  }

  applyControls(
    controls: Record<string, { killSwitch?: boolean; timeoutMs?: number; maxRetries?: number }>,
  ): void {
    for (const [key, proxy] of this.providers.entries()) {
      const cfg = controls[key];
      proxy.setKillSwitch(Boolean(cfg?.killSwitch));
      if (typeof cfg?.timeoutMs === 'number') {
        proxy.setTimeoutMs(cfg.timeoutMs);
      }
      if (typeof cfg?.maxRetries === 'number') {
        proxy.setMaxRetries(cfg.maxRetries);
      }
    }
  }

  isKillSwitched(providerKey: string): boolean {
    return this.providers.get(providerKey)?.isKillSwitched() ?? false;
  }

  private formatHealthEntry(
    proxy: ResilientProviderProxy,
    health: ProviderHealthResult & { checkedAt?: number | null },
  ): RegistryHealthEntry {
    return {
      ...health,
      capabilities: proxy.capabilities,
      circuit: proxy.getCircuitSnapshot(),
      killSwitch: proxy.isKillSwitched(),
      recentErrors: proxy.getRecentErrors(),
    };
  }

  getCachedHealthReport(): Record<string, RegistryHealthEntry> {
    const entries = Array.from(this.providers.entries()).map(([key, proxy]) => {
      const snap = this.lastHealthSnapshots.get(key);
      const circuit = proxy.getCircuitSnapshot();
      const killSwitch = proxy.isKillSwitched();
      const health: ProviderHealthResult & { checkedAt?: number | null } = snap
        ? {
            ...snap,
            ok: snap.ok && !killSwitch && circuit.state !== 'open',
          }
        : {
            ok: !killSwitch && circuit.state !== 'open',
            latencyMs: 0,
            detail: killSwitch
              ? 'Kill switch active'
              : circuit.state === 'open'
                ? 'Circuit open'
                : 'Cached (awaiting live probe)',
            checkedAt: null,
          };
      return [key, this.formatHealthEntry(proxy, health)] as const;
    });
    return Object.fromEntries(entries);
  }

  refreshHealthCacheIfStale(maxAgeMs = 120_000): void {
    const now = Date.now();
    const isStale = Array.from(this.providers.keys()).some((key) => {
      const snap = this.lastHealthSnapshots.get(key);
      return !snap || now - snap.checkedAt >= maxAgeMs;
    });
    if (isStale) {
      void this.healthCheckAll().catch(() => {});
    }
  }

  async healthCheckAll(): Promise<Record<string, RegistryHealthEntry>> {
    if (this.activeHealthProbe) {
      return this.activeHealthProbe;
    }
    const probe = (async (): Promise<Record<string, RegistryHealthEntry>> => {
      const entries = await Promise.all(
        Array.from(this.providers.entries()).map(async ([key, proxy]) => {
          const health = await proxy.healthCheck();
          const checkedAt = Date.now();
          this.lastHealthSnapshots.set(key, { ...health, checkedAt });
          return [key, this.formatHealthEntry(proxy, { ...health, checkedAt })] as const;
        }),
      );
      return Object.fromEntries(entries);
    })();
    this.activeHealthProbe = probe;
    try {
      return await probe;
    } finally {
      if (this.activeHealthProbe === probe) {
        this.activeHealthProbe = null;
      }
    }
  }
}

export type RegistryHealthEntry = ProviderHealthResult & {
  capabilities: ProviderCapabilities;
  circuit: CircuitSnapshot;
  killSwitch: boolean;
  recentErrors: Array<{ ts: number; code: string; message: string }>;
  checkedAt?: number | null;
};
