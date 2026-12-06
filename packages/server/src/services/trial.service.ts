import crypto from 'node:crypto';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, freeTrials, orders, providerInstances, subscriptions, users } from '../db/schema.js';
import { runImmediateTx } from '../db/tx.js';
import type { ProvisioningService } from './provisioning.service.js';
import { resolveTrialProviderRule, type SettingsService } from './settings.service.js';

export type TrialClaimResult =
  | { outcome: 'disabled' }
  | { outcome: 'already_claimed' }
  | { outcome: 'completed'; subscription: typeof subscriptions.$inferSelect }
  | { outcome: 'provision_failed'; orderId: number; error: string };

export interface TrialOptionSummary {
  productId: number | null;
  providerKey: string;
  name: string;
  claimedCount: number;
  maxClaims: number;
  remainingClaims: number;
  claimed: boolean;
  available: boolean;
  volumeGb: number;
  durationHours: number;
}

export class TrialService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly settingsService: SettingsService,
    private readonly provisioningService: ProvisioningService,
  ) {}

  countActiveClaims(userId: number, providerKey?: string): number {
    const conds = [eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)];
    if (providerKey) {
      conds.push(eq(freeTrials.providerKey, providerKey));
    }
    const row = this.db
      .select({ total: count() })
      .from(freeTrials)
      .where(and(...conds))
      .get();
    return Number(row?.total ?? 0);
  }

  countActiveClaimsByProvider(userId: number): Map<string, number> {
    const rows = this.db
      .select({ providerKey: freeTrials.providerKey })
      .from(freeTrials)
      .where(and(eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)))
      .all();
    const counts = new Map<string, number>();
    for (const r of rows) {
      counts.set(r.providerKey, (counts.get(r.providerKey) ?? 0) + 1);
    }
    return counts;
  }

  hasActiveClaim(userId: number, providerKey?: string): boolean {
    return this.countActiveClaims(userId, providerKey) > 0;
  }

  listActiveClaimedProviders(userId: number): string[] {
    const cfg = this.settingsService.getAll();
    const counts = this.countActiveClaimsByProvider(userId);
    const total = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);
    const totalCap =
      cfg.trial_policy_mode === 'global_one'
        ? 1
        : cfg.trial_max_total_per_user > 0
          ? cfg.trial_max_total_per_user
          : null;
    if (totalCap !== null && total >= totalCap) {
      // Total cap exhausted: include any registered keys and claimed keys
      return Array.from(new Set([...counts.keys(), ...Object.keys(cfg.trial_provider_rules ?? {})]));
    }
    const exhausted: string[] = [];
    for (const [key, n] of counts.entries()) {
      const rule = resolveTrialProviderRule(cfg, key);
      if (!rule.enabled || n >= rule.maxClaimsPerUser) {
        exhausted.push(key);
      }
    }
    return exhausted;
  }

  buildTrialOptionsForUser(params: {
    userId: number;
    catalog: Array<{ id: number; name: string; providerKey: string }>;
    registeredProviderKeys: string[];
    providerDisplayNames?: Map<string, string>;
    isKillSwitched: (providerKey: string) => boolean;
  }): TrialOptionSummary[] {
    const cfg = this.settingsService.getAll();
    const counts = this.countActiveClaimsByProvider(params.userId);
    const totalActive = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);
    const totalCap =
      cfg.trial_policy_mode === 'global_one'
        ? 1
        : cfg.trial_max_total_per_user > 0
          ? cfg.trial_max_total_per_user
          : null;
    const totalRemaining = totalCap !== null ? Math.max(0, totalCap - totalActive) : null;

    if (cfg.trial_policy_mode !== 'choose_product') {
      const targetKey =
        cfg.trial_provider_key.trim() ||
        params.registeredProviderKeys[0] ||
        params.catalog[0]?.providerKey ||
        '';
      if (!targetKey) return [];
      const matched = params.catalog.find((p) => p.providerKey === targetKey);
      const rule = resolveTrialProviderRule(cfg, targetKey);
      if (!rule.enabled || rule.maxClaimsPerUser <= 0) {
        return [];
      }
      const effectiveMax = totalCap !== null ? Math.min(rule.maxClaimsPerUser, totalCap) : rule.maxClaimsPerUser;
      const claimedCount = counts.get(targetKey) ?? 0;
      const perProviderLeft = Math.max(0, rule.maxClaimsPerUser - claimedCount);
      const remainingClaims = totalRemaining !== null ? Math.min(perProviderLeft, totalRemaining) : perProviderLeft;
      return [
        {
          productId: matched?.id ?? null,
          providerKey: targetKey,
          name:
            rule.displayLabel ||
            matched?.name ||
            params.providerDisplayNames?.get(targetKey) ||
            'تست رایگان',
          claimedCount,
          maxClaims: effectiveMax,
          remainingClaims,
          claimed: remainingClaims <= 0,
          available:
            params.registeredProviderKeys.includes(targetKey) && !params.isKillSwitched(targetKey),
          volumeGb: rule.volumeGb,
          durationHours: rule.durationHours,
        },
      ];
    }

    const seenProviders = new Set<string>();
    const options: TrialOptionSummary[] = [];

    const pushProvider = (providerKey: string, prod?: { id: number; name: string }) => {
      if (!providerKey || seenProviders.has(providerKey)) return;
      seenProviders.add(providerKey);
      const rule = resolveTrialProviderRule(cfg, providerKey);
      if (!rule.enabled || rule.maxClaimsPerUser <= 0) return;

      const claimedCount = counts.get(providerKey) ?? 0;
      const effectiveMax = totalCap !== null ? Math.min(rule.maxClaimsPerUser, totalCap) : rule.maxClaimsPerUser;
      const perProviderLeft = Math.max(0, rule.maxClaimsPerUser - claimedCount);
      const remainingClaims = totalRemaining !== null ? Math.min(perProviderLeft, totalRemaining) : perProviderLeft;
      options.push({
        productId: prod?.id ?? null,
        providerKey,
        name:
          rule.displayLabel ||
          prod?.name ||
          params.providerDisplayNames?.get(providerKey) ||
          providerKey,
        claimedCount,
        maxClaims: effectiveMax,
        remainingClaims,
        claimed: remainingClaims <= 0,
        available:
          params.registeredProviderKeys.includes(providerKey) && !params.isKillSwitched(providerKey),
        volumeGb: rule.volumeGb,
        durationHours: rule.durationHours,
      });
    };

    for (const prod of params.catalog) {
      pushProvider(prod.providerKey, prod);
    }

    // Also expose panels explicitly enabled in trial_provider_rules even if they have no catalog product yet.
    for (const key of params.registeredProviderKeys) {
      const explicit = cfg.trial_provider_rules?.[key];
      if (explicit && explicit.enabled !== false && (explicit.maxClaimsPerUser ?? 1) > 0) {
        pushProvider(key);
      }
    }

    return options;
  }

  async claimFreeTrial(userId: number, preferredProviderKey?: string): Promise<TrialClaimResult> {
    const cfg = this.settingsService.getAll();
    if (!cfg.trial_enabled) {
      return { outcome: 'disabled' };
    }

    let providerKey =
      cfg.trial_policy_mode === 'choose_product'
        ? preferredProviderKey?.trim() || cfg.trial_provider_key.trim()
        : cfg.trial_provider_key.trim();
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

    const rule = resolveTrialProviderRule(cfg, providerKey);
    if (!rule.enabled || rule.maxClaimsPerUser <= 0) {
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

        const totalCap =
          cfg.trial_policy_mode === 'global_one'
            ? 1
            : cfg.trial_max_total_per_user > 0
              ? cfg.trial_max_total_per_user
              : null;

        if (totalCap !== null) {
          const totalActiveRow = txDb
            .select({ total: count() })
            .from(freeTrials)
            .where(and(eq(freeTrials.userId, userId), isNull(freeTrials.resetAt)))
            .get();
          if (Number(totalActiveRow?.total ?? 0) >= totalCap) {
            throw new Error('TRIAL_QUOTA_EXCEEDED');
          }
        }

        const providerActiveRow = txDb
          .select({ total: count() })
          .from(freeTrials)
          .where(
            and(
              eq(freeTrials.userId, userId),
              eq(freeTrials.providerKey, providerKey),
              isNull(freeTrials.resetAt),
            ),
          )
          .get();
        if (Number(providerActiveRow?.total ?? 0) >= rule.maxClaimsPerUser) {
          throw new Error('TRIAL_QUOTA_EXCEEDED');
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
            requestedDays: Math.max(1, Math.ceil(rule.durationHours / 24)),
            requestedGb: rule.volumeGb,
            renewalWarningAcknowledged: 1,
            amountToman: 0,
            status: 'paid_provisioning',
            idempotencyKey: `trial:${userId}:${crypto.randomUUID()}`,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();

        const trial = txDb
          .insert(freeTrials)
          .values({
            userId,
            orderId: order.id,
            subscriptionId: null,
            providerKey,
            volumeGb: rule.volumeGb,
            durationHours: rule.durationHours,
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
        msg.includes('TRIAL_QUOTA_EXCEEDED') ||
        msg.includes('GLOBAL_TRIAL_ALREADY_CLAIMED') ||
        msg.includes('UNIQUE constraint failed')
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
