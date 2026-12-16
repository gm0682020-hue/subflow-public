import { validateCustomPackageSelection } from '../core/domain/bounds.js';
import { AppError, ValidationError } from '../core/domain/errors.js';
import {
  assertExpectedPriceMatches,
  assertPositivePaidAmount,
  computeCustomPackagePriceToman,
  computeQuoteHash,
} from '../core/domain/pricing.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { CatalogService } from './catalog.service.js';
import type { SettingsService } from './settings.service.js';

export interface PricedSelection {
  providerKey: string;
  productId: number;
  variantId: number | null;
  days: number;
  gb: number;
  amountToman: number;
  costToman: number;
  quoteHash: string;
  preservesSubscriptionUrlOnRenew: boolean;
}

export class PricingService {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly registry?: ProviderRegistry,
    private readonly settingsService?: SettingsService,
  ) {}

  private assertProviderEnabled(providerKey: string): void {
    const ctrlKilled = Boolean(
      this.settingsService?.getAll().provider_controls?.[providerKey]?.killSwitch,
    );
    if (ctrlKilled || this.registry?.isKillSwitched(providerKey)) {
      throw new AppError(
        'PROVIDER_DISABLED',
        'این سرویس موقتاً در دسترس نیست. لطفاً سرویس دیگری را انتخاب کنید.',
        503,
      );
    }
  }

  quoteOrder(input: {
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    expectedAmountToman?: number;
  }): PricedSelection {
    const allowZero = this.settingsService?.getAll().allow_zero_price ?? false;

    if (input.variantId) {
      const variant = this.catalogService.getVariantById(input.variantId);
      if (!variant || !variant.isActiveBool) {
        throw new ValidationError('تعرفه انتخاب‌شده در دسترس نیست.', undefined, 'VARIANT_UNAVAILABLE');
      }
      this.assertProviderEnabled(variant.providerKey);
      if (!allowZero) {
        assertPositivePaidAmount(variant.priceToman);
      }
      assertExpectedPriceMatches(input.expectedAmountToman, variant.priceToman);

      const preservesUrl = this.registry?.has(variant.providerKey)
        ? this.registry.get(variant.providerKey).capabilities.preservesSubscriptionUrlOnRenew
        : true;

      return {
        providerKey: variant.providerKey,
        productId: variant.productId,
        variantId: variant.id,
        days: variant.durationDays,
        gb: variant.trafficGb,
        amountToman: variant.priceToman,
        costToman: Math.max(0, Math.trunc(Number(variant.costPriceToman) || 0)),
        quoteHash: computeQuoteHash({
          productId: variant.productId,
          variantId: variant.id,
          days: variant.durationDays,
          gb: variant.trafficGb,
          amountToman: variant.priceToman,
        }),
        preservesSubscriptionUrlOnRenew: preservesUrl,
      };
    }

    if (!input.productId || input.days === undefined || input.gb === undefined) {
      throw new ValidationError(
        'انتخاب تعرفه ثابت یا تعیین محصول، تعداد روز و حجم الزامی است.',
        undefined,
        'MISSING_PLAN_SELECTION',
      );
    }

    const product = this.catalogService.getProductById(input.productId);
    if (!product || !product.isActiveBool) {
      throw new ValidationError('محصول انتخاب‌شده در دسترس نیست.', undefined, 'PRODUCT_UNAVAILABLE');
    }
    this.assertProviderEnabled(product.providerKey);

    if (product.pricingMode === 'fixed_variants') {
      throw new ValidationError(
        'برای این محصول فقط تعرفه‌های ثابت مجاز است.',
        undefined,
        'CUSTOM_NOT_ALLOWED',
      );
    }

    if (this.registry?.has(product.providerKey)) {
      const caps = this.registry.get(product.providerKey).capabilities;
      if (caps.customPackageStrategy === 'fixed_only') {
        throw new AppError(
          'PROVIDER_CUSTOM_UNSUPPORTED',
          'ارائه‌دهنده این محصول از بسته دلخواه پشتیبانی نمی‌کند.',
          400,
        );
      }
    }

    const { days, gb } = validateCustomPackageSelection(
      {
        minDays: product.minDays,
        maxDays: product.maxDays,
        daysStep: product.daysStep,
        minGb: product.minGb,
        maxGb: product.maxGb,
        gbStep: product.gbStep,
      },
      input.days,
      input.gb,
    );

    const amountToman = computeCustomPackagePriceToman(
      {
        basePriceToman: product.customBasePriceToman,
        pricePerDayToman: product.customPricePerDayToman,
        pricePerGbToman: product.customPricePerGbToman,
      },
      days,
      gb,
      allowZero,
    );

    if (!allowZero) {
      assertPositivePaidAmount(amountToman);
    }
    assertExpectedPriceMatches(input.expectedAmountToman, amountToman);

    const preservesUrl = this.registry?.has(product.providerKey)
      ? this.registry.get(product.providerKey).capabilities.preservesSubscriptionUrlOnRenew
      : true;

    const costToman =
      product.costMode === 'fixed'
        ? Math.max(0, Math.trunc(Number(product.effectiveCostFixedToman) || 0))
        : gb * Math.max(0, Math.trunc(Number(product.effectiveCostPerGbToman) || 0));

    return {
      providerKey: product.providerKey,
      productId: product.id,
      variantId: null,
      days,
      gb,
      amountToman,
      costToman,
      quoteHash: computeQuoteHash({
        productId: product.id,
        days,
        gb,
        amountToman,
      }),
      preservesSubscriptionUrlOnRenew: preservesUrl,
    };
  }
}
