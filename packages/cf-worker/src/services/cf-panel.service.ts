import { asc, count, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../../../server/src/core/domain/errors.js';
import { decryptAtRest, encryptAtRest } from '../../../server/src/core/security/crypto.js';
import {
  orders,
  products,
  providerInstances,
  subscriptions,
} from '../../../server/src/db/schema.js';
import { CustomHttpAdapter } from '../../../server/src/providers/custom-http/adapter.js';
import { CustomHttpClient, type ExecuteEndpointResult } from '../../../server/src/providers/custom-http/client.js';
import { executePanelEndpointSchema, type ExecutePanelEndpointInput } from '../../../server/src/providers/custom-http/schemas.js';
import type { SafeProviderUrlOptions } from '../../../server/src/providers/http-helpers.js';
import { PasarGuardAdapter } from '../../../server/src/providers/pasargad/adapter.js';
import { PasarGuardClient } from '../../../server/src/providers/pasargad/client.js';
import { ProviderRegistry } from '../../../server/src/providers/registry.js';
import { SanaeiAdapter } from '../../../server/src/providers/sanaei/adapter.js';
import { normalizeSanaeiBaseUrl, SanaeiClient } from '../../../server/src/providers/sanaei/client.js';
import { SolidLayerAdapter } from '../../../server/src/providers/solidlayer/adapter.js';
import { SolidLayerClient } from '../../../server/src/providers/solidlayer/client.js';
import type { ProviderAdapterType, VpnProviderAdapter } from '../../../server/src/providers/types.js';
import {
  buildProviderInstanceSchemas,
  createProviderInstanceSchema,
  probeProviderInstanceSchema,
  providerCredentialsSchema,
  providerInstanceConfigSchema,
  updateProviderInstanceSchema,
  type ProviderCredentialsPayload,
  type SafeProviderInstanceView,
} from '../../../server/src/services/panel.service.js';
import { firstRow, type AppD1Database } from '../db/d1.js';
import type { CfSettingsService } from './cf-settings.service.js';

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

export function createWorkerUrlPolicy(): SafeProviderUrlOptions {
  return {
    lookup: async () => [{ address: '1.1.1.1', family: 4 }],
    fetchImpl: (url, init) => globalThis.fetch(url, init),
  };
}

export class CfPanelManagerService {
  readonly registry = new ProviderRegistry();
  private readonly schemas: ReturnType<typeof buildProviderInstanceSchemas>;
  private readonly urlPolicy: SafeProviderUrlOptions;

  constructor(
    private readonly db: AppD1Database,
    private readonly settingsService: CfSettingsService,
    private readonly encryptionKey: string,
  ) {
    this.urlPolicy = createWorkerUrlPolicy();
    this.schemas = buildProviderInstanceSchemas(this.urlPolicy);
  }

  getSchemas() {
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
    const meta = { instanceKey: params.instanceKey, displayName: params.displayName };
    const cleanUrl = sanitizeBaseUrl(params.adapterType, params.baseUrl);
    if (params.adapterType === 'solidlayer') {
      const client = new SolidLayerClient({
        baseUrl: cleanUrl,
        apiKey: params.credentials.apiKey || '',
        urlPolicy: this.urlPolicy,
      });
      client.setCustomOverrides({ extraHeaders: params.config.extraHeaders, endpoints: params.config.customEndpoints });
      return { adapter: new SolidLayerAdapter(client, meta), executeRawEndpoint: (r) => client.executeRawEndpoint(r) };
    }
    if (params.adapterType === 'pasargad') {
      const client = new PasarGuardClient({
        baseUrl: cleanUrl,
        apiKey: params.credentials.apiKey || '',
        urlPolicy: this.urlPolicy,
      });
      client.setCustomOverrides({ extraHeaders: params.config.extraHeaders, endpoints: params.config.customEndpoints });
      return { adapter: new PasarGuardAdapter(client, meta), executeRawEndpoint: (r) => client.executeRawEndpoint(r) };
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
        executeRawEndpoint: (r) => client.executeRawEndpoint(r),
      };
    }
    const client = new SanaeiClient({
      baseUrl: cleanUrl,
      apiToken: params.credentials.apiKey || undefined,
      username: params.credentials.username || undefined,
      password: params.credentials.password || undefined,
      urlPolicy: this.urlPolicy,
    });
    client.setCustomOverrides({ extraHeaders: params.config.extraHeaders, endpoints: params.config.customEndpoints });
    return {
      adapter: new SanaeiAdapter(client, {
        ...meta,
        subscriptionBaseUrl: params.config.subscriptionBaseUrl,
        subscriptionUrlTemplate: params.config.subscriptionUrlTemplate,
        defaultInboundId: params.config.defaultInboundId ?? undefined,
        defaultFlow: params.config.defaultFlow,
      }),
      executeRawEndpoint: (r) => client.executeRawEndpoint(r),
    };
  }

  async reloadAll(): Promise<void> {
    const rows = await this.db
      .select()
      .from(providerInstances)
      .orderBy(asc(providerInstances.sortOrder), asc(providerInstances.id));
    const activeKeys = new Set<string>();
    for (const row of rows) {
      if (row.isEnabled !== 1) continue;
      const adapter = this.buildClientAndAdapter({
        instanceKey: row.instanceKey,
        adapterType: row.adapterType,
        displayName: row.displayName,
        baseUrl: row.baseUrl,
        credentials: this.decryptCredentials(row.credentialsEnc),
        config: this.parseConfig(row.configJson),
      }).adapter;
      this.registry.register(adapter);
      activeKeys.add(row.instanceKey);
    }
    for (const k of this.registry.keys()) {
      if (!activeKeys.has(k)) this.registry.unregister(k);
    }
    const cfg = await this.settingsService.load();
    this.registry.applyControls(cfg.provider_controls ?? {});
  }

  async listInstances(): Promise<SafeProviderInstanceView[]> {
    const rows = await this.db
      .select()
      .from(providerInstances)
      .orderBy(asc(providerInstances.sortOrder), asc(providerInstances.id));
    return rows.map((r) => this.toSafeView(r));
  }

  async getSanaeiAdapterById(id: number): Promise<SanaeiAdapter> {
    const row = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, id)));
    if (!row) throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    if (row.adapterType !== 'sanaei') {
      throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
    }
    return this.buildClientAndAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    }).adapter as SanaeiAdapter;
  }

  async getSanaeiAdapterByKey(providerKey: string): Promise<SanaeiAdapter> {
    const row = firstRow(
      await this.db.select().from(providerInstances).where(eq(providerInstances.instanceKey, providerKey)),
    );
    if (!row) throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    if (row.adapterType !== 'sanaei') {
      throw new AppError('UNSUPPORTED_PROVIDER', 'این عملیات فقط برای پنل‌های 3x-ui صناعی پشتیبانی می‌شود.', 400);
    }
    return this.buildClientAndAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    }).adapter as SanaeiAdapter;
  }

  async createInstance(
    input: z.input<typeof createProviderInstanceSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<SafeProviderInstanceView> {
    const data = this.schemas.create.parse(input);
    const dup = firstRow(
      await this.db
        .select({ id: providerInstances.id })
        .from(providerInstances)
        .where(eq(providerInstances.instanceKey, data.instanceKey)),
    );
    if (dup) throw new AppError('PANEL_EXISTS', 'پنلی با این کلید قبلاً ثبت شده است.', 409);

    let resolvedCreds = { ...data.credentials };
    if (data.cloneCredentialsFromPanelId) {
      const src = firstRow(
        await this.db.select().from(providerInstances).where(eq(providerInstances.id, data.cloneCredentialsFromPanelId)),
      );
      if (!src) throw new AppError('NOT_FOUND', 'پنل مبدا برای کپی اعتبارنامه یافت نشد.', 404);
      const srcCreds = this.decryptCredentials(src.credentialsEnc);
      resolvedCreds = {
        apiKey: resolvedCreds.apiKey.trim() || srcCreds.apiKey,
        username: resolvedCreds.username.trim() || srcCreds.username,
        password: resolvedCreds.password || srcCreds.password,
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
    const createdRows = await this.db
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
      .returning();
    const created = createdRows[0]!;
    await this.db.$raw
      .prepare(
        `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, after_json, payload_json, created_at)
         VALUES (?, 'panel.create', 'provider_instance', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        adminUserId,
        String(created.id),
        meta.ipAddress ?? null,
        meta.userAgent ?? null,
        JSON.stringify({ instanceKey: created.instanceKey, adapterType: created.adapterType, displayName: created.displayName }),
        JSON.stringify({ instanceKey: created.instanceKey }),
        now,
      )
      .run();
    await this.reloadAll();
    return this.toSafeView(created);
  }

  async updateInstance(
    id: number,
    input: z.input<typeof updateProviderInstanceSchema>,
    adminUserId: number,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<SafeProviderInstanceView | null> {
    const existing = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, id)));
    if (!existing) return null;
    const patch = this.schemas.update.parse(input);
    const curCreds = this.decryptCredentials(existing.credentialsEnc);
    const nextCreds: ProviderCredentialsPayload = {
      apiKey: patch.credentials?.apiKey?.trim() || curCreds.apiKey,
      username: patch.credentials?.username?.trim() || curCreds.username,
      password: patch.credentials?.password || curCreds.password,
    };
    const nextCfg = { ...this.parseConfig(existing.configJson), ...(patch.config ?? {}) };
    if (nextCfg.defaultInboundId === null) delete nextCfg.defaultInboundId;
    const now = Date.now();
    const updatedRows = await this.db
      .update(providerInstances)
      .set({
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.baseUrl !== undefined ? { baseUrl: sanitizeBaseUrl(existing.adapterType, patch.baseUrl) } : {}),
        credentialsEnc: this.encryptCredentials(nextCreds),
        configJson: JSON.stringify(nextCfg),
        ...(patch.isEnabled !== undefined ? { isEnabled: patch.isEnabled ? 1 : 0 } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: now,
      })
      .where(eq(providerInstances.id, id))
      .returning();
    const updated = updatedRows[0];
    if (!updated) return null;
    await this.db.$raw
      .prepare(
        `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
         VALUES (?, 'panel.update', 'provider_instance', ?, ?, ?, ?, ?)`,
      )
      .bind(adminUserId, String(id), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ instanceKey: existing.instanceKey }), now)
      .run();
    await this.reloadAll();
    return this.toSafeView(updated);
  }

  async deleteInstance(id: number, adminUserId: number, meta: { ipAddress?: string; userAgent?: string } = {}) {
    const existing = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, id)));
    if (!existing) return false;
    const [pRef, oRef, sRef] = await Promise.all([
      this.db.select({ total: count() }).from(products).where(eq(products.providerKey, existing.instanceKey)),
      this.db.select({ total: count() }).from(orders).where(eq(orders.providerKey, existing.instanceKey)),
      this.db.select({ total: count() }).from(subscriptions).where(eq(subscriptions.providerKey, existing.instanceKey)),
    ]);
    if ((firstRow(pRef)?.total ?? 0) > 0 || (firstRow(oRef)?.total ?? 0) > 0 || (firstRow(sRef)?.total ?? 0) > 0) {
      throw new AppError(
        'PANEL_IN_USE',
        'این پنل دارای محصول، سفارش یا اشتراک ثبت‌شده است و قابل حذف نیست؛ می‌توانید آن را غیرفعال کنید.',
        409,
      );
    }
    const del = await this.db.$raw.prepare(`DELETE FROM provider_instances WHERE id = ?`).bind(id).run();
    if (Number(del.meta?.changes ?? 0) > 0) {
      await this.db.$raw
        .prepare(
          `INSERT INTO audit_logs (admin_user_id, action, target_type, target_id, ip_address, user_agent, payload_json, created_at)
           VALUES (?, 'panel.delete', 'provider_instance', ?, ?, ?, ?, ?)`,
        )
        .bind(adminUserId, String(id), meta.ipAddress ?? null, meta.userAgent ?? null, JSON.stringify({ instanceKey: existing.instanceKey }), Date.now())
        .run();
      await this.reloadAll();
      return true;
    }
    return false;
  }

  private async runAdapterDiagnostics(adapter: VpnProviderAdapter) {
    const health = await adapter.healthCheck();
    const [options, resellerStats, extendedTelemetry, discoveredSubscriptionBaseUrl] = await Promise.all([
      adapter.listOptions ? adapter.listOptions().catch(() => []) : Promise.resolve([]),
      adapter.getResellerStats ? adapter.getResellerStats().catch(() => null) : Promise.resolve(null),
      adapter.getExtendedTelemetry ? adapter.getExtendedTelemetry().catch(() => null) : Promise.resolve(null),
      adapter instanceof SanaeiAdapter ? adapter.discoverSubscriptionBaseUrl().catch(() => '') : Promise.resolve(''),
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
      const existing = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, credSourceId)));
      if (existing) {
        const saved = this.decryptCredentials(existing.credentialsEnc);
        creds = {
          apiKey: creds.apiKey.trim() || saved.apiKey,
          username: creds.username.trim() || saved.username,
          password: creds.password || saved.password,
        };
        if (data.existingId) baseCfg = { ...this.parseConfig(existing.configJson), ...baseCfg };
      }
    }
    const adapter = this.buildClientAndAdapter({
      instanceKey: 'probe_preview',
      adapterType: data.adapterType,
      displayName: 'Probe',
      baseUrl: data.baseUrl,
      credentials: creds,
      config: providerInstanceConfigSchema.parse(baseCfg),
    }).adapter;
    return this.runAdapterDiagnostics(adapter);
  }

  async testSavedInstance(id: number) {
    const row = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, id)));
    if (!row) throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    const adapter = this.buildClientAndAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    }).adapter;
    return this.runAdapterDiagnostics(adapter);
  }

  async executeInstanceEndpoint(id: number, rawReq: z.input<typeof executePanelEndpointSchema>) {
    const row = firstRow(await this.db.select().from(providerInstances).where(eq(providerInstances.id, id)));
    if (!row) throw new AppError('NOT_FOUND', 'پنل یافت نشد.', 404);
    const req = executePanelEndpointSchema.parse(rawReq);
    const built = this.buildClientAndAdapter({
      instanceKey: row.instanceKey,
      adapterType: row.adapterType,
      displayName: row.displayName,
      baseUrl: row.baseUrl,
      credentials: this.decryptCredentials(row.credentialsEnc),
      config: this.parseConfig(row.configJson),
    });
    if (!built.executeRawEndpoint) {
      throw new AppError('UNSUPPORTED_PROVIDER', 'اجرای مستقیم اندپوینت برای این نوع پنل پشتیبانی نمی‌شود.', 400);
    }
    return built.executeRawEndpoint(req);
  }
}
