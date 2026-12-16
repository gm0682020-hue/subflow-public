import crypto from 'node:crypto';
import { InvalidPricingConfigError, PriceChangedError } from './errors.js';

export interface CustomPricingRates {
  basePriceToman: number;
  pricePerDayToman: number;
  pricePerGbToman: number;
}

export function computeCustomPackagePriceToman(
  rates: CustomPricingRates,
  days: number,
  gb: number,
  allowZeroPrice = false,
): number {
  if (
    !Number.isInteger(rates.basePriceToman) ||
    !Number.isInteger(rates.pricePerDayToman) ||
    !Number.isInteger(rates.pricePerGbToman) ||
    rates.basePriceToman < 0 ||
    rates.pricePerDayToman < 0 ||
    rates.pricePerGbToman < 0 ||
    !Number.isInteger(days) ||
    !Number.isInteger(gb) ||
    days <= 0 ||
    gb <= 0
  ) {
    throw new InvalidPricingConfigError();
  }

  const total =
    rates.basePriceToman + days * rates.pricePerDayToman + gb * rates.pricePerGbToman;

  if (!Number.isSafeInteger(total) || total < 0 || (!allowZeroPrice && total <= 0)) {
    throw new InvalidPricingConfigError('محاسبه قیمت صفر یا نامعتبر است.');
  }

  return total;
}

export function assertPositivePaidAmount(amountToman: number): void {
  if (!Number.isSafeInteger(amountToman) || amountToman <= 0) {
    throw new InvalidPricingConfigError('مبلغ سفارش پولی باید بزرگتر از صفر تومان باشد.');
  }
}

export function calculateShortfallTopupToman(
  orderPriceToman: number,
  walletBalanceToman: number,
): number {
  const diff = Math.max(0, orderPriceToman - walletBalanceToman);
  if (diff === 0) return 0;
  return Math.ceil(diff / 1000) * 1000;
}

export function assertExpectedPriceMatches(
  expectedAmountToman: number | undefined,
  actualAmountToman: number,
): void {
  if (expectedAmountToman !== undefined && expectedAmountToman !== actualAmountToman) {
    throw new PriceChangedError(expectedAmountToman, actualAmountToman);
  }
}

export interface PanelPricingDefaults {
  defaultPricePerGbToman: number;
  defaultCostPerGbToman: number;
}

export type ProductCostMode = 'inherit_panel' | 'per_gb' | 'fixed';

export interface ProductPricingInput {
  usePanelPricing?: boolean | number | null;
  customBasePriceToman: number;
  customPricePerDayToman: number;
  customPricePerGbToman: number;
  costMode?: string | null;
  costPricePerGbToman?: number | null;
  costPriceToman?: number | null;
}

export interface ResolvedProductPricing {
  usePanelPricing: boolean;
  effectiveCustomPricePerGbToman: number;
  ownCustomPricePerGbToman: number;
  costMode: ProductCostMode;
  effectiveCostPerGbToman: number;
  effectiveCostFixedToman: number;
  panelDefaultPricePerGbToman: number;
  panelDefaultCostPerGbToman: number;
}

export interface VariantPricingInput {
  trafficGb: number;
  durationDays: number;
  priceToman: number;
  costPriceToman?: number | null;
  inheritPrice?: boolean | number | null;
  inheritCost?: boolean | number | null;
}

export interface ResolvedVariantPricing {
  priceToman: number;
  rawPriceToman: number;
  inheritPrice: boolean;
  costPriceToman: number;
  rawCostPriceToman: number;
  inheritCost: boolean;
}

function asNonNegInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.trunc(n);
}

/** Extracts panel-wide per-GB selling price & wholesale cost defaults safely from config JSON. */
export function resolvePanelPricingFromConfigJson(configJson?: string | null): PanelPricingDefaults {
  if (!configJson) return { defaultPricePerGbToman: 0, defaultCostPerGbToman: 0 };
  try {
    const parsed = JSON.parse(configJson) as Record<string, unknown>;
    return {
      defaultPricePerGbToman: asNonNegInt(parsed.defaultPricePerGbToman),
      defaultCostPerGbToman: asNonNegInt(parsed.defaultCostPerGbToman),
    };
  } catch {
    return { defaultPricePerGbToman: 0, defaultCostPerGbToman: 0 };
  }
}

export function normalizeProductCostMode(raw?: string | null): ProductCostMode {
  return raw === 'per_gb' || raw === 'fixed' ? raw : 'inherit_panel';
}

