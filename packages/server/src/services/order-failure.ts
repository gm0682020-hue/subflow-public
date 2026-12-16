import { scrubSecretString } from '../core/logging/logger.js';
import type { orders } from '../db/schema.js';
import type { NotifierService } from './notifier.service.js';
import type { OrderService } from './order.service.js';
import type { ProvisionFailureKind } from './provisioning.service.js';

export type OrderFailureSource =
  | 'bot_wallet'
  | 'miniapp_wallet'
  | 'telegram_receipt'
  | 'web_receipt'
  | 'instant_delivery'
  | 'assurance'
  | 'admin_retry';

export interface PaidOrderFailureResolution {
  outcome:
    | 'auto_refunded'
    | 'queued_for_retry'
    | 'manual_review_required'
    | 'left_failed';
  refunded: boolean;
  walletBalanceAfter?: number;
  userMessage: string;
}

export async function handlePaidOrderProvisionFailure(
  deps: {
    orderService: OrderService;
    notifierService: NotifierService;
  },
  params: {
    order: typeof orders.$inferSelect;
    failureKind: ProvisionFailureKind;
    reasonCode: string;
    error: string;
    source: OrderFailureSource;
    allowAutoRefund: boolean;
    exhausted?: boolean;
    notifyUser?: boolean;
    alertAdmins?: boolean;
  },
): Promise<PaidOrderFailureResolution> {
  const { order, failureKind, reasonCode, error, source, allowAutoRefund, exhausted } = params;
  const safeError = scrubSecretString(error).slice(0, 300);
  const shouldRefundNow =
    allowAutoRefund &&
    (failureKind === 'permanent_refundable' ||
      (failureKind === 'transient_retryable' && Boolean(exhausted)));

  if (failureKind === 'permanent_manual') {
    if (params.notifyUser !== false) {
      await deps.notifierService.notifyOrderManualReviewNeeded(order);
    }
    if (params.alertAdmins !== false) {
      await deps.notifierService.alertAdminsProvisionFailure(order.id, order.userId, safeError);
    }
    return {
      outcome: 'manual_review_required',
      refunded: false,
      userMessage:
        'در میانه عملیات تمدید خطا رخ داد؛ برای جلوگیری از تمدید تکراری، سفارش جهت بررسی فوری به مدیریت ارجاع شد.',
    };
  }

  if (shouldRefundNow) {
    const ref = deps.orderService.refundFailedOrder(order.id, null, {
      auto: true,
      userAgent: source,
      reason: safeError,
    });
    if (ref.outcome === 'refunded') {
      if (params.notifyUser !== false) {
        await deps.notifierService.notifyOrderRefunded({
          order: ref.order,
          newBalanceToman: ref.walletBalanceAfter,
          reason: safeError,
          reasonCode,
          auto: true,
        });
      }
      if (params.alertAdmins !== false) {
        const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        await deps.notifierService.sendSystemAlert(
          [
            `♻️ <b>لغو و بازگشت خودکار وجه سفارش #${ref.order.id}</b>`,
            `<b>کاربر:</b> <code>${ref.order.userId}</code>`,
            ...(ref.order.amountToman > 0
              ? [`<b>مبلغ برگشتی به کیف‌پول:</b> ${ref.order.amountToman.toLocaleString('fa-IR')} تومان`]
              : []),
            `<b>دلیل:</b> <code>${escape(safeError.slice(0, 200))}</code>`,
          ].join('\n'),
        );
      }

      const isUsernameTaken = reasonCode === 'username_taken';
      const userMessage =
        ref.order.amountToman > 0
          ? isUsernameTaken
            ? `نام کاربری انتخابی شما در سرور پر بود؛ بنابراین مبلغ ${ref.order.amountToman.toLocaleString('fa-IR')} تومان به‌طور کامل به کیف‌پول شما برگردانده شد. لطفاً نام دیگری انتخاب کنید یا گزینه تصادفی را بزنید و دوباره تلاش کنید.`
            : `سفارش #${ref.order.id} در سرور فعال نشد و مبلغ ${ref.order.amountToman.toLocaleString('fa-IR')} تومان به‌طور خودکار به کیف‌پول شما برگردانده شد.`
          : 'ساخت اشتراک انجام نشد و سفارش لغو گردید.';

      return {
        outcome: 'auto_refunded',
        refunded: true,
        walletBalanceAfter: ref.walletBalanceAfter,
        userMessage,
      };
    }
  }

  if (failureKind === 'transient_retryable') {
    if (params.notifyUser !== false && order.provisionAttempts <= 1) {
      await deps.notifierService.notifyOrderQueuedForRetry(order);
    }
    if (params.alertAdmins !== false) {
      await deps.notifierService.alertAdminsProvisionFailure(order.id, order.userId, safeError);
    }
    return {
      outcome: 'queued_for_retry',
      refunded: false,
      userMessage:
        'پرداخت ثبت شد، اما سرور موقتاً پاسخگو نیست. سیستم به‌طور خودکار در حال تلاش مجدد است و در صورت عدم موفقیت مبلغ به کیف‌پول برگردانده می‌شود.',
    };
  }

  if (params.alertAdmins !== false) {
    await deps.notifierService.alertAdminsProvisionFailure(order.id, order.userId, safeError);
  }
  return {
    outcome: 'left_failed',
    refunded: false,
    userMessage: 'پرداخت ثبت شد اما فعالسازی با خطا مواجه شد. تیم پشتیبانی پیگیری می‌کند.',
  };
}
