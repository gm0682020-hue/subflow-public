import { ProviderUnavailableError, UsernameTakenError } from '../core/domain/errors.js';
import { logger, scrubSecretString } from '../core/logging/logger.js';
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
} from './types.js';

export const PERMANENT_UPSTREAM_CODES = new Set([
  'upstream_bad_request',
  'upstream_not_found',
  'unsupported',
]);

export const NO_MUTATION_UPSTREAM_CODES = new Set([
  'upstream_circuit_open',
  'circuit_open',
  'upstream_bad_request',
  'upstream_not_found',
  'upstream_auth_failed',
  'unsupported',
]);

export function isPermanentUpstreamCode(code?: string | null): boolean {
  return Boolean(code && PERMANENT_UPSTREAM_CODES.has(code));
}

export class UpstreamHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'UpstreamHttpError';
    this.status = status;
  }
}

export function classifyUpstreamError(err: unknown): {
  code: string;
  trippable: boolean;
  userSafeMessage: string;
} {
  if (err instanceof ProviderUnavailableError) {
    return {
      code: err.upstreamCode,
      trippable: err.upstreamCode !== 'upstream_not_found',
      userSafeMessage: err.message,
    };
  }
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return {
      code: 'upstream_timeout',
      trippable: true,
      userSafeMessage: 'ارتباط با پنل سرویس‌دهنده با تاخیر (Timeout) مواجه شد.',
    };
  }
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (status === 401 || status === 403) {
    return {
      code: 'upstream_auth_failed',
      trippable: true,
      userSafeMessage: 'احراز هویت سرور با پنل سرویس‌دهنده برقرار نشد.',
    };
  }
  if (status === 404) {
    return {
      code: 'upstream_not_found',
      trippable: false,
      userSafeMessage: 'اشتراک مورد نظر در پنل سرویس‌دهنده یافت نشد.',
    };
  }
  if (status === 429) {
    return {
      code: 'upstream_rate_limited',
      trippable: true,
      userSafeMessage: 'تعداد درخواست‌ها به سرور بالادستی زیاد است؛ کمی صبر کنید.',
    };
  }
  if (status >= 400 && status < 500) {
    return {
      code: 'upstream_bad_request',
      trippable: false,
      userSafeMessage: 'پارامترهای سرویس در تنظیمات محصول یا تست رایگان کامل نیست؛ لطفاً تنظیمات را بررسی کنید.',
    };
  }
  return {
    code: 'upstream_5xx',
    trippable: true,
    userSafeMessage: 'سرویس‌دهنده موقتاً در دسترس نیست؛ لطفاً دقایقی دیگر تلاش کنید.',
  };
}

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitSnapshot {
  providerKey: string;
  state: CircuitState;
  consecutiveFailures: number;
  openedUntilMs: number | null;
}

