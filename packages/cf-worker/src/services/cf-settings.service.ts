import { DEFAULT_SETTINGS } from '../../../server/src/db/default-settings.js';
import { auditLogs, settings } from '../../../server/src/db/schema.js';
import {
  channelConfigSchema,
  DEFAULT_CHANNEL_CONFIG,
  runtimeSettingsSchema,
  type ChannelConfig,
  type ChannelEnvFallbacks,
  type ChannelKind,
  type RuntimeSettings,
} from '../../../server/src/services/settings.service.js';
import type { AppD1Database } from '../db/d1.js';

export class CfSettingsService {
  private cache: RuntimeSettings | null = null;
  private loaded = false;

  constructor(
    private readonly db: AppD1Database,
    private readonly envFallbacks: ChannelEnvFallbacks = {},
  ) {}

  invalidate(): void {
    this.cache = null;
    this.loaded = false;
  }

  getCached(): RuntimeSettings {
    return this.cache ?? runtimeSettingsSchema.parse(DEFAULT_SETTINGS);
  }

  async load(): Promise<RuntimeSettings> {
    if (this.loaded && this.cache) return this.cache;

    const rows = await this.db.select().from(settings);
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    const presentKeys = new Set<string>();

    for (const row of rows) {
      presentKeys.add(row.key);
      try {
        merged[row.key] = JSON.parse(row.valueJson);
      } catch {
        // preserve default when JSON malformed
      }
    }

    if (
      !merged.trial_provider_config &&
      merged.trial_solidlayer_plan_config &&
      merged.trial_provider_key === 'solidlayer'
    ) {
      merged.trial_provider_config = merged.trial_solidlayer_plan_config;
    }

    if (!presentKeys.has('receipt_archive_channel')) {
      const fbArchive = this.envFallbacks.receiptArchiveChannelId?.trim() ?? '';
      merged.receipt_archive_channel = fbArchive
        ? { ...DEFAULT_CHANNEL_CONFIG, enabled: true, chatId: fbArchive }
        : { ...DEFAULT_CHANNEL_CONFIG };
    }
    if (!presentKeys.has('admin_alerts_channel')) {
      const fbAlert = this.envFallbacks.adminAlertChannelId?.trim() ?? '';
      merged.admin_alerts_channel = fbAlert
        ? { ...DEFAULT_CHANNEL_CONFIG, enabled: true, chatId: fbAlert }
        : { ...DEFAULT_CHANNEL_CONFIG };
    }

    this.cache = runtimeSettingsSchema.parse(merged);
    this.loaded = true;
    return this.cache;
  }

  async getAllAsync(): Promise<RuntimeSettings> {
    return this.load();
  }

  getAll(): RuntimeSettings {
    return this.getCached();
  }

  async ensureSeededDefaults(opts: {
    appName?: string;
    appTitle?: string;
    defaultLocale?: string;
    usernamePrefix?: string;
    supportContact?: string;
    adminIds?: number[];
  }): Promise<void> {
    const existing = await this.db.select({ key: settings.key }).from(settings);
    const existingSet = new Set(existing.map((r) => r.key));
    const now = Date.now();
    const resolvedBrandName = opts.appName?.trim() || 'SubFlow';
    const resolvedLocale = opts.defaultLocale?.toLowerCase().startsWith('en') ? 'en-US' : 'fa-IR';
    const rawTitle = opts.appTitle?.trim();
    const isGenericTitle =
      !rawTitle ||
      rawTitle === 'SubFlow Admin Panel' ||
      rawTitle === `${resolvedBrandName} Admin Panel`;
    const resolvedBrandTitle = !isGenericTitle
      ? rawTitle
      : resolvedLocale === 'en-US'
        ? `${resolvedBrandName} Admin Panel`
        : `پنل مدیریت ${resolvedBrandName}`;
    const defaultBotTexts = DEFAULT_SETTINGS.bot_texts as Record<string, string>;
    const initialSettings: Record<string, unknown> = {
      ...DEFAULT_SETTINGS,
      brand_name: resolvedBrandName,
      brand_title: resolvedBrandTitle,
      admin_locale: resolvedLocale,
      username_prefix: opts.usernamePrefix?.trim().toLowerCase() ?? '',
      bot_texts: {
        ...defaultBotTexts,
        welcome: `به پنل کاربری ${resolvedBrandName} خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.`,
        shop_button_label: `فروشگاه ${resolvedBrandName}`,
        menu_button_label: `فروشگاه ${resolvedBrandName}`,
      },
      ...(opts.supportContact?.trim() ? { support_telegram: opts.supportContact.trim() } : {}),
      ...(opts.adminIds && opts.adminIds.length > 0 ? { admin_notify_chat_ids: opts.adminIds } : {}),
    };

    const inserts: Array<ReturnType<AppD1Database['$raw']['prepare']>> = [];
    for (const [k, v] of Object.entries(initialSettings)) {
      if (existingSet.has(k)) continue;
      inserts.push(
        this.db.$raw
          .prepare(
            `INSERT OR IGNORE INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, NULL)`,
          )
          .bind(k, JSON.stringify(v), now),
      );
    }
    if (inserts.length > 0) {
      await this.db.$raw.batch(inserts);
      this.invalidate();
    }
  }