/** Resolves effective product selling per-GB rate and panel cost rules against panel defaults. */
export function resolveEffectiveProductPricing(
  product: ProductPricingInput,
  panel?: PanelPricingDefaults | null,
): ResolvedProductPricing {
  const panelPerGb = asNonNegInt(panel?.defaultPricePerGbToman);
  const panelCostPerGb = asNonNegInt(panel?.defaultCostPerGbToman);
  const usePanelPricing = Boolean(product.usePanelPricing);
  const ownCustomPricePerGbToman = asNonNegInt(product.customPricePerGbToman);
  const effectiveCustomPricePerGbToman = usePanelPricing ? panelPerGb : ownCustomPricePerGbToman;
  const costMode = normalizeProductCostMode(product.costMode);
  const effectiveCostPerGbToman =
    costMode === 'per_gb'
      ? asNonNegInt(product.costPricePerGbToman)
      : costMode === 'inherit_panel'
        ? panelCostPerGb
        : 0;
  const effectiveCostFixedToman = costMode === 'fixed' ? asNonNegInt(product.costPriceToman) : 0;

  return {
    usePanelPricing,
    effectiveCustomPricePerGbToman,
    ownCustomPricePerGbToman,
    costMode,
    effectiveCostPerGbToman,
    effectiveCostFixedToman,
    panelDefaultPricePerGbToman: panelPerGb,
    panelDefaultCostPerGbToman: panelCostPerGb,
  };
}

/** Resolves a variant's customer price and panel cost with optional inheritance from parent product/panel. */
export function resolveEffectiveVariantPricing(
  variant: VariantPricingInput,
  product: ProductPricingInput,
  panel?: PanelPricingDefaults | null,
): ResolvedVariantPricing {
  const resolvedProduct = resolveEffectiveProductPricing(product, panel);
  const inheritPrice = Boolean(variant.inheritPrice);
  const inheritCost = variant.inheritCost === undefined || variant.inheritCost === null ? true : Boolean(variant.inheritCost);
  const rawPriceToman = asNonNegInt(variant.priceToman);
  const rawCostPriceToman = asNonNegInt(variant.costPriceToman);

  const gb = Math.max(0, Math.trunc(Number(variant.trafficGb) || 0));
  const days = Math.max(0, Math.trunc(Number(variant.durationDays) || 0));
  const formulaPrice =
    asNonNegInt(product.customBasePriceToman) +
    days * asNonNegInt(product.customPricePerDayToman) +
    gb * resolvedProduct.effectiveCustomPricePerGbToman;

  const priceToman = inheritPrice ? formulaPrice : rawPriceToman;
  const costPriceToman = inheritCost
    ? resolvedProduct.costMode === 'fixed'
      ? resolvedProduct.effectiveCostFixedToman
      : gb * resolvedProduct.effectiveCostPerGbToman
    : rawCostPriceToman;

  return {
    priceToman,
    rawPriceToman,
    inheritPrice,
    costPriceToman,
    rawCostPriceToman,
    inheritCost,
  };
}

/** Computes historical or live order wholesale panel cost across snapshot -> variant -> product -> panel. */
export function resolveEffectiveOrderCostToman(input: {
  costTomanSnapshot?: number | null;
  requestedGb?: number | null;
  variant?: VariantPricingInput | null;
  product?: ProductPricingInput | null;
  panel?: PanelPricingDefaults | null;
}): number {
  const snap = Number(input.costTomanSnapshot);
  if (Number.isFinite(snap) && snap > 0) {
    return Math.trunc(snap);
  }
  if (input.variant && input.product) {
    return resolveEffectiveVariantPricing(input.variant, input.product, input.panel).costPriceToman;
  }
  const gb = Math.max(0, Math.trunc(Number(input.requestedGb) || 0));
  if (input.product) {
    const rp = resolveEffectiveProductPricing(input.product, input.panel);
    return rp.costMode === 'fixed' ? rp.effectiveCostFixedToman : gb * rp.effectiveCostPerGbToman;
  }
  const panelCostPerGb = asNonNegInt(input.panel?.defaultCostPerGbToman);
  return gb * panelCostPerGb;
}

export function computeQuoteHash(payload: {
  productId: number;
  variantId?: number;
  days: number;
  gb: number;
  amountToman: number;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `${payload.productId}:${payload.variantId ?? 0}:${payload.days}:${payload.gb}:${payload.amountToman}`,
    )
    .digest('hex')
    .slice(0, 16);
}
