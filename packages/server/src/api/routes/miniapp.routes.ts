import crypto from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppServices } from '../../bot/types.js';
import { AppError } from '../../core/domain/errors.js';
import { logger } from '../../core/logging/logger.js';
import type { CopyService } from '../../services/copy.service.js';
import { handlePaidOrderProvisionFailure } from '../../services/order-failure.js';
import {
  osPlatformSchema,
  renderReferralInviteMessage,
  resolvePrePurchaseNotice,
  type SettingsService,
} from '../../services/settings.service.js';
import { createMiniAppAuthMiddleware, type MiniAppEnv } from '../middleware/miniapp-auth.js';
import {
  createSlidingRateLimiter,
  extractClientIp,
  SlidingWindowCounter,
} from '../middleware/rate-limit.js';

const authBodySchema = z.object({
  initData: z.string().min(1),
  catalogEtag: z.string().max(64).optional(),
});

const quoteBodySchema = z.object({
  variantId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  days: z.number().int().positive().optional(),
  gb: z.number().int().positive().optional(),
  expectedAmountToman: z.number().int().nonnegative().optional(),
});

const walletOrderBodySchema = z.object({
  orderType: z.enum(['purchase', 'renew']),
  variantId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  days: z.number().int().positive().optional(),
  gb: z.number().int().positive().optional(),
  desiredUsername: z.string().max(64).optional(),
  promoCode: z.string().max(32).optional(),
  expectedAmountToman: z.number().int().nonnegative().optional(),
  targetSubscriptionId: z.number().int().positive().optional(),
  renewalWarningAcknowledged: z.boolean().optional(),
  idempotencyKey: z.string().min(8).max(128),
});

const checkUsernameBodySchema = z.object({
  productId: z.number().int().positive(),
  username: z.string().min(1).max(64).optional(),
  desiredUsername: z.string().min(1).max(64).optional(),
});

const randomUsernameBodySchema = z.object({
  productId: z.number().int().positive(),
});

const promoValidateBodySchema = z.object({
  code: z.string().trim().min(1).max(32),
  variantId: z.number().int().positive().optional(),
  productId: z.number().int().positive().optional(),
  days: z.number().int().positive().optional(),
  gb: z.number().int().positive().optional(),
  orderType: z.enum(['purchase', 'renew']).optional(),
});

function parsePositiveId(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseOptionalPositiveFormInt(raw: FormDataEntryValue | null): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw).trim();
  if (!s) return undefined;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new AppError('INVALID_PAYLOAD', 'مقدار عددی ارسالی نامعتبر است.', 400);
  }
  return n;
}

