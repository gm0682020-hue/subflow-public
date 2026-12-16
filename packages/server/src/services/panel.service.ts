import { asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../core/domain/errors.js';
import { decryptAtRest, encryptAtRest } from '../core/security/crypto.js';
import { resolvePanelPricingFromConfigJson } from '../core/domain/pricing.js';
import type { AppDatabase } from '../db/index.js';
import {
  auditLogs,
  orders,
  products,
  providerInstances,
  subscriptions,
} from '../db/schema.js';
import { CustomHttpAdapter } from '../providers/custom-http/adapter.js';
import { CustomHttpClient, type ExecuteEndpointResult } from '../providers/custom-http/client.js';
import {
  customHttpConfigSchema,
  executePanelEndpointSchema,
  type ExecutePanelEndpointInput,
} from '../providers/custom-http/schemas.js';
import {
  isSafeProviderHttpUrl,
  sanitizeExtraHeaders,
  type SafeProviderUrlOptions,
} from '../providers/http-helpers.js';
export { isSafeProviderHttpUrl, type SafeProviderUrlOptions };
import { PasarGuardAdapter } from '../providers/pasargad/adapter.js';
import { PasarGuardClient } from '../providers/pasargad/client.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { SanaeiAdapter } from '../providers/sanaei/adapter.js';
import { normalizeSanaeiBaseUrl, SanaeiClient } from '../providers/sanaei/client.js';
import { SolidLayerAdapter } from '../providers/solidlayer/adapter.js';
import { SolidLayerClient } from '../providers/solidlayer/client.js';
import type { ProviderAdapterType, VpnProviderAdapter } from '../providers/types.js';
import type { SettingsService } from './settings.service.js';

export const providerCredentialsSchema = z.object({
  apiKey: z.string().trim().optional().default(''),
  username: z.string().trim().optional().default(''),
  password: z.string().optional().default(''),
});

export type ProviderCredentialsPayload = z.infer<typeof providerCredentialsSchema>;

function normalizeLegacyCredentialEnvelope(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  const nested =
    obj.credentials && typeof obj.credentials === 'object' && !Array.isArray(obj.credentials)
      ? { ...(obj.credentials as Record<string, unknown>) }
      : undefined;
  const topKey = typeof obj.apiKey === 'string' ? obj.apiKey : undefined;
  const topUser = typeof obj.username === 'string' ? obj.username : undefined;
  const topPass = typeof obj.password === 'string' ? obj.password : undefined;
  if (topKey !== undefined || topUser !== undefined || topPass !== undefined) {
    obj.credentials = {
      ...(nested ?? {}),
      ...(topKey !== undefined && !nested?.apiKey ? { apiKey: topKey } : {}),
      ...(topUser !== undefined && !nested?.username ? { username: topUser } : {}),
      ...(topPass !== undefined && !nested?.password ? { password: topPass } : {}),
    };
  }
  return obj;
}

export function buildProviderInstanceSchemas(urlPolicy?: SafeProviderUrlOptions) {
  const urlGuard = (v: string) => isSafeProviderHttpUrl(v, urlPolicy);
  const configSchema = z.object({
    subscriptionBaseUrl: z
      .string()
      .trim()
      .refine(
        (v) => v === '' || urlGuard(v),
        'آدرس پایه لینک اشتراک معتبر نیست یا به نشانی داخلی اشاره دارد.',
      )
      .optional()
      .default(''),
    subscriptionUrlTemplate: z.string().trim().max(300).optional().default(''),
    panelGroup: z.string().trim().max(64).optional().default(''),
    defaultInboundId: z.number().int().positive().nullable().optional(),
    defaultFlow: z.string().trim().max(64).optional().default(''),
    notes: z.string().trim().max(500).optional().default(''),
    extraHeaders: z
      .record(z.string().max(64), z.string().max(500))
      .transform((v) => sanitizeExtraHeaders(v))
      .optional()
      .default({}),
    customEndpoints: z
      .record(z.string().max(40), z.string().trim().max(300))
      .optional()
      .default({}),
    customHttp: customHttpConfigSchema.optional(),
    defaultPricePerGbToman: z.number().int().min(0).max(50_000_000).optional().default(0),
    defaultCostPerGbToman: z.number().int().min(0).max(50_000_000).optional().default(0),
  });

  const urlErrMsg = urlPolicy?.allowLoopback
    ? 'آدرس پنل باید http/https معتبر و بدون نام کاربری در URL باشد.'
    : 'آدرس پنل باید http/https عمومی و بدون نام کاربری در URL باشد.';

  const create = z.preprocess(
    normalizeLegacyCredentialEnvelope,
    z.object({
      instanceKey: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9_-]{2,40}$/, 'کلید پنل باید ۲ تا ۴۰ کاراکتر انگلیسی، عدد، - یا _ باشد.'),
      adapterType: z.enum(['solidlayer', 'pasargad', 'sanaei', 'custom_http']),
      displayName: z.string().trim().min(1).max(80),
      baseUrl: z.string().trim().url('آدرس پنل معتبر نیست.').refine(urlGuard, urlErrMsg),
      cloneCredentialsFromPanelId: z.number().int().positive().optional(),
      credentials: providerCredentialsSchema.default({ apiKey: '', username: '', password: '' }),
      config: configSchema.default({
        subscriptionBaseUrl: '',
        subscriptionUrlTemplate: '',
        panelGroup: '',
        defaultFlow: '',
        notes: '',
        extraHeaders: {},
        customEndpoints: {},
        defaultPricePerGbToman: 0,
        defaultCostPerGbToman: 0,
      }),
      isEnabled: z.boolean().default(true),
      sortOrder: z.number().int().default(0),
    }),
  );

  const update = z.preprocess(
    normalizeLegacyCredentialEnvelope,
    z.object({
      displayName: z.string().trim().min(1).max(80).optional(),
      baseUrl: z.string().trim().url('آدرس پنل معتبر نیست.').refine(urlGuard, urlErrMsg).optional(),
      credentials: z
        .object({
          apiKey: z.string().optional(),
          username: z.string().optional(),
          password: z.string().optional(),
        })
        .optional(),
      config: configSchema.partial().optional(),
      isEnabled: z.boolean().optional(),
      sortOrder: z.number().int().optional(),
    }),
  );

  const probe = z.preprocess(
    normalizeLegacyCredentialEnvelope,
    z.object({
      existingId: z.number().int().positive().optional(),
      cloneCredentialsFromPanelId: z.number().int().positive().optional(),
      adapterType: z.enum(['solidlayer', 'pasargad', 'sanaei', 'custom_http']),
      baseUrl: z.string().trim().url('آدرس پنل معتبر نیست.').refine(urlGuard, urlErrMsg),
      credentials: z
        .object({
          apiKey: z.string().optional().default(''),
          username: z.string().optional().default(''),
          password: z.string().optional().default(''),
        })
        .default({ apiKey: '', username: '', password: '' }),
      config: configSchema.partial().optional(),
    }),
  );

  return { config: configSchema, create, update, probe };
}

