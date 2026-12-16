let memoryToken: string | null = null;

export function setMemoryToken(token: string): void {
  memoryToken = token;
}

export class MiniAppApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'MiniAppApiError';
    this.status = status;
    this.code = code;
  }
}

export interface MiniAppCopy {
  locale: string;
  brandTitle: string;
  accentColor?: string;
  nav: Record<
    'home' | 'buy' | 'renew' | 'wallet' | 'subscriptions' | 'trial' | 'apps' | 'guides' | 'referral',
    string
  >;
  actions: Record<
    | 'buySubscription'
    | 'renewSubscription'
    | 'wallet'
    | 'mySubscriptions'
    | 'freeTrial'
    | 'connectionGuide'
    | 'applications'
    | 'support'
    | 'faq'
    | 'referral'
    | 'payFromWallet'
    | 'payByCard'
    | 'payUnified'
    | 'topupWallet'
    | 'copyLink'
    | 'copyText'
    | 'copied'
    | 'showQr'
    | 'claimTrial'
    | 'submitReceipt'
    | 'sendFileToTelegram'
    | 'back'
    | 'customPackageMode'
    | 'fixedPackageMode'
    | 'confirmContinue'
    | 'topupShortfall'
    | 'resetLink'
    | 'walletConfirmBtn'
    | 'walletCancelBtn',
    string
  >;
  labels: Record<
    | 'balance'
    | 'toman'
    | 'gb'
    | 'days'
    | 'hours'
    | 'cardNumber'
    | 'cardHolder'
    | 'amountToPay'
    | 'referenceCodeOptional'
    | 'receiptPhoto'
    | 'pendingApproval'
    | 'insufficientBalance'
    | 'noSubscriptions'
    | 'active'
    | 'expired'
    | 'limited'
    | 'disabled'
    | 'onHold'
    | 'trialAlreadyClaimed'
    | 'trialDisabled'
    | 'trialSuccess'
    | 'receiptSubmitted'
    | 'transactions'
    | 'customDays'
    | 'customGb'
    | 'stepHint'
    | 'replacementWarningAck'
    | 'processingNotice'
    | 'providerStopped'
    | 'chooseImageFile'
    | 'breakdownTitle'
    | 'allCategories'
    | 'claimedBadge'
    | 'referralCommissionLabel'
    | 'referralInvitedLabel'
    | 'referralEarnedLabel'
    | 'referralShareBtn'
    | 'loadingPaymentInfo'
    | 'activeSubsLabel'
    | 'viewPlansBtn'
    | 'startingFromPrefix'
    | 'heroSubtitle'
    | 'greetingPrefix'
    | 'promoTitle'
    | 'promoPlaceholder'
    | 'promoApply'
    | 'promoRemove'
    | 'promoDiscount'
    | 'confirmResetLink'
    | 'resetLinkOk'
    | 'maintenanceTitle'
    | 'minTopupPrefix'
    | 'faqTitle'
    | 'faqEmpty'
    | 'trialQuotaRemaining'
    | 'configNoticeTitle'
    | 'prePurchaseNoticeTitle'
    | 'orderHistoryTitle'
    | 'historyEmpty'
    | 'usageRemainingLabel'
    | 'daysRemainingSuffix'
    | 'hoursRemainingSuffix'
    | 'unlimitedLabel'
    | 'orderTypePurchase'
    | 'orderTypeRenew'
    | 'orderTypeTrial'
    | 'orderTypeTopup'
    | 'statusCompleted'
    | 'statusPending'
    | 'statusProcessing'
    | 'statusFailed'
    | 'statusRefunded'
    | 'statusApproved'
    | 'statusRejected'
    | 'purchaseSuccessTitle',
    string
  >;
  texts: {
    welcome: string;
    cardInstructions: string;
    cardSubmitReceiptHint: string;
    supportMessage: string;
    faqIntro: string;
    replacementRenewalWarning: string;
    referralMessage: string;
    buyChooseServiceTitle: string;
    buyChooseServiceIntro: string;
    checkoutSummaryFooter: string;
    walletConfirmPrompt: string;
  };
  username: {
    sectionTitle: string;
    randomModeLabel: string;
    customModeLabel: string;
    inputLabel: string;
    inputPlaceholder: string;
    formatHint: string;
    checkBtn: string;
    randomBtn: string;
    checking: string;
    availableMsg: string;
    unavailableDefault: string;
    chosenLabel: string;
  };
}

