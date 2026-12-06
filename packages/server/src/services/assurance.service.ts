import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, orders, subscriptions, users } from '../db/schema.js';
import { logger } from '../core/logging/logger.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { NotifierService } from './notifier.service.js';
import type { OrderService } from './order.service.js';
import { classifyProvisionFailure } from './provisioning.service.js';
import type { ProvisioningService } from './provisioning.service.js';
import { handlePaidOrderProvisionFailure } from './order-failure.js';
import type { SettingsService } from './settings.service.js';

const MAX_AUTO_RETRY_ATTEMPTS = 5;
const BACKOFF_SCHEDULE_MS = [20_000, 40_000, 90_000, 180_000];
const MAX_RETRY_WINDOW_MS = 15 * 60_000;
const PERMANENT_SWEEP_GRACE_MS = 45_000;

export function isAmbiguousRenewalError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  return /AmbiguousRenewalError|manual confirmation required/i.test(lastError);
}

export function isPermanentProvisionError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  return /UsernameTakenError|AmbiguousRenewalError|already exists|تکراری|نام کاربری|Product .* not found|Variant .* not found|Missing targetSubscriptionId|RenewalWarningRequired|is not renewable|manual confirmation|پارامترهای سرویس در تنظیمات|یافت نشد|پشتیبانی نمی‌شود/i.test(
    lastError,
  );
}

export interface AssuranceCycleReport {
  stuckRecovered: number;
  checkedProviders: Record<string, boolean>;
  retried: number;
  recovered: number;
  delivered: number;
  skippedUnhealthy: number;
  failed: number;
}

