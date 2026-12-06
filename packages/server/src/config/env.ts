import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const optionalNonEmptyUrl = z
  .string()
  .trim()
  .optional()
  .or(z.literal(''))
  .refine((v) => !v || /^https?:\/\//i.test(v), 'Must be a valid http(s) URL');

const envSchema = z.object({
  APP_NAME: z.string().trim().min(1).default('SubFlow'),
  APP_TITLE: z.string().trim().min(1).default('SubFlow Admin Panel'),
  DEFAULT_LOCALE: z.string().trim().min(2).default('fa-IR'),
  TIMEZONE: z.string().trim().min(1).default('UTC'),
  SUPPORT_CONTACT: z.string().trim().optional().default(''),
  USERNAME_PREFIX: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9]{1,8}$/)
    .default('sf'),

  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  TRUST_PROXY_HEADERS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  ALLOW_LOCAL_PANEL_LOOPBACK: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true' || v === '1'),
  SERVE_STATIC_FRONTENDS: z.enum(['auto', 'true', 'false']).optional().default('auto'),
  UPDATE_GITHUB_REPO: z.string().trim().optional().default(''),

  ROOT_DOMAIN: z.string().min(1).default('example.com'),
  MINIAPP_DOMAIN: z.string().min(1).default('app.example.com'),
  PANEL_DOMAIN: z.string().min(1).default('panel.example.com'),
  PUBLIC_URL: optionalNonEmptyUrl.default(''),

  DATABASE_PATH: z.string().min(1).default('./data/app.db'),
  RECEIPTS_DIR: z.string().min(1).default('./data/receipts'),
  BACKUP_DIR: z.string().optional().default(''),
  BACKUP_STATUS_FILE: z.string().optional().default(''),

  TELEGRAM_BOT_TOKEN: z.string().min(10),
  TELEGRAM_WEBHOOK_SECRET: z.string().min(16),
  WEBHOOK_PATH_SECRET: z.string().min(16),

  MINIAPP_JWT_SECRET: z.string().min(32),
  ADMIN_SESSION_SECRET: z.string().min(32),
  APP_ENCRYPTION_KEY: z.string().min(32),
  BACKUP_ENCRYPTION_KEY: z.string().optional().or(z.literal('')),

  BOOTSTRAP_ADMIN_USERNAME: z.string().min(3).optional().or(z.literal('')),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).optional().or(z.literal('')),
  BOOTSTRAP_ADMIN_TELEGRAM_ID: z.coerce.number().int().positive().optional(),
  ADMIN_IDS: z.string().optional().default(''),

  ALLOW_SETUP_UI: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  SETUP_BOOTSTRAP_TOKEN: z.string().optional().default(''),

  SOLIDLAYER_BASE_URL: z.string().url().default('https://solidlayer.example.com'),
  SOLIDLAYER_API_KEY: z.string().optional().or(z.literal('')),

  PASARGAD_BASE_URL: z.string().url().default('https://panel.example.com'),
  PASARGAD_API_KEY: z.string().optional().or(z.literal('')),

  SANAEI_BASE_URL: optionalNonEmptyUrl.default(''),
  SANAEI_API_KEY: z.string().optional().or(z.literal('')).default(''),
  SANAEI_USERNAME: z.string().optional().or(z.literal('')).default(''),
  SANAEI_PASSWORD: z.string().optional().or(z.literal('')).default(''),
  SANAEI_SUB_BASE_URL: optionalNonEmptyUrl.default(''),

  RECEIPT_ARCHIVE_CHANNEL_ID: z.string().optional().or(z.literal('')),
  ADMIN_ALERT_CHANNEL_ID: z.string().optional().or(z.literal('')),

  CLOUDFLARE_API_TOKEN: z.string().optional().or(z.literal('')),
  CLOUDFLARE_ACCOUNT_ID: z.string().optional().or(z.literal('')),
  CLOUDFLARE_ZONE_ID: z.string().optional().or(z.literal('')),
});

const setupEnvSchema = z.object({
  APP_NAME: z.string().trim().min(1).default('SubFlow'),
  APP_TITLE: z.string().trim().min(1).default('SubFlow Admin Panel'),
  DEFAULT_LOCALE: z.string().trim().min(2).default('fa-IR'),
  TIMEZONE: z.string().trim().min(1).default('UTC'),
  SUPPORT_CONTACT: z.string().trim().optional().default(''),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  TRUST_PROXY_HEADERS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  ALLOW_LOCAL_PANEL_LOOPBACK: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true' || v === '1'),
  SERVE_STATIC_FRONTENDS: z.enum(['auto', 'true', 'false']).optional().default('auto'),
  UPDATE_GITHUB_REPO: z.string().trim().optional().default(''),
  ROOT_DOMAIN: z.string().min(1).default('example.com'),
  MINIAPP_DOMAIN: z.string().min(1).default('app.example.com'),
  PANEL_DOMAIN: z.string().min(1).default('panel.example.com'),
  PUBLIC_URL: optionalNonEmptyUrl.default(''),
  DATABASE_PATH: z.string().min(1).default('./data/app.db'),
  RECEIPTS_DIR: z.string().min(1).default('./data/receipts'),
  ALLOW_SETUP_UI: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false' && v !== '0'),
  SETUP_BOOTSTRAP_TOKEN: z.string().optional().default(''),
});

export type AppEnv = z.infer<typeof envSchema>;
export type SetupEnv = z.infer<typeof setupEnvSchema>;

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  return envSchema.parse(raw);
}

export function loadSetupEnv(raw: NodeJS.ProcessEnv = process.env): SetupEnv {
  return setupEnvSchema.parse(raw);
}

export function isAppConfigured(raw: NodeJS.ProcessEnv = process.env): boolean {
  return envSchema.safeParse(raw).success;
}

export function parseAdminIdsList(raw?: string): number[] {
  if (!raw) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const part of raw.split(/[\s,]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const n = Number(clean);
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function loadDotEnvIfPresent(envFilePath: string): void {
  if (!fs.existsSync(envFilePath)) return;
  let content = '';
  try {
    content = fs.readFileSync(envFilePath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EACCES' || code === 'EPERM') {
      return;
    }
    throw err;
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function resolveBackupPaths(env: Pick<AppEnv, 'DATABASE_PATH' | 'BACKUP_DIR' | 'BACKUP_STATUS_FILE'>) {
  const dataDir =
    env.DATABASE_PATH && env.DATABASE_PATH !== ':memory:'
      ? path.dirname(env.DATABASE_PATH)
      : path.resolve('data');
  const backupDir = env.BACKUP_DIR?.trim() || path.join(dataDir, 'backups');
  const backupStatusFile = env.BACKUP_STATUS_FILE?.trim() || path.join(dataDir, 'last-backup.json');
  return { dataDir, backupDir, backupStatusFile };
}
