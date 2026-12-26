import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, like, lte, or, sql, type SQL } from 'drizzle-orm';
import { InlineKeyboard, type Bot } from 'grammy';
import QRCode from 'qrcode';
import type { SubscriptionStatus } from '../core/domain/types.js';
import { ProviderUnavailableError } from '../core/domain/errors.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, orders, products, subscriptions, users } from '../db/schema.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ProviderLiveStatus } from '../providers/types.js';
import { renderCheckoutTemplate, type SettingsService } from './settings.service.js';
import { runWithMessageKind } from './user-message.service.js';

export interface SubscriptionView {
  id: number;
  productId: number | null;
  productName: string;
  providerKey: string;
  label: string;
  isTrial: boolean;
  upstreamId: string;
  subscriptionUrl: string;
  status: SubscriptionStatus;
  usedBytes: number;
  totalBytes: number;
  expiresAtMs: number | null;
  createdAtMs: number;
  preservesSubscriptionUrlOnRenew: boolean;
  supportsResetLink: boolean;
}

interface CacheEntry {
  fetchedAt: number;
  data: ProviderLiveStatus;
}

const LIVE_CACHE_TTL_MS = 20_000;
const NOT_FOUND_CACHE_TTL_MS = 10 * 60_000;
const NOT_FOUND_INACTIVE_TTL_MS = 6 * 60 * 60_000;

