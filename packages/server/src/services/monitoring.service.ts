import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { count, desc, eq, inArray, isNull } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type { Bot } from 'grammy';
import type { AppDatabase } from '../db/index.js';
import { healthSnapshots, orders, systemIncidents } from '../db/schema.js';
import { scrubSecretString } from '../core/logging/logger.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { SettingsService } from './settings.service.js';

export interface SubsystemCheckResult {
  key: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

function tehranDayKey(nowMs = Date.now()): string {
  const offset = nowMs + 210 * 60 * 1000;
  return new Date(offset).toISOString().slice(0, 10);
}

export class MonitoringService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly bot: Bot,
    private readonly settingsService: SettingsService,
    private readonly rootDir = process.cwd(),
    private readonly backupStatusFile = process.env.BACKUP_STATUS_FILE || '',
  ) {}

  async runAllChecks(): Promise<{
    overallOk: boolean;
    checkedAt: number;
    dayKey: string;
    subsystems: SubsystemCheckResult[];
  }> {
    const checkedAt = Date.now();
    const dayKey = tehranDayKey(checkedAt);
    const subsystems: SubsystemCheckResult[] = [];

    // 1. Backend & SQLite WAL
    {
      const t0 = Date.now();
      try {
        const wal = (this.sqlite.pragma('journal_mode', { simple: true }) as string) ?? '';
        const q = (this.sqlite.pragma('quick_check', { simple: true }) as string) ?? '';
        const ok = wal.toLowerCase() === 'wal' && q.toLowerCase() === 'ok';
        subsystems.push({
          key: 'backend_db',
          label: 'بکند و پایگاه‌داده SQLite WAL',
          ok,
          latencyMs: Date.now() - t0,
          detail: `journal=${wal}, check=${q}, rss=${Math.round(process.memoryUsage().rss / 1048576)}MB`,
        });
      } catch (err) {
        subsystems.push({
          key: 'backend_db',
          label: 'بکند و پایگاه‌داده SQLite WAL',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'SQLite check failed'),
        });
      }
    }

    // 2. All Dynamic Provider Panel Instances
    const healthMap = await this.registry.healthCheckAll();
    const providerEntries = Object.entries(healthMap);
    if (providerEntries.length === 0) {
      subsystems.push({
        key: 'panels_none',
        label: 'پنل‌های بالادست',
        ok: false,
        latencyMs: 0,
        detail: 'هیچ پنل فعالی ثبت نشده است',
      });
    } else {
      for (const [key, h] of providerEntries) {
        const display = h.capabilities.displayName || key;
        const typeTag = h.capabilities.adapterType ?? key;
        subsystems.push({
          key,
          label: `پنل ${display} (${typeTag})`,
          ok: h.ok && !h.killSwitch,
          latencyMs: h.latencyMs,
          detail: `${h.detail} (circuit=${h.circuit.state}${h.killSwitch ? ', killSwitch=ON' : ''})`,
        });
      }
    }

    // 3. Telegram Webhook + Archive Channel + Alerts Channel
    {
      const t0 = Date.now();
      try {
        const info = await this.bot.api.getWebhookInfo();
        const archiveCfg = this.settingsService.getChannelConfig('archive');
        const alertsCfg = this.settingsService.getChannelConfig('alerts');
        let meId: number | null = null;
        const checkChan = async (ch: typeof archiveCfg, name: string) => {
          if (!ch.enabled || !ch.chatId.trim()) return { ok: true, label: `${name}=off` };
          if (!meId) {
            meId = (await this.bot.api.getMe()).id;
          }
          const mem = await this.bot.api.getChatMember(ch.chatId.trim(), meId);
          const canPost =
            mem.status === 'creator' ||
            (mem.status === 'administrator' &&
              (!('can_post_messages' in mem) || Boolean(mem.can_post_messages)));
          return { ok: canPost, label: `${name}=${canPost ? 'ok' : 'denied'}` };
        };
        const [archRes, alertRes] = await Promise.all([
          checkChan(archiveCfg, 'archive'),
          checkChan(alertsCfg, 'alerts'),
        ]);
        const nowSec = Math.floor(Date.now() / 1000);
        const pendingCount = info.pending_update_count ?? 0;
        const hasRecentWebhookError =
          Boolean(info.last_error_message) &&
          ((typeof info.last_error_date === 'number' && nowSec - info.last_error_date <= 1800) ||
            pendingCount >= 5);
        const ok = Boolean(info.url) && !hasRecentWebhookError && archRes.ok && alertRes.ok;
        const errSuffix =
          hasRecentWebhookError && info.last_error_message
            ? `, lastErr=${scrubSecretString(info.last_error_message).slice(0, 80)}`
            : '';
        subsystems.push({
          key: 'telegram_channel',
          label: 'وب‌هوک تلگرام و کانال‌ها',
          ok,
          latencyMs: Date.now() - t0,
          detail: `webhook=${info.url ? 'set' : 'unset'}, ${archRes.label}, ${alertRes.label}, pending=${pendingCount}${errSuffix}`,
        });
      } catch (err) {
        subsystems.push({
          key: 'telegram_channel',
          label: 'وب‌هوک تلگرام و کانال‌ها',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'Telegram check failed'),
        });
      }
    }

    // 4. Orders Provisioning Queue Health
    {
      const t0 = Date.now();
      try {
        const failedRow = this.db
          .select({ total: count() })
          .from(orders)
          .where(eq(orders.status, 'paid_provisioning_failed'))
          .get();
        const stuckRow = this.db
          .select({ total: count() })
          .from(orders)
          .where(inArray(orders.status, ['paid_provisioning', 'provisioning_in_progress']))
          .get();
        const failedCount = Number(failedRow?.total ?? 0);
        const stuckCount = Number(stuckRow?.total ?? 0);
        subsystems.push({
          key: 'assurance_queue',
          label: 'صف تحویل سفارش‌ها (Assurance)',
          ok: failedCount === 0,
          latencyMs: Date.now() - t0,
          detail: `failed=${failedCount}, inProgress=${stuckCount}`,
        });
      } catch (err) {
        subsystems.push({
          key: 'assurance_queue',
          label: 'صف تحویل سفارش‌ها (Assurance)',
          ok: false,
          latencyMs: Date.now() - t0,
          detail: scrubSecretString(err instanceof Error ? err.message : 'Queue query failed'),
        });
      }
    }

    // 5. Runtime Memory & Load
    {
      const t0 = Date.now();
      const rssMb = Math.round(process.memoryUsage().rss / 1048576);
      const heapMb = Math.round(process.memoryUsage().heapUsed / 1048576);
      const totalMemMb = Math.round(os.totalmem() / 1048576);
      const freeMemMb = Math.round(os.freemem() / 1048576);
      const uptimeMin = Math.round(process.uptime() / 60);
      subsystems.push({
        key: 'runtime_memory',
        label: 'منابع سرور (RAM / Uptime)',
        ok: rssMb < 350,
        latencyMs: Date.now() - t0,
        detail: `rss=${rssMb}MB, heap=${heapMb}MB, sysFree=${freeMemMb}/${totalMemMb}MB, uptime=${uptimeMin}m`,
      });
    }

    // 6. Backup Freshness
    {
      const t0 = Date.now();
      let detail = 'فایل وضعیت بکاپ یافت نشد';
      let ok = true;
      const statusPaths = Array.from(
        new Set([
          ...(this.backupStatusFile.trim() ? [this.backupStatusFile.trim()] : []),
          path.join(this.rootDir, 'data', 'last-backup.json'),
          ...(this.sqlite.name && this.sqlite.name !== ':memory:'
            ? [path.join(path.dirname(this.sqlite.name), 'last-backup.json')]
            : []),
        ]),
      );
      for (const p of statusPaths) {
        if (fs.existsSync(p)) {
          try {
            const st = fs.statSync(p);
            const ageHours = Math.round(((checkedAt - st.mtimeMs) / 3600_000) * 10) / 10;
            ok = ageHours <= 36;
            detail = `lastBackupAge=${ageHours}h`;
          } catch {
            ok = true;
          }
          break;
        }
      }
      subsystems.push({
        key: 'backup_freshness',
        label: 'وضعیت بکاپ دوره‌ای',
        ok,
        latencyMs: Date.now() - t0,
        detail,
      });
    }

    // 7. Frontends dist + pre-compressed bundles check
    {
      const t0 = Date.now();
      const candidateRoots = [this.rootDir, path.resolve(this.rootDir, '..', '..')];
      const resolvedRoot =
        candidateRoots.find((r) =>
          fs.existsSync(path.join(r, 'packages', 'web-miniapp', 'dist', 'index.html')),
        ) ?? this.rootDir;
      const miniHtml = path.join(resolvedRoot, 'packages', 'web-miniapp', 'dist', 'index.html');
      const adminHtml = path.join(resolvedRoot, 'packages', 'web-admin', 'dist', 'index.html');
      const ok =
        fs.existsSync(miniHtml) &&
        fs.existsSync(`${miniHtml}.br`) &&
        fs.existsSync(adminHtml) &&
        fs.existsSync(`${adminHtml}.br`);
      subsystems.push({
        key: 'frontends_csp',
        label: 'باندل‌های مینی‌اپ و پنل ادمین (Brotli/CSP)',
        ok,
        latencyMs: Date.now() - t0,
        detail: ok ? 'dist + .br آماده است' : 'بیلد فرانت‌اند یا فایل‌های فشرده یافت نشد',
      });
    }

    const overallOk = subsystems.every((s) => s.ok);

    this.db
      .insert(healthSnapshots)
      .values({
        dayKey,
        overallOk: overallOk ? 1 : 0,
        subsystemsJson: JSON.stringify(subsystems),
        checkedAt,
      })
      .run();

    for (const s of subsystems) {
      const openIncident = this.db
        .select()
        .from(systemIncidents)
        .where(isNull(systemIncidents.resolvedAt))
        .orderBy(desc(systemIncidents.id))
        .all()
        .find((i) => i.subsystem === s.key);

      if (!s.ok && !openIncident) {
        this.db
          .insert(systemIncidents)
          .values({
            subsystem: s.key,
            severity: s.key === 'backend_db' ? 'critical' : 'warning',
            message: s.detail.slice(0, 400),
            createdAt: checkedAt,
          })
          .run();
      } else if (s.ok && openIncident) {
        this.db
          .update(systemIncidents)
          .set({ resolvedAt: checkedAt })
          .where(eq(systemIncidents.id, openIncident.id))
          .run();
      }
    }

    return { overallOk, checkedAt, dayKey, subsystems };
  }

  hasSnapshotForToday(nowMs = Date.now()): boolean {
    const dayKey = tehranDayKey(nowMs);
    const row = this.db
      .select({ id: healthSnapshots.id })
      .from(healthSnapshots)
      .where(eq(healthSnapshots.dayKey, dayKey))
      .limit(1)
      .get();
    return Boolean(row);
  }

  getDashboard() {
    const latest = this.db
      .select()
      .from(healthSnapshots)
      .orderBy(desc(healthSnapshots.checkedAt))
      .limit(14)
      .all()
      .map((s) => ({
        id: s.id,
        dayKey: s.dayKey,
        overallOk: s.overallOk === 1,
        subsystems: JSON.parse(s.subsystemsJson) as SubsystemCheckResult[],
        checkedAt: s.checkedAt,
      }));

    const incidents = this.db
      .select()
      .from(systemIncidents)
      .orderBy(desc(systemIncidents.createdAt))
      .limit(30)
      .all();

    return { latestSnapshots: latest, incidents };
  }
}