export class ResilientProviderProxy implements VpnProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedUntilMs: number | null = null;
  private halfOpenProbeActive = false;
  private killSwitched = false;
  private configuredMaxRetries = 1;
  private readonly recentErrors: Array<{ ts: number; code: string; message: string }> = [];

  constructor(
    private readonly inner: VpnProviderAdapter,
    private readonly opts: {
      failureThreshold?: number;
      cooldownMs?: number;
      nowMs?: () => number;
      onStateChange?: (snapshot: CircuitSnapshot) => void;
    } = {},
  ) {
    this.capabilities = inner.capabilities;
  }

  unwrapAdapter(): VpnProviderAdapter {
    return this.inner;
  }

  private now(): number {
    return this.opts.nowMs ? this.opts.nowMs() : Date.now();
  }

  private get failureThreshold(): number {
    return this.opts.failureThreshold ?? 5;
  }

  private get cooldownMs(): number {
    return this.opts.cooldownMs ?? 60_000;
  }

  setKillSwitch(enabled: boolean): void {
    this.killSwitched = enabled;
  }

  isKillSwitched(): boolean {
    return this.killSwitched;
  }

  setTimeoutMs(ms: number): void {
    this.inner.setTimeoutMs?.(ms);
  }

  setMaxRetries(retries: number): void {
    this.configuredMaxRetries = Math.max(0, Math.min(5, Math.trunc(retries)));
  }

  getRecentErrors(): Array<{ ts: number; code: string; message: string }> {
    return [...this.recentErrors];
  }

  private pushError(code: string, message: string): void {
    this.recentErrors.unshift({
      ts: this.now(),
      code,
      message: scrubSecretString(message).slice(0, 300),
    });
    if (this.recentErrors.length > 30) {
      this.recentErrors.length = 30;
    }
  }

  getCircuitSnapshot(): CircuitSnapshot {
    return {
      providerKey: this.capabilities.providerKey,
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedUntilMs: this.openedUntilMs,
    };
  }

  resetCircuit(): void {
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.openedUntilMs = null;
  }

  private setState(next: CircuitState): void {
    if (this.state !== next) {
      this.state = next;
      const snap = this.getCircuitSnapshot();
      logger.warn('provider.circuit', `Circuit state -> ${next}`, { ...snap });
      this.opts.onStateChange?.(snap);
    }
  }

  private async runWithBreaker<T>(fn: () => Promise<T>, allowRetry = false): Promise<T> {
    const now = this.now();
    if (this.state === 'open') {
      if (this.openedUntilMs !== null && now < this.openedUntilMs) {
        throw new ProviderUnavailableError(
          'upstream_circuit_open',
          `Provider ${this.capabilities.providerKey} circuit breaker open`,
        );
      }
      if (this.halfOpenProbeActive) {
        throw new ProviderUnavailableError(
          'upstream_circuit_open',
          `Provider ${this.capabilities.providerKey} half-open probe already in progress`,
        );
      }
      this.setState('half_open');
      this.halfOpenProbeActive = true;
    }

    const attempts = allowRetry ? this.configuredMaxRetries + 1 : 1;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await fn();
        this.consecutiveFailures = 0;
        this.openedUntilMs = null;
        this.halfOpenProbeActive = false;
        this.setState('closed');
        return result;
      } catch (err) {
        if (err instanceof UsernameTakenError) {
          this.halfOpenProbeActive = false;
          this.consecutiveFailures = 0;
          logger.warn('provider.call', 'Upstream duplicate username conflict', {
            providerKey: this.capabilities.providerKey,
          });
          throw err;
        }
        lastErr = err;
        const classified = classifyUpstreamError(err);
        if (attempt < attempts && classified.trippable) {
          await new Promise((r) => setTimeout(r, 150 * attempt));
          continue;
        }
        break;
      }
    }

    this.halfOpenProbeActive = false;
    const classified = classifyUpstreamError(lastErr);
    if (classified.trippable) {
      this.consecutiveFailures += 1;
      if (
        this.state === 'half_open' ||
        this.consecutiveFailures >= this.failureThreshold
      ) {
        this.openedUntilMs = this.now() + this.cooldownMs;
        this.setState('open');
      }
    }
    const rawMsg = lastErr instanceof Error ? lastErr.message : classified.userSafeMessage;
    if (classified.code === 'upstream_not_found') {
      logger.warn('provider.call', 'Upstream resource not found', {
        providerKey: this.capabilities.providerKey,
        upstreamCode: classified.code,
        detail: rawMsg,
      });
    } else {
      this.pushError(classified.code, rawMsg);
      logger.error('provider.call', 'Upstream provider error', {
        providerKey: this.capabilities.providerKey,
        upstreamCode: classified.code,
        err: lastErr,
      });
    }
    throw new ProviderUnavailableError(classified.code, classified.userSafeMessage);
  }

  async healthCheck(): Promise<ProviderHealthResult> {
    const start = this.now();
    try {
      // Never triple-retry background health probes: a slow upstream would stall 3x timeoutMs.
      const res = await this.runWithBreaker(() => this.inner.healthCheck(), false);
      return res;
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(0, this.now() - start),
        detail: err instanceof Error ? err.message : 'Health check failed',
      };
    }
  }

  createSubscription(input: ProviderCreateInput): Promise<ProviderSubscriptionResult> {
    return this.runWithBreaker(() => this.inner.createSubscription(input), false);
  }

  renewSubscription(input: ProviderRenewInput): Promise<ProviderRenewResult> {
    return this.runWithBreaker(() => this.inner.renewSubscription(input), false);
  }

  getSubscriptionStatus(upstreamId: string): Promise<ProviderLiveStatus> {
    return this.runWithBreaker(() => this.inner.getSubscriptionStatus(upstreamId), true);
  }

  findByExternalRef(externalRef: string): Promise<ProviderSubscriptionResult | null> {
    if (!this.inner.findByExternalRef) {
      return Promise.resolve(null);
    }
    return this.runWithBreaker(() => this.inner.findByExternalRef!(externalRef), true);
  }

  checkUsernameAvailable(username: string): Promise<boolean> {
    if (!this.inner.checkUsernameAvailable) {
      return Promise.resolve(true);
    }
    return this.runWithBreaker(() => this.inner.checkUsernameAvailable!(username), true);
  }

  enableSubscription(upstreamId: string): Promise<void> {
    if (!this.inner.enableSubscription) {
      return Promise.resolve();
    }
    return this.runWithBreaker(() => this.inner.enableSubscription!(upstreamId), false);
  }

  disableSubscription(upstreamId: string): Promise<void> {
    if (!this.inner.disableSubscription) {
      return Promise.resolve();
    }
    return this.runWithBreaker(() => this.inner.disableSubscription!(upstreamId), false);
  }

  resetUsage(upstreamId: string): Promise<void> {
    if (!this.inner.resetUsage) {
      return Promise.resolve();
    }
    return this.runWithBreaker(() => this.inner.resetUsage!(upstreamId), false);
  }

  updateSubscriptionLimits(input: ProviderUpdateLimitsInput): Promise<ProviderSubscriptionResult> {
    if (!this.inner.updateSubscriptionLimits) {
      return Promise.reject(
        new ProviderUnavailableError('unsupported', 'ویرایش مستقیم حجم و زمان برای این پنل پشتیبانی نمی‌شود.'),
      );
    }
    return this.runWithBreaker(() => this.inner.updateSubscriptionLimits!(input), false);
  }

  revokeSubscriptionLink(upstreamId: string): Promise<ProviderSubscriptionResult> {
    if (!this.inner.revokeSubscriptionLink) {
      return Promise.reject(new ProviderUnavailableError('unsupported', 'عملیات تغییر لینک پشتیبانی نمی‌شود.'));
    }
    return this.runWithBreaker(() => this.inner.revokeSubscriptionLink!(upstreamId), false);
  }

  listOptions(): Promise<ProviderOptionGroup[]> {
    if (!this.inner.listOptions) {
      return Promise.resolve([]);
    }
    return this.runWithBreaker(() => this.inner.listOptions!(), true);
  }

  getResellerStats() {
    if (
      !this.inner.getResellerStats ||
      this.killSwitched ||
      (this.state === 'open' && this.openedUntilMs !== null && this.now() < this.openedUntilMs)
    ) {
      return Promise.resolve(null);
    }
    return this.inner.getResellerStats().catch(() => null);
  }

  getExtendedTelemetry(): Promise<ProviderExtendedTelemetry | null> {
    if (
      !this.inner.getExtendedTelemetry ||
      this.killSwitched ||
      (this.state === 'open' && this.openedUntilMs !== null && this.now() < this.openedUntilMs)
    ) {
      return Promise.resolve(null);
    }
    return this.inner.getExtendedTelemetry().catch(() => null);
  }
}
