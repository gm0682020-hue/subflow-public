import crypto from 'node:crypto';
import fs from 'node:fs';
import { count } from 'drizzle-orm';
import { hashPassword } from '../core/security/crypto.js';
import { loadDotEnvIfPresent } from '../config/env.js';
import { DEFAULT_SETTINGS } from './default-settings.js';
import { openDatabase, type AppDatabase } from './index.js';
import { bankCards, adminUsers, settings } from './schema.js';

export function scrubEnvKeysIfWritable(envFilePath: string | undefined, keys: string[]): void {
  if (!envFilePath || keys.length === 0 || !fs.existsSync(envFilePath)) return;
  try {
    const raw = fs.readFileSync(envFilePath, 'utf8');
    const removeSet = new Set(keys);
    let changed = false;
    const kept = raw.split(/\r?\n/).filter((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return true;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) return true;
      const k = trimmed.slice(0, eq).trim();
      if (removeSet.has(k)) {
        changed = true;
        return false;
      }
      return true;
    });
    if (!changed) return;
    const tmpPath = `${envFilePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, `${kept.join('\n').replace(/\n*$/, '\n')}`, {
      mode: 0o600,
      encoding: 'utf8',
    });
    fs.renameSync(tmpPath, envFilePath);
  } catch {
    // Ignore permission errors when running as unprivileged service user after hardening
  }
}

export interface SeedOptions {
  bootstrapAdminUsername?: string;
  bootstrapAdminPassword?: string;
  bootstrapAdminTelegramId?: number;
  adminIds?: number[];
  supportContact?: string;
  appName?: string;
  appTitle?: string;
  usernamePrefix?: string;
  defaultLocale?: string;
  initialCard?: {
    number?: string;
    holder?: string;
    label?: string;
  };
}

export function hasAnyAdminUser(db: AppDatabase): boolean {
  const row = db.select({ total: count() }).from(adminUsers).get();
  return (row?.total ?? 0) > 0;
}

export { DEFAULT_SETTINGS, hashPassword };

export function seedDatabase(db: AppDatabase, opts: SeedOptions = {}): void {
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
  const resolvedBotTexts = {
    ...defaultBotTexts,
    welcome: `به پنل کاربری ${resolvedBrandName} خوش آمدید. از منوی زیر گزینه مورد نظر را انتخاب کنید.`,
    shop_button_label: `فروشگاه ${resolvedBrandName}`,
    menu_button_label: `فروشگاه ${resolvedBrandName}`,
  };
  const resolvedPrefix = opts.usernamePrefix?.trim().toLowerCase() ?? '';

  const initialSettings: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
    brand_name: resolvedBrandName,
    brand_title: resolvedBrandTitle,
    admin_locale: resolvedLocale,
    username_prefix: resolvedPrefix,
    bot_texts: resolvedBotTexts,
    ...(opts.supportContact?.trim() ? { support_telegram: opts.supportContact.trim() } : {}),
    ...(opts.adminIds && opts.adminIds.length > 0 ? { admin_notify_chat_ids: opts.adminIds } : {}),
  };

  for (const [key, value] of Object.entries(initialSettings)) {
    db.insert(settings)
      .values({
        key,
        valueJson: JSON.stringify(value),
        updatedAt: now,
        updatedBy: null,
      })
      .onConflictDoNothing()
      .run();
  }

  const adminCountRow = db.select({ total: count() }).from(adminUsers).get();
  if ((adminCountRow?.total ?? 0) === 0 && opts.bootstrapAdminUsername && opts.bootstrapAdminPassword) {
    db.insert(adminUsers)
      .values({
        username: opts.bootstrapAdminUsername,
        passwordHash: hashPassword(opts.bootstrapAdminPassword),
        telegramUserId: opts.bootstrapAdminTelegramId ?? null,
        isActive: 1,
        createdAt: now,
      })
      .run();
  }

  const cardNum = opts.initialCard?.number?.replace(/\s+/g, '').trim() ?? '';
  const cardHolder = opts.initialCard?.holder?.trim() ?? '';
  if (cardNum && cardHolder) {
    const cardsCountRow = db.select({ total: count() }).from(bankCards).get();
    if ((cardsCountRow?.total ?? 0) === 0) {
      const inserted = db
        .insert(bankCards)
        .values({
          label: opts.initialCard?.label?.trim() || 'کارت اصلی',
          cardNumber: cardNum,
          cardHolder,
          dailyCapToman: 0,
          isActive: 1,
          sortOrder: 0,
          lastAssignedAt: 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (inserted) {
        const cardSettings: Record<string, unknown> = {
          payment_card_number: cardNum,
          payment_card_holder: cardHolder,
          active_card_id: inserted.id,
        };
        for (const [k, v] of Object.entries(cardSettings)) {
          db.insert(settings)
            .values({ key: k, valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null })
            .onConflictDoUpdate({
              target: settings.key,
              set: { valueJson: JSON.stringify(v), updatedAt: now, updatedBy: null },
            })
            .run();
        }
      }
    }
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('seed.ts') ||
  process.argv[1]?.endsWith('seed.js')
) {
  loadDotEnvIfPresent(process.env.ENV_FILE || '.env');
  const dbPath = process.env.DATABASE_PATH || './data/app.db';
  const conn = openDatabase(dbPath);
  try {
    const tgIdRaw = process.env.BOOTSTRAP_ADMIN_TELEGRAM_ID;
    const adminIdsParsed = (process.env.ADMIN_IDS || '')
      .split(/[\s,]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    seedDatabase(conn.db, {
      bootstrapAdminUsername: process.env.BOOTSTRAP_ADMIN_USERNAME || undefined,
      bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || undefined,
      bootstrapAdminTelegramId: tgIdRaw ? Number(tgIdRaw) : undefined,
      adminIds: adminIdsParsed.length > 0 ? adminIdsParsed : undefined,
      supportContact: process.env.SUPPORT_CONTACT || undefined,
      appName: process.env.APP_NAME || undefined,
      appTitle: process.env.APP_TITLE || undefined,
      usernamePrefix: process.env.USERNAME_PREFIX || undefined,
      defaultLocale: process.env.DEFAULT_LOCALE || undefined,
    });
    if (process.env.BOOTSTRAP_ADMIN_PASSWORD) {
      scrubEnvKeysIfWritable(process.env.ENV_FILE, ['BOOTSTRAP_ADMIN_PASSWORD']);
      delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
    }
    process.stdout.write(`${JSON.stringify({ event: 'seed_complete', dbPath })}\n`);
  } finally {
    conn.close();
  }
}
