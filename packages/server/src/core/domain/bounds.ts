import { ValidationError } from './errors.js';

export interface ProductCustomBounds {
  minDays: number;
  maxDays: number;
  daysStep: number;
  minGb: number;
  maxGb: number;
  gbStep: number;
}

export function assertValidProductBoundsConfig(bounds: ProductCustomBounds): void {
  const fields: Array<[string, number]> = [
    ['minDays', bounds.minDays],
    ['maxDays', bounds.maxDays],
    ['daysStep', bounds.daysStep],
    ['minGb', bounds.minGb],
    ['maxGb', bounds.maxGb],
    ['gbStep', bounds.gbStep],
  ];
  for (const [name, val] of fields) {
    if (!Number.isInteger(val) || val < 1) {
      throw new ValidationError(`Invalid product bound ${name}: must be integer >= 1`);
    }
  }
  if (bounds.maxDays < bounds.minDays) {
    throw new ValidationError('maxDays must be >= minDays');
  }
  if (bounds.maxGb < bounds.minGb) {
    throw new ValidationError('maxGb must be >= minGb');
  }
}

export function validateCustomPackageSelection(
  bounds: ProductCustomBounds,
  days: number,
  gb: number,
): { days: number; gb: number } {
  if (!Number.isInteger(days) || !Number.isInteger(gb)) {
    throw new ValidationError('تعداد روز و حجم باید عدد صحیح باشد.', { days, gb }, 'INVALID_BOUNDS');
  }

  if (days < bounds.minDays || days > bounds.maxDays) {
    throw new ValidationError(
      `مدت اشتراک باید بین ${bounds.minDays} تا ${bounds.maxDays} روز باشد.`,
      { days, minDays: bounds.minDays, maxDays: bounds.maxDays },
      'INVALID_BOUNDS',
    );
  }
  if ((days - bounds.minDays) % bounds.daysStep !== 0) {
    throw new ValidationError(
      `مدت اشتراک باید مضرب ${bounds.daysStep} از ${bounds.minDays} روز باشد.`,
      { days, minDays: bounds.minDays, daysStep: bounds.daysStep },
      'INVALID_BOUNDS',
    );
  }

  if (gb < bounds.minGb || gb > bounds.maxGb) {
    throw new ValidationError(
      `حجم اشتراک باید بین ${bounds.minGb} تا ${bounds.maxGb} گیگابایت باشد.`,
      { gb, minGb: bounds.minGb, maxGb: bounds.maxGb },
      'INVALID_BOUNDS',
    );
  }
  if ((gb - bounds.minGb) % bounds.gbStep !== 0) {
    throw new ValidationError(
      `حجم اشتراک باید مضرب ${bounds.gbStep} از ${bounds.minGb} گیگابایت باشد.`,
      { gb, minGb: bounds.minGb, gbStep: bounds.gbStep },
      'INVALID_BOUNDS',
    );
  }

  return { days, gb };
}
