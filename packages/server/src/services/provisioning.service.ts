import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { ProviderUnavailableError, UsernameTakenError } from '../core/domain/errors.js';
import { generateRandomUsername, tryNormalizeCustomUsername } from '../core/domain/username.js';
import { scrubSecretString } from '../core/logging/logger.js';
import type { AppDatabase } from '../db/index.js';
import { freeTrials, orders, subscriptions } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { ProviderRegistry } from '../providers/registry.js';
import {
  isPermanentUpstreamCode,
  NO_MUTATION_UPSTREAM_CODES,
} from '../providers/resilience.js';
import type { ProviderSubscriptionResult } from '../providers/types.js';
import type { CatalogService } from './catalog.service.js';
import { resolveTrialProviderRule, type SettingsService } from './settings.service.js';

export type ProvisionFailureKind =
  | 'permanent_refundable'
  | 'permanent_manual'
  | 'transient_retryable';

export type ProvisionResult =
  | {
      outcome: 'completed';
      order: typeof orders.$inferSelect;
      subscription: typeof subscriptions.$inferSelect;
    }
  | {
      outcome: 'failed';
      order: typeof orders.$inferSelect;
      error: string;
      failureKind: ProvisionFailureKind;
      reasonCode: string;
    }
  | { outcome: 'not_claimable' };

export function classifyProvisionFailure(err: unknown): {
  failureKind: ProvisionFailureKind;
  reasonCode: string;
} {
  if (err instanceof UsernameTakenError) {
    return { failureKind: 'permanent_refundable', reasonCode: 'username_taken' };
  }
  if (err instanceof ProviderUnavailableError) {
    if (isPermanentUpstreamCode(err.upstreamCode)) {
      return { failureKind: 'permanent_refundable', reasonCode: err.upstreamCode };
    }
    return { failureKind: 'transient_retryable', reasonCode: err.upstreamCode || 'provider_unavailable' };
  }
  if (err instanceof Error) {
    if (/AmbiguousRenewalError|manual confirmation required/i.test(err.message)) {
      return { failureKind: 'permanent_manual', reasonCode: 'ambiguous_renewal' };
    }
    if (
      /Product .* not found|Variant .* not found|Missing productId|Missing targetSubscriptionId|is not renewable/i.test(
        err.message,
      )
    ) {
      return { failureKind: 'permanent_refundable', reasonCode: 'invalid_order_config' };
    }
    if ('code' in err && (err as { code?: unknown }).code === 'PROVIDER_NOT_REGISTERED') {
      return { failureKind: 'permanent_refundable', reasonCode: 'provider_not_registered' };
    }
  }
  const httpStatus = (err as { status?: unknown } | null | undefined)?.status;
  if (typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429) {
    return { failureKind: 'permanent_refundable', reasonCode: `upstream_http_${httpStatus}` };
  }
  return { failureKind: 'transient_retryable', reasonCode: 'provision_error' };
}

