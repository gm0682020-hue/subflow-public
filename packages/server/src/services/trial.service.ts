import crypto from 'node:crypto';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, freeTrials, orders, providerInstances, subscriptions, users } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { ProvisioningService } from './provisioning.service.js';
import type { SettingsService } from './settings.service.js';

export type TrialClaimResult =
  | { outcome: 'disabled' }
  | { outcome: 'already_claimed' }
  | { outcome: 'completed'; subscription: typeof subscriptions.$inferSelect }
  | { outcome: 'provision_failed'; orderId: number; error: string };

export class TrialService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly settingsService: SettingsService,
    private readonly provisioningService: ProvisioningService,
  ) {}

  hasActiveClaim(userId: number, providerKey?: string): boolean {
    const conds = [eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)];
    if (providerKey) {
      conds.push(eq(freeTrials.providerKey, providerKey));
    }
    const row = this.db
      .select({ id: freeTrials.id })
      .from(freeTrials)
      .where(and(...conds))
      .get();
    return Boolean(row);
  }

  listActiveClaimedProviders(userId: number): string[] {
    return this.db
      .select({ providerKey: freeTrials.providerKey })
      .from(freeTrials)
      .where(and(eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)))
      .all()
      .map((r) => r.providerKey);
  }

  async claimFreeTrial(userId: number, preferredProviderKey?: string): Promise<TrialClaimResult> {
    const cfg = this.settingsService.getAll();
    if (!cfg.trial_enabled) {
      return { outcome: 'disabled' };
    }

    let providerKey =
      (cfg.trial_policy_mode === 'choose_product' ? preferredProviderKey : undefined) ||
      cfg.trial_provider_key.trim() ||
      preferredProviderKey?.trim() ||
      '';
    if (!providerKey) {
      const firstActivePanel = this.db
        .select({ key: providerInstances.instanceKey })
        .from(providerInstances)
        .where(eq(providerInstances.isEnabled, 1))
        .orderBy(asc(providerInstances.sortOrder), asc(providerInstances.id))
        .get();
      providerKey = firstActivePanel?.key || this.provisioningService.getDefaultProviderKey();
    }
    if (!providerKey || cfg.provider_controls?.[providerKey]?.killSwitch) {
      return { outcome: 'disabled' };
    }
    let claimedOrderId: number;
    let trialRowId: number;

    try {
      const res = runImmediateTx(this.sqlite, this.db, (txDb) => {
        const user = txDb.select().from(users).where(eq(users.id, userId)).get();
        if (!user || user.isBanned === 1) {
          throw new Error('User is banned or does not exist');
        }

        if (cfg.trial_policy_mode === 'global_one') {
          const activeCountRow = txDb
            .select({ total: count() })
            .from(freeTrials)
            .where(and(eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)))
            .get();
          if ((activeCountRow?.total ?? 0) > 0) {
            throw new Error('GLOBAL_TRIAL_ALREADY_CLAIMED');
          }
        }

        const now = Date.now();
        const order = txDb
          .insert(orders)
          .values({
            userId,
            orderType: 'trial',
            paymentMethod: 'free',
            providerKey,
            variantId: null,
            targetSubscriptionId: null,
            requestedDays: Math.max(1, Math.ceil(cfg.trial_duration_hours / 24)),
            requestedGb: cfg.trial_volume_gb,
            renewalWarningAcknowledged: 1,
            amountToman: 0,
            status: 'paid_provisioning',
            idempotencyKey: `trial:${userId}:${crypto.randomUUID()}`,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();

        // Enforced mathematically by partial unique index idx_free_trials_one_active_per_user_provider
        const trial = txDb
          .insert(freeTrials)
          .values({
            userId,
            orderId: order.id,
            subscriptionId: null,
            providerKey,
            volumeGb: cfg.trial_volume_gb,
            durationHours: cfg.trial_duration_hours,
            claimedAt: now,
          })
          .returning()
          .get();

        return { orderId: order.id, trialId: trial.id };
      });
      claimedOrderId = res.orderId;
      trialRowId = res.trialId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('GLOBAL_TRIAL_ALREADY_CLAIMED') ||
        msg.includes('UNIQUE constraint failed') ||
        msg.includes('idx_free_trials_one_active_per_user')
      ) {
        return { outcome: 'already_claimed' };
      }
      throw err;
    }

    const prov = await this.provisioningService.executeOrder(claimedOrderId);
    if (prov.outcome === 'completed') {
      return { outcome: 'completed', subscription: prov.subscription };
    }

    // Release active claim lock and close failed trial order so it is never retried as a paid order
    runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      txDb
        .update(freeTrials)
        .set({ resetAt: now })
        .where(eq(freeTrials.id, trialRowId))
        .run();
      txDb
        .update(orders)
        .set({
          status: 'rejected',
          lastError: 'trial_provision_failed_released',
          updatedAt: now,
        })
        .where(eq(orders.id, claimedOrderId))
        .run();
    });

    return {
      outcome: 'provision_failed',
      orderId: claimedOrderId,
      error: prov.outcome === 'failed' ? prov.error : 'Not claimable',
    };
  }

  resetEligibility(
    userId: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): number {
    return runImmediateTx(this.sqlite, this.db, (txDb) => {
      const now = Date.now();
      const res = txDb
        .update(freeTrials)
        .set({
          resetAt: now,
          resetByAdminId: adminUserId,
        })
        .where(and(eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)))
        .run();

      txDb
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'trial.reset',
          targetType: 'user',
          targetId: String(userId),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify({ hadActiveTrial: res.changes > 0 }),
          afterJson: JSON.stringify({ hadActiveTrial: false }),
          payloadJson: JSON.stringify({ resetCount: res.changes }),
          createdAt: now,
        })
        .run();

      return res.changes;
    });
  }
}
