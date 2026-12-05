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