export class ProvisioningService {
  private readonly usernamePrefix: string;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly catalogService: CatalogService,
    private readonly settingsService: SettingsService,
    opts?: { usernamePrefix?: string },
  ) {
    const rawPrefix = opts?.usernamePrefix?.trim() || process.env.USERNAME_PREFIX?.trim() || 'sf';
    this.usernamePrefix = rawPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8) || 'sf';
  }

  getDefaultProviderKey(): string {
    return this.registry.keys()[0] ?? '';
  }

  async executeOrder(orderId: number): Promise<ProvisionResult> {
    const claimed = runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      return (
        txDb
          .update(orders)
          .set({
            status: 'provisioning_in_progress',
            updatedAt: now,
          })
          .where(
            and(
              eq(orders.id, orderId),
              inArray(orders.status, ['paid_provisioning', 'paid_provisioning_failed']),
            ),
          )
          .returning()
          .get() ?? null
      );
    });

    if (!claimed) {
      return { outcome: 'not_claimable' };
    }

    runImmediateTx(this.sqlite, this.db, (txDb) => {
      txDb
        .update(orders)
        .set({ provisionAttempts: claimed.provisionAttempts + 1, updatedAt: Date.now() })
        .where(eq(orders.id, orderId))
        .run();
    });
    const activeOrder: typeof orders.$inferSelect = {
      ...claimed,
      provisionAttempts: claimed.provisionAttempts + 1,
    };

    try {
      const sub =
        activeOrder.orderType === 'renew'
          ? await this.provisionRenew(activeOrder)
          : await this.provisionCreate(activeOrder);
      return { outcome: 'completed', order: this.getOrder(orderId)!, subscription: sub };
    } catch (err) {
      const errMsg = scrubSecretString(
        err instanceof Error ? err.message : 'Provisioning failed',
      );
      const { failureKind, reasonCode } = classifyProvisionFailure(err);
      const now = Date.now();
      const nextRetryAt = failureKind === 'transient_retryable' ? now + 20_000 : null;
      const failedOrder = runImmediateTx(this.sqlite, this.db, (txDb) => {
        return txDb
          .update(orders)
          .set({
            status: 'paid_provisioning_failed',
            lastError: errMsg.slice(0, 500),
            nextRetryAt,
            updatedAt: now,
          })
          .where(eq(orders.id, orderId))
          .returning()
          .get();
      });
      return {
        outcome: 'failed',
        order: failedOrder,
        error: errMsg,
        failureKind,
        reasonCode,
      };
    }
  }

  private getOrder(orderId: number) {
    return this.db.select().from(orders).where(eq(orders.id, orderId)).get() ?? null;
  }

  private resolveOrderPlanSpecs(order: typeof orders.$inferSelect): {
    providerKey: string;
    trafficGb: number;
    durationSeconds: number;
    durationDays: number;
    providerConfig: Record<string, unknown>;
    label: string;
  } {
    const runtimeSettings = this.settingsService.getAll();
    if (order.orderType === 'trial') {
      const providerKey = order.providerKey || runtimeSettings.trial_provider_key || this.registry.keys()[0] || '';
      const solidLegacy =
        runtimeSettings.trial_solidlayer_plan_config.services.length > 0
          ? runtimeSettings.trial_solidlayer_plan_config
          : (runtimeSettings.trial_provider_config as { services?: number[] });
      const instanceCfg = runtimeSettings.trial_instance_configs?.[providerKey];
      const providerConfig =
        instanceCfg && Object.keys(instanceCfg).length > 0
          ? instanceCfg
          : providerKey === 'solidlayer'
            ? {
                ...solidLegacy,
                ...(Array.isArray((runtimeSettings.trial_provider_config as { services?: unknown }).services) &&
                ((runtimeSettings.trial_provider_config as { services: unknown[] }).services.length > 0)
                  ? runtimeSettings.trial_provider_config
                  : {}),
              }
            : providerKey === 'pasargad'
              ? runtimeSettings.trial_pasargad_plan_config
              : runtimeSettings.trial_provider_config;
      const rule = resolveTrialProviderRule(runtimeSettings, providerKey);
      const trafficGb =
        order.requestedGb !== null && order.requestedGb > 0 ? order.requestedGb : rule.volumeGb;
      const durationHours = rule.durationHours;
      return {
        providerKey,
        trafficGb,
        durationSeconds: durationHours * 3600,
        durationDays: Math.max(1, Math.ceil(durationHours / 24)),
        providerConfig,
        label: `تست رایگان (${trafficGb} گیگ / ${durationHours} ساعت)`,
      };
    }

    if (order.variantId) {
      const variant = this.catalogService.getVariantById(order.variantId);
      if (!variant) {
        throw new Error(`Variant ${order.variantId} not found`);
      }
      return {
        providerKey: variant.providerKey,
        trafficGb: variant.trafficGb,
        durationSeconds: variant.durationDays * 86400,
        durationDays: variant.durationDays,
        providerConfig:
          Object.keys(variant.solidlayerParams).length > 0
            ? variant.solidlayerParams
            : variant.productProviderConfig,
        label: `${variant.productName} — ${variant.name}`,
      };
    }

    if (!order.productId || !order.requestedDays || !order.requestedGb) {
      throw new Error('Missing productId / requestedDays / requestedGb for custom order');
    }

    const product = this.catalogService.getProductById(order.productId);
    if (!product) {
      throw new Error(`Product ${order.productId} not found`);
    }

    return {
      providerKey: product.providerKey,
      trafficGb: order.requestedGb,
      durationSeconds: order.requestedDays * 86400,
      durationDays: order.requestedDays,
      providerConfig: product.providerConfig,
      label: `${product.name} — ${order.requestedGb} گیگ / ${order.requestedDays} روز`,
    };
  }

  async checkUsernameAvailability(
    providerKey: string,
    rawUsername: string,
  ): Promise<{ available: boolean; username: string; reason?: string }> {
    const username = tryNormalizeCustomUsername(rawUsername);
    if (!username) {
      return {
        available: false,
        username: rawUsername.trim(),
        reason:
          'فرمت نام کاربری نامعتبر است (۴ تا ۳۲ کاراکتر، شروع با حرف انگلیسی، مجاز: حروف انگلیسی، عدد، - و _).',
      };
    }

    const existingSub = this.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.providerKey, providerKey),
          sql`lower(${subscriptions.upstreamId}) = ${username}`,
        ),
      )
      .get();
    if (existingSub) {
      return {
        available: false,
        username,
        reason: 'این نام کاربری قبلاً در سیستم ثبت شده است.',
      };
    }

    const pendingOrder = this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.providerKey, providerKey),
          sql`lower(${orders.desiredUsername}) = ${username}`,
          notInArray(orders.status, ['rejected', 'refunded']),
        ),
      )
      .get();
    if (pendingOrder) {
      return {
        available: false,
        username,
        reason: 'این نام کاربری در یک سفارش در حال پردازش رزرو شده است.',
      };
    }

    if (this.registry.has(providerKey)) {
      const upstreamAvailable = await this.registry.get(providerKey).checkUsernameAvailable(username);
      if (!upstreamAvailable) {
        return {
          available: false,
          username,
          reason: 'این نام کاربری قبلاً در سرور ثبت شده است؛ لطفاً نام دیگری وارد کنید یا نام تصادفی بزنید.',
        };
      }
    }

    return { available: true, username };
  }

  private getEffectiveUsernamePrefix(): string {
    const runtimePrefix = this.settingsService.getAll().username_prefix?.trim();
    if (runtimePrefix) {
      const cleaned = runtimePrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8);
      if (cleaned) return cleaned;
    }
    return this.usernamePrefix;
  }

  async generateAvailableRandomUsername(providerKey: string, _userId?: number): Promise<string> {
    const effectivePrefix = this.getEffectiveUsernamePrefix();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const candidate = generateRandomUsername(effectivePrefix);
      try {
        const res = await this.checkUsernameAvailability(providerKey, candidate);
        if (res.available) return res.username;
      } catch {
        // Fallback to generated unique string if upstream lookup timed out
        return candidate;
      }
    }
    return generateRandomUsername(effectivePrefix);
  }

  private async provisionCreate(order: typeof orders.$inferSelect) {
    const existingByOrder = this.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.orderId, order.id))
      .get();
    if (existingByOrder) {
      const now = Date.now();
      this.db
        .update(orders)
        .set({
          status: 'completed',
          completedAt: order.completedAt ?? now,
          updatedAt: now,
          nextRetryAt: null,
          lastError: null,
        })
        .where(eq(orders.id, order.id))
        .run();
      return existingByOrder;
    }

    const spec = this.resolveOrderPlanSpecs(order);
    const adapter = this.registry.get(spec.providerKey);
    if (adapter.isKillSwitched()) {
      throw new ProviderUnavailableError(
        'upstream_circuit_open',
        `سرویس‌دهنده ${spec.providerKey} موقتاً توسط مدیریت متوقف شده است.`,
      );
    }
    const isTrial = order.orderType === 'trial';
    const effectivePrefix = this.getEffectiveUsernamePrefix();
    const username = order.desiredUsername?.trim()
      ? order.desiredUsername.trim()
      : isTrial
        ? `${effectivePrefix}_trial_${order.userId}_${order.id}`
        : `${effectivePrefix}_${order.userId}_${order.id}`;
    const note = `${effectivePrefix}-order-${order.id}`;

    const assertUpstreamOwnership = (upstreamId: string) => {
      const localSub = this.db
        .select({ id: subscriptions.id, userId: subscriptions.userId, orderId: subscriptions.orderId })
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.providerKey, spec.providerKey),
            eq(subscriptions.upstreamId, upstreamId),
          ),
        )
        .get();
      if (
        localSub &&
        (localSub.userId !== order.userId ||
          (localSub.orderId !== null && localSub.orderId !== order.id))
      ) {
        throw new UsernameTakenError(username);
      }
    };

    const allowIdempotentLookup =
      adapter.capabilities.supportsExternalReferenceLookup &&
      (!order.desiredUsername || order.provisionAttempts > 1);
    let upstream = allowIdempotentLookup ? await adapter.findByExternalRef(username) : null;
    if (upstream) {
      assertUpstreamOwnership(upstream.upstreamId);
    }

    if (!upstream) {
      try {
        upstream = await adapter.createSubscription({
          externalRef: username,
          username,
          trafficGb: spec.trafficGb,
          durationSeconds: spec.durationSeconds,
          note,
          telegramId: order.userId,
          providerConfig: spec.providerConfig,
        });
      } catch (err) {
        if (
          err instanceof UsernameTakenError &&
          order.provisionAttempts > 1 &&
          adapter.capabilities.supportsExternalReferenceLookup
        ) {
          const recovered = await adapter.findByExternalRef(username);
          if (recovered) {
            assertUpstreamOwnership(recovered.upstreamId);
            upstream = recovered;
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    }

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const existingSub = txDb
        .select()
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.providerKey, spec.providerKey),
            eq(subscriptions.upstreamId, upstream.upstreamId),
          ),
        )
        .get();

      if (
        existingSub &&
        (existingSub.userId !== order.userId ||
          (existingSub.orderId !== null && existingSub.orderId !== order.id))
      ) {
        throw new UsernameTakenError(username);
      }

      const subRow = existingSub
        ? txDb
            .update(subscriptions)
            .set({
              subscriptionUrl: upstream.subscriptionUrl,
              cachedStatus: upstream.status,
              cachedUsedBytes: upstream.usedBytes,
              cachedTotalBytes: upstream.totalBytes,
              cachedExpiresAt: upstream.expiresAtMs,
              lastSyncedAt: now,
              updatedAt: now,
            })
            .where(eq(subscriptions.id, existingSub.id))
            .returning()
            .get()
        : txDb
            .insert(subscriptions)
            .values({
              userId: order.userId,
              orderId: order.id,
              productId: order.productId ?? null,
              variantId: order.variantId ?? null,
              providerKey: spec.providerKey,
              isTrial: isTrial ? 1 : 0,
              upstreamId: upstream.upstreamId,
              subscriptionUrl: upstream.subscriptionUrl,
              label: spec.label,
              cachedStatus: upstream.status,
              cachedUsedBytes: upstream.usedBytes,
              cachedTotalBytes: upstream.totalBytes,
              cachedExpiresAt: upstream.expiresAtMs,
              lastSyncedAt: now,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();

      if (isTrial) {
        txDb
          .update(freeTrials)
          .set({ subscriptionId: subRow.id })
          .where(eq(freeTrials.orderId, order.id))
          .run();
      }

      txDb
        .update(orders)
        .set({
          status: 'completed',
          completedAt: now,
          updatedAt: now,
          nextRetryAt: null,
          lastError: null,
        })
        .where(eq(orders.id, order.id))
        .run();

      return subRow;
    });
  }

  private async provisionRenew(order: typeof orders.$inferSelect) {
    if (!order.targetSubscriptionId) {
      throw new Error('Missing targetSubscriptionId for renew order');
    }
    const existingSub = this.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, order.targetSubscriptionId))
      .get();
    if (!existingSub || existingSub.isTrial === 1 || existingSub.supersededBySubscriptionId !== null) {
      throw new Error(`Subscription ${order.targetSubscriptionId} is not renewable`);
    }

    const spec = this.resolveOrderPlanSpecs(order);
    const providerKey = existingSub.providerKey || spec.providerKey;
    const adapter = this.registry.get(providerKey);
    if (adapter.isKillSwitched() && !order.renewalCheckpointJson && order.renewalAppliedAt === null) {
      throw new ProviderUnavailableError(
        'upstream_circuit_open',
        `سرویس‌دهنده ${providerKey} موقتاً توسط مدیریت متوقف شده است.`,
      );
    }

    interface RenewalCheckpoint {
      inFlightStartedAt?: number;
      preExpiresAtMs?: number | null;
      preTotalBytes?: number;
      preUsedBytes?: number;
      preStatus?: string | null;
      targetSubId?: number;
      addedGb?: number;
      addedDays?: number;
      orderRef?: string;
      applied?: boolean;
      appliedAt?: number;
      replacedSubscriptionUrl?: boolean;
      upstream?: ProviderSubscriptionResult;
    }

    let checkpoint: RenewalCheckpoint | null = null;
    if (order.renewalCheckpointJson) {
      try {
        checkpoint = JSON.parse(order.renewalCheckpointJson) as RenewalCheckpoint;
      } catch {
        checkpoint = null;
      }
    }

    let upstream: ProviderSubscriptionResult | undefined;
    let replacedSubscriptionUrl = Boolean(checkpoint?.replacedSubscriptionUrl);

    if (order.renewalAppliedAt !== null || (checkpoint?.applied && checkpoint.upstream)) {
      if (checkpoint?.upstream) {
        upstream = checkpoint.upstream;
      } else {
        const live = await adapter.getSubscriptionStatus(existingSub.upstreamId);
        upstream = {
          upstreamId: live.upstreamId,
          username: existingSub.upstreamId,
          subscriptionUrl: live.subscriptionUrl,
          enabled: live.status !== 'disabled',
          usedBytes: live.usedBytes,
          totalBytes: live.totalBytes,
          expiresAtMs: live.expiresAtMs,
          status: live.status,
        };
      }
    } else if (checkpoint?.inFlightStartedAt) {
      // Previous attempt crashed or timed out after dispatching upstream renewal.
      let liveStatus: Awaited<ReturnType<typeof adapter.getSubscriptionStatus>> | null = null;
      if (adapter.capabilities.preservesSubscriptionUrlOnRenew) {
        try {
          liveStatus = await adapter.getSubscriptionStatus(existingSub.upstreamId);
        } catch {
          liveStatus = null;
        }
      }

      const expectedExtensionHalfMs = Math.floor(spec.durationDays * 86_400_000 * 0.5);
      const baseExpireMs = Math.max(
        checkpoint.inFlightStartedAt,
        checkpoint.preExpiresAtMs ?? 0,
      );
      const confirmedApplied = Boolean(
        liveStatus &&
          ((liveStatus.expiresAtMs !== null &&
            liveStatus.expiresAtMs >= baseExpireMs + expectedExtensionHalfMs) ||
            (checkpoint.preExpiresAtMs == null &&
              checkpoint.preTotalBytes !== undefined &&
              liveStatus.totalBytes !== checkpoint.preTotalBytes &&
              liveStatus.usedBytes <= (checkpoint.preUsedBytes ?? 0))),
      );

      if (!confirmedApplied || !liveStatus) {
        throw new Error(
          'AmbiguousRenewalError: Previous renewal attempt may have modified upstream state before restart/timeout; manual confirmation required before retrying',
        );
      }

      const appliedAt = Date.now();
      upstream = {
        upstreamId: liveStatus.upstreamId,
        username: existingSub.upstreamId,
        subscriptionUrl: liveStatus.subscriptionUrl,
        enabled: liveStatus.status !== 'disabled',
        usedBytes: liveStatus.usedBytes,
        totalBytes: liveStatus.totalBytes,
        expiresAtMs: liveStatus.expiresAtMs,
        status: liveStatus.status,
      };
      replacedSubscriptionUrl = false;
      const doneCheckpoint: RenewalCheckpoint = {
        applied: true,
        appliedAt,
        preExpiresAtMs: checkpoint.preExpiresAtMs,
        preTotalBytes: checkpoint.preTotalBytes,
        preUsedBytes: checkpoint.preUsedBytes,
        preStatus: checkpoint.preStatus ?? existingSub.cachedStatus,
        targetSubId: checkpoint.targetSubId ?? existingSub.id,
        addedGb: spec.trafficGb,
        addedDays: spec.durationDays,
        replacedSubscriptionUrl: false,
        upstream,
      };
      runImmediateTx(this.sqlite, this.db, (txDb) => {
        txDb
          .update(orders)
          .set({
            renewalAppliedAt: appliedAt,
            renewalCheckpointJson: JSON.stringify(doneCheckpoint),
            updatedAt: appliedAt,
          })
          .where(eq(orders.id, order.id))
          .run();
      });
    } else {
      const effectivePrefix = this.getEffectiveUsernamePrefix();
      const orderRef = `${effectivePrefix}_${order.userId}_${order.id}`;
      let preStatus: Awaited<ReturnType<typeof adapter.getSubscriptionStatus>> | null = null;
      try {
        preStatus = await adapter.getSubscriptionStatus(existingSub.upstreamId);
      } catch {
        preStatus = null;
      }

      const startCheckpoint: RenewalCheckpoint = {
        inFlightStartedAt: Date.now(),
        preExpiresAtMs: preStatus?.expiresAtMs ?? existingSub.cachedExpiresAt ?? null,
        preTotalBytes: preStatus?.totalBytes ?? existingSub.cachedTotalBytes ?? undefined,
        preUsedBytes: preStatus?.usedBytes ?? existingSub.cachedUsedBytes ?? undefined,
        preStatus: preStatus?.status ?? existingSub.cachedStatus ?? null,
        targetSubId: existingSub.id,
        addedGb: spec.trafficGb,
        addedDays: spec.durationDays,
        orderRef,
      };
      runImmediateTx(this.sqlite, this.db, (txDb) => {
        txDb
          .update(orders)
          .set({
            renewalCheckpointJson: JSON.stringify(startCheckpoint),
            updatedAt: Date.now(),
          })
          .where(eq(orders.id, order.id))
          .run();
      });

      let renewRes;
      try {
        renewRes = await adapter.renewSubscription({
          upstreamId: existingSub.upstreamId,
          orderRef,
          trafficGb: spec.trafficGb,
          durationDays: spec.durationDays,
          note: `${effectivePrefix}-renew-${order.id}`,
          providerConfig: spec.providerConfig,
        });
      } catch (err) {
        const httpStatus = (err as { status?: unknown } | null | undefined)?.status;
        const definiteNoMutation =
          (err instanceof ProviderUnavailableError &&
            NO_MUTATION_UPSTREAM_CODES.has(err.upstreamCode)) ||
          (typeof httpStatus === 'number' &&
            httpStatus >= 400 &&
            httpStatus < 500 &&
            !(err instanceof ProviderUnavailableError));
        if (definiteNoMutation) {
          runImmediateTx(this.sqlite, this.db, (txDb) => {
            txDb
              .update(orders)
              .set({
                renewalCheckpointJson: null,
                updatedAt: Date.now(),
              })
              .where(eq(orders.id, order.id))
              .run();
          });
        }
        throw err;
      }

      const appliedAt = Date.now();
      upstream = renewRes.subscription;
      replacedSubscriptionUrl = renewRes.replacedSubscriptionUrl;
      const doneCheckpoint: RenewalCheckpoint = {
        applied: true,
        appliedAt,
        preExpiresAtMs: startCheckpoint.preExpiresAtMs,
        preTotalBytes: startCheckpoint.preTotalBytes,
        preUsedBytes: startCheckpoint.preUsedBytes,
        preStatus: startCheckpoint.preStatus,
        targetSubId: existingSub.id,
        addedGb: spec.trafficGb,
        addedDays: spec.durationDays,
        replacedSubscriptionUrl,
        upstream,
      };
      runImmediateTx(this.sqlite, this.db, (txDb) => {
        txDb
          .update(orders)
          .set({
            renewalAppliedAt: appliedAt,
            renewalCheckpointJson: JSON.stringify(doneCheckpoint),
            updatedAt: appliedAt,
          })
          .where(eq(orders.id, order.id))
          .run();
      });
    }

    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      let subRow: typeof subscriptions.$inferSelect;

      if (replacedSubscriptionUrl && upstream.upstreamId !== existingSub.upstreamId) {
        const existingReplaced = txDb
          .select()
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.providerKey, providerKey),
              eq(subscriptions.upstreamId, upstream.upstreamId),
            ),
          )
          .get();
        subRow = existingReplaced
          ? txDb
              .update(subscriptions)
              .set({
                cachedStatus: upstream.status,
                cachedUsedBytes: upstream.usedBytes,
                cachedTotalBytes: upstream.totalBytes,
                cachedExpiresAt: upstream.expiresAtMs,
                lastSyncedAt: now,
                updatedAt: now,
              })
              .where(eq(subscriptions.id, existingReplaced.id))
              .returning()
              .get()
          : txDb
              .insert(subscriptions)
              .values({
                userId: order.userId,
                orderId: order.id,
                productId: order.productId ?? existingSub.productId,
                variantId: order.variantId ?? null,
                providerKey,
                isTrial: 0,
                upstreamId: upstream.upstreamId,
                subscriptionUrl: upstream.subscriptionUrl,
                label: spec.label,
                cachedStatus: upstream.status,
                cachedUsedBytes: upstream.usedBytes,
                cachedTotalBytes: upstream.totalBytes,
                cachedExpiresAt: upstream.expiresAtMs,
                lastSyncedAt: now,
                createdAt: now,
                updatedAt: now,
              })
              .returning()
              .get();

        txDb
          .update(subscriptions)
          .set({
            supersededBySubscriptionId: subRow.id,
            cachedStatus: 'disabled',
            updatedAt: now,
          })
          .where(eq(subscriptions.id, existingSub.id))
          .run();
      } else {
        subRow = txDb
          .update(subscriptions)
          .set({
            productId: order.productId ?? existingSub.productId,
            variantId: order.variantId ?? existingSub.variantId,
            upstreamId: upstream.upstreamId,
            subscriptionUrl: upstream.subscriptionUrl,
            label: spec.label,
            cachedStatus: upstream.status,
            cachedUsedBytes: upstream.usedBytes,
            cachedTotalBytes: upstream.totalBytes,
            cachedExpiresAt: upstream.expiresAtMs,
            lastSyncedAt: now,
            expiry3dNotifiedAt: null,
            expiry24hNotifiedAt: null,
            lowTrafficNotifiedAt: null,
            updatedAt: now,
          })
          .where(eq(subscriptions.id, existingSub.id))
          .returning()
          .get();
      }

      txDb
        .update(orders)
        .set({
          status: 'completed',
          completedAt: now,
          updatedAt: now,
          nextRetryAt: null,
          lastError: null,
        })
        .where(eq(orders.id, order.id))
        .run();

      return subRow;
    });
  }
}