const defaultSchemas = buildProviderInstanceSchemas();
export const providerInstanceConfigSchema = defaultSchemas.config;
export const createProviderInstanceSchema = defaultSchemas.create;
export const updateProviderInstanceSchema = defaultSchemas.update;
export const probeProviderInstanceSchema = defaultSchemas.probe;

export interface SafeProviderInstanceView {
  id: number;
  instanceKey: string;
  adapterType: ProviderAdapterType;
  displayName: string;
  baseUrl: string;
  config: z.infer<typeof providerInstanceConfigSchema>;
  isEnabled: boolean;
  sortOrder: number;
  credentialStatus: {
    hasApiKey: boolean;
    hasUsernamePassword: boolean;
    usernameHint: string | null;
    apiKeyHint: string | null;
  };
  createdAt: number;
  updatedAt: number;
}

function maskHint(val?: string): string | null {
  const s = (val ?? '').trim();
  if (!s) return null;
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}…${s.slice(-3)}`;
}

function sanitizeBaseUrl(adapterType: ProviderAdapterType, rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  return adapterType === 'sanaei' ? normalizeSanaeiBaseUrl(trimmed) : trimmed;
}

export class PanelManagerService {
  private readonly schemas: ReturnType<typeof buildProviderInstanceSchemas>;
  private changeHooks: Array<() => void> = [];

  constructor(
    private readonly db: AppDatabase,
    private readonly registry: ProviderRegistry,
    private readonly settingsService: SettingsService,
    private readonly encryptionKey: string,
    private readonly urlPolicy: SafeProviderUrlOptions = {},
  ) {
    this.schemas = buildProviderInstanceSchemas(urlPolicy);
  }

  onChanged(cb: () => void): void {
    this.changeHooks.push(cb);
  }

  getPanelPricingMap(): Record<
    string,
    { displayName: string; defaultPricePerGbToman: number; defaultCostPerGbToman: number }
  > {
    const out: Record<
      string,
      { displayName: string; defaultPricePerGbToman: number; defaultCostPerGbToman: number }
    > = {};
    for (const row of this.db.select().from(providerInstances).all()) {
      const p = resolvePanelPricingFromConfigJson(row.configJson);
      out[row.instanceKey] = {
        displayName: row.displayName,
        defaultPricePerGbToman: p.defaultPricePerGbToman,
        defaultCostPerGbToman: p.defaultCostPerGbToman,
      };
    }
    return out;
  }

  getSchemas(): ReturnType<typeof buildProviderInstanceSchemas> {
    return this.schemas;
  }

  private decryptCredentials(enc: string): ProviderCredentialsPayload {
    try {
      const json = decryptAtRest(enc, this.encryptionKey);
      return providerCredentialsSchema.parse(JSON.parse(json));
    } catch {
      return { apiKey: '', username: '', password: '' };
    }
  }

  private encryptCredentials(creds: ProviderCredentialsPayload): string {
    return encryptAtRest(JSON.stringify(creds), this.encryptionKey);
  }

  private parseConfig(rawJson: string): z.infer<typeof providerInstanceConfigSchema> {
    try {
      return providerInstanceConfigSchema.parse(JSON.parse(rawJson));
    } catch {
      return providerInstanceConfigSchema.parse({});
    }
  }

  private toSafeView(row: typeof providerInstances.$inferSelect): SafeProviderInstanceView {
    const creds = this.decryptCredentials(row.credentialsEnc);
    return {
      id: row.id,
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      config: this.parseConfig(row.configJson),
      isEnabled: row.isEnabled === 1,
      sortOrder: row.sortOrder,
      credentialStatus: {
        hasApiKey: Boolean(creds.apiKey),
        hasUsernamePassword: Boolean(creds.username && creds.password),
        usernameHint: creds.username || null,
        apiKeyHint: maskHint(creds.apiKey),
      },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private buildClientAndAdapter(params: {
    instanceKey: string;
    adapterType: ProviderAdapterType;
    displayName: string;
    baseUrl: string;
    credentials: ProviderCredentialsPayload;
    config: z.infer<typeof providerInstanceConfigSchema>;
  }): {
    adapter: VpnProviderAdapter;
    executeRawEndpoint?: (input: ExecutePanelEndpointInput) => Promise<ExecuteEndpointResult>;
  } {
    const meta = {
      instanceKey: params.instanceKey,
      displayName: params.displayName,
    };
    const cleanUrl = sanitizeBaseUrl(params.adapterType, params.baseUrl);
    if (params.adapterType === 'solidlayer') {
      const client = new SolidLayerClient({
        baseUrl: cleanUrl,
        apiKey: params.credentials.apiKey || '',
        urlPolicy: this.urlPolicy,
      });
      client.setCustomOverrides({
        extraHeaders: params.config.extraHeaders,
        endpoints: params.config.customEndpoints,
      });
      return {
        adapter: new SolidLayerAdapter(client, meta),
        executeRawEndpoint: (req) => client.executeRawEndpoint(req),
      };
    }
    if (params.adapterType === 'pasargad') {
      const client = new PasarGuardClient({
        baseUrl: cleanUrl,
        apiKey: params.credentials.apiKey || '',
        urlPolicy: this.urlPolicy,
      });
      client.setCustomOverrides({
        extraHeaders: params.config.extraHeaders,
        endpoints: params.config.customEndpoints,
      });
      return {
        adapter: new PasarGuardAdapter(client, meta),
        executeRawEndpoint: (req) => client.executeRawEndpoint(req),
      };
    }
    if (params.adapterType === 'custom_http') {
      const client = new CustomHttpClient({
        baseUrl: cleanUrl,
        apiKey: params.credentials.apiKey || undefined,
        username: params.credentials.username || undefined,
        password: params.credentials.password || undefined,
        extraHeaders: params.config.extraHeaders,
        customHttp: params.config.customHttp,
        urlPolicy: this.urlPolicy,
      });
      return {
        adapter: new CustomHttpAdapter(client, {
          ...meta,
          subscriptionUrlTemplate:
            params.config.subscriptionUrlTemplate || params.config.customHttp?.subscriptionUrlTemplate,
        }),
        executeRawEndpoint: (req) => client.executeRawEndpoint(req),
      };
    }
    const client = new SanaeiClient({
      baseUrl: cleanUrl,
      apiToken: params.credentials.apiKey || undefined,
      username: params.credentials.username || undefined,
      password: params.credentials.password || undefined,
      urlPolicy: this.urlPolicy,
    });
    client.setCustomOverrides({
      extraHeaders: params.config.extraHeaders,
      endpoints: params.config.customEndpoints,
    });
    return {
      adapter: new SanaeiAdapter(client, {
        ...meta,
        subscriptionBaseUrl: params.config.subscriptionBaseUrl,
        subscriptionUrlTemplate: params.config.subscriptionUrlTemplate,
        defaultInboundId: params.config.defaultInboundId ?? undefined,
        defaultFlow: params.config.defaultFlow,
      }),
      executeRawEndpoint: (req) => client.executeRawEndpoint(req),
    };
  }

  private buildAdapter(params: {
    instanceKey: string;
    adapterType: ProviderAdapterType;
    displayName: string;
    baseUrl: string;
    credentials: ProviderCredentialsPayload;
    config: z.infer<typeof providerInstanceConfigSchema>;
  }): VpnProviderAdapter {
    return this.buildClientAndAdapter(params).adapter;
  }

  bootstrapFromEnv(env: AppEnv): void {
    const now = Date.now();
    const existingRows = this.db.select().from(providerInstances).all();
    const byKey = new Set(existingRows.map((r) => r.instanceKey));

    if (!byKey.has('solidlayer') && env.SOLIDLAYER_API_KEY) {
      this.db
        .insert(providerInstances)
        .values({
          instanceKey: 'solidlayer',
          adapterType: 'solidlayer',
          displayName: 'SolidLayer',
          baseUrl: env.SOLIDLAYER_BASE_URL,
          credentialsEnc: this.encryptCredentials({
            apiKey: env.SOLIDLAYER_API_KEY,
            username: '',
            password: '',
          }),
          configJson: '{}',
          isEnabled: 1,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    if (!byKey.has('pasargad') && env.PASARGAD_API_KEY) {
      this.db
        .insert(providerInstances)
        .values({
          instanceKey: 'pasargad',
          adapterType: 'pasargad',
          displayName: 'PasarGuard',
          baseUrl: env.PASARGAD_BASE_URL,
          credentialsEnc: this.encryptCredentials({
            apiKey: env.PASARGAD_API_KEY,
            username: '',
            password: '',
          }),
          configJson: '{}',
          isEnabled: 1,
          sortOrder: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    if (
      !byKey.has('sanaei') &&
      env.SANAEI_BASE_URL &&
      (env.SANAEI_API_KEY || (env.SANAEI_USERNAME && env.SANAEI_PASSWORD))
    ) {
      this.db
        .insert(providerInstances)
        .values({
          instanceKey: 'sanaei',
          adapterType: 'sanaei',
          displayName: '3x-ui (MH-Sanaei)',
          baseUrl: sanitizeBaseUrl('sanaei', env.SANAEI_BASE_URL),
          credentialsEnc: this.encryptCredentials({
            apiKey: env.SANAEI_API_KEY || '',
            username: env.SANAEI_USERNAME || '',
            password: env.SANAEI_PASSWORD || '',
          }),
          configJson: JSON.stringify({
            subscriptionBaseUrl: env.SANAEI_SUB_BASE_URL || '',
            defaultFlow: '',
            notes: '',
          }),
          isEnabled: 1,
          sortOrder: 2,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  }

  reloadAll(): void {
    const rows = this.db
      .select()
      .from(providerInstances)
      .orderBy(asc(providerInstances.sortOrder), asc(providerInstances.id))
      .all();

    const activeKeys = new Set<string>();
    for (const row of rows) {
      if (row.isEnabled !== 1) continue;
      const creds = this.decryptCredentials(row.credentialsEnc);
      const cfg = this.parseConfig(row.configJson);
      const adapter = this.buildAdapter({
        instanceKey: row.instanceKey,
        adapterType: row.adapterType,
        displayName: row.displayName,
        baseUrl: row.baseUrl,
        credentials: creds,
        config: cfg,
      });
      this.registry.register(adapter);
      activeKeys.add(row.instanceKey);
    }

    for (const existingKey of this.registry.keys()) {
      if (!activeKeys.has(existingKey)) {
        this.registry.unregister(existingKey);
      }
    }

    this.registry.applyControls(this.settingsService.getAll().provider_controls ?? {});
    for (const hook of this.changeHooks) {
      try {
        hook();
      } catch {
        // Ignore hook listener errors
      }
    }
  }

  listInstances(): SafeProviderInstanceView[] {
    return this.db
      .select()
      .from(providerInstances)
      .orderBy(asc(providerInstances.sortOrder), asc(providerInstances.id))
      .all()
      .map((r) => this.toSafeView(r));
  }

  getAdapterType(instanceKey: string): ProviderAdapterType | null {
    if (this.registry.has(instanceKey)) {
      const cap = this.registry.get(instanceKey).capabilities.adapterType;
      if (cap) return cap;
    }
    const row = this.db
      .select({ adapterType: providerInstances.adapterType })
      .from(providerInstances)
      .where(eq(providerInstances.instanceKey, instanceKey))
      .get();
    if (row) return row.adapterType;
    if (
      instanceKey === 'solidlayer' ||
      instanceKey === 'pasargad' ||
      instanceKey === 'sanaei' ||
      instanceKey === 'custom_http'
    ) {
      return instanceKey;
    }
    return null;
  }

  getSanaeiAdapterById(id: number): SanaeiAdapter {
    const row = this.db.select().from(providerInstances).where(eq(providerInstances.id, id)).get();
    if (!row) {
      throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    }
    if (row.adapterType !== 'sanaei') {
      throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
    }
    return this.buildAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    }) as SanaeiAdapter;
  }

  getSanaeiAdapterByKey(providerKey: string): SanaeiAdapter {
    const row = this.db
      .select()
      .from(providerInstances)
      .where(eq(providerInstances.instanceKey, providerKey))
      .get();
    if (!row) {
      throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    }
    if (row.adapterType !== 'sanaei') {
      throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
    }
    return this.buildAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    }) as SanaeiAdapter;
  }

  createInstance(
    input: z.input<typeof createProviderInstanceSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): SafeProviderInstanceView {
    const data = this.schemas.create.parse(input);
    const dup = this.db
      .select({ id: providerInstances.id })
      .from(providerInstances)
      .where(eq(providerInstances.instanceKey, data.instanceKey))
      .get();
    if (dup) {
      throw new AppError('PANEL_EXISTS', 'پنلی با این کلید قبلاً ثبت شده است.', 409);
    }

    let resolvedCreds = { ...data.credentials };
    if (data.cloneCredentialsFromPanelId) {
      const sourcePanel = this.db
        .select()
        .from(providerInstances)
        .where(eq(providerInstances.id, data.cloneCredentialsFromPanelId))
        .get();
      if (!sourcePanel) {
        throw new AppError('NOT_FOUND', 'پنل مبدا برای کپی اعتبارنامه یافت نشد.', 404);
      }
      const sourceCreds = this.decryptCredentials(sourcePanel.credentialsEnc);
      resolvedCreds = {
        apiKey: resolvedCreds.apiKey.trim() || sourceCreds.apiKey,
        username: resolvedCreds.username.trim() || sourceCreds.username,
        password: resolvedCreds.password || sourceCreds.password,
      };
    }

    if (
      !resolvedCreds.apiKey &&
      !(resolvedCreds.username && resolvedCreds.password) &&
      !(data.adapterType === 'custom_http' && data.config.customHttp?.authMode === 'none')
    ) {
      throw new AppError('PANEL_CREDS_REQUIRED', 'کلید API یا نام کاربری و رمز عبور الزامی است.', 400);
    }

    const now = Date.now();
    const created = this.db
      .insert(providerInstances)
      .values({
        instanceKey: data.instanceKey,
        adapterType: data.adapterType,
        displayName: data.displayName,
        baseUrl: sanitizeBaseUrl(data.adapterType, data.baseUrl),
        credentialsEnc: this.encryptCredentials(resolvedCreds),
        configJson: JSON.stringify(data.config),
        isEnabled: data.isEnabled ? 1 : 0,
        sortOrder: data.sortOrder,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'panel.create',
        targetType: 'provider_instance',
        targetId: String(created.id),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        afterJson: JSON.stringify({
          instanceKey: created.instanceKey,
          adapterType: created.adapterType,
          displayName: created.displayName,
          baseUrl: created.baseUrl,
        }),
        payloadJson: JSON.stringify({ instanceKey: created.instanceKey }),
        createdAt: now,
      })
      .run();

    this.reloadAll();
    return this.toSafeView(created);
  }

  updateInstance(
    id: number,
    input: z.input<typeof updateProviderInstanceSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): SafeProviderInstanceView | null {
    const existing = this.db
      .select()
      .from(providerInstances)
      .where(eq(providerInstances.id, id))
      .get();
    if (!existing) return null;

    const patch = this.schemas.update.parse(input);
    const curCreds = this.decryptCredentials(existing.credentialsEnc);
    const nextCreds: ProviderCredentialsPayload = {
      apiKey:
        patch.credentials?.apiKey !== undefined && patch.credentials.apiKey.trim() !== ''
          ? patch.credentials.apiKey.trim()
          : curCreds.apiKey,
      username:
        patch.credentials?.username !== undefined && patch.credentials.username.trim() !== ''
          ? patch.credentials.username.trim()
          : curCreds.username,
      password:
        patch.credentials?.password !== undefined && patch.credentials.password !== ''
          ? patch.credentials.password
          : curCreds.password,
    };

    const curCfg = this.parseConfig(existing.configJson);
    const nextCfg = {
      ...curCfg,
      ...(patch.config ?? {}),
    };
    if (nextCfg.defaultInboundId === null) {
      delete nextCfg.defaultInboundId;
    }

    const now = Date.now();
    const updated = this.db
      .update(providerInstances)
      .set({
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.baseUrl !== undefined
          ? { baseUrl: sanitizeBaseUrl(existing.adapterType, patch.baseUrl) }
          : {}),
        credentialsEnc: this.encryptCredentials(nextCreds),
        configJson: JSON.stringify(nextCfg),
        ...(patch.isEnabled !== undefined ? { isEnabled: patch.isEnabled ? 1 : 0 } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: now,
      })
      .where(eq(providerInstances.id, id))
      .returning()
      .get();

    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'panel.update',
          targetType: 'provider_instance',
          targetId: String(id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify({
            displayName: existing.displayName,
            baseUrl: existing.baseUrl,
            isEnabled: existing.isEnabled,
          }),
          afterJson: JSON.stringify({
            displayName: updated.displayName,
            baseUrl: updated.baseUrl,
            isEnabled: updated.isEnabled,
          }),
          payloadJson: JSON.stringify({ instanceKey: existing.instanceKey }),
          createdAt: now,
        })
        .run();
      this.reloadAll();
      return this.toSafeView(updated);
    }
    return null;
  }

  deleteInstance(
    id: number,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): boolean {
    const existing = this.db
      .select()
      .from(providerInstances)
      .where(eq(providerInstances.id, id))
      .get();
    if (!existing) return false;

    const prodRefs = this.db
      .select({ total: count() })
      .from(products)
      .where(eq(products.providerKey, existing.instanceKey))
      .get();
    const orderRefs = this.db
      .select({ total: count() })
      .from(orders)
      .where(eq(orders.providerKey, existing.instanceKey))
      .get();
    const subRefs = this.db
      .select({ total: count() })
      .from(subscriptions)
      .where(eq(subscriptions.providerKey, existing.instanceKey))
      .get();

    if ((prodRefs?.total ?? 0) > 0 || (orderRefs?.total ?? 0) > 0 || (subRefs?.total ?? 0) > 0) {
      throw new AppError(
        'PANEL_IN_USE',
        'این پنل دارای محصول، سفارش یا اشتراک ثبت‌شده است و قابل حذف نیست؛ می‌توانید آن را غیرفعال کنید.',
        409,
      );
    }

    const res = this.db.delete(providerInstances).where(eq(providerInstances.id, id)).run();
    if (res.changes > 0) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'panel.delete',
          targetType: 'provider_instance',
          targetId: String(id),
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
          beforeJson: JSON.stringify({
            instanceKey: existing.instanceKey,
            adapterType: existing.adapterType,
            baseUrl: existing.baseUrl,
          }),
          payloadJson: JSON.stringify({ instanceKey: existing.instanceKey }),
          createdAt: Date.now(),
        })
        .run();
      this.reloadAll();
      return true;
    }
    return false;
  }

  private async runAdapterDiagnostics(adapter: VpnProviderAdapter) {
    const health = await adapter.healthCheck();
    const [options, resellerStats, extendedTelemetry, discoveredSubscriptionBaseUrl] =
      await Promise.all([
        adapter.listOptions ? adapter.listOptions().catch(() => []) : Promise.resolve([]),
        adapter.getResellerStats ? adapter.getResellerStats().catch(() => null) : Promise.resolve(null),
        adapter.getExtendedTelemetry
          ? adapter.getExtendedTelemetry().catch(() => null)
          : Promise.resolve(null),
        adapter instanceof SanaeiAdapter
          ? adapter.discoverSubscriptionBaseUrl().catch(() => '')
          : Promise.resolve(''),
      ]);
    return {
      ok: health.ok,
      latencyMs: health.latencyMs,
      detail: health.detail ?? 'ok',
      optionsCount: options.length,
      options: options.slice(0, 50),
      resellerStats,
      extendedTelemetry,
      ...(discoveredSubscriptionBaseUrl ? { discoveredSubscriptionBaseUrl } : {}),
    };
  }

  async probeUnsavedConfig(input: z.input<typeof probeProviderInstanceSchema>) {
    const data = this.schemas.probe.parse(input);
    let creds: ProviderCredentialsPayload = {
      apiKey: data.credentials.apiKey ?? '',
      username: data.credentials.username ?? '',
      password: data.credentials.password ?? '',
    };
    let baseCfg = { subscriptionBaseUrl: '', defaultFlow: '', notes: '', ...(data.config ?? {}) };

    const credSourceId = data.existingId ?? data.cloneCredentialsFromPanelId;
    if (credSourceId) {
      const existing = this.db
        .select()
        .from(providerInstances)
        .where(eq(providerInstances.id, credSourceId))
        .get();
      if (existing) {
        const savedCreds = this.decryptCredentials(existing.credentialsEnc);
        creds = {
          apiKey: creds.apiKey.trim() || savedCreds.apiKey,
          username: creds.username.trim() || savedCreds.username,
          password: creds.password || savedCreds.password,
        };
        if (data.existingId) {
          baseCfg = { ...this.parseConfig(existing.configJson), ...baseCfg };
        }
      }
    }

    if (
      !creds.apiKey &&
      !(creds.username && creds.password) &&
      !(data.adapterType === 'custom_http' && baseCfg.customHttp?.authMode === 'none')
    ) {
      throw new AppError('PANEL_CREDS_REQUIRED', 'کلید API یا نام کاربری و رمز عبور الزامی است.', 400);
    }

    const adapter = this.buildAdapter({
      instanceKey: 'probe_preview',
      adapterType: data.adapterType,
      displayName: 'Probe',
      baseUrl: data.baseUrl,
      credentials: creds,
      config: providerInstanceConfigSchema.parse(baseCfg),
    });
    return this.runAdapterDiagnostics(adapter);
  }

  async testSavedInstance(id: number) {
    const row = this.db
      .select()
      .from(providerInstances)
      .where(eq(providerInstances.id, id))
      .get();
    if (!row) {
      throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    }
    const creds = this.decryptCredentials(row.credentialsEnc);
    const cfg = this.parseConfig(row.configJson);
    const adapter = this.buildAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: creds,
      config: cfg,
    });
    return this.runAdapterDiagnostics(adapter);
  }

  async executeInstanceEndpoint(
    id: number,
    rawReq: z.input<typeof executePanelEndpointSchema>,
  ): Promise<ExecuteEndpointResult> {
    const row = this.db
      .select()
      .from(providerInstances)
      .where(eq(providerInstances.id, id))
      .get();
    if (!row) {
      throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    }
    const req = executePanelEndpointSchema.parse(rawReq);
    const creds = this.decryptCredentials(row.credentialsEnc);
    const cfg = this.parseConfig(row.configJson);
    const built = this.buildClientAndAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: creds,
      config: cfg,
    });
    if (!built.executeRawEndpoint) {
      throw new AppError('UNSUPPORTED_PROVIDER', 'اجرای مستقیم اندپوینت برای این نوع پنل پشتیبانی نمی‌شود.', 400);
    }
    return built.executeRawEndpoint(req);
  }
}
