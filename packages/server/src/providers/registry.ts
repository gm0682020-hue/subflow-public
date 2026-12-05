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

  async healthCheckAll(): Promise<
    Record<
      string,
      ProviderHealthResult & {
        capabilities: ProviderCapabilities;
        circuit: CircuitSnapshot;
        killSwitch: boolean;
        recentErrors: Array<{ ts: number; code: string; message: string }>;
      }
    >
  > {
    const entries = await Promise.all(
      Array.from(this.providers.entries()).map(async ([key, proxy]) => {
        const health = await proxy.healthCheck();
        return [
          key,
          {
            ...health,
            capabilities: proxy.capabilities,
            circuit: proxy.getCircuitSnapshot(),
            killSwitch: proxy.isKillSwitched(),
            recentErrors: proxy.getRecentErrors(),
          },
        ] as const;
      }),
    );
    return Object.fromEntries(entries);
  }
}