  async getChannelConfig(kind: ChannelKind): Promise<ChannelConfig> {
    const all = await this.load();
    if (kind === 'archive') return all.receipt_archive_channel;
    if (kind === 'forced_join') return all.forced_join_channel;
    return all.admin_alerts_channel;
  }

  async saveChannelConfig(
    kind: ChannelKind,
    nextChannel: ChannelConfig,
    adminUserId: number,
    auditAction: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<ChannelConfig> {
    const dbKey =
      kind === 'archive'
        ? 'receipt_archive_channel'
        : kind === 'forced_join'
          ? 'forced_join_channel'
          : 'admin_alerts_channel';
    const current = await this.getChannelConfig(kind);
    const validated = channelConfigSchema.parse(nextChannel);
    const now = Date.now();

    await this.db.$raw.batch([
      this.db.$raw
        .prepare(
          `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(dbKey, JSON.stringify(validated), now, adminUserId),
      this.db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, before_json, after_json, payload_json, created_at)
           VALUES (?, ?, 'settings', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          adminUserId,
          auditAction,
          dbKey,
          meta.ipAddress ?? null,
          meta.userAgent ?? null,
          JSON.stringify(current),
          JSON.stringify(validated),
          JSON.stringify({ kind, chatId: validated.chatId, verified: validated.verified }),
          now,
        ),
    ]);

    this.invalidate();
    await this.load();
    return validated;
  }

  async updateMany(
    patch: Partial<RuntimeSettings>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<RuntimeSettings> {
    const current = await this.load();
    const mergedPatch: Partial<RuntimeSettings> = { ...patch };
    if (
      mergedPatch.trial_solidlayer_plan_config &&
      !mergedPatch.trial_provider_config &&
      (mergedPatch.trial_provider_key ?? current.trial_provider_key) === 'solidlayer'
    ) {
      mergedPatch.trial_provider_config = mergedPatch.trial_solidlayer_plan_config;
    }

    for (const chKey of ['receipt_archive_channel', 'admin_alerts_channel', 'forced_join_channel'] as const) {
      const incoming = mergedPatch[chKey];
      if (incoming) {
        const prev = current[chKey];
        const chatChanged = incoming.chatId.trim() !== prev.chatId.trim();
        if (chatChanged) {
          mergedPatch[chKey] = {
            ...incoming,
            verified: false,
            verifiedAt: null,
            chatTitle: null,
            lastError: null,
          };
        }
      }
    }

    const next = runtimeSettingsSchema.parse({ ...current, ...mergedPatch });
    const now = Date.now();
    const keys = Object.keys(mergedPatch) as Array<keyof RuntimeSettings>;
    const beforeDiff: Record<string, unknown> = {};
    const afterDiff: Record<string, unknown> = {};
    const batch = keys.map((key) => {
      beforeDiff[key] = current[key];
      afterDiff[key] = next[key];
      return this.db.$raw
        .prepare(
          `INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(key, JSON.stringify(next[key]), now, adminUserId);
    });

    if (keys.length > 0) {
      batch.push(
        this.db.$raw
          .prepare(
            `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, before_json, after_json, payload_json, created_at)
             VALUES (?, 'settings.update', 'settings', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            adminUserId,
            keys.join(','),
            meta.ipAddress ?? null,
            meta.userAgent ?? null,
            JSON.stringify(beforeDiff),
            JSON.stringify(afterDiff),
            JSON.stringify(mergedPatch),
            now,
          ),
      );
      await this.db.$raw.batch(batch);
    }

    this.cache = next;
    this.loaded = true;
    return next;
  }
}

export { auditLogs };