export class AssuranceService {
  private running = false;

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly settingsService: SettingsService,
    private readonly orderService: OrderService,
    private readonly provisioningService: ProvisioningService,
    private readonly notifierService: NotifierService,
  ) {}

  async runCycle(options: { ignoreCooldownMs?: boolean } = {}): Promise<AssuranceCycleReport> {
    if (this.running) {
      return {
        stuckRecovered: 0,
        checkedProviders: {},
        retried: 0,
        recovered: 0,
        delivered: 0,
        skippedUnhealthy: 0,
        failed: 0,
      };
    }
    this.running = true;

    const report: AssuranceCycleReport = {
      stuckRecovered: 0,
      checkedProviders: {},
      retried: 0,
      recovered: 0,
      delivered: 0,
      skippedUnhealthy: 0,
      failed: 0,
    };

    try {
      const now = Date.now();
      const cooldownCutoff = options.ignoreCooldownMs ? now : now - 15_000;
      const deliveryCooldownCutoff = options.ignoreCooldownMs ? now : now - 15_000;
      report.stuckRecovered = this.orderService.recoverStuckOrders(120_000);

      // Step 1A: Sweep any permanent-refundable or retry-exhausted orders so no paid order hangs in limbo
      const pendingFailedOrders = this.db
        .select()
        .from(orders)
        .where(
          and(
            inArray(orders.orderType, ['purchase', 'renew']),
            inArray(orders.status, ['paid_provisioning', 'paid_provisioning_failed']),
          ),
        )
        .orderBy(asc(orders.createdAt), asc(orders.id))
        .limit(30)
        .all();

      for (const ord of pendingFailedOrders) {
        if (isAmbiguousRenewalError(ord.lastError)) {
          continue;
        }
        const classified = ord.lastError
          ? classifyProvisionFailure(new Error(ord.lastError))
          : null;
        const permByText = isPermanentProvisionError(ord.lastError);
        const permanentRefundable =
          (permByText || classified?.failureKind === 'permanent_refundable') &&
          (options.ignoreCooldownMs || now - ord.updatedAt >= PERMANENT_SWEEP_GRACE_MS);
        const retriesExhausted =
          ord.provisionAttempts >= MAX_AUTO_RETRY_ATTEMPTS ||
          now - ord.createdAt >= MAX_RETRY_WINDOW_MS;

        if (!permanentRefundable && !retriesExhausted) {
          continue;
        }

        // Guard against race: if subscription already exists locally for a purchase, do not refund
        if (ord.orderType === 'purchase') {
          const existingLocal = this.db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.orderId, ord.id))
            .get();
          if (existingLocal) {
            this.db
              .update(orders)
              .set({
                status: 'completed',
                completedAt: ord.completedAt ?? now,
                nextRetryAt: null,
                lastError: null,
                updatedAt: now,
              })
              .where(eq(orders.id, ord.id))
              .run();
            report.recovered += 1;
            continue;
          }
        }

        await handlePaidOrderProvisionFailure(
          {
            orderService: this.orderService,
            notifierService: this.notifierService,
          },
          {
            order: ord,
            failureKind: permanentRefundable ? 'permanent_refundable' : 'transient_retryable',
            reasonCode: /نام کاربری|UsernameTakenError|already exists|taken/i.test(ord.lastError ?? '')
              ? 'username_taken'
              : (classified?.reasonCode ?? 'retries_exhausted'),
            error: ord.lastError || 'تلاش خودکار برای فعالسازی سفارش به نتیجه نرسید.',
            source: 'assurance',
            allowAutoRefund: true,
            exhausted: true,
          },
        );
      }

      // Step 1B: Strictly scope to paid/granted orders (NEVER auto-retry 'trial' orders!)
      const candidates = this.db
        .select()
        .from(orders)
        .where(
          and(
            inArray(orders.orderType, ['purchase', 'renew']),
            inArray(orders.status, ['paid_provisioning', 'paid_provisioning_failed']),
            sql`${orders.provisionAttempts} < ${MAX_AUTO_RETRY_ATTEMPTS}`,
            lte(orders.updatedAt, cooldownCutoff),
            or(isNull(orders.nextRetryAt), lte(orders.nextRetryAt, now)),
          ),
        )
        .orderBy(asc(orders.createdAt), asc(orders.id))
        .limit(20)
        .all()
        .filter((o) => !isPermanentProvisionError(o.lastError));

      const byProvider = new Map<string, Array<typeof orders.$inferSelect>>();
      for (const ord of candidates) {
        // Local DB sanity guard: if subscription row already exists for this purchase order, finalize cleanly without calling panel
        if (ord.orderType === 'purchase') {
          const existingLocal = this.db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.orderId, ord.id))
            .get();
          if (existingLocal) {
            this.db
              .update(orders)
              .set({
                status: 'completed',
                completedAt: ord.completedAt ?? now,
                nextRetryAt: null,
                lastError: null,
                updatedAt: now,
              })
              .where(eq(orders.id, ord.id))
              .run();
            report.recovered += 1;
            continue;
          }
        }
        const list = byProvider.get(ord.providerKey) ?? [];
        list.push(ord);
        byProvider.set(ord.providerKey, list);
      }

      const controls = this.settingsService.getAll().provider_controls ?? {};

      for (const [providerKey, providerOrders] of byProvider.entries()) {
        if (!this.registry.has(providerKey)) continue;
        if (controls[providerKey]?.killSwitch || this.registry.isKillSwitched(providerKey)) {
          report.skippedUnhealthy += providerOrders.length;
          continue;
        }

        let healthy = false;
        try {
          const health = await this.registry.get(providerKey).healthCheck();
          healthy = health.ok;
        } catch {
          healthy = false;
        }
        report.checkedProviders[providerKey] = healthy;

        if (!healthy) {
          report.skippedUnhealthy += providerOrders.length;
          const deferUntil = Date.now() + 120_000;
          for (const ord of providerOrders) {
            this.db
              .update(orders)
              .set({ nextRetryAt: deferUntil, updatedAt: Date.now() })
              .where(eq(orders.id, ord.id))
              .run();
          }
          continue;
        }

        if (this.registry.get(providerKey).getCircuitSnapshot().state === 'open') {
          this.registry.get(providerKey).resetCircuit();
        }

        for (const ord of providerOrders) {
          report.retried += 1;
          const res = await this.provisioningService.executeOrder(ord.id);
          if (res.outcome === 'completed') {
            report.recovered += 1;
            const sent = await this.notifierService.deliverSubscriptionToUser(
              res.order.userId,
              res.subscription,
              res.order.orderType === 'renew'
                ? '✅ تمدید اشتراک شما پس از بررسی خودکار سیستم فعال و تحویل داده شد:'
                : '✅ سفارش شما پس از بررسی خودکار سیستم فعال و تحویل داده شد:',
              res.order.id,
            );
            if (sent) {
              report.delivered += 1;
            }
            this.db
              .insert(auditLogs)
              .values({
                adminUserId: null,
                action: 'order.auto_recovered',
                targetType: 'order',
                targetId: String(ord.id),
                afterJson: JSON.stringify({
                  subscriptionId: res.subscription.id,
                  deliveredToUser: sent,
                }),
                payloadJson: JSON.stringify({
                  providerKey,
                  attempts: res.order.provisionAttempts,
                }),
                createdAt: Date.now(),
              })
              .run();
          } else if (res.outcome === 'failed') {
            report.failed += 1;
            const idx = Math.min(
              BACKOFF_SCHEDULE_MS.length - 1,
              Math.max(0, res.order.provisionAttempts - 1),
            );
            const backoffMs = BACKOFF_SCHEDULE_MS[idx] ?? 180_000;
            const exhausted =
              res.order.provisionAttempts >= MAX_AUTO_RETRY_ATTEMPTS ||
              Date.now() - ord.createdAt >= MAX_RETRY_WINDOW_MS;
            if (res.failureKind === 'transient_retryable' && !exhausted) {
              this.db
                .update(orders)
                .set({ nextRetryAt: Date.now() + backoffMs, updatedAt: Date.now() })
                .where(eq(orders.id, ord.id))
                .run();
            }

            await handlePaidOrderProvisionFailure(
              {
                orderService: this.orderService,
                notifierService: this.notifierService,
              },
              {
                order: res.order,
                failureKind: res.failureKind,
                reasonCode: res.reasonCode,
                error: res.error,
                source: 'assurance',
                allowAutoRefund: true,
                exhausted,
                notifyUser: res.failureKind !== 'transient_retryable' || exhausted,
              },
            );
          }
        }
      }

      // Step 2: Deliver completed paid/renew orders whose Telegram delivery did NOT complete (excluding trials and recently-finished requests)
      const undelivered = this.db
        .select({
          order: orders,
        })
        .from(orders)
        .innerJoin(users, eq(orders.userId, users.id))
        .where(
          and(
            eq(orders.status, 'completed'),
            isNull(orders.deliveredToUserAt),
            inArray(orders.orderType, ['purchase', 'renew']),
            or(isNull(orders.completedAt), lte(orders.completedAt, deliveryCooldownCutoff)),
            or(isNull(orders.deliveryClaimedAt), lte(orders.deliveryClaimedAt, now - 60_000)),
            eq(users.isBanned, 0),
            isNull(users.botBlockedAt),
          ),
        )
        .orderBy(asc(orders.completedAt), asc(orders.id))
        .limit(25)
        .all();

      for (const { order } of undelivered) {
        const sub =
          order.orderType === 'renew' && order.targetSubscriptionId
            ? this.db
                .select()
                .from(subscriptions)
                .where(eq(subscriptions.id, order.targetSubscriptionId))
                .get()
            : this.db
                .select()
                .from(subscriptions)
                .where(eq(subscriptions.orderId, order.id))
                .get();

        if (!sub) continue;

        const sent = await this.notifierService.deliverSubscriptionToUser(
          order.userId,
          {
            orderId: order.id,
            label: sub.label,
            subscriptionUrl: sub.subscriptionUrl,
          },
          order.orderType === 'renew'
            ? '✅ اشتراک تمدیدشده شما (ارسال خودکار):'
            : '✅ اشتراک آماده شده شما (ارسال خودکار):',
          order.id,
        );
        if (sent) {
          report.delivered += 1;
          this.db
            .insert(auditLogs)
            .values({
              adminUserId: null,
              action: 'order.auto_delivered',
              targetType: 'order',
              targetId: String(order.id),
              afterJson: JSON.stringify({ subscriptionId: sub.id }),
              payloadJson: JSON.stringify({ userId: order.userId }),
              createdAt: Date.now(),
            })
            .run();
        }
      }
    } catch (err) {
      logger.error('assurance', 'Assurance cycle error', { err });
    } finally {
      this.running = false;
    }

    return report;
  }
}