function escapeHtmlBasic(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class SubscriptionService {
  private readonly liveCache = new Map<string, CacheEntry>();
  private readonly notFoundUntil = new Map<string, number>();

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly settingsService?: SettingsService,
  ) {}

  invalidateCache(providerKey?: string, upstreamId?: string): void {
    if (providerKey && upstreamId) {
      const key = `${providerKey}:${upstreamId}`;
      this.liveCache.delete(key);
      this.notFoundUntil.delete(key);
    } else {
      this.liveCache.clear();
      this.notFoundUntil.clear();
    }
  }

  private async fetchLiveCached(
    providerKey: string,
    upstreamId: string,
    isLikelyInactive = false,
  ): Promise<ProviderLiveStatus | null> {
    const cacheKey = `${providerKey}:${upstreamId}`;
    const now = Date.now();
    const cached = this.liveCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < LIVE_CACHE_TTL_MS) {
      return cached.data;
    }

    const negExpiry = this.notFoundUntil.get(cacheKey);
    if (negExpiry !== undefined) {
      if (now < negExpiry) {
        return cached?.data ?? null;
      }
      this.notFoundUntil.delete(cacheKey);
    }

    if (!this.registry.has(providerKey)) {
      return cached?.data ?? null;
    }

    try {
      const live = await this.registry.get(providerKey).getSubscriptionStatus(upstreamId);
      this.notFoundUntil.delete(cacheKey);
      this.liveCache.set(cacheKey, { fetchedAt: now, data: live });
      if (this.liveCache.size > 500) {
        const firstKey = this.liveCache.keys().next().value;
        if (firstKey) this.liveCache.delete(firstKey);
      }
      return live;
    } catch (err) {
      if (err instanceof ProviderUnavailableError && err.upstreamCode === 'upstream_not_found') {
        const ttl = isLikelyInactive ? NOT_FOUND_INACTIVE_TTL_MS : NOT_FOUND_CACHE_TTL_MS;
        this.notFoundUntil.set(cacheKey, now + ttl);
        if (this.notFoundUntil.size > 500) {
          const firstKey = this.notFoundUntil.keys().next().value;
          if (firstKey) this.notFoundUntil.delete(firstKey);
        }
      }
      return cached?.data ?? null;
    }
  }

  private deriveFallbackStatus(
    fallbackStatus: string | null,
    expiresAtMs: number | null,
    usedBytes: number,
    totalBytes: number,
  ): SubscriptionStatus {
    if (fallbackStatus === 'disabled') return 'disabled';
    if (fallbackStatus === 'on_hold') return 'on_hold';
    if (totalBytes > 0 && usedBytes >= totalBytes) return 'limited';
    if (expiresAtMs && expiresAtMs <= Date.now()) return 'expired';
    return 'active';
  }

  async listUserSubscriptions(userId: number): Promise<SubscriptionView[]> {
    const rows = this.db
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, userId),
          isNull(subscriptions.supersededBySubscriptionId),
        ),
      )
      .orderBy(desc(subscriptions.createdAt))
      .all();

    const nowMs = Date.now();
    const liveResults = await Promise.all(
      rows.map((row) => {
        const isExpiredTrial =
          row.isTrial === 1 &&
          row.cachedStatus === 'expired' &&
          row.cachedExpiresAt !== null &&
          row.cachedExpiresAt <= nowMs;
        if (isExpiredTrial) {
          return Promise.resolve(null);
        }
        const isLikelyInactive =
          row.cachedStatus === 'expired' ||
          row.cachedStatus === 'disabled' ||
          row.cachedStatus === 'limited' ||
          (row.cachedExpiresAt !== null && row.cachedExpiresAt <= nowMs);
        return this.fetchLiveCached(row.providerKey, row.upstreamId, isLikelyInactive);
      }),
    );

    const productNames = new Map<number, string>();
    for (const p of this.db.select({ id: products.id, name: products.name }).from(products).all()) {
      productNames.set(p.id, p.name);
    }

    const views: SubscriptionView[] = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      const live = liveResults[i] ?? null;
      const usedBytes = live ? live.usedBytes : (row.cachedUsedBytes ?? 0);
      const totalBytes = live ? live.totalBytes : (row.cachedTotalBytes ?? 0);
      const expiresAtMs = live ? live.expiresAtMs : row.cachedExpiresAt;
      const status = live
        ? live.status
        : this.deriveFallbackStatus(row.cachedStatus, expiresAtMs, usedBytes, totalBytes);

      if (live) {
        this.db
          .update(subscriptions)
          .set({
            subscriptionUrl: live.subscriptionUrl || row.subscriptionUrl,
            cachedStatus: status,
            cachedUsedBytes: usedBytes,
            cachedTotalBytes: totalBytes,
            cachedExpiresAt: expiresAtMs,
            lastSyncedAt: Date.now(),
          })
          .where(eq(subscriptions.id, row.id))
          .run();
      }

      const caps = this.registry.has(row.providerKey)
        ? this.registry.get(row.providerKey).capabilities
        : null;
      const preservesUrl = caps ? caps.preservesSubscriptionUrlOnRenew : true;
      const supportsResetLink = Boolean(caps?.supportsResetLink);

      views.push({
        id: row.id,
        productId: row.productId,
        productName: (row.productId ? productNames.get(row.productId) : null) ?? row.providerKey,
        providerKey: row.providerKey,
        label: row.label,
        isTrial: row.isTrial === 1,
        upstreamId: row.upstreamId,
        subscriptionUrl: live?.subscriptionUrl || row.subscriptionUrl,
        status,
        usedBytes,
        totalBytes,
        expiresAtMs,
        createdAtMs: row.createdAt,
        preservesSubscriptionUrlOnRenew: preservesUrl,
        supportsResetLink,
      });
    }

    return views;
  }

  countActiveForUser(userId: number): number {
    const row = this.db
      .select({ n: count() })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, userId),
          isNull(subscriptions.supersededBySubscriptionId),
        ),
      )
      .get();
    return row?.n ?? 0;
  }

  hasFreshCacheForUser(userId: number): boolean {
    const rows = this.db
      .select({
        providerKey: subscriptions.providerKey,
        upstreamId: subscriptions.upstreamId,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, userId),
          isNull(subscriptions.supersededBySubscriptionId),
        ),
      )
      .all();
    const now = Date.now();
    return rows.every((row) => {
      const entry = this.liveCache.get(`${row.providerKey}:${row.upstreamId}`);
      return Boolean(entry && now - entry.fetchedAt < LIVE_CACHE_TTL_MS);
    });
  }

  getById(subscriptionId: number) {
    return (
      this.db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, subscriptionId))
        .get() ?? null
    );
  }

  getByIdForUser(subscriptionId: number, userId: number) {
    const row = this.db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, subscriptionId))
      .get();
    if (!row || row.userId !== userId || row.supersededBySubscriptionId !== null) return null;
    return row;
  }

  previewRenewal(subscriptionId: number, userId: number) {
    const sub = this.getByIdForUser(subscriptionId, userId);
    if (!sub || sub.isTrial === 1) return null;
    const preserves = this.registry.has(sub.providerKey)
      ? this.registry.get(sub.providerKey).capabilities.preservesSubscriptionUrlOnRenew
      : true;
    const warningMessage = preserves
      ? null
      : (this.settingsService?.getAll().bot_texts.replacement_renewal_warning ??
        'توجه: تمدید روی این سرویس باعث تغییر لینک اشتراک قبلی می‌شود.');
    return {
      subscription: sub,
      preservesSubscriptionUrlOnRenew: preserves,
      requiresWarningAcknowledgement: !preserves,
      warningMessage,
    };
  }

  async revokeSubscriptionLinkForUser(subscriptionId: number, userId: number) {
    const row = this.getByIdForUser(subscriptionId, userId);
    if (!row || !this.registry.has(row.providerKey)) {
      return null;
    }
    const adapter = this.registry.get(row.providerKey);
    if (!adapter.capabilities.supportsResetLink || !adapter.revokeSubscriptionLink) {
      throw new Error('تغییر لینک اشتراک برای این سرویس پشتیبانی نمی‌شود.');
    }
    const updated = await adapter.revokeSubscriptionLink(row.upstreamId);
    this.invalidateCache(row.providerKey, row.upstreamId);
    const now = Date.now();
    const saved = this.db
      .update(subscriptions)
      .set({
        subscriptionUrl: updated.subscriptionUrl,
        cachedStatus: updated.status,
        cachedUsedBytes: updated.usedBytes,
        cachedTotalBytes: updated.totalBytes,
        cachedExpiresAt: updated.expiresAtMs,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, row.id))
      .returning()
      .get();
    return saved ?? null;
  }

  markLocallyExpiredSubscriptions(now = Date.now()): number {
    const updated = this.db
      .update(subscriptions)
      .set({
        cachedStatus: 'expired',
        updatedAt: now,
      })
      .where(
        and(
          isNull(subscriptions.supersededBySubscriptionId),
          inArray(subscriptions.cachedStatus, ['active', 'on_hold']),
          isNotNull(subscriptions.cachedExpiresAt),
          lte(subscriptions.cachedExpiresAt, now),
        ),
      )
      .returning({ id: subscriptions.id })
      .all();
    return updated.length;
  }

  private async sendUserReminderSafely(
    bot: Bot,
    userId: number,
    text: string,
    replyMarkup: InlineKeyboard,
  ): Promise<boolean> {
    try {
      await runWithMessageKind('reminder', () =>
        bot.api.sendMessage(userId, text, {
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
        }),
      );
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/403|blocked|deactivated|chat not found/i.test(msg)) {
        this.db
          .update(users)
          .set({ botBlockedAt: Date.now(), updatedAt: Date.now() })
          .where(eq(users.id, userId))
          .run();
      }
      return false;
    }
  }

  async runExpiryAndTrafficReminders(bot: Bot): Promise<{
    checked: number;
    sentExpiry3d: number;
    sentExpiry24h: number;
    sentLowTraffic: number;
    sentTrialExpired: number;
    markedExpired: number;
  }> {
    const now = Date.now();
    const markedExpired = this.markLocallyExpiredSubscriptions(now);
    const cfg = this.settingsService?.getAll();
    if (cfg && cfg.reminders_enabled === false) {
      return {
        checked: 0,
        sentExpiry3d: 0,
        sentExpiry24h: 0,
        sentLowTraffic: 0,
        sentTrialExpired: 0,
        markedExpired,
      };
    }

    const lowHours = cfg?.reminders_low_hours ?? 24;
    const h24 = lowHours * 3600_000;
    const h72 = Math.max(h24 + 3600_000, 72 * 3600_000);
    const lowPct = cfg?.reminders_low_traffic_percent ?? 15;
    const lowGbBytes = (cfg?.reminders_low_traffic_gb ?? 1) * 1024 * 1024 * 1024;

    const candidates = this.db
      .select({
        sub: subscriptions,
        isBanned: users.isBanned,
        botBlockedAt: users.botBlockedAt,
      })
      .from(subscriptions)
      .innerJoin(users, eq(subscriptions.userId, users.id))
      .where(
        and(
          eq(subscriptions.isTrial, 0),
          isNull(subscriptions.supersededBySubscriptionId),
          eq(subscriptions.cachedStatus, 'active'),
          eq(users.isBanned, 0),
          isNull(users.botBlockedAt),
        ),
      )
      .all();

    let sentExpiry3d = 0;
    let sentExpiry24h = 0;
    let sentLowTraffic = 0;
    let sentTrialExpired = 0;

    for (const { sub } of candidates) {
      const kb = new InlineKeyboard().text('🔄 تمدید سریع', `renew:sub:${sub.id}`);

      if (sub.cachedExpiresAt && sub.cachedExpiresAt > now) {
        const remainingMs = sub.cachedExpiresAt - now;
        if (remainingMs <= h24 && !sub.expiry24hNotifiedAt) {
          const tpl24h =
            cfg?.bot_texts.reminder_expiry_24h ||
            '⏳ یادآوری انقضای اشتراک\n\nکمتر از {hours} ساعت تا پایان اعتبار اشتراک {username} باقی مانده است. برای جلوگیری از قطع اتصال، از دکمه زیر تمدید کنید.';
          const ok = await this.sendUserReminderSafely(
            bot,
            sub.userId,
            renderCheckoutTemplate(escapeHtmlBasic(tpl24h), {
              hours: `<b>${lowHours.toLocaleString('fa-IR')}</b>`,
              username: `<code>${escapeHtmlBasic(sub.upstreamId)}</code>`,
            }),
            kb,
          );
          if (ok) {
            sentExpiry24h++;
            this.db
              .update(subscriptions)
              .set({
                expiry24hNotifiedAt: now,
                expiry3dNotifiedAt: sub.expiry3dNotifiedAt ?? now,
                updatedAt: now,
              })
              .where(eq(subscriptions.id, sub.id))
              .run();
          }
        } else if (remainingMs > h24 && remainingMs <= h72 && !sub.expiry3dNotifiedAt) {
          const tpl3d =
            cfg?.bot_texts.reminder_expiry_3d ||
            '⏳ یادآوری انقضای اشتراک\n\nکمتر از ۳ روز تا پایان اعتبار اشتراک {username} باقی مانده است.';
          const ok = await this.sendUserReminderSafely(
            bot,
            sub.userId,
            renderCheckoutTemplate(escapeHtmlBasic(tpl3d), {
              username: `<code>${escapeHtmlBasic(sub.upstreamId)}</code>`,
            }),
            kb,
          );
          if (ok) {
            sentExpiry3d++;
            this.db
              .update(subscriptions)
              .set({ expiry3dNotifiedAt: now, updatedAt: now })
              .where(eq(subscriptions.id, sub.id))
              .run();
          }
        }
      }

      if (
        sub.cachedTotalBytes &&
        sub.cachedTotalBytes > 0 &&
        sub.cachedUsedBytes !== null &&
        !sub.lowTrafficNotifiedAt
      ) {
        const remainingBytes = Math.max(0, sub.cachedTotalBytes - sub.cachedUsedBytes);
        const threshold = Math.max(lowGbBytes, Math.floor((sub.cachedTotalBytes * lowPct) / 100));
        if (remainingBytes <= threshold) {
          const remGb = Math.max(0, Math.round((remainingBytes / (1024 * 1024 * 1024)) * 100) / 100);
          const tplLow =
            cfg?.bot_texts.reminder_low_traffic ||
            '📉 هشدار کاهش حجم\n\nحجم باقی‌مانده اشتراک {username} به {remainingGb} گیگابایت رسیده است. در صورت نیاز می‌توانید هم‌اکنون تمدید کنید.';
          const ok = await this.sendUserReminderSafely(
            bot,
            sub.userId,
            renderCheckoutTemplate(escapeHtmlBasic(tplLow), {
              username: `<code>${escapeHtmlBasic(sub.upstreamId)}</code>`,
              remainingGb: `<b>${remGb}</b>`,
            }),
            kb,
          );
          if (ok) {
            sentLowTraffic++;
            this.db
              .update(subscriptions)
              .set({ lowTrafficNotifiedAt: now, updatedAt: now })
              .where(eq(subscriptions.id, sub.id))
              .run();
          }
        }
      }
    }

    const expiredTrialCandidates = this.db
      .select({ sub: subscriptions })
      .from(subscriptions)
      .innerJoin(users, eq(subscriptions.userId, users.id))
      .where(
        and(
          eq(subscriptions.isTrial, 1),
          isNull(subscriptions.supersededBySubscriptionId),
          isNotNull(subscriptions.cachedExpiresAt),
          lte(subscriptions.cachedExpiresAt, now),
          gte(subscriptions.cachedExpiresAt, now - 48 * 3600_000),
          isNull(subscriptions.expiry24hNotifiedAt),
          eq(users.isBanned, 0),
          isNull(users.botBlockedAt),
        ),
      )
      .all();

    if (expiredTrialCandidates.length > 0) {
      const paidUsers = new Set(
        this.db
          .select({ userId: orders.userId })
          .from(orders)
          .where(
            and(
              inArray(orders.orderType, ['purchase', 'renew']),
              eq(orders.status, 'completed'),
              sql`${orders.paymentMethod} != 'free'`,
            ),
          )
          .all()
          .map((r) => r.userId),
      );
      const nudgedUsers = new Set<number>();
      for (const { sub } of expiredTrialCandidates) {
        if (paidUsers.has(sub.userId) || nudgedUsers.has(sub.userId)) continue;
        const trialKb = new InlineKeyboard()
          .text('🛒 مشاهده تعرفه‌ها و خرید', 'nav:buy')
          .row()
          .text('💬 پشتیبانی', 'nav:support');
        const tplTrial =
          cfg?.bot_texts.reminder_trial_expired ||
          '✨ اشتراک تست شما به پایان رسید\n\nامیدواریم از کیفیت سرویس راضی بوده باشید. برای خرید اشتراک کامل با حجم و زمان دلخواه می‌توانید از دکمه زیر اقدام کنید یا با پشتیبانی در ارتباط باشید.';
        const ok = await this.sendUserReminderSafely(
          bot,
          sub.userId,
          escapeHtmlBasic(tplTrial),
          trialKb,
        );
        if (ok) {
          sentTrialExpired++;
          nudgedUsers.add(sub.userId);
          this.db
            .update(subscriptions)
            .set({ expiry24hNotifiedAt: now, updatedAt: now })
            .where(eq(subscriptions.id, sub.id))
            .run();
        }
      }
    }

    return {
      checked: candidates.length,
      sentExpiry3d,
      sentExpiry24h,
      sentLowTraffic,
      sentTrialExpired,
      markedExpired,
    };
  }

  async generateQrPngBuffer(url: string): Promise<Buffer> {
    return QRCode.toBuffer(url, {
      type: 'png',
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
  }

  async generateQrSvg(url: string): Promise<string> {
    return QRCode.toString(url, {
      type: 'svg',
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  }

  listAllSubscriptions(params: {
    q?: string;
    providerKey?: string;
    status?: string;
    isTrial?: boolean;
    userId?: number;
    expiryWindowHours?: number;
    minUsagePercent?: number;
    sortBy?: 'newest' | 'usage_desc' | 'expiry_asc';
    limit?: number;
    offset?: number;
  } = {}) {
    return this.queryAdminSubscriptions(params).rows;
  }

  queryAdminSubscriptions(params: {
    q?: string;
    providerKey?: string;
    status?: string;
    isTrial?: boolean;
    userId?: number;
    expiryWindowHours?: number;
    minUsagePercent?: number;
    sortBy?: 'newest' | 'usage_desc' | 'expiry_asc';
    limit?: number;
    offset?: number;
  } = {}) {
    const limit = Math.min(200, Math.max(1, params.limit ?? 50));
    const offset = Math.max(0, params.offset ?? 0);
    const conds: SQL[] = [isNull(subscriptions.supersededBySubscriptionId)];

    if (params.providerKey) {
      conds.push(eq(subscriptions.providerKey, params.providerKey));
    }
    if (params.status) {
      conds.push(eq(subscriptions.cachedStatus, params.status));
    }
    if (typeof params.isTrial === 'boolean') {
      conds.push(eq(subscriptions.isTrial, params.isTrial ? 1 : 0));
    }
    if (typeof params.userId === 'number' && Number.isInteger(params.userId) && params.userId > 0) {
      conds.push(eq(subscriptions.userId, params.userId));
    }
    if (
      typeof params.expiryWindowHours === 'number' &&
      Number.isFinite(params.expiryWindowHours) &&
      params.expiryWindowHours > 0
    ) {
      const now = Date.now();
      const cutoff = now + params.expiryWindowHours * 3600_000;
      conds.push(
        sql`${subscriptions.cachedExpiresAt} IS NOT NULL AND ${subscriptions.cachedExpiresAt} > ${now} AND ${subscriptions.cachedExpiresAt} <= ${cutoff}`,
      );
    }
    if (
      typeof params.minUsagePercent === 'number' &&
      Number.isFinite(params.minUsagePercent) &&
      params.minUsagePercent > 0
    ) {
      conds.push(
        sql`${subscriptions.cachedTotalBytes} IS NOT NULL AND ${subscriptions.cachedTotalBytes} > 0 AND (COALESCE(${subscriptions.cachedUsedBytes}, 0) * 100.0 / ${subscriptions.cachedTotalBytes}) >= ${params.minUsagePercent}`,
      );
    }
    const cleanQ = params.q?.trim().replace(/^@+/, '');
    if (cleanQ) {
      const idNum = Number(cleanQ);
      const parts: SQL[] = [
        like(subscriptions.upstreamId, `%${cleanQ}%`),
        like(subscriptions.label, `%${cleanQ}%`),
        like(users.username, `%${cleanQ}%`),
      ];
      if (Number.isInteger(idNum) && idNum > 0) {
        parts.push(
          eq(subscriptions.id, idNum),
          eq(subscriptions.userId, idNum),
        );
      }
      const joined = or(...parts);
      if (joined) conds.push(joined);
    }

    const whereExpr = and(...conds);
    const orderByExprs =
      params.sortBy === 'usage_desc'
        ? [sql`COALESCE(${subscriptions.cachedUsedBytes}, 0) DESC`, desc(subscriptions.id)]
        : params.sortBy === 'expiry_asc'
          ? [
              sql`CASE WHEN ${subscriptions.cachedExpiresAt} IS NULL THEN 9999999999999 ELSE ${subscriptions.cachedExpiresAt} END ASC`,
              desc(subscriptions.id),
            ]
          : [desc(subscriptions.createdAt), desc(subscriptions.id)];

    const rows = this.db
      .select({
        subscription: subscriptions,
        username: users.username,
        firstName: users.firstName,
        telegramId: users.id,
        productName: products.name,
      })
      .from(subscriptions)
      .leftJoin(users, eq(subscriptions.userId, users.id))
      .leftJoin(products, eq(subscriptions.productId, products.id))
      .where(whereExpr)
      .orderBy(...orderByExprs)
      .limit(limit)
      .offset(offset)
      .all();

    const cntRow = this.db
      .select({ totalMatched: sql<number>`COUNT(*)` })
      .from(subscriptions)
      .leftJoin(users, eq(subscriptions.userId, users.id))
      .where(whereExpr)
      .get();

    return {
      rows,
      totalMatched: Number(cntRow?.totalMatched ?? rows.length),
    };
  }

  getAdminSummary() {
    const now = Date.now();
    this.markLocallyExpiredSubscriptions(now);
    const in3d = now + 72 * 3600_000;
    const rows = this.db
      .select({
        providerKey: subscriptions.providerKey,
        cachedStatus: subscriptions.cachedStatus,
        isTrial: subscriptions.isTrial,
        cachedUsedBytes: subscriptions.cachedUsedBytes,
        cachedTotalBytes: subscriptions.cachedTotalBytes,
        cachedExpiresAt: subscriptions.cachedExpiresAt,
      })
      .from(subscriptions)
      .where(isNull(subscriptions.supersededBySubscriptionId))
      .all();

    let active = 0;
    let onHold = 0;
    let expired = 0;
    let limited = 0;
    let disabled = 0;
    let trial = 0;
    let expiringSoon3d = 0;
    let highUsage80 = 0;
    let totalUsedBytes = 0;
    let totalAllocatedBytes = 0;
    const byProviderMap = new Map<
      string,
      { providerKey: string; total: number; active: number; usedBytes: number; allocatedBytes: number }
    >();

    for (const r of rows) {
      const usedB = Number(r.cachedUsedBytes ?? 0);
      const allocB = Number(r.cachedTotalBytes ?? 0);
      totalUsedBytes += usedB;
      totalAllocatedBytes += allocB;

      let pEntry = byProviderMap.get(r.providerKey);
      if (!pEntry) {
        pEntry = { providerKey: r.providerKey, total: 0, active: 0, usedBytes: 0, allocatedBytes: 0 };
        byProviderMap.set(r.providerKey, pEntry);
      }
      pEntry.total += 1;
      pEntry.usedBytes += usedB;
      pEntry.allocatedBytes += allocB;
      if (r.cachedStatus === 'active' || r.cachedStatus === 'on_hold') {
        pEntry.active += 1;
      }

      if (r.isTrial === 1) trial += 1;
      if (r.cachedStatus === 'active') active += 1;
      else if (r.cachedStatus === 'on_hold') onHold += 1;
      else if (r.cachedStatus === 'expired') expired += 1;
      else if (r.cachedStatus === 'limited') limited += 1;
      else if (r.cachedStatus === 'disabled') disabled += 1;

      if (r.cachedExpiresAt && r.cachedExpiresAt > now && r.cachedExpiresAt <= in3d) {
        expiringSoon3d += 1;
      }
      if (
        r.cachedTotalBytes &&
        r.cachedTotalBytes > 0 &&
        ((r.cachedUsedBytes ?? 0) * 100) / r.cachedTotalBytes >= 80
      ) {
        highUsage80 += 1;
      }
    }

    return {
      total: rows.length,
      active,
      onHold,
      expired,
      limited,
      disabled,
      trial,
      expiringSoon3d,
      highUsage80,
      totalUsedBytes,
      totalAllocatedBytes,
      byProvider: Array.from(byProviderMap.values()).sort((a, b) => b.total - a.total),
    };
  }

  async bulkOperate(
    params: {
      ids: number[];
      action: 'sync' | 'enable' | 'disable' | 'adjust';
      addDays?: number;
      addGb?: number;
    },
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const uniqueIds = Array.from(new Set(params.ids.filter((id) => Number.isInteger(id) && id > 0)));
    let succeeded = 0;
    let failed = 0;
    const errors: Array<{ id: number; message: string }> = [];

    for (let i = 0; i < uniqueIds.length; i += 4) {
      const chunk = uniqueIds.slice(i, i + 4);
      await Promise.all(
        chunk.map(async (id) => {
          try {
            if (params.action === 'sync') {
              const r = await this.syncSubscriptionById(id);
              if (!r) throw new Error('Not found');
            } else if (params.action === 'enable') {
              const r = await this.setSubscriptionEnabled(id, true, adminUserId, meta);
              if (!r) throw new Error('Not found');
            } else if (params.action === 'disable') {
              const r = await this.setSubscriptionEnabled(id, false, adminUserId, meta);
              if (!r) throw new Error('Not found');
            } else if (params.action === 'adjust') {
              const r = await this.updateSubscriptionLimits(
                id,
                {
                  ...(params.addDays !== undefined ? { addDays: params.addDays } : {}),
                  ...(params.addGb !== undefined ? { addGb: params.addGb } : {}),
                },
                adminUserId,
                meta,
              );
              if (!r) throw new Error('Not found');
            }
            succeeded += 1;
          } catch (err) {
            failed += 1;
            if (errors.length < 10) {
              errors.push({ id, message: err instanceof Error ? err.message : 'Bulk action failed' });
            }
          }
        }),
      );
    }

    return { total: uniqueIds.length, succeeded, failed, errors };
  }

  async syncAllActiveSubscriptions(): Promise<{
    total: number;
    synced: number;
    failed: number;
    errors: Array<{ id: number; upstreamId: string; message: string }>;
  }> {
    const rows = this.db
      .select({ id: subscriptions.id, upstreamId: subscriptions.upstreamId })
      .from(subscriptions)
      .where(isNull(subscriptions.supersededBySubscriptionId))
      .all();

    let synced = 0;
    let failed = 0;
    const errors: Array<{ id: number; upstreamId: string; message: string }> = [];

    const chunkSize = 4;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (row) => {
          try {
            const res = await this.syncSubscriptionById(row.id);
            if (res) {
              synced += 1;
            } else {
              failed += 1;
            }
          } catch (err) {
            failed += 1;
            if (errors.length < 10) {
              errors.push({
                id: row.id,
                upstreamId: row.upstreamId,
                message: err instanceof Error ? err.message : 'Sync failed',
              });
            }
          }
        }),
      );
    }

    return { total: rows.length, synced, failed, errors };
  }

  async syncSubscriptionById(id: number) {
    const row = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
    if (!row || !this.registry.has(row.providerKey)) return null;
    this.invalidateCache(row.providerKey, row.upstreamId);
    const live = await this.registry.get(row.providerKey).getSubscriptionStatus(row.upstreamId);
    const now = Date.now();
    return this.db
      .update(subscriptions)
      .set({
        subscriptionUrl: live.subscriptionUrl || row.subscriptionUrl,
        cachedStatus: live.status,
        cachedUsedBytes: live.usedBytes,
        cachedTotalBytes: live.totalBytes,
        cachedExpiresAt: live.expiresAtMs,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, id))
      .returning()
      .get();
  }

  async setSubscriptionEnabled(
    id: number,
    enabled: boolean,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const row = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
    if (!row || !this.registry.has(row.providerKey)) return null;
    const adapter = this.registry.get(row.providerKey);
    if (enabled) {
      await adapter.enableSubscription(row.upstreamId);
    } else {
      await adapter.disableSubscription(row.upstreamId);
    }
    const synced = await this.syncSubscriptionById(id);
    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: enabled ? 'subscription.enable' : 'subscription.disable',
        targetType: 'subscription',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        afterJson: JSON.stringify({ enabled, cachedStatus: synced?.cachedStatus }),
        payloadJson: JSON.stringify({ providerKey: row.providerKey, upstreamId: row.upstreamId }),
        createdAt: Date.now(),
      })
      .run();
    return synced;
  }

  async resetSubscriptionUsage(
    id: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const row = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
    if (!row || !this.registry.has(row.providerKey)) return null;
    await this.registry.get(row.providerKey).resetUsage(row.upstreamId);
    const synced = await this.syncSubscriptionById(id);
    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'subscription.reset_usage',
        targetType: 'subscription',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        afterJson: JSON.stringify({ cachedUsedBytes: synced?.cachedUsedBytes ?? 0 }),
        payloadJson: JSON.stringify({ providerKey: row.providerKey, upstreamId: row.upstreamId }),
        createdAt: Date.now(),
      })
      .run();
    return synced;
  }

  async updateSubscriptionLimits(
    id: number,
    input: {
      totalGb?: number;
      addGb?: number;
      totalDays?: number;
      addDays?: number;
      note?: string;
    },
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const row = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
    if (!row || !this.registry.has(row.providerKey)) return null;

    const adapter = this.registry.get(row.providerKey);
    if (!adapter.updateSubscriptionLimits) {
      throw new Error('ویرایش مستقیم حجم و زمان برای این پنل پشتیبانی نمی‌شود.');
    }

    const updated = await adapter.updateSubscriptionLimits({
      upstreamId: row.upstreamId,
      totalGb: input.totalGb,
      addGb: input.addGb,
      totalDays: input.totalDays,
      addDays: input.addDays,
      note: input.note,
    });

    this.invalidateCache(row.providerKey, row.upstreamId);
    const now = Date.now();
    const saved = this.db
      .update(subscriptions)
      .set({
        subscriptionUrl: updated.subscriptionUrl || row.subscriptionUrl,
        cachedStatus: updated.status,
        cachedUsedBytes: updated.usedBytes,
        cachedTotalBytes: updated.totalBytes,
        cachedExpiresAt: updated.expiresAtMs,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, id))
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'subscription.update_limits',
        targetType: 'subscription',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: JSON.stringify({
          cachedTotalBytes: row.cachedTotalBytes,
          cachedExpiresAt: row.cachedExpiresAt,
        }),
        afterJson: JSON.stringify({
          cachedTotalBytes: saved?.cachedTotalBytes,
          cachedExpiresAt: saved?.cachedExpiresAt,
          cachedStatus: saved?.cachedStatus,
        }),
        payloadJson: JSON.stringify(input),
        createdAt: now,
      })
      .run();

    return saved;
  }

  async revokeSubscriptionLinkAdmin(
    id: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const row = this.db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
    if (!row || !this.registry.has(row.providerKey)) return null;
    const adapter = this.registry.get(row.providerKey);
    if (!adapter.capabilities.supportsResetLink || !adapter.revokeSubscriptionLink) {
      throw new Error('تغییر لینک اشتراک برای این پنل پشتیبانی نمی‌شود.');
    }
    const updated = await adapter.revokeSubscriptionLink(row.upstreamId);
    this.invalidateCache(row.providerKey, row.upstreamId);
    const now = Date.now();
    const saved = this.db
      .update(subscriptions)
      .set({
        subscriptionUrl: updated.subscriptionUrl,
        cachedStatus: updated.status,
        cachedUsedBytes: updated.usedBytes,
        cachedTotalBytes: updated.totalBytes,
        cachedExpiresAt: updated.expiresAtMs,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, id))
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'subscription.reset_link',
        targetType: 'subscription',
        targetId: String(id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        beforeJson: JSON.stringify({ subscriptionUrl: row.subscriptionUrl }),
        afterJson: JSON.stringify({ subscriptionUrl: saved?.subscriptionUrl }),
        payloadJson: JSON.stringify({ providerKey: row.providerKey, upstreamId: row.upstreamId }),
        createdAt: now,
      })
      .run();

    return saved ?? null;
  }
}