export interface CatalogVariant {
  id: number;
  productId: number;
  name: string;
  trafficGb: number;
  durationDays: number;
  priceToman: number;
}

export interface CatalogProduct {
  id: number;
  name: string;
  description: string;
  prePurchaseNotice?: string | null;
  available?: boolean;
  pricingMode: 'fixed_variants' | 'custom_builder' | 'both';
  minDays: number;
  maxDays: number;
  daysStep: number;
  minGb: number;
  maxGb: number;
  gbStep: number;
  customBasePriceToman: number;
  customPricePerDayToman: number;
  customPricePerGbToman: number;
  allowCustomUsername?: boolean;
  variants: CatalogVariant[];
}

export interface TrialOption {
  productId: number | null;
  providerKey: string;
  name: string;
  claimedCount: number;
  maxClaims: number;
  remainingClaims: number;
  claimed: boolean;
  available: boolean;
  volumeGb: number;
  durationHours: number;
}

export interface ReferralSummary {
  enabled: boolean;
  commissionPercent: number;
  referralCode: string;
  referralLink: string;
  invitedCount: number;
  totalCommissionToman: number;
  inviteText: string;
}

export interface PricedSelection {
  providerKey: string;
  productId: number;
  variantId: number | null;
  days: number;
  gb: number;
  amountToman: number;
  quoteHash: string;
  preservesSubscriptionUrlOnRenew: boolean;
}