export function formatClientError(err: unknown) {
  if (err instanceof AppError) {
    return {
      status: err.status as 400 | 401 | 403 | 409 | 422 | 503,
      body: {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
    };
  }
  logger.error('miniapp.api', 'Unexpected Mini App client error', {
    message: err instanceof Error ? err.message : String(err),
  });
  return {
    status: 400 as const,
    body: {
      error: {
        code: 'BAD_REQUEST',
        message: 'خطا در پردازش درخواست؛ لطفاً دوباره تلاش کنید.',
      },
    },
  };
}

export function createMiniAppRoutes(
  deps: AppServices & { copyService: CopyService; trustProxyHeaders?: boolean },
): Hono<MiniAppEnv> {
  const router = new Hono<MiniAppEnv>();
  const trustProxy = deps.trustProxyHeaders !== false;
  const authIpLimiter = createSlidingRateLimiter({
    windowMs: 60_000,
    maxRequests: 300,
    keyFn: (c) => extractClientIp(c, trustProxy),
  });
  const authUserCounter = new SlidingWindowCounter(60_000, 15);
  const badHmacIpCounter = new SlidingWindowCounter(10 * 60_000, 20);
  const userApiLimiter = createSlidingRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    keyFn: (c) => `u:${String(c.get('userId'))}`,
  });
  const receiptLimiter = createSlidingRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    keyFn: (c) => `rcpt:${String(c.get('userId'))}`,
  });
  const requireAuth = createMiniAppAuthMiddleware(deps.authService, deps.userService);

  function computeCatalogEtag(): string {
    return `c${deps.catalogService.getRevision()}-s${deps.settingsService.getRevision()}`;
  }

  function buildReferralSummary(userId: number) {
    const settings = deps.settingsService.getAll();
    const stats = deps.userService.getReferralStats(userId);
    let botUsername = '';
    try {
      botUsername = deps.bot.botInfo?.username?.trim() ?? '';
    } catch {
      botUsername = '';
    }
    const referralLink = botUsername
      ? `https://t.me/${botUsername}?start=ref_${stats.referralCode}`
      : `ref_${stats.referralCode}`;
    const effectiveCommission =
      stats.customCommissionPercent !== null
        ? stats.customCommissionPercent
        : settings.referral_commission_percent;
    return {
      enabled: settings.referral_enabled,
      commissionPercent: effectiveCommission,
      referralCode: stats.referralCode,
      referralLink,
      invitedCount: stats.invitedCount,
      totalCommissionToman: stats.totalCommissionToman,
      inviteText: renderReferralInviteMessage(
        settings.bot_texts.referral_message,
        effectiveCommission,
      ),
    };
  }

  function sanitizeCatalogForUser(settingsOverride?: ReturnType<SettingsService['getAll']>) {
    const cfg = settingsOverride ?? deps.settingsService.getAll();
    return deps.catalogService.listCatalog(true).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      prePurchaseNotice: resolvePrePurchaseNotice(cfg, { product: p }),
      available: !deps.registry.isKillSwitched(p.providerKey),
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
      allowCustomUsername: p.allowCustomUsername,
      sortOrder: p.sortOrder,
      variants: p.variants.map((v) => ({
        id: v.id,
        productId: v.productId,
        name: v.name,
        trafficGb: v.trafficGb,
        durationDays: v.durationDays,
        priceToman: v.priceToman,
        sortOrder: v.sortOrder,
      })),
    }));
  }

  function buildTrialOptions(userId: number) {
    const activeCatalog = deps.catalogService.listCatalog(true);
    const registeredKeys = deps.registry.keys();
    const displayNames = new Map(
      registeredKeys.map((k) => [k, deps.registry.get(k).capabilities.displayName]),
    );
    return deps.trialService.buildTrialOptionsForUser({
      userId,
      catalog: activeCatalog,
      registeredProviderKeys: registeredKeys,
      providerDisplayNames: displayNames,
      isKillSwitched: (key) => deps.registry.isKillSwitched(key),
    });
  }

  function buildBootstrapPayload(userId: number, clientCatalogEtag?: string) {
    const user = deps.userService.getById(userId);
    const settings = deps.settingsService.getAll();
    const catalogEtag = computeCatalogEtag();
    const catalogUnchanged = Boolean(clientCatalogEtag && clientCatalogEtag === catalogEtag);
    const activeSubscriptionCount = deps.subscriptionService.countActiveForUser(userId);
    const openTicket = deps.receiptService.getLatestOpenTicket(userId);
    const trialOptions = buildTrialOptions(userId);
    const hasActiveTrial = trialOptions.length > 0 && trialOptions.every((t) => t.claimed);
    const referral = buildReferralSummary(userId);
    const maintenance = {
      enabled: settings.maintenance_mode_enabled,
      message: settings.maintenance_mode_enabled ? settings.maintenance_message_fa : null,
    };

    const userSummary = user
      ? {
          id: user.id,
          username: user.username,
          firstName: user.firstName,
          walletBalance: user.walletBalance,
        }
      : null;

    const walletBalance = userSummary?.walletBalance ?? 0;

    if (catalogUnchanged) {
      return {
        user: userSummary,
        walletBalance,
        openTicket,
        hasActiveTrial,
        trialOptions,
        referral,
        maintenance,
        activeSubscriptionCount,
        catalogEtag,
        catalogUnchanged: true as const,
      };
    }

    const cardlessMode =
      !settings.payment_card_to_card_enabled || !deps.cardPoolService?.peekDefaultCard();

    return {
      copy: deps.copyService.getMiniAppCopy(),
      user: userSummary,
      walletBalance,
      openTicket,
      maintenance,
      catalog: sanitizeCatalogForUser(settings),
      config: {
        cardlessMode,
        paymentCardToCardEnabled: settings.payment_card_to_card_enabled,
        paymentWalletEnabled: settings.payment_wallet_enabled,
        instantDeliveryEnabled: settings.instant_delivery_enabled,
        instantDeliveryRenewEnabled: settings.instant_delivery_renew_enabled,
        walletConfirmMode: settings.wallet_confirm_mode,
        supportTelegram: settings.support_telegram,
        faqItems: settings.faq_items,
        trialEnabled: settings.trial_enabled,
        trialPolicyMode: settings.trial_policy_mode,
        trialOptions,
        trialVolumeGb: settings.trial_volume_gb,
        trialDurationHours: settings.trial_duration_hours,
        referralEnabled: settings.referral_enabled,
        referralCommissionPercent: settings.referral_commission_percent,
        maintenanceMode: settings.maintenance_mode_enabled,
        maintenanceMessage: settings.maintenance_mode_enabled ? settings.maintenance_message_fa : null,
        brandAccentColor: settings.brand_accent_color || null,
        walletTopupPresets: settings.wallet_topup_presets,
        walletMinTopupToman: settings.wallet_min_topup_toman,
      },
      referral,
      hasActiveTrial,
      trialOptions,
      activeSubscriptionCount,
      catalogEtag,
      catalogUnchanged: false as const,
    };
  }

  router.post('/auth', authIpLimiter, async (c) => {
    const ip = extractClientIp(c, trustProxy);
    if (badHmacIpCounter.isLimited(ip)) {
      return c.json({ error: { code: 'RATE_LIMITED', message: 'تعداد تلاش‌های ناموفق بیش از حد مجاز است.' } }, 429);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = authBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_REQUEST', message: 'درخواست نامعتبر است.' } }, 400);
    }

    try {
      const verified = deps.authService.verifyTelegramInitData(parsed.data.initData);
      if (!authUserCounter.hit(`tg:${verified.user.id}`)) {
        return c.json(
          { error: { code: 'RATE_LIMITED', message: 'درخواست‌های زیاد در لحظه؛ کمی بعد دوباره تلاش کنید.' } },
          429,
        );
      }
      const user = deps.userService.upsertTelegramUser({
        id: verified.user.id,
        username: verified.user.username ?? null,
        firstName: verified.user.first_name ?? null,
        lastName: verified.user.last_name ?? null,
      });
      if (verified.startParam) {
        deps.userService.attributeReferral(user.id, verified.startParam);
      }

      if (user.isBanned === 1) {
        return c.json({ error: { code: 'ACCOUNT_SUSPENDED', message: 'حساب کاربری شما مسدود شده است.' } }, 403);
      }

      const token = deps.authService.signMiniAppToken(user.id);
      const bootstrap = buildBootstrapPayload(user.id, parsed.data.catalogEtag);
      c.header('ETag', `"${bootstrap.catalogEtag}"`);
      return c.json({
        token,
        ...bootstrap,
      });
    } catch (err) {
      if (err instanceof AppError && err.status === 401) {
        badHmacIpCounter.hit(ip);
        return c.json({ error: { code: err.code, message: err.message } }, 401);
      }
      throw err;
    }
  });

  router.use('/*', requireAuth);
  router.use('/*', userApiLimiter);

  router.get('/bootstrap', (c) => {
    const userId = c.get('userId');
    const clientEtag = c.req.query('catalog_etag') ?? c.req.header('if-none-match')?.replaceAll('"', '');
    const bootstrap = buildBootstrapPayload(userId, clientEtag);
    c.header('ETag', `"${bootstrap.catalogEtag}"`);
    c.header('Vary', 'Authorization');
    return c.json(bootstrap);
  });

  router.get('/wallet', (c) => {
    const userId = c.get('userId');
    return c.json({
      balanceToman: deps.walletService.getBalance(userId),
      transactions: deps.walletService.listTransactions(userId, 50, 0),
    });
  });

  router.post('/quote', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = quoteBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'Invalid quote payload' } }, 400);
    }
    try {
      const { providerKey: _pk, ...safeQuote } = deps.pricingService.quoteOrder(parsed.data);
      return c.json({ quote: safeQuote });
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/promo/validate', async (c) => {
    const userId = c.get('userId');
    if (!deps.promoService) {
      return c.json({ error: { code: 'UNAVAILABLE', message: 'سیستم کد تخفیف فعال نیست.' } }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = promoValidateBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PROMO', message: 'لطفاً کد تخفیف معتبر وارد کنید.' } }, 400);
    }
    try {
      const quote = deps.pricingService.quoteOrder({
        variantId: parsed.data.variantId,
        productId: parsed.data.productId,
        days: parsed.data.days,
        gb: parsed.data.gb,
      });
      const promo = deps.promoService.evaluateForOrder({
        code: parsed.data.code,
        userId,
        productId: quote.productId,
        originalAmountToman: quote.amountToman,
        flow: parsed.data.orderType === 'renew' ? 'renewal' : 'new',
      });
      return c.json({
        code: promo.code,
        originalAmountToman: quote.amountToman,
        discountToman: promo.discountToman,
        finalAmountToman: promo.finalAmountToman,
      });
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/check-username', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = checkUsernameBodySchema.safeParse(body);
    const candidateUsername = parsed.success
      ? (parsed.data.username ?? parsed.data.desiredUsername ?? '').trim()
      : '';
    if (!parsed.success || !candidateUsername) {
      return c.json(
        { error: { code: 'INVALID_USERNAME', message: 'لطفاً نام کاربری معتبر وارد کنید.' } },
        400,
      );
    }
    const product = deps.catalogService.getProductById(parsed.data.productId);
    if (!product || !product.isActiveBool) {
      return c.json(
        { error: { code: 'PRODUCT_UNAVAILABLE', message: 'سرویس انتخاب‌شده در دسترس نیست.' } },
        404,
      );
    }
    try {
      const check = await deps.provisioningService.checkUsernameAvailability(
        product.providerKey,
        candidateUsername,
      );
      return c.json({
        ...check,
        normalized: check.username,
        message: check.available
          ? 'نام کاربری آزاد است و قابل انتخاب می‌باشد.'
          : (check.reason ?? 'این نام کاربری قابل استفاده نیست.'),
      });
    } catch (err) {
      if (err instanceof AppError && err.code === 'PROVIDER_UNAVAILABLE') {
        return c.json(
          {
            error: {
              code: 'USERNAME_CHECK_UNAVAILABLE',
              message:
                'استعلام آنی نام کاربری از سرور موقتاً ممکن نیست. می‌توانید گزینه «تولید تصادفی» را انتخاب کنید یا لحظاتی بعد دوباره بررسی بزنید.',
            },
          },
          503,
        );
      }
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/random-username', async (c) => {
    const userId = c.get('userId');
    const body = await c.req.json().catch(() => null);
    const parsed = randomUsernameBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'درخواست نامعتبر است.' } }, 400);
    }
    const product = deps.catalogService.getProductById(parsed.data.productId);
    if (!product || !product.isActiveBool) {
      return c.json(
        { error: { code: 'PRODUCT_UNAVAILABLE', message: 'سرویس انتخاب‌شده در دسترس نیست.' } },
        404,
      );
    }
    const username = await deps.provisioningService.generateAvailableRandomUsername(
      product.providerKey,
      userId,
    );
    return c.json({ username });
  });

  router.post('/orders/wallet', async (c) => {
    const cfg = deps.settingsService.getAll();
    if (cfg.maintenance_mode_enabled) {
      return c.json({ error: { code: 'MAINTENANCE_MODE', message: cfg.maintenance_message_fa } }, 503);
    }
    if (!cfg.payment_wallet_enabled) {
      return c.json({ error: { code: 'PAYMENT_DISABLED', message: 'پرداخت با کیف پول موقتاً غیرفعال است.' } }, 403);
    }
    const userId = c.get('userId');
    const body = await c.req.json().catch(() => null);
    const parsed = walletOrderBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_PAYLOAD', message: 'اطلاعات سفارش ناقص یا نامعتبر است.' } }, 400);
    }

    try {
      if (parsed.data.orderType === 'purchase' && parsed.data.desiredUsername?.trim()) {
        const quotePreview = deps.pricingService.quoteOrder({
          variantId: parsed.data.variantId,
          productId: parsed.data.productId,
          days: parsed.data.days,
          gb: parsed.data.gb,
        });
        const availability = await deps.provisioningService.checkUsernameAvailability(
          quotePreview.providerKey,
          parsed.data.desiredUsername,
        );
        if (!availability.available) {
          return c.json(
            {
              error: {
                code: 'USERNAME_TAKEN',
                message:
                  'این نام کاربری قبلاً در سرور ثبت شده است؛ لطفاً نام دیگری وارد کنید یا گزینه تصادفی را بزنید.',
              },
            },
            409,
          );
        }
      }

      const order = deps.orderService.createWalletOrder({
        userId,
        orderType: parsed.data.orderType,
        variantId: parsed.data.variantId,
        productId: parsed.data.productId,
        days: parsed.data.days,
        gb: parsed.data.gb,
        desiredUsername: parsed.data.desiredUsername,
        promoCode: parsed.data.promoCode,
        expectedAmountToman: parsed.data.expectedAmountToman,
        targetSubscriptionId: parsed.data.targetSubscriptionId,
        renewalWarningAcknowledged: parsed.data.renewalWarningAcknowledged,
        idempotencyKey: `ma:${userId}:${parsed.data.idempotencyKey}`,
      });

      const prov = await deps.provisioningService.executeOrder(order.id);
      if (prov.outcome === 'completed') {
        await deps.notifierService.deliverSubscriptionToUser(
          userId,
          prov.subscription,
          parsed.data.orderType === 'renew'
            ? '✅ اشتراک شما با موفقیت تمدید شد.'
            : '✅ اشتراک شما با موفقیت فعال شد.',
          order.id,
        );
        const configSummary = await deps.notifierService
          .inspectDeliveryNotice(prov.subscription)
          .catch(() => null);
        const productDeliveryMessage = deps.notifierService.getProductDeliveryMessage({
          orderId: order.id,
          productId: prov.subscription.productId,
        });
        const { providerKey: _pk, ...safeSub } = prov.subscription;
        return c.json({
          outcome: 'completed',
          orderId: order.id,
          subscription: safeSub,
          configNotice: configSummary?.noticeText ?? null,
          productDeliveryMessage,
          walletBalance: deps.walletService.getBalance(userId),
        });
      }

      if (prov.outcome === 'failed') {
        const failRes = await handlePaidOrderProvisionFailure(
          {
            orderService: deps.orderService,
            notifierService: deps.notifierService,
          },
          {
            order: prov.order,
            failureKind: prov.failureKind,
            reasonCode: prov.reasonCode,
            error: prov.error,
            source: 'miniapp_wallet',
            allowAutoRefund: true,
          },
        );
        const isUsernameErr = prov.reasonCode === 'username_taken';
        return c.json(
          {
            outcome: failRes.refunded ? 'refunded' : 'paid_provisioning_failed',
            refunded: failRes.refunded,
            orderId: order.id,
            ...(failRes.walletBalanceAfter !== undefined
              ? { walletBalance: failRes.walletBalanceAfter }
              : {}),
            error: {
              code: failRes.refunded
                ? isUsernameErr
                  ? 'USERNAME_TAKEN_REFUNDED'
                  : 'PROVISIONING_REFUNDED'
                : isUsernameErr
                  ? 'USERNAME_TAKEN'
                  : 'PROVISIONING_FAILED',
              message: failRes.userMessage,
            },
          },
          422,
        );
      }

      await deps.notifierService.alertAdminsProvisionFailure(
        order.id,
        userId,
        'Not claimable',
      );
      return c.json(
        {
          outcome: 'paid_provisioning_failed',
          orderId: order.id,
          error: {
            code: 'PROVISIONING_FAILED',
            message: 'پرداخت انجام شد اما فعالسازی با خطا مواجه شد. پشتیبانی پیگیری می‌کند.',
          },
        },
        422,
      );
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/receipts', receiptLimiter, async (c) => {
    const cfg = deps.settingsService.getAll();
    if (cfg.maintenance_mode_enabled) {
      return c.json({ error: { code: 'MAINTENANCE_MODE', message: cfg.maintenance_message_fa } }, 503);
    }
    if (!cfg.payment_card_to_card_enabled) {
      return c.json({ error: { code: 'PAYMENT_DISABLED', message: 'ثبت رسید کارت‌به‌کارت موقتاً غیرفعال است.' } }, 403);
    }
    const userId = c.get('userId');
    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: { code: 'INVALID_MULTIPART', message: 'اطلاعات فرم ارسالی نامعتبر است.' } }, 400);
    }

    const purpose = String(formData.get('purpose') ?? '');
    const referenceCode = formData.get('referenceCode')
      ? String(formData.get('referenceCode'))
      : undefined;
    const imageFile = formData.get('image');

    if (!(imageFile instanceof File)) {
      return c.json({ error: { code: 'MISSING_IMAGE', message: 'ارسال تصویر رسید الزامی است.' } }, 400);
    }
    const imageBuffer = Buffer.from(await imageFile.arrayBuffer());

    try {
      const snapshotTokenRaw = formData.get('snapshotToken');
      const verifiedCard =
        typeof snapshotTokenRaw === 'string' && snapshotTokenRaw.trim()
          ? deps.authService.verifyCardTicketToken(snapshotTokenRaw.trim(), userId)
          : null;
      const fallbackCard = verifiedCard ?? deps.cardPoolService?.selectCardForTicket();

      if (purpose === 'wallet_topup') {
        const amountToman = parseOptionalPositiveFormInt(formData.get('amountToman')) ?? 0;
        const minTopup = cfg.wallet_min_topup_toman ?? 10_000;
        if (!amountToman || amountToman < minTopup) {
          return c.json(
            { error: { code: 'INVALID_AMOUNT', message: `حداقل مبلغ شارژ ${minTopup.toLocaleString('fa-IR')} تومان است.` } },
            400,
          );
        }
        const receipt = deps.receiptService.submitTopupReceipt({
          userId,
          amountToman,
          referenceCode,
          imageBuffer,
          cardId: fallbackCard?.cardId ?? null,
          cardNumberSnapshot: fallbackCard?.cardNumber ?? null,
          cardHolderSnapshot: fallbackCard?.cardHolder ?? null,
        });
        const instantTopup = deps.instantDeliveryService?.tryProvisionTopupImmediately(receipt.id);
        await deps.notifierService.dispatchReceiptToAdmins(receipt.id);
        return c.json(
          {
            instantProvisioned: Boolean(instantTopup?.credited),
            receipt: {
              id: receipt.id,
              purpose: receipt.purpose,
              amountToman: receipt.amountToman,
              status: receipt.status,
              instantProvisioned: Boolean(instantTopup?.credited),
              createdAt: receipt.createdAt,
            },
          },
          201,
        );
      }

      if (purpose === 'order_payment') {
        const orderType = String(formData.get('orderType') ?? '');
        if (orderType !== 'purchase' && orderType !== 'renew') {
          return c.json({ error: { code: 'INVALID_ORDER_TYPE', message: 'نوع سفارش نامعتبر است.' } }, 400);
        }

        const variantId = parseOptionalPositiveFormInt(formData.get('variantId'));
        const productId = parseOptionalPositiveFormInt(formData.get('productId'));
        const days = parseOptionalPositiveFormInt(formData.get('days'));
        const gb = parseOptionalPositiveFormInt(formData.get('gb'));
        const desiredUsernameRaw = formData.get('desiredUsername');
        const desiredUsername =
          typeof desiredUsernameRaw === 'string' && desiredUsernameRaw.trim()
            ? desiredUsernameRaw.trim()
            : undefined;
        const promoRaw = formData.get('promoCode');
        const promoCode =
          typeof promoRaw === 'string' && promoRaw.trim() ? promoRaw.trim() : undefined;
        const expectedAmountToman = parseOptionalPositiveFormInt(formData.get('expectedAmountToman'));
        const targetSubscriptionId = parseOptionalPositiveFormInt(formData.get('targetSubscriptionId'));
        const ackRaw = formData.get('renewalWarningAcknowledged');

        if (orderType === 'purchase' && desiredUsername) {
          const q = deps.pricingService.quoteOrder({
            variantId,
            productId,
            days,
            gb,
          });
          const availability = await deps.provisioningService.checkUsernameAvailability(
            q.providerKey,
            desiredUsername,
          );
          if (!availability.available) {
            return c.json(
              {
                error: {
                  code: 'USERNAME_TAKEN',
                  message:
                    'این نام کاربری قبلاً در سرور ثبت شده است؛ لطفاً نام دیگری وارد کنید یا گزینه تصادفی را بزنید.',
                },
              },
              409,
            );
          }
        }

        const { order, receipt } = deps.receiptService.submitOrderReceipt({
          userId,
          orderType,
          variantId,
          productId,
          days,
          gb,
          desiredUsername,
          promoCode,
          expectedAmountToman,
          targetSubscriptionId,
          renewalWarningAcknowledged: String(ackRaw ?? '') === 'true' || String(ackRaw ?? '') === '1',
          referenceCode,
          imageBuffer,
          idempotencyKey: `ma-rcpt:${userId}:${crypto.randomUUID()}`,
          cardId: fallbackCard?.cardId ?? null,
          cardNumberSnapshot: fallbackCard?.cardNumber ?? null,
          cardHolderSnapshot: fallbackCard?.cardHolder ?? null,
        });
        const instantRes = await deps.instantDeliveryService?.tryProvisionOrderImmediately({
          orderId: order.id,
          receiptId: receipt.id,
          notifyUser: true,
        });
        await deps.notifierService.dispatchReceiptToAdmins(receipt.id);
        return c.json(
          {
            instantProvisioned: Boolean(instantRes?.provisioned),
            subscription: instantRes?.subscription
              ? {
                  id: instantRes.subscription.id,
                  label: instantRes.subscription.label,
                  subscriptionUrl: instantRes.subscription.subscriptionUrl,
                }
              : null,
            order: {
              id: order.id,
              orderType: order.orderType,
              status: instantRes?.provisioned && instantRes.subscription ? 'completed' : order.status,
              amountToman: order.amountToman,
              requestedDays: order.requestedDays,
              requestedGb: order.requestedGb,
              desiredUsername: order.desiredUsername,
              isProvisional: Boolean(instantRes?.provisioned),
              createdAt: order.createdAt,
            },
            receipt: {
              id: receipt.id,
              purpose: receipt.purpose,
              amountToman: receipt.amountToman,
              status: receipt.status,
              instantProvisioned: Boolean(instantRes?.provisioned),
              createdAt: receipt.createdAt,
            },
          },
          201,
        );
      }

      return c.json({ error: { code: 'INVALID_PURPOSE', message: 'نوع پرداخت مشخص‌شده معتبر نیست.' } }, 400);
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/card-ticket', (c) => {
    const userId = c.get('userId');
    try {
      const picked = deps.cardPoolService?.selectCardForTicket() ?? null;
      if (!picked) {
        return c.json({
          cardAvailable: false,
          cardId: null,
          cardNumber: null,
          cardHolder: null,
          snapshotToken: null,
          cardlessMessage:
            'در حال حاضر شماره کارت فعالی ثبت نشده است. لطفاً برای هماهنگی پرداخت با پشتیبانی در ارتباط باشید.',
        });
      }
      const snapshotToken = deps.authService.signCardTicketToken({
        userId,
        cardId: picked.cardId,
        cardNumber: picked.cardNumber,
        cardHolder: picked.cardHolder,
      });
      return c.json({
        cardAvailable: true,
        cardId: picked.cardId,
        cardNumber: picked.cardNumber,
        cardHolder: picked.cardHolder,
        snapshotToken,
      });
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.get('/referral', (c) => {
    const userId = c.get('userId');
    return c.json({ referral: buildReferralSummary(userId) });
  });

  router.get('/subscriptions', async (c) => {
    const userId = c.get('userId');
    const subs = await deps.subscriptionService.listUserSubscriptions(userId);
    const activeCatalog = deps.catalogService.listCatalog(false);
    const byId = new Map(activeCatalog.map((p) => [p.id, p.name]));
    const byProvider = new Map(activeCatalog.map((p) => [p.providerKey, p.name]));
    const withQr = await Promise.all(
      subs.map(async (s) => {
        const { providerKey: _pk, ...safeSub } = s;
        return {
          ...safeSub,
          productName:
            (s.productId ? byId.get(s.productId) : undefined) ??
            byProvider.get(s.providerKey) ??
            'سرویس',
          qrSvg: await deps.subscriptionService.generateQrSvg(s.subscriptionUrl),
        };
      }),
    );
    return c.json({ subscriptions: withQr });
  });

  router.get('/subscriptions/:id/renew-preview', (c) => {
    const userId = c.get('userId');
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    }
    const preview = deps.subscriptionService.previewRenewal(subId, userId);
    if (!preview) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک مورد نظر یافت نشد.' } }, 404);
    }
    const targetProviderKey = preview.subscription.providerKey;
    const compatibleProductIds = deps.catalogService
      .listCatalog(false)
      .filter((p) => p.providerKey === targetProviderKey)
      .map((p) => p.id);
    const { providerKey: _pk, ...safeSub } = preview.subscription as {
      id: number;
      label: string;
      providerKey?: string;
    };
    return c.json({ ...preview, subscription: safeSub, compatibleProductIds });
  });

  router.post('/subscriptions/:id/reset-link', async (c) => {
    const userId = c.get('userId');
    const subId = parsePositiveId(c.req.param('id'));
    if (!subId) {
      return c.json({ error: { code: 'INVALID_ID', message: 'شناسه اشتراک نامعتبر است.' } }, 400);
    }
    try {
      const updated = await deps.subscriptionService.revokeSubscriptionLinkForUser(subId, userId);
      if (!updated) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'اشتراک مورد نظر یافت نشد.' } }, 404);
      }
      return c.json({
        subscriptionUrl: updated.subscriptionUrl,
      });
    } catch (err) {
      const formatted = formatClientError(err);
      return c.json(formatted.body, formatted.status);
    }
  });

  router.post('/trial', async (c) => {
    const cfg = deps.settingsService.getAll();
    if (cfg.maintenance_mode_enabled) {
      return c.json({ error: { code: 'MAINTENANCE_MODE', message: cfg.maintenance_message_fa } }, 503);
    }
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => null)) as {
      productId?: unknown;
      providerKey?: unknown;
    } | null;
    let preferredProviderKey: string | undefined;
    if (body?.productId !== undefined && body?.productId !== null) {
      if (typeof body.productId !== 'number' || !Number.isInteger(body.productId) || body.productId <= 0) {
        return c.json({ error: { code: 'INVALID_PRODUCT', message: 'سرویس انتخاب‌شده معتبر نیست.' } }, 400);
      }
      const prod = deps.catalogService.getProductById(body.productId);
      if (!prod || !prod.isActiveBool) {
        return c.json({ error: { code: 'INVALID_PRODUCT', message: 'سرویس انتخاب‌شده فعال نیست.' } }, 400);
      }
      preferredProviderKey = prod.providerKey;
    } else if (typeof body?.providerKey === 'string' && body.providerKey.trim()) {
      const candidateKey = body.providerKey.trim();
      if (!deps.registry.has(candidateKey)) {
        return c.json({ error: { code: 'INVALID_PRODUCT', message: 'سرویس انتخاب‌شده یافت نشد.' } }, 400);
      }
      preferredProviderKey = candidateKey;
    }
    const res = await deps.trialService.claimFreeTrial(userId, preferredProviderKey);
    if (res.outcome === 'disabled') {
      return c.json({ outcome: 'disabled' }, 403);
    }
    if (res.outcome === 'already_claimed') {
      return c.json({ outcome: 'already_claimed' }, 409);
    }
    if (res.outcome === 'provision_failed') {
      await deps.notifierService.alertAdminsProvisionFailure(res.orderId, userId, res.error);
      return c.json(
        {
          outcome: 'paid_provisioning_failed',
          error: 'در ایجاد اشتراک آزمایشی خطایی رخ داد. لطفاً دقایقی دیگر مجدد تلاش کنید.',
        },
        422,
      );
    }

    await deps.notifierService.deliverSubscriptionToUser(
      userId,
      res.subscription,
      '✅ تست رایگان شما با موفقیت فعال شد.',
    );
    const configSummary = await deps.notifierService
      .inspectDeliveryNotice(res.subscription)
      .catch(() => null);
    const { providerKey: _pk, ...safeSub } = res.subscription;
    return c.json({
      outcome: 'completed',
      subscription: safeSub,
      configNotice: configSummary?.noticeText ?? null,
      qrSvg: await deps.subscriptionService.generateQrSvg(res.subscription.subscriptionUrl),
    });
  });

  router.get('/apps', (c) => {
    return c.json({ apps: deps.appDeliveryService.listAll() });
  });

  router.post('/apps/:os/send-to-telegram', async (c) => {
    const userId = c.get('userId');
    const parsed = osPlatformSchema.safeParse(c.req.param('os'));
    if (!parsed.success) {
      return c.json({ error: { code: 'INVALID_OS', message: 'سیستم‌عامل انتخاب‌شده نامعتبر است.' } }, 400);
    }

    const app = deps.appDeliveryService.getForOs(parsed.data);
    if (app.deliveryType !== 'telegram_file_id' || !app.fileId) {
      return c.json(
        { error: { code: 'NO_FILE_ID', message: 'ارسال فایل در تلگرام برای این سیستم‌عامل پیکربندی نشده است.' } },
        400,
      );
    }

    await deps.notifierService.sendAppFileToUser(
      userId,
      app.fileId,
      `${app.label}${app.note ? `\n${app.note}` : ''}`,
    );
    return c.json({ sent: true });
  });

  router.get('/guides', (c) => {
    return c.json({ guides: deps.guideService.listAll() });
  });

  router.get('/history', (c) => {
    const userId = c.get('userId');
    const orders = deps.orderService.listByUser(userId, 15).map((o) => ({
      id: o.id,
      orderType: o.orderType,
      status: o.status,
      amountToman: o.amountToman,
      discountToman: o.discountToman,
      paymentMethod: o.paymentMethod,
      requestedGb: o.requestedGb,
      requestedDays: o.requestedDays,
      desiredUsername: o.desiredUsername,
      createdAt: o.createdAt,
      completedAt: o.completedAt,
    }));
    const receipts = deps.receiptService.listByUser(userId, 15).map((r) => ({
      id: r.id,
      purpose: r.purpose,
      status: r.status,
      amountToman: r.amountToman,
      approvedAmountToman: r.approvedAmountToman,
      rejectionReason: r.rejectionReason,
      orderId: r.orderId,
      createdAt: r.createdAt,
      reviewedAt: r.reviewedAt,
    }));
    return c.json({ orders, receipts });
  });

  return router;
}
