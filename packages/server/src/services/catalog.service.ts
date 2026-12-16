import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { assertValidProductBoundsConfig } from '../core/domain/bounds.js';
import type { AppDatabase } from '../db/index.js';
import { auditLogs, orders, products, productVariants, subscriptions } from '../db/schema.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { pasargadProviderConfigSchema } from '../providers/pasargad/schemas.js';
import { sanaeiProviderConfigSchema } from '../providers/sanaei/schemas.js';
import { solidlayerPlanParamsSchema } from '../providers/solidlayer/schemas.js';
import type { SettingsService } from './settings.service.js';

export const createProductSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  providerKey: z.string().min(1).max(40),
  pricingMode: z.enum(['fixed_variants', 'custom_builder', 'both']).default('fixed_variants'),
  minDays: z.number().int().min(1).default(1),
  maxDays: z.number().int().min(1).default(100),
  daysStep: z.number().int().min(1).default(1),
  minGb: z.number().int().min(1).default(1),
  maxGb: z.number().int().min(1).default(1000),
  gbStep: z.number().int().min(1).default(1),
  customBasePriceToman: z.number().int().min(0).default(0),
  customPricePerDayToman: z.number().int().min(0).default(0),
  customPricePerGbToman: z.number().int().min(0).default(0),
  providerConfig: z.record(z.string(), z.unknown()).default({}),
  prePurchaseMessageFa: z.string().trim().max(2000).nullable().optional(),
  deliveryMessageFa: z.string().trim().max(2000).nullable().optional(),
  allowInstantDelivery: z.boolean().optional().default(true),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export const createVariantSchema = z.object({
  productId: z.number().int().positive(),
  name: z.string().min(1).max(120),
  trafficGb: z.number().int().min(1).max(100_000),
  durationDays: z.number().int().min(1).max(3650),
  priceToman: z.number().int().min(0),
  costPriceToman: z.number().int().min(0).default(0),
  solidlayerParams: z.record(z.string(), z.unknown()).default({}),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export function validateProviderConfig(
  providerKeyOrAdapterType: string,
  config: Record<string, unknown>,
  adapterType?: 'solidlayer' | 'pasargad' | 'sanaei' | 'custom_http' | null,
): Record<string, unknown> {
  const effective = adapterType ?? providerKeyOrAdapterType;
  if (effective === 'solidlayer') {
    return solidlayerPlanParamsSchema.parse(config);
  }
  if (effective === 'pasargad') {
    return pasargadProviderConfigSchema.parse(config);
  }
  if (effective === 'sanaei') {
    return sanaeiProviderConfigSchema.parse(config);
  }
  return config;
}

export class CatalogService {
  private revision = 1;
  private activeCache: ReturnType<CatalogService['computeCatalog']> | null = null;
  private allCache: ReturnType<CatalogService['computeCatalog']> | null = null;

  constructor(
    private readonly db: AppDatabase,
    private readonly registry?: ProviderRegistry,
    private readonly settingsService?: SettingsService,
  ) {}

  getRevision(): number {
    return this.revision;
  }

  private invalidateCache(): void {
    this.revision += 1;
    this.activeCache = null;
    this.allCache = null;
  }

  listCatalog(onlyActive: boolean) {
    if (onlyActive && this.activeCache) {
      return this.activeCache;
    }
    if (!onlyActive && this.allCache) {
      return this.allCache;
    }
    const computed = this.computeCatalog(onlyActive);
    if (onlyActive) {
      this.activeCache = computed;
    } else {
      this.allCache = computed;
    }
    return computed;
  }

  private computeCatalog(onlyActive: boolean) {
    const allProducts = onlyActive
      ? this.db
          .select()
          .from(products)
          .where(eq(products.isActive, 1))
          .orderBy(asc(products.sortOrder), asc(products.id))
          .all()
      : this.db
          .select()
          .from(products)
          .orderBy(asc(products.sortOrder), asc(products.id))
          .all();

    const allVariants = onlyActive
      ? this.db
          .select()
          .from(productVariants)
          .where(eq(productVariants.isActive, 1))
          .orderBy(asc(productVariants.sortOrder), asc(productVariants.id))
          .all()
      : this.db
          .select()
          .from(productVariants)
          .orderBy(asc(productVariants.sortOrder), asc(productVariants.id))
          .all();

    return allProducts.map((p) => {
      let providerConfig: Record<string, unknown> = {};
      try {
        providerConfig = JSON.parse(p.providerConfigJson) as Record<string, unknown>;
      } catch {
        providerConfig = {};
      }
      const caps = this.registry?.has(p.providerKey)
        ? this.registry.get(p.providerKey).capabilities
        : null;

      return {
        id: p.id,
        name: p.name,
        description: p.description,
        providerKey: p.providerKey,
        pricingMode: p.pricingMode,
        minDays: p.minDays,
        maxDays: p.maxDays,
        daysStep: p.daysStep,
        minGb: p.minGb,
        maxGb: p.maxGb,
        gbStep: p.gbStep,
        customBasePriceToman: p.customBasePriceToman,
        customPricePerDayToman: p.customPricePerDayToman,
        customPricePerGbToman: p.customPricePerGbToman,
        providerConfig,
        prePurchaseMessageFa: p.prePurchaseMessageFa ?? '',
        deliveryMessageFa: p.deliveryMessageFa ?? '',
        allowInstantDelivery: p.allowInstantDelivery !== 0,
        allowCustomUsername: providerConfig.allowCustomUsername !== false,
        supportsCustomPackages: caps
          ? caps.customPackageStrategy !== 'fixed_only'
          : true,
        preservesSubscriptionUrlOnRenew: caps
          ? caps.preservesSubscriptionUrlOnRenew
          : true,
        sortOrder: p.sortOrder,
        isActive: p.isActive === 1,
        variants: allVariants
          .filter((v) => v.productId === p.id)
          .map((v) => {
            let paramsObj: Record<string, unknown> = {};
            try {
              paramsObj = JSON.parse(v.solidlayerParamsJson) as Record<string, unknown>;
            } catch {
              paramsObj = {};
            }
            return {
              id: v.id,
              productId: v.productId,
              name: v.name,
              trafficGb: v.trafficGb,
              durationDays: v.durationDays,
              priceToman: v.priceToman,
              costPriceToman: v.costPriceToman,
              solidlayerParams: paramsObj,
              sortOrder: v.sortOrder,
              isActive: v.isActive === 1,
            };
          }),
      };
    });
  }

  getProductById(productId: number) {
    const row = this.db.select().from(products).where(eq(products.id, productId)).get();
    if (!row) return null;
    let providerConfig: Record<string, unknown> = {};
    try {
      providerConfig = JSON.parse(row.providerConfigJson) as Record<string, unknown>;
    } catch {
      providerConfig = {};
    }
    return {
      ...row,
      isActiveBool: row.isActive === 1,
      providerConfig,
    };
  }

  getVariantById(variantId: number) {
    const row = this.db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, variantId))
      .get();
    if (!row) return null;
    const product = this.getProductById(row.productId);
    if (!product) return null;

    let paramsObj: Record<string, unknown> = {};
    try {
      paramsObj = JSON.parse(row.solidlayerParamsJson) as Record<string, unknown>;
    } catch {
      paramsObj = {};
    }

    return {
      ...row,
      isActiveBool: row.isActive === 1 && product.isActiveBool,
      productName: product.name,
      providerKey: product.providerKey,
      productProviderConfig: product.providerConfig,
      solidlayerParams: paramsObj,
    };
  }

  private resolveAdapterType(providerKey: string): 'solidlayer' | 'pasargad' | 'sanaei' | 'custom_http' | null {
    if (this.registry && this.registry.has(providerKey)) {
      return this.registry.get(providerKey).capabilities.adapterType ?? null;
    }
    if (
      providerKey === 'solidlayer' ||
      providerKey === 'pasargad' ||
      providerKey === 'sanaei' ||
      providerKey === 'custom_http'
    ) {
      return providerKey;
    }
    return null;
  }

  createProduct(input: z.input<typeof createProductSchema>, adminUserId: number) {
    const data = createProductSchema.parse(input);
    assertValidProductBoundsConfig({
      minDays: data.minDays,
      maxDays: data.maxDays,
      daysStep: data.daysStep,
      minGb: data.minGb,
      maxGb: data.maxGb,
      gbStep: data.gbStep,
    });
    if (this.registry && !this.registry.has(data.providerKey)) {
      throw new Error(`Unknown providerKey: ${data.providerKey}`);
    }
    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;
    if (!allowZero && data.pricingMode !== 'fixed_variants') {
      const minTotal =
        data.customBasePriceToman +
        data.minDays * data.customPricePerDayToman +
        data.minGb * data.customPricePerGbToman;
      if (minTotal <= 0) {
        throw new Error('حداقل مبلغ بسته دلخواه باید بزرگتر از صفر تومان باشد.');
      }
    }
    const validatedConfig = validateProviderConfig(
      data.providerKey,
      data.providerConfig,
      this.resolveAdapterType(data.providerKey),
    );
    const now = Date.now();
    const inserted = this.db
      .insert(products)
      .values({
        name: data.name,
        description: data.description,
        providerKey: data.providerKey,
        pricingMode: data.pricingMode,
        minDays: data.minDays,
        maxDays: data.maxDays,
        daysStep: data.daysStep,
        minGb: data.minGb,
        maxGb: data.maxGb,
        gbStep: data.gbStep,
        customBasePriceToman: data.customBasePriceToman,
        customPricePerDayToman: data.customPricePerDayToman,
        customPricePerGbToman: data.customPricePerGbToman,
        providerConfigJson: JSON.stringify(validatedConfig),
        prePurchaseMessageFa: data.prePurchaseMessageFa?.trim() || null,
        deliveryMessageFa: data.deliveryMessageFa?.trim() || null,
        allowInstantDelivery: data.allowInstantDelivery === false ? 0 : 1,
        sortOrder: data.sortOrder,
        isActive: data.isActive ? 1 : 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'product.create',
        targetType: 'product',
        targetId: String(inserted.id),
        afterJson: JSON.stringify(data),
        payloadJson: JSON.stringify(data),
        createdAt: now,
      })
      .run();

    this.invalidateCache();
    return inserted;
  }

  updateProduct(
    id: number,
    patch: Partial<z.input<typeof createProductSchema>>,
    adminUserId: number,
  ) {
    const existing = this.getProductById(id);
    if (!existing) return null;

    const nextBounds = {
      minDays: patch.minDays ?? existing.minDays,
      maxDays: patch.maxDays ?? existing.maxDays,
      daysStep: patch.daysStep ?? existing.daysStep,
      minGb: patch.minGb ?? existing.minGb,
      maxGb: patch.maxGb ?? existing.maxGb,
      gbStep: patch.gbStep ?? existing.gbStep,
    };
    assertValidProductBoundsConfig(nextBounds);

    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;
    const nextPricingMode = patch.pricingMode ?? existing.pricingMode;
    if (!allowZero && (nextPricingMode === 'custom_builder' || nextPricingMode === 'both')) {
      const base = patch.customBasePriceToman ?? existing.customBasePriceToman;
      const perDay = patch.customPricePerDayToman ?? existing.customPricePerDayToman;
      const perGb = patch.customPricePerGbToman ?? existing.customPricePerGbToman;
      const minComputed = base + nextBounds.minDays * perDay + nextBounds.minGb * perGb;
      if (minComputed <= 0) {
        throw new Error('قیمت محاسبه‌شده بسته دلخواه با حداقل مقادیر باید بزرگتر از صفر تومان باشد.');
      }
    }

    const nextProviderKey = patch.providerKey ?? existing.providerKey;
    if (this.registry && !this.registry.has(nextProviderKey)) {
      throw new Error(`Unknown providerKey: ${nextProviderKey}`);
    }

    const nextConfig =
      patch.providerConfig !== undefined
        ? validateProviderConfig(
            nextProviderKey,
            patch.providerConfig,
            this.resolveAdapterType(nextProviderKey),
          )
        : undefined;

    const now = Date.now();
    const updated = this.db
      .update(products)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.providerKey !== undefined ? { providerKey: patch.providerKey } : {}),
        ...(patch.pricingMode !== undefined ? { pricingMode: patch.pricingMode } : {}),
        ...(patch.minDays !== undefined ? { minDays: patch.minDays } : {}),
        ...(patch.maxDays !== undefined ? { maxDays: patch.maxDays } : {}),
        ...(patch.daysStep !== undefined ? { daysStep: patch.daysStep } : {}),
        ...(patch.minGb !== undefined ? { minGb: patch.minGb } : {}),
        ...(patch.maxGb !== undefined ? { maxGb: patch.maxGb } : {}),
        ...(patch.gbStep !== undefined ? { gbStep: patch.gbStep } : {}),
        ...(patch.customBasePriceToman !== undefined
          ? { customBasePriceToman: patch.customBasePriceToman }
          : {}),
        ...(patch.customPricePerDayToman !== undefined
          ? { customPricePerDayToman: patch.customPricePerDayToman }
          : {}),
        ...(patch.customPricePerGbToman !== undefined
          ? { customPricePerGbToman: patch.customPricePerGbToman }
          : {}),
        ...(nextConfig !== undefined ? { providerConfigJson: JSON.stringify(nextConfig) } : {}),
        ...(patch.prePurchaseMessageFa !== undefined
          ? { prePurchaseMessageFa: patch.prePurchaseMessageFa?.trim() || null }
          : {}),
        ...(patch.deliveryMessageFa !== undefined
          ? { deliveryMessageFa: patch.deliveryMessageFa?.trim() || null }
          : {}),
        ...(patch.allowInstantDelivery !== undefined
          ? { allowInstantDelivery: patch.allowInstantDelivery ? 1 : 0 }
          : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive ? 1 : 0 } : {}),
        updatedAt: now,
      })
      .where(eq(products.id, id))
      .returning()
      .get();

    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'product.update',
          targetType: 'product',
          targetId: String(id),
          beforeJson: JSON.stringify(existing),
          afterJson: JSON.stringify(updated),
          payloadJson: JSON.stringify(patch),
          createdAt: now,
        })
        .run();
      this.invalidateCache();
    }
    return updated ?? null;
  }

  createVariant(input: z.input<typeof createVariantSchema>, adminUserId: number) {
    const data = createVariantSchema.parse(input);
    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;
    if (!allowZero && data.priceToman <= 0) {
      throw new Error('قیمت تعرفه باید بزرگتر از صفر تومان باشد.');
    }
    const parent = this.getProductById(data.productId);
    if (!parent) throw new Error(`Product ${data.productId} not found`);

    const validatedParams = validateProviderConfig(
      parent.providerKey,
      Object.keys(data.solidlayerParams).length > 0
        ? data.solidlayerParams
        : parent.providerConfig,
      this.resolveAdapterType(parent.providerKey),
    );
    const now = Date.now();
    const inserted = this.db
      .insert(productVariants)
      .values({
        productId: data.productId,
        name: data.name,
        trafficGb: data.trafficGb,
        durationDays: data.durationDays,
        priceToman: data.priceToman,
        costPriceToman: data.costPriceToman,
        solidlayerParamsJson: JSON.stringify(validatedParams),
        sortOrder: data.sortOrder,
        isActive: data.isActive ? 1 : 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.db
      .insert(auditLogs)
      .values({
        adminUserId,
        action: 'variant.create',
        targetType: 'product_variant',
        targetId: String(inserted.id),
        afterJson: JSON.stringify(data),
        payloadJson: JSON.stringify(data),
        createdAt: now,
      })
      .run();

    this.invalidateCache();
    return inserted;
  }

  updateVariant(
    id: number,
    patch: Partial<Omit<z.input<typeof createVariantSchema>, 'productId'>>,
    adminUserId: number,
  ) {
    const existing = this.getVariantById(id);
    if (!existing) return null;

    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;
    if (patch.priceToman !== undefined && !allowZero && patch.priceToman <= 0) {
      throw new Error('قیمت تعرفه باید بزرگتر از صفر تومان باشد.');
    }

    const now = Date.now();
    const validatedParams = patch.solidlayerParams
      ? validateProviderConfig(
          existing.providerKey,
          patch.solidlayerParams,
          this.resolveAdapterType(existing.providerKey),
        )
      : undefined;

    const updated = this.db
      .update(productVariants)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.trafficGb !== undefined ? { trafficGb: patch.trafficGb } : {}),
        ...(patch.durationDays !== undefined ? { durationDays: patch.durationDays } : {}),
        ...(patch.priceToman !== undefined ? { priceToman: patch.priceToman } : {}),
        ...(patch.costPriceToman !== undefined ? { costPriceToman: patch.costPriceToman } : {}),
        ...(validatedParams !== undefined
          ? { solidlayerParamsJson: JSON.stringify(validatedParams) }
          : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive ? 1 : 0 } : {}),
        updatedAt: now,
      })
      .where(eq(productVariants.id, id))
      .returning()
      .get();

    if (updated) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'variant.update',
          targetType: 'product_variant',
          targetId: String(id),
          beforeJson: JSON.stringify(existing),
          afterJson: JSON.stringify(updated),
          payloadJson: JSON.stringify(patch),
          createdAt: now,
        })
        .run();
      this.invalidateCache();
    }
    return updated ?? null;
  }

  deleteProduct(id: number, adminUserId: number): boolean {
    const existing = this.getProductById(id);
    if (!existing) return false;
    const now = Date.now();
    const variantIds = this.db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(eq(productVariants.productId, id))
      .all()
      .map((v) => v.id);

    for (const vid of variantIds) {
      this.db.update(orders).set({ variantId: null }).where(eq(orders.variantId, vid)).run();
      this.db.update(subscriptions).set({ variantId: null }).where(eq(subscriptions.variantId, vid)).run();
    }
    this.db.update(orders).set({ productId: null }).where(eq(orders.productId, id)).run();
    this.db.update(subscriptions).set({ productId: null }).where(eq(subscriptions.productId, id)).run();

    const res = this.db.delete(products).where(eq(products.id, id)).run();
    if (res.changes > 0) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'product.delete',
          targetType: 'product',
          targetId: String(id),
          beforeJson: JSON.stringify(existing),
          payloadJson: '{}',
          createdAt: now,
        })
        .run();
      this.invalidateCache();
      return true;
    }
    return false;
  }

  deleteVariant(id: number, adminUserId: number): boolean {
    const existing = this.getVariantById(id);
    if (!existing) return false;
    const now = Date.now();
    this.db.update(orders).set({ variantId: null }).where(eq(orders.variantId, id)).run();
    this.db.update(subscriptions).set({ variantId: null }).where(eq(subscriptions.variantId, id)).run();
    const res = this.db.delete(productVariants).where(eq(productVariants.id, id)).run();
    if (res.changes > 0) {
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'variant.delete',
          targetType: 'product_variant',
          targetId: String(id),
          beforeJson: JSON.stringify(existing),
          payloadJson: '{}',
          createdAt: now,
        })
        .run();
      this.invalidateCache();
      return true;
    }
    return false;
  }

  bulkMultiplyPrices(
    input: {
      scopeType: 'all' | 'provider' | 'product';
      providerKey?: string;
      productId?: number;
      multiplier: number;
      roundStepToman?: number;
      applyToVariants?: boolean;
      applyToCustomRates?: boolean;
      previewOnly?: boolean;
    },
    adminUserId: number,
  ) {
    const mult = Number(input.multiplier);
    if (!Number.isFinite(mult) || mult <= 0 || mult > 20) {
      throw new Error('ضریب قیمت باید عددی مثبت و بین ۰ تا ۲۰ باشد.');
    }
    const roundStep = Math.max(1, Math.trunc(input.roundStepToman ?? 1000));
    const applyVariants = input.applyToVariants !== false;
    const applyCustom = input.applyToCustomRates === true;
    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;

    const roundPrice = (raw: number): number => {
      if (raw <= 0) return allowZero ? 0 : roundStep;
      const scaled = Math.round((raw * mult) / roundStep) * roundStep;
      return allowZero ? Math.max(0, scaled) : Math.max(roundStep, scaled);
    };

    const allProds = this.db.select().from(products).orderBy(asc(products.id)).all();
    const targetProds = allProds.filter((p) => {
      if (input.scopeType === 'product') return p.id === input.productId;
      if (input.scopeType === 'provider') return p.providerKey === input.providerKey;
      return true;
    });
    const prodMap = new Map(targetProds.map((p) => [p.id, p]));
    const allVars = this.db.select().from(productVariants).orderBy(asc(productVariants.id)).all();

    const variantChanges: Array<{
      id: number;
      productId: number;
      productName: string;
      name: string;
      beforePriceToman: number;
      afterPriceToman: number;
    }> = [];

    if (applyVariants) {
      for (const v of allVars) {
        const prod = prodMap.get(v.productId);
        if (!prod) continue;
        const nextPrice = roundPrice(v.priceToman);
        variantChanges.push({
          id: v.id,
          productId: prod.id,
          productName: prod.name,
          name: v.name,
          beforePriceToman: v.priceToman,
          afterPriceToman: nextPrice,
        });
      }
    }

    const productRateChanges: Array<{
      id: number;
      name: string;
      beforePerGb: number;
      afterPerGb: number;
      beforePerDay: number;
      afterPerDay: number;
      beforeBase: number;
      afterBase: number;
    }> = [];

    if (applyCustom) {
      for (const p of targetProds) {
        if (p.pricingMode === 'fixed_variants') continue;
        productRateChanges.push({
          id: p.id,
          name: p.name,
          beforePerGb: p.customPricePerGbToman,
          afterPerGb: p.customPricePerGbToman > 0 ? roundPrice(p.customPricePerGbToman) : 0,
          beforePerDay: p.customPricePerDayToman,
          afterPerDay: p.customPricePerDayToman > 0 ? roundPrice(p.customPricePerDayToman) : 0,
          beforeBase: p.customBasePriceToman,
          afterBase: p.customBasePriceToman > 0 ? roundPrice(p.customBasePriceToman) : 0,
        });
      }
    }

    if (!input.previewOnly) {
      const now = Date.now();
      for (const vc of variantChanges) {
        this.db
          .update(productVariants)
          .set({ priceToman: vc.afterPriceToman, updatedAt: now })
          .where(eq(productVariants.id, vc.id))
          .run();
      }
      for (const pc of productRateChanges) {
        this.db
          .update(products)
          .set({
            customPricePerGbToman: pc.afterPerGb,
            customPricePerDayToman: pc.afterPerDay,
            customBasePriceToman: pc.afterBase,
            updatedAt: now,
          })
          .where(eq(products.id, pc.id))
          .run();
      }
      this.db
        .insert(auditLogs)
        .values({
          adminUserId,
          action: 'catalog.bulk_multiply_prices',
          targetType: 'catalog',
          targetId: input.scopeType,
          payloadJson: JSON.stringify({
            ...input,
            variantsUpdated: variantChanges.length,
            productsUpdated: productRateChanges.length,
          }),
          createdAt: now,
        })
        .run();
      this.invalidateCache();
    }

    return {
      previewOnly: Boolean(input.previewOnly),
      multiplier: mult,
      roundStepToman: roundStep,
      variantChanges,
      productRateChanges,
    };
  }
}