export interface OpenTicketSummary {
  id: number;
  purpose: 'wallet_topup' | 'order_payment';
  amountToman: number;
  status: string;
  cardNumberSnapshot?: string | null;
  cardHolderSnapshot?: string | null;
  createdAt: number;
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface BootstrapPayload {
  token?: string;
  copy: MiniAppCopy;
  user: {
    id: number;
    username: string | null;
    firstName: string | null;
    walletBalance: number;
  };
  walletBalance?: number;
  openTicket?: OpenTicketSummary | null;
  catalog: CatalogProduct[];
  config: {
    cardlessMode?: boolean;
    walletConfirmMode?: 'always' | 'when_notice_present' | 'off';
    supportTelegram: string;
    faqItems?: FaqItem[];
    trialEnabled: boolean;
    trialPolicyMode?: 'fixed_provider' | 'choose_product';
    trialOptions?: TrialOption[];
    trialVolumeGb: number;
    trialDurationHours: number;
    referralEnabled?: boolean;
    referralCommissionPercent?: number;
    maintenanceMode?: boolean;
    maintenanceMessage?: string | null;
    brandAccentColor?: string | null;
    walletTopupPresets?: number[];
    walletMinTopupToman?: number;
  };
  maintenance?: { enabled: boolean; message: string | null };
  referral?: ReferralSummary;
  hasActiveTrial: boolean;
  trialOptions?: TrialOption[];
  activeSubscriptionCount?: number;
  catalogEtag?: string;
  catalogUnchanged?: boolean;
}

interface RawBootstrapResponse {
  token?: string;
  copy?: MiniAppCopy;
  user: BootstrapPayload['user'];
  walletBalance?: number;
  openTicket?: OpenTicketSummary | null;
  catalog?: CatalogProduct[];
  config?: BootstrapPayload['config'];
  maintenance?: { enabled: boolean; message: string | null };
  referral?: ReferralSummary;
  hasActiveTrial: boolean;
  trialOptions?: TrialOption[];
  activeSubscriptionCount?: number;
  catalogEtag?: string;
  catalogUnchanged?: boolean;
}

interface CachedCatalogBundle {
  catalogEtag: string;
  copy: MiniAppCopy;
  catalog: CatalogProduct[];
  config: BootstrapPayload['config'];
}

const CATALOG_CACHE_KEY = 'subflow_ma_catalog_v2';

function readCachedCatalog(): CachedCatalogBundle | null {
  try {
    const raw = window.sessionStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCatalogBundle>;
    if (
      typeof parsed.catalogEtag === 'string' &&
      parsed.copy &&
      Array.isArray(parsed.catalog) &&
      parsed.config
    ) {
      return parsed as CachedCatalogBundle;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedCatalog(bundle: CachedCatalogBundle): void {
  try {
    window.sessionStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(bundle));
  } catch {
    // Ignore storage quota or private webview restrictions
  }
}

async function resolveBootstrapResponse(
  res: RawBootstrapResponse,
  cached: CachedCatalogBundle | null,
): Promise<BootstrapPayload> {
  if (res.catalogUnchanged && cached && res.catalogEtag === cached.catalogEtag) {
    return {
      token: res.token,
      user: res.user,
      walletBalance: res.walletBalance,
      openTicket: res.openTicket,
      hasActiveTrial: res.hasActiveTrial,
      trialOptions: res.trialOptions,
      referral: res.referral,
      maintenance: res.maintenance,
      activeSubscriptionCount: res.activeSubscriptionCount,
      catalogEtag: res.catalogEtag,
      catalogUnchanged: true,
      copy: cached.copy,
      catalog: cached.catalog,
      config: cached.config,
    };
  }

  if (res.copy && res.catalog && res.config) {
    if (res.catalogEtag) {
      writeCachedCatalog({
        catalogEtag: res.catalogEtag,
        copy: res.copy,
        catalog: res.catalog,
        config: res.config,
      });
    }
    return {
      token: res.token,
      user: res.user,
      walletBalance: res.walletBalance,
      openTicket: res.openTicket,
      hasActiveTrial: res.hasActiveTrial,
      trialOptions: res.trialOptions,
      referral: res.referral,
      maintenance: res.maintenance,
      activeSubscriptionCount: res.activeSubscriptionCount,
      catalogEtag: res.catalogEtag,
      catalogUnchanged: false,
      copy: res.copy,
      catalog: res.catalog,
      config: res.config,
    };
  }

  if (res.token) {
    setMemoryToken(res.token);
  }
  const full = await apiFetch<RawBootstrapResponse>('/bootstrap');
  if (!full.copy || !full.catalog || !full.config) {
    throw new MiniAppApiError(500, 'Incomplete bootstrap payload');
  }
  if (full.catalogEtag) {
    writeCachedCatalog({
      catalogEtag: full.catalogEtag,
      copy: full.copy,
      catalog: full.catalog,
      config: full.config,
    });
  }
  return {
    token: res.token,
    user: full.user,
    walletBalance: full.walletBalance,
    openTicket: full.openTicket,
    hasActiveTrial: full.hasActiveTrial,
    trialOptions: full.trialOptions,
    referral: full.referral,
    maintenance: full.maintenance,
    activeSubscriptionCount: full.activeSubscriptionCount,
    catalogEtag: full.catalogEtag,
    catalogUnchanged: false,
    copy: full.copy,
    catalog: full.catalog,
    config: full.config,
  };
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(`/api/miniapp${path}`, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string | { code?: string; message?: string };
  };
  if (!res.ok) {
    if (data.error && typeof data.error === 'object') {
      throw new MiniAppApiError(
        res.status,
        data.error.message || `HTTP ${res.status}`,
        data.error.code,
      );
    }
    throw new MiniAppApiError(
      res.status,
      typeof data.error === 'string' ? data.error : `HTTP ${res.status}`,
    );
  }
  return data as T;
}

export const miniappApi = {
  async authenticate(initData: string): Promise<BootstrapPayload & { token: string }> {
    const cached = readCachedCatalog();
    const res = await apiFetch<RawBootstrapResponse & { token: string }>('/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initData,
        ...(cached?.catalogEtag ? { catalogEtag: cached.catalogEtag } : {}),
      }),
    });
    const resolved = await resolveBootstrapResponse(res, cached);
    return { ...resolved, token: res.token };
  },
  async bootstrap(): Promise<BootstrapPayload> {
    const cached = readCachedCatalog();
    const qs = cached?.catalogEtag
      ? `?catalog_etag=${encodeURIComponent(cached.catalogEtag)}`
      : '';
    const res = await apiFetch<RawBootstrapResponse>(`/bootstrap${qs}`);
    return resolveBootstrapResponse(res, cached);
  },
  quote(body: {
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    expectedAmountToman?: number;
  }) {
    return apiFetch<{ quote: PricedSelection }>('/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },
  getWallet() {
    return apiFetch<{
      balanceToman: number;
      transactions: Array<{
        id: number;
        type: string;
        amountToman: number;
        balanceAfter: number;
        note: string | null;
        createdAt: number;
      }>;
    }>('/wallet');
  },
  payWithWallet(body: {
    orderType: 'purchase' | 'renew';
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    desiredUsername?: string;
    promoCode?: string;
    expectedAmountToman?: number;
    targetSubscriptionId?: number;
    renewalWarningAcknowledged?: boolean;
    idempotencyKey: string;
  }) {
    return apiFetch<{
      outcome: string;
      orderId: number;
      subscription?: { id?: number; upstreamId?: string; label: string; subscriptionUrl: string };
      configNotice?: string | null;
      productDeliveryMessage?: string | null;
      walletBalance?: number;
    }>('/orders/wallet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },
  checkUsername(productId: number, desiredUsername: string) {
    return apiFetch<{
      available: boolean;
      username?: string;
      normalized?: string;
      reason?: string;
      message?: string;
    }>('/check-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, username: desiredUsername, desiredUsername }),
    });
  },
  randomUsername(productId: number) {
    return apiFetch<{ username: string }>('/random-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId }),
    });
  },
  validatePromo(body: {
    code: string;
    variantId?: number;
    productId?: number;
    days?: number;
    gb?: number;
    orderType?: 'purchase' | 'renew';
  }) {
    return apiFetch<{
      code: string;
      originalAmountToman: number;
      discountToman: number;
      finalAmountToman: number;
    }>('/promo/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },
  requestCardTicket() {
    return apiFetch<{
      cardAvailable: boolean;
      cardId: number | null;
      cardNumber: string | null;
      cardHolder: string | null;
      snapshotToken: string | null;
      cardlessMessage?: string;
    }>('/card-ticket', { method: 'POST' });
  },
  getReferral() {
    return apiFetch<{ referral: ReferralSummary }>('/referral');
  },
  submitReceipt(form: FormData) {
    return apiFetch<{ receipt: { id: number } }>('/receipts', {
      method: 'POST',
      body: form,
    });
  },
  getSubscriptions() {
    return apiFetch<{
      subscriptions: Array<{
        id: number;
        label: string;
        productId?: number | null;
        productName?: string;
        isTrial: boolean;
        upstreamId: string;
        subscriptionUrl: string;
        status: 'active' | 'expired' | 'limited' | 'disabled' | 'on_hold';
        usedBytes: number;
        totalBytes: number;
        expiresAtMs: number | null;
        preservesSubscriptionUrlOnRenew: boolean;
        qrSvg: string;
      }>;
    }>('/subscriptions');
  },
  renewPreview(subId: number) {
    return apiFetch<{
      subscription: { id: number; label: string };
      preservesSubscriptionUrlOnRenew: boolean;
      requiresWarningAcknowledgement: boolean;
      warningMessage: string | null;
      compatibleProductIds?: number[];
    }>(`/subscriptions/${subId}/renew-preview`);
  },
  resetSubscriptionLink(subId: number) {
    return apiFetch<{ subscriptionUrl: string }>(`/subscriptions/${subId}/reset-link`, {
      method: 'POST',
    });
  },
  claimTrial(opts?: { productId?: number; providerKey?: string }) {
    const payload =
      opts?.productId
        ? { productId: opts.productId }
        : opts?.providerKey
          ? { providerKey: opts.providerKey }
          : undefined;
    return apiFetch<{
      outcome: string;
      subscription?: { id?: number; upstreamId?: string; label: string; subscriptionUrl: string };
      configNotice?: string | null;
      qrSvg?: string;
    }>('/trial', {
      method: 'POST',
      ...(payload
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }
        : {}),
    });
  },
  getApps() {
    return apiFetch<{
      apps: Record<
        'android' | 'ios' | 'windows' | 'macos' | 'linux',
        { label: string; deliveryType: 'url' | 'telegram_file_id'; url?: string; fileId?: string; note?: string }
      >;
    }>('/apps');
  },
  sendAppToTelegram(os: string) {
    return apiFetch<{ sent: boolean }>(`/apps/${encodeURIComponent(os)}/send-to-telegram`, {
      method: 'POST',
    });
  },
  getGuides() {
    return apiFetch<{
      guides: Record<
        'android' | 'ios' | 'windows' | 'macos' | 'linux',
        { title: string; steps: string[] }
      >;
    }>('/guides');
  },
  getHistory() {
    return apiFetch<{
      orders: Array<{
        id: number;
        orderType: string;
        status: string;
        amountToman: number;
        discountToman: number;
        paymentMethod: string;
        requestedGb: number | null;
        requestedDays: number | null;
        desiredUsername: string | null;
        createdAt: number;
        completedAt: number | null;
      }>;
      receipts: Array<{
        id: number;
        purpose: string;
        status: string;
        amountToman: number;
        approvedAmountToman: number | null;
        rejectionReason: string | null;
        orderId: number | null;
        createdAt: number;
        reviewedAt: number | null;
      }>;
    }>('/history');
  },
};
