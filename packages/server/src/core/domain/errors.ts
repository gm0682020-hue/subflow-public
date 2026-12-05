export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class AuthError extends AppError {
  constructor(message = 'Unauthorized', code = 'UNAUTHORIZED') {
    super(code, message, 401);
    this.name = 'AuthError';
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden', code = 'FORBIDDEN') {
    super(code, message, 403);
    this.name = 'ForbiddenError';
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>, code = 'VALIDATION_ERROR') {
    super(code, message, 400, details);
    this.name = 'ValidationError';
  }
}

export class PriceChangedError extends AppError {
  constructor(expectedAmountToman: number, actualAmountToman: number) {
    super(
      'PRICE_CHANGED',
      'قیمت تعرفه تغییر کرده است؛ لطفاً مبلغ جدید را تایید کنید.',
      409,
      { expectedAmountToman, actualAmountToman },
    );
    this.name = 'PriceChangedError';
  }
}

export class InvalidPricingConfigError extends AppError {
  constructor(message = 'پیکربندی قیمت محصول نامعتبر است.') {
    super('INVALID_PRICING_CONFIG', message, 422);
    this.name = 'InvalidPricingConfigError';
  }
}

export class RenewalWarningRequiredError extends AppError {
  constructor() {
    super(
      'RENEWAL_WARNING_REQUIRED',
      'تمدید این اشتراک باعث تغییر لینک اشتراک می‌شود؛ لطفاً ابتدا هشدار را تایید کنید.',
      409,
    );
    this.name = 'RenewalWarningRequiredError';
  }
}

export class ProviderUnavailableError extends AppError {
  readonly upstreamCode: string;

  constructor(upstreamCode: string, message: string) {
    super('PROVIDER_UNAVAILABLE', message, 503, { upstreamCode });
    this.name = 'ProviderUnavailableError';
    this.upstreamCode = upstreamCode;
  }
}

export class UsernameTakenError extends AppError {
  constructor(
    message = 'این نام کاربری قبلاً در سرور ثبت شده است. لطفاً نام دیگری انتخاب کنید یا گزینه تصادفی را بزنید.',
  ) {
    super('USERNAME_TAKEN', message, 409);
    this.name = 'UsernameTakenError';
  }
}
