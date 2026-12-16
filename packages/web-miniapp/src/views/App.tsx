import { useEffect, useRef, useState } from 'preact/hooks';
import {
  miniappApi,
  MiniAppApiError,
  type BootstrapPayload,
  type CatalogProduct,
  type PricedSelection,
} from '../api/client.js';
import { Button, Card, NativeDialog, formatFaNumber, triggerHaptic } from '../components/Primitives.js';
import type { OsKey, PendingSelection, SecondaryTab } from './SecondaryViews.js';

type Tab = 'home' | 'buy' | SecondaryTab;
type SecondaryModule = typeof import('./SecondaryViews.js');

function buildTgLink(handle: string): string | null {
  const clean = handle.trim().replace(/^@/, '');
  if (!clean) return null;
  return /^\d+$/.test(clean) ? `tg://user?id=${clean}` : `https://t.me/${clean}`;
}

function computeMinCatalogPrice(items: CatalogProduct[]): number | null {
  const pool = items.some((p) => p.available !== false)
    ? items.filter((p) => p.available !== false)
    : items;
  const variantPrices: number[] = [];
  const customPrices: number[] = [];
  for (const prod of pool) {
    if (prod.pricingMode !== 'custom_builder') {
      for (const v of prod.variants) {
        if (v.priceToman > 0) variantPrices.push(v.priceToman);
      }
    }
    if (prod.pricingMode !== 'fixed_variants') {
      const minCustom =
        prod.customBasePriceToman +
        prod.minDays * prod.customPricePerDayToman +
        prod.minGb * prod.customPricePerGbToman;
      if (minCustom > 0) customPrices.push(minCustom);
    }
  }
  const source = variantPrices.length > 0 ? variantPrices : customPrices;
  return source.length > 0 ? Math.min(...source) : null;
}

export function App(props: { initialData: BootstrapPayload }) {
  const [data, setData] = useState<BootstrapPayload>(props.initialData);
  const [tab, setTab] = useState<Tab>('home');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlightActionRef = useRef(false);
  const walletCheckoutKeyRef = useRef<{ sig: string; key: string } | null>(null);

  const [secMod, setSecMod] = useState<SecondaryModule | null>(null);

  const [selectedPlan, setSelectedPlan] = useState<PendingSelection | null>(null);
  const [payMode, setPayMode] = useState<'choose' | 'card'>('choose');
  const [walletConfirmOpen, setWalletConfirmOpen] = useState(false);
  const [renewSubId, setRenewSubId] = useState<number | null>(null);
  const [renewCompatibleProductIds, setRenewCompatibleProductIds] = useState<number[] | null>(null);
  const [renewPreservesUrl, setRenewPreservesUrl] = useState<boolean>(true);
  const [renewWarning, setRenewWarning] = useState<string | null>(null);
  const [renewAck, setRenewAck] = useState(false);

  const [customProduct, setCustomProduct] = useState<CatalogProduct | null>(null);
  const [customDays, setCustomDays] = useState<number>(30);
  const [customGb, setCustomGb] = useState<number>(50);
  const [liveQuote, setLiveQuote] = useState<PricedSelection | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [shortfallTopup, setShortfallTopup] = useState<number | undefined>(undefined);
  const [usernameMode, setUsernameMode] = useState<'random' | 'custom'>('random');
  const [customUsernameInput, setCustomUsernameInput] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<{
    checkedValue: string;
    available: boolean;
    message: string;
  } | null>(null);
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  const [appliedPromo, setAppliedPromo] = useState<{
    code: string;
    originalAmountToman: number;
    discountToman: number;
    finalAmountToman: number;
  } | null>(null);

  const [subs, setSubs] = useState<
    Awaited<ReturnType<typeof miniappApi.getSubscriptions>>['subscriptions']
  >([]);
  const [walletTxs, setWalletTxs] = useState<
    Awaited<ReturnType<typeof miniappApi.getWallet>>['transactions']
  >([]);
  const [appsData, setAppsData] = useState<
    Awaited<ReturnType<typeof miniappApi.getApps>>['apps'] | null
  >(null);
  const [guidesData, setGuidesData] = useState<
    Awaited<ReturnType<typeof miniappApi.getGuides>>['guides'] | null
  >(null);
  const [historyData, setHistoryData] = useState<
    Awaited<ReturnType<typeof miniappApi.getHistory>> | null
  >(null);
  const [selectedSubId, setSelectedSubId] = useState<number | null>(null);
  const quoteTimerRef = useRef<number | null>(null);
  const backHandlerRef = useRef<() => void>(() => {});

  const { copy, user, catalog, config } = data;
  const loc = copy.locale;
  const isMaintenance = Boolean(data.maintenance?.enabled || config.maintenanceMode);
  const maintenanceText = data.maintenance?.message || config.maintenanceMessage || '';
  const [contactModal, setContactModal] = useState<{
    title: string;
    message: string;
    url: string | null;
  } | null>(null);

  useEffect(() => {
    document.title = copy.brandTitle || 'Shop';
    const accent = (copy.accentColor || config.brandAccentColor || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(accent)) {
      document.documentElement.style.setProperty('--accent', accent);
      document.documentElement.style.setProperty('--action-primary-bg', accent);
    } else {
      document.documentElement.style.removeProperty('--accent');
      document.documentElement.style.removeProperty('--action-primary-bg');
    }
  }, [copy.brandTitle, copy.accentColor, config.brandAccentColor]);

  const ensureSecondary = async (): Promise<SecondaryModule> => {
    if (secMod) return secMod;
    const loaded = await import('./SecondaryViews.js');
    setSecMod(() => loaded);
    return loaded;
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void ensureSecondary().catch(() => {});
    }, 600);
    return () => window.clearTimeout(timer);
  }, []);

  const refreshBootstrap = async () => {
    const next = await miniappApi.bootstrap();
    setData(next);
  };

  const resetCheckoutStates = () => {
    setPayMode('choose');
    setSelectedPlan(null);
    setCustomProduct(null);
    setLiveQuote(null);
    setRenewAck(false);
    setRenewWarning(null);
    setUsernameMode('random');
    setCustomUsernameInput('');
    setUsernameStatus(null);
    setPromoInput('');
    setAppliedPromo(null);
    walletCheckoutKeyRef.current = null;
  };

  const resetUsernameDraft = () => {
    setUsernameMode('random');
    setCustomUsernameInput('');
    setUsernameStatus(null);
    setPromoInput('');
    setAppliedPromo(null);
    walletCheckoutKeyRef.current = null;
  };

  const verifyDesiredUsernameIfCustom = async (
    productId: number,
  ): Promise<{ ok: boolean; desiredUsername?: string }> => {
    if (tab !== 'buy' || usernameMode !== 'custom') {
      return { ok: true };
    }
    const trimmed = customUsernameInput.trim();
    if (!trimmed) {
      const msg = copy.username.unavailableDefault;
      setUsernameStatus({ checkedValue: '', available: false, message: msg });
      setErrorMsg(msg);
      return { ok: false };
    }
    if (usernameStatus && usernameStatus.available && usernameStatus.checkedValue === trimmed) {
      return { ok: true, desiredUsername: trimmed };
    }
    setUsernameBusy(true);
    try {
      const chk = await miniappApi.checkUsername(productId, trimmed);
      const norm = chk.normalized ?? trimmed;
      if (chk.available) {
        setCustomUsernameInput(norm);
        setUsernameStatus({
          checkedValue: norm,
          available: true,
          message: copy.username.availableMsg,
        });
        return { ok: true, desiredUsername: norm };
      }
      const msg = chk.reason ?? copy.username.unavailableDefault;
      setUsernameStatus({ checkedValue: trimmed, available: false, message: msg });
      setErrorMsg(msg);
      return { ok: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.username.unavailableDefault;
      setUsernameStatus({ checkedValue: trimmed, available: false, message: msg });
      setErrorMsg(msg);
      return { ok: false };
    } finally {
      setUsernameBusy(false);
    }
  };

  const handleCheckUsernameClick = async () => {
    if (!selectedPlan) return;
    setErrorMsg(null);
    const trimmed = customUsernameInput.trim();
    setUsernameBusy(true);
    try {
      const chk = await miniappApi.checkUsername(selectedPlan.productId, trimmed);
      const norm = chk.normalized ?? trimmed;
      if (chk.available) {
        setCustomUsernameInput(norm);
        setUsernameStatus({
          checkedValue: norm,
          available: true,
          message: copy.username.availableMsg,
        });
      } else {
        setUsernameStatus({
          checkedValue: trimmed,
          available: false,
          message: chk.reason ?? copy.username.unavailableDefault,
        });
      }
    } catch (err) {
      setUsernameStatus({
        checkedValue: trimmed,
        available: false,
        message: err instanceof Error ? err.message : copy.username.unavailableDefault,
      });
    } finally {
      setUsernameBusy(false);
    }
  };

  const handleRandomUsernameClick = async () => {
    if (!selectedPlan) return;
    setErrorMsg(null);
    setUsernameBusy(true);
    try {
      const res = await miniappApi.randomUsername(selectedPlan.productId);
      setUsernameMode('custom');
      setCustomUsernameInput(res.username);
      setUsernameStatus({
        checkedValue: res.username,
        available: true,
        message: copy.username.availableMsg,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : copy.username.unavailableDefault);
    } finally {
      setUsernameBusy(false);
    }
  };

  const navigate = async (
    nextTab: Tab,
    opts?:
      | number
      | {
          topupPrefill?: number;
          preserveMessages?: boolean;
          selectUpstreamId?: string;
          selectSubId?: number | null;
        },
  ) => {
    const resolved = typeof opts === 'number' ? { topupPrefill: opts } : (opts ?? {});
    if (!resolved.preserveMessages) {
      setErrorMsg(null);
      setStatusMsg(null);
    }
    resetCheckoutStates();
    if (quoteTimerRef.current !== null) {
      window.clearTimeout(quoteTimerRef.current);
      quoteTimerRef.current = null;
    }
    if (nextTab !== 'renew') {
      setRenewSubId(null);
      setRenewCompatibleProductIds(null);
      setRenewPreservesUrl(true);
    }
    setSelectedSubId(resolved.selectSubId ?? null);
    setShortfallTopup(nextTab === 'wallet' ? resolved.topupPrefill : undefined);
    setTab(nextTab);

    if (nextTab !== 'home' && nextTab !== 'buy') {
      void ensureSecondary();
    }

    try {
      if (nextTab === 'subs' || nextTab === 'renew') {
        const [res] = await Promise.all([miniappApi.getSubscriptions(), ensureSecondary()]);
        setSubs(res.subscriptions);
        if (nextTab === 'subs' && resolved.selectUpstreamId) {
          const matched = res.subscriptions.find((s) => s.upstreamId === resolved.selectUpstreamId);
          if (matched) setSelectedSubId(matched.id);
        }
      } else if (nextTab === 'wallet') {
        const [res, histRes] = await Promise.all([
          miniappApi.getWallet(),
          miniappApi.getHistory().catch(() => null),
          ensureSecondary(),
        ]);
        setWalletTxs(res.transactions);
        if (histRes) setHistoryData(histRes);
      } else if (nextTab === 'apps' && !appsData) {
        const [res] = await Promise.all([miniappApi.getApps(), ensureSecondary()]);
        setAppsData(res.apps);
      } else if (nextTab === 'guides' && !guidesData) {
        const [res] = await Promise.all([miniappApi.getGuides(), ensureSecondary()]);
        setGuidesData(res.guides);
      } else if (nextTab === 'trial') {
        await ensureSecondary();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error');
    }
  };

  backHandlerRef.current = () => {
    if (walletConfirmOpen) {
      setWalletConfirmOpen(false);
      return;
    }
    if (contactModal) {
      setContactModal(null);
      return;
    }
    if (payMode === 'card') {
      setPayMode('choose');
      return;
    }
    if (selectedPlan) {
      setSelectedPlan(null);
      return;
    }
    if (customProduct) {
      setCustomProduct(null);
      return;
    }
    if (tab === 'renew' && renewSubId !== null) {
      setRenewSubId(null);
      setRenewWarning(null);
      return;
    }
    if (tab === 'subs' && selectedSubId !== null) {
      setSelectedSubId(null);
      return;
    }
    if (tab !== 'home') {
      void navigate('home');
    }
  };

  useEffect(() => {
    const bb = (window as unknown as {
      Telegram?: {
        WebApp?: {
          BackButton?: {
            show?: () => void;
            hide?: () => void;
            onClick?: (cb: () => void) => void;
            offClick?: (cb: () => void) => void;
          };
        };
      };
    }).Telegram?.WebApp?.BackButton;
    const listener = () => backHandlerRef.current();
    bb?.onClick?.(listener);
    return () => {
      bb?.offClick?.(listener);
      bb?.hide?.();
      if (quoteTimerRef.current !== null) {
        window.clearTimeout(quoteTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const bb = (window as unknown as {
      Telegram?: {
        WebApp?: { BackButton?: { show?: () => void; hide?: () => void } };
      };
    }).Telegram?.WebApp?.BackButton;
    if (!bb) return;
    if (tab !== 'home' || walletConfirmOpen || Boolean(contactModal)) {
      bb.show?.();
    } else {
      bb.hide?.();
    }
  }, [tab, walletConfirmOpen, contactModal]);

  const selectSubscriptionForRenew = async (subId: number) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const preview = await miniappApi.renewPreview(subId);
      resetCheckoutStates();
      setRenewSubId(subId);
      setRenewCompatibleProductIds(
        Array.isArray(preview.compatibleProductIds) ? preview.compatibleProductIds : null,
      );
      setRenewPreservesUrl(preview.preservesSubscriptionUrlOnRenew);
      setRenewWarning(preview.requiresWarningAcknowledgement ? preview.warningMessage : null);
      setRenewAck(!preview.requiresWarningAcknowledgement);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error');
    } finally {
      setBusy(false);
    }
  };

  const fetchCustomQuote = async (productId: number, days: number, gb: number) => {
    setQuoteBusy(true);
    setErrorMsg(null);
    try {
      const res = await miniappApi.quote({ productId, days, gb });
      setLiveQuote(res.quote);
    } catch (err) {
      setLiveQuote(null);
      setErrorMsg(err instanceof Error ? err.message : 'Error');
    } finally {
      setQuoteBusy(false);
    }
  };

  const scheduleCustomQuote = (productId: number, days: number, gb: number) => {
    if (quoteTimerRef.current !== null) {
      window.clearTimeout(quoteTimerRef.current);
    }
    setQuoteBusy(true);
    quoteTimerRef.current = window.setTimeout(() => {
      quoteTimerRef.current = null;
      void fetchCustomQuote(productId, days, gb);
    }, 220);
  };

  const openCustomBuilder = async (prod: CatalogProduct) => {
    const initDays = Math.min(prod.maxDays, Math.max(prod.minDays, 30));
    const alignedDays = Math.min(
      prod.maxDays,
      prod.minDays + Math.floor((initDays - prod.minDays) / prod.daysStep) * prod.daysStep,
    );
    const initGb = Math.min(prod.maxGb, Math.max(prod.minGb, 50));
    const alignedGb = Math.min(
      prod.maxGb,
      prod.minGb + Math.floor((initGb - prod.minGb) / prod.gbStep) * prod.gbStep,
    );

    setCustomProduct(prod);
    setCustomDays(alignedDays);
    setCustomGb(alignedGb);
    setLiveQuote(null);
    setErrorMsg(null);
    await Promise.all([ensureSecondary(), fetchCustomQuote(prod.id, alignedDays, alignedGb)]);
  };

  const formatWalletConfirmText = (plan: PendingSelection, payableAmount: number, usernameLabel: string): string => {
    const tpl = copy.texts.walletConfirmPrompt || '';
    const notice = plan.prePurchaseNotice?.trim() || '';
    const vars: Record<string, string> = {
      product: plan.title,
      gb: formatFaNumber(plan.gb, loc),
      days: formatFaNumber(plan.days, loc),
      amount: formatFaNumber(payableAmount, loc),
      balance: formatFaNumber(user.walletBalance, loc),
      username: usernameLabel,
      notice,
    };
    const rendered = tpl
      .replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => (key in vars ? vars[key]! : match))
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!notice || /\{notice\}/i.test(tpl)) return rendered;
    return rendered;
  };

  const handleWalletPay = async (skipConfirm = false) => {
    if (!selectedPlan || inFlightActionRef.current || busy) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const orderType: 'purchase' | 'renew' = tab === 'renew' ? 'renew' : 'purchase';

    if (!skipConfirm) {
      const preNotice = selectedPlan.prePurchaseNotice?.trim() || '';
      const mode = config.walletConfirmMode ?? 'always';
      const needsConfirm = mode === 'always' || (mode === 'when_notice_present' && Boolean(preNotice));
      if (needsConfirm) {
        if (orderType === 'purchase' && selectedPlan.allowCustomUsername !== false) {
          setBusy(true);
          try {
            const uCheck = await verifyDesiredUsernameIfCustom(selectedPlan.productId);
            if (!uCheck.ok) return;
          } finally {
            setBusy(false);
          }
        }
        setWalletConfirmOpen(true);
        return;
      }
    }

    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const uCheck =
        orderType === 'purchase' && selectedPlan.allowCustomUsername !== false
          ? await verifyDesiredUsernameIfCustom(selectedPlan.productId)
          : { ok: true, desiredUsername: undefined };
      if (!uCheck.ok) return;

      const payableAmount = appliedPromo ? appliedPromo.finalAmountToman : selectedPlan.amountToman;
      const checkoutSig = [
        orderType,
        selectedPlan.productId,
        selectedPlan.variantId ?? '',
        selectedPlan.days,
        selectedPlan.gb,
        appliedPromo?.code ?? '',
        payableAmount,
        uCheck.desiredUsername ?? '',
        orderType === 'renew' ? (renewSubId ?? '') : '',
      ].join(':');
      if (!walletCheckoutKeyRef.current || walletCheckoutKeyRef.current.sig !== checkoutSig) {
        walletCheckoutKeyRef.current = { sig: checkoutSig, key: crypto.randomUUID() };
      }

      const payRes = await miniappApi.payWithWallet({
        orderType,
        variantId: selectedPlan.variantId,
        productId: selectedPlan.variantId ? undefined : selectedPlan.productId,
        days: selectedPlan.variantId ? undefined : selectedPlan.days,
        gb: selectedPlan.variantId ? undefined : selectedPlan.gb,
        desiredUsername: uCheck.desiredUsername,
        promoCode: appliedPromo?.code,
        expectedAmountToman: payableAmount,
        targetSubscriptionId: orderType === 'renew' ? (renewSubId ?? undefined) : undefined,
        renewalWarningAcknowledged: orderType === 'renew' ? renewAck : undefined,
        idempotencyKey: walletCheckoutKeyRef.current.key,
      });
      walletCheckoutKeyRef.current = null;
      const noticeParts = [payRes.configNotice, payRes.productDeliveryMessage].filter(
        (x): x is string => Boolean(x && x.trim()),
      );
      setStatusMsg(noticeParts.length > 0 ? noticeParts.join('\n\n') : copy.labels.purchaseSuccessTitle);
      triggerHaptic('success');
      await refreshBootstrap();
      await navigate('subs', {
        preserveMessages: true,
        selectUpstreamId: payRes.subscription?.upstreamId,
        selectSubId: payRes.subscription?.id ?? null,
      });
    } catch (err) {
      if (err instanceof MiniAppApiError && err.code === 'PRICE_CHANGED') {
        walletCheckoutKeyRef.current = null;
        const refreshed = await miniappApi
          .quote({
            variantId: selectedPlan.variantId,
            productId: selectedPlan.variantId ? undefined : selectedPlan.productId,
            days: selectedPlan.variantId ? undefined : selectedPlan.days,
            gb: selectedPlan.variantId ? undefined : selectedPlan.gb,
          })
          .catch(() => null);
        if (refreshed) {
          setSelectedPlan({ ...selectedPlan, amountToman: refreshed.quote.amountToman });
        }
      }
      if (
        err instanceof MiniAppApiError &&
        (err.code === 'USERNAME_TAKEN' ||
          err.code === 'USERNAME_TAKEN_REFUNDED' ||
          err.code === 'PROVISIONING_REFUNDED')
      ) {
        walletCheckoutKeyRef.current = null;
        if (err.code === 'USERNAME_TAKEN' || err.code === 'USERNAME_TAKEN_REFUNDED') {
          setUsernameStatus({
            checkedValue: customUsernameInput.trim(),
            available: false,
            message: err.message,
          });
        }
        if (err.code === 'USERNAME_TAKEN_REFUNDED' || err.code === 'PROVISIONING_REFUNDED') {
          void refreshBootstrap().catch(() => {});
        }
      }
      setErrorMsg(err instanceof Error ? err.message : copy.username.unavailableDefault);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  };

  const handlePreparedReceiptSubmit = async (form: FormData) => {
    if (inFlightActionRef.current || busy) return;
    inFlightActionRef.current = true;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (form.get('purpose') === 'order_payment' && selectedPlan) {
        const orderType = tab === 'renew' ? 'renew' : 'purchase';
        form.set('orderType', orderType);
        if (selectedPlan.variantId) {
          form.set('variantId', String(selectedPlan.variantId));
        } else {
          form.set('productId', String(selectedPlan.productId));
          form.set('days', String(selectedPlan.days));
          form.set('gb', String(selectedPlan.gb));
        }
        const payableAmount = appliedPromo ? appliedPromo.finalAmountToman : selectedPlan.amountToman;
        form.set('expectedAmountToman', String(payableAmount));
        if (appliedPromo?.code) {
          form.set('promoCode', appliedPromo.code);
        }
        if (
          orderType === 'purchase' &&
          selectedPlan.allowCustomUsername !== false &&
          usernameMode === 'custom' &&
          customUsernameInput.trim()
        ) {
          form.set('desiredUsername', customUsernameInput.trim());
        }
        if (orderType === 'renew' && renewSubId) {
          form.set('targetSubscriptionId', String(renewSubId));
          form.set('renewalWarningAcknowledged', renewAck ? 'true' : 'false');
        }
      }
      await miniappApi.submitReceipt(form);
      await refreshBootstrap();
      resetCheckoutStates();
      setStatusMsg(copy.labels.receiptSubmitted);
    } catch (err) {
      if (err instanceof MiniAppApiError && err.code === 'USERNAME_TAKEN') {
        setPayMode('choose');
        setUsernameStatus({
          checkedValue: customUsernameInput.trim(),
          available: false,
          message: err.message,
        });
      }
      setErrorMsg(err instanceof Error ? err.message : copy.username.unavailableDefault);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  };

  const handleTrialClaim = async (productId?: number, providerKey?: string) => {
    if (inFlightActionRef.current || busy) return;
    inFlightActionRef.current = true;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await miniappApi.claimTrial({ productId, providerKey });
      if (res.outcome === 'completed') {
        setStatusMsg(
          res.configNotice ? `${copy.labels.trialSuccess}\n\n${res.configNotice}` : copy.labels.trialSuccess,
        );
        triggerHaptic('success');
        await refreshBootstrap();
        await navigate('subs', {
          preserveMessages: true,
          selectUpstreamId: res.subscription?.upstreamId,
          selectSubId: res.subscription?.id ?? null,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : copy.labels.trialAlreadyClaimed);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  };

  const handleResetSubscriptionLink = async (subId: number) => {
    if (inFlightActionRef.current || busy) return;
    inFlightActionRef.current = true;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await miniappApi.resetSubscriptionLink(subId);
      const res = await miniappApi.getSubscriptions();
      setSubs(res.subscriptions);
      setStatusMsg(copy.labels.resetLinkOk);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error');
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  };

  const handleSendAppToTelegram = async (os: OsKey) => {
    setBusy(true);
    try {
      await miniappApi.sendAppToTelegram(os);
      setStatusMsg('✓');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error');
    } finally {
      setBusy(false);
    }
  };

  const supportUrl = buildTgLink(config.supportTelegram);
  const renewBlockedByAck =
    tab === 'renew' && (!renewPreservesUrl || Boolean(renewWarning)) && !renewAck;
  const minCatalogPrice = computeMinCatalogPrice(catalog);

  const userDisplay = user.firstName?.trim() || (user.username ? `@${user.username}` : '');

  return (
    <main class="shell">
      <header class="topbar">
        <h1 class="brand-title">{copy.brandTitle}</h1>
        {tab !== 'home' ? (
          <Button small onClick={() => backHandlerRef.current()}>
            {copy.actions.back}
          </Button>
        ) : (
          <span class="num muted">
            {formatFaNumber(user.walletBalance, loc)} {copy.labels.toman}
          </span>
        )}
      </header>

      {isMaintenance && maintenanceText && (
        <div class="badge badge-warn banner">
          {maintenanceText}
        </div>
      )}
      {errorMsg && <div class="badge badge-err banner">{errorMsg}</div>}
      {statusMsg && <div class="badge badge-ok banner">{statusMsg}</div>}

      {tab === 'home' && (
        <>
          {data.openTicket && (
            <Card>
              <div class="row-between">
                <span class="badge badge-warn">{copy.labels.pendingApproval}</span>
                <span class="muted num">
                  #<bdi dir="ltr">{data.openTicket.id}</bdi> •{' '}
                  {formatFaNumber(data.openTicket.amountToman, loc)} {copy.labels.toman}
                </span>
              </div>
              {data.openTicket.cardNumberSnapshot && (
                <div class="row-between muted num item-divider">
                  <span>{copy.labels.cardNumber}</span>
                  <bdi dir="ltr">{data.openTicket.cardNumberSnapshot}</bdi>
                </div>
              )}
            </Card>
          )}

          <div class="hero-card">
            <div class="stack-sm">
              <strong>
                {userDisplay ? `${copy.labels.greetingPrefix} ${userDisplay}` : copy.brandTitle}
              </strong>
              <span class="muted">{copy.labels.heroSubtitle}</span>
            </div>
            <div class="stat-grid">
              <div class="stat-box">
                <span class="muted">{copy.labels.balance}</span>
                <strong class="num">
                  {formatFaNumber(user.walletBalance, loc)} {copy.labels.toman}
                </strong>
              </div>
              <div class="stat-box">
                <span class="muted">{copy.labels.activeSubsLabel}</span>
                <strong class="num">
                  {formatFaNumber(data.activeSubscriptionCount ?? 0, loc)}
                </strong>
              </div>
            </div>
            <div class="cta-group">
              <Button primary disabled={isMaintenance} onClick={() => navigate('buy')}>
                {copy.actions.buySubscription}
              </Button>
              {minCatalogPrice !== null && (
                <span class="cta-price-note num">
                  {copy.labels.startingFromPrefix} {formatFaNumber(minCatalogPrice, loc)}{' '}
                  {copy.labels.toman}
                </span>
              )}
            </div>
          </div>

          <div class="grid-2">
            <Button disabled={isMaintenance} onClick={() => navigate('renew')}>
              {copy.actions.renewSubscription}
            </Button>
            <Button onClick={() => navigate('wallet')}>{copy.actions.wallet}</Button>
            <Button onClick={() => navigate('subs')}>
              {copy.actions.mySubscriptions}
              {typeof data.activeSubscriptionCount === 'number' && data.activeSubscriptionCount > 0
                ? ` (${formatFaNumber(data.activeSubscriptionCount, loc)})`
                : ''}
            </Button>
            {config.trialEnabled && (
              <Button disabled={isMaintenance} onClick={() => navigate('trial')}>
                {copy.actions.freeTrial}
              </Button>
            )}
            <Button onClick={() => navigate('guides')}>{copy.actions.connectionGuide}</Button>
            <Button onClick={() => navigate('apps')}>{copy.actions.applications}</Button>
          </div>

          <div class="grid-3">
            {supportUrl ? (
              <a class="btn" href={supportUrl} target="_blank" rel="noreferrer">
                {copy.actions.support}
              </a>
            ) : (
              <Button
                onClick={() =>
                  setContactModal({
                    title: copy.actions.support,
                    message: copy.texts.supportMessage,
                    url: supportUrl,
                  })
                }
              >
                {copy.actions.support}
              </Button>
            )}
            <Button onClick={() => navigate('faq')}>
              {copy.actions.faq}
            </Button>
            {config.referralEnabled !== false && (
              <Button onClick={() => navigate('referral')}>{copy.actions.referral}</Button>
            )}
          </div>
          <NativeDialog open={Boolean(contactModal)} onClose={() => setContactModal(null)}>
            {contactModal && (
              <>
                <strong>{contactModal.title}</strong>
                <p class="muted m0">{contactModal.message}</p>
                {contactModal.url && (
                  <a class="btn btn-primary" href={contactModal.url} target="_blank" rel="noreferrer">
                    {contactModal.title}
                  </a>
                )}
                <Button onClick={() => setContactModal(null)}>{copy.actions.back}</Button>
              </>
            )}
          </NativeDialog>
        </>
      )}

      {secMod && tab !== 'home' && tab !== 'buy' && (
        <secMod.SecondaryViews
          tab={tab}
          data={data}
          busy={busy}
          subs={subs}
          walletTxs={walletTxs}
          historyData={historyData}
          appsData={appsData}
          guidesData={guidesData}
          renewSubId={renewSubId}
          renewWarning={renewWarning}
          renewAck={renewAck}
          selectedSubId={selectedSubId}
          initialTopupAmount={shortfallTopup}
          onSelectSubId={setSelectedSubId}
          onNavigateTab={(t) => void navigate(t)}
          onResetSubscriptionLink={handleResetSubscriptionLink}
          setRenewAck={setRenewAck}
          onSelectSubscriptionForRenew={selectSubscriptionForRenew}
          onStartRenewForSub={async (subId) => {
            await navigate('renew');
            await selectSubscriptionForRenew(subId);
          }}
          onSubmitTopupForm={handlePreparedReceiptSubmit}
          onClaimTrial={handleTrialClaim}
          onSendAppToTelegram={handleSendAppToTelegram}
        />
      )}

      {(tab === 'buy' || tab === 'renew') && (
        <>
          {(tab === 'buy' || renewSubId !== null) && !selectedPlan && !customProduct && (
            <>
              {tab === 'buy' && (
                <Card>
                  <strong>{copy.texts.buyChooseServiceTitle}</strong>
                  {copy.texts.buyChooseServiceIntro.trim() && (
                    <p class="muted m0 pre-line">{copy.texts.buyChooseServiceIntro}</p>
                  )}
                </Card>
              )}
              {(tab === 'renew' && renewCompatibleProductIds !== null
                ? catalog.filter((prod) => renewCompatibleProductIds.includes(prod.id))
                : catalog
              ).map((prod) => {
                const isProviderDisabled = prod.available === false;
                return (
                <Card key={prod.id}>
                  <div class="row-between">
                    <strong>{prod.name}</strong>
                    {isProviderDisabled && <span class="badge badge-err">{copy.labels.providerStopped}</span>}
                  </div>
                  {prod.description && <span class="muted">{prod.description}</span>}
                  {prod.prePurchaseNotice?.trim() && (
                    <div class="badge badge-warn banner pre-line">{prod.prePurchaseNotice}</div>
                  )}

                  {!isProviderDisabled && prod.pricingMode !== 'fixed_variants' && (
                    <Button primary onClick={() => openCustomBuilder(prod)}>
                      {copy.actions.customPackageMode}
                    </Button>
                  )}

                  {!isProviderDisabled && prod.pricingMode !== 'custom_builder' && (
                    <div class="grid-2">
                      {prod.variants.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          class="variant-tile"
                          onClick={() => {
                            resetUsernameDraft();
                            setWalletConfirmOpen(false);
                            setSelectedPlan({
                              title: `${prod.name} — ${formatFaNumber(v.trafficGb, loc)} ${copy.labels.gb} ${formatFaNumber(v.durationDays, loc)} ${copy.labels.days}`,
                              productId: prod.id,
                              variantId: v.id,
                              days: v.durationDays,
                              gb: v.trafficGb,
                              amountToman: v.priceToman,
                              allowCustomUsername: prod.allowCustomUsername !== false,
                              prePurchaseNotice: prod.prePurchaseNotice ?? null,
                            });
                            setPayMode('choose');
                          }}
                        >
                          <strong class="num">
                            {formatFaNumber(v.trafficGb, loc)} {copy.labels.gb} •{' '}
                            {formatFaNumber(v.durationDays, loc)} {copy.labels.days}
                          </strong>
                          <span class="muted num">
                            {formatFaNumber(v.priceToman, loc)} {copy.labels.toman}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </Card>
                );
              })}
            </>
          )}

          {customProduct && !selectedPlan && secMod && (
            <secMod.CustomPackageBuilder
              product={customProduct}
              copy={copy}
              customDays={customDays}
              customGb={customGb}
              liveQuote={liveQuote}
              quoteBusy={quoteBusy}
              renewBlockedByAck={renewBlockedByAck}
              onChangeDays={(next) => {
                setCustomDays(next);
                if (Number.isInteger(next)) {
                  scheduleCustomQuote(customProduct.id, next, customGb);
                }
              }}
              onChangeGb={(next) => {
                setCustomGb(next);
                if (Number.isInteger(next)) {
                  scheduleCustomQuote(customProduct.id, customDays, next);
                }
              }}
              onConfirm={() => {
                if (!liveQuote) return;
                resetUsernameDraft();
                setWalletConfirmOpen(false);
                setSelectedPlan({
                  title: `${customProduct.name} (${liveQuote.gb} ${copy.labels.gb} / ${liveQuote.days} ${copy.labels.days})`,
                  productId: customProduct.id,
                  days: liveQuote.days,
                  gb: liveQuote.gb,
                  amountToman: liveQuote.amountToman,
                  allowCustomUsername: customProduct.allowCustomUsername !== false,
                  prePurchaseNotice: customProduct.prePurchaseNotice ?? null,
                });
                setCustomProduct(null);
                setPayMode('choose');
              }}
              onBack={() => setCustomProduct(null)}
            />
          )}

          {selectedPlan && payMode === 'choose' && (
            <Card>
              <strong>{selectedPlan.title}</strong>
              <div class="row-between">
                <span class="muted">{copy.labels.amountToPay}</span>
                <strong class="num">
                  {formatFaNumber(selectedPlan.amountToman, loc)} {copy.labels.toman}
                </strong>
              </div>
              <div class="row-between">
                <span class="muted">{copy.labels.balance}</span>
                <span class="num">
                  {formatFaNumber(user.walletBalance, loc)} {copy.labels.toman}
                </span>
              </div>

              {tab === 'buy' && selectedPlan.allowCustomUsername !== false && (
                <div class="item-divider stack-sm">
                  <span class="muted">{copy.username.sectionTitle}</span>
                  <div class="grid-2">
                    <Button
                      small
                      primary={usernameMode === 'random'}
                      onClick={() => {
                        setUsernameMode('random');
                        setErrorMsg(null);
                      }}
                    >
                      {copy.username.randomModeLabel}
                    </Button>
                    <Button
                      small
                      primary={usernameMode === 'custom'}
                      onClick={() => {
                        setUsernameMode('custom');
                        setErrorMsg(null);
                      }}
                    >
                      {copy.username.customModeLabel}
                    </Button>
                  </div>
                  {usernameMode === 'custom' && (
                    <div class="stack-sm">
                      <label class="field">
                        <span>{copy.username.inputLabel}</span>
                        <input
                          class="input"
                          dir="ltr"
                          value={customUsernameInput}
                          placeholder={copy.username.inputPlaceholder}
                          onInput={(e) => {
                            setCustomUsernameInput((e.target as HTMLInputElement).value);
                            setUsernameStatus(null);
                          }}
                        />
                      </label>
                      <span class="muted">{copy.username.formatHint}</span>
                      <div class="grid-2">
                        <Button
                          small
                          disabled={usernameBusy || !customUsernameInput.trim()}
                          onClick={handleCheckUsernameClick}
                        >
                          {usernameBusy ? copy.username.checking : copy.username.checkBtn}
                        </Button>
                        <Button small disabled={usernameBusy} onClick={handleRandomUsernameClick}>
                          {copy.username.randomBtn}
                        </Button>
                      </div>
                      {usernameStatus && (
                        <div class={`badge ${usernameStatus.available ? 'badge-ok' : 'badge-err'}`}>
                          {usernameStatus.message}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div class="item-divider stack-sm">
                <span class="muted">{copy.labels.promoTitle}</span>
                {appliedPromo ? (
                  <div class="row-between">
                    <span class="badge badge-ok num">
                      {appliedPromo.code}: -{formatFaNumber(appliedPromo.discountToman, loc)}{' '}
                      {copy.labels.toman}
                    </span>
                    <Button
                      small
                      onClick={() => {
                        setAppliedPromo(null);
                        setPromoInput('');
                      }}
                    >
                      {copy.labels.promoRemove}
                    </Button>
                  </div>
                ) : (
                  <div class="grid-2">
                    <input
                      class="input ltr-code"
                      dir="ltr"
                      placeholder={copy.labels.promoPlaceholder}
                      value={promoInput}
                      onInput={(e) => setPromoInput((e.target as HTMLInputElement).value)}
                    />
                    <Button
                      small
                      disabled={promoBusy || !promoInput.trim()}
                      onClick={async () => {
                        setPromoBusy(true);
                        setErrorMsg(null);
                        try {
                          const res = await miniappApi.validatePromo({
                            code: promoInput.trim(),
                            variantId: selectedPlan.variantId,
                            productId: selectedPlan.variantId ? undefined : selectedPlan.productId,
                            days: selectedPlan.variantId ? undefined : selectedPlan.days,
                            gb: selectedPlan.variantId ? undefined : selectedPlan.gb,
                            orderType: tab === 'renew' ? 'renew' : 'purchase',
                          });
                          setAppliedPromo(res);
                        } catch (err) {
                          setErrorMsg(
                            err instanceof Error ? err.message : copy.labels.promoTitle,
                          );
                        } finally {
                          setPromoBusy(false);
                        }
                      }}
                    >
                      {copy.labels.promoApply}
                    </Button>
                  </div>
                )}
              </div>

              {selectedPlan.prePurchaseNotice?.trim() && (
                <div class="badge badge-warn banner stack-xs">
                  <strong>{copy.labels.prePurchaseNoticeTitle}</strong>
                  <span>{selectedPlan.prePurchaseNotice}</span>
                </div>
              )}

              {copy.texts.checkoutSummaryFooter?.trim() && (
                <p class="muted m0 pre-line">{copy.texts.checkoutSummaryFooter}</p>
              )}

              {(() => {
                const payableAmount = appliedPromo
                  ? appliedPromo.finalAmountToman
                  : selectedPlan.amountToman;
                return user.walletBalance >= payableAmount ? (
                  <Button
                    primary
                    disabled={busy || usernameBusy || renewBlockedByAck}
                    onClick={() => void handleWalletPay(false)}
                  >
                    {copy.actions.payFromWallet} ({formatFaNumber(payableAmount, loc)}{' '}
                    {copy.labels.toman})
                  </Button>
                ) : (
                  <Button
                    primary
                    disabled={busy || usernameBusy || renewBlockedByAck}
                    onClick={async () => {
                      if (tab === 'buy' && selectedPlan.allowCustomUsername !== false) {
                        const chk = await verifyDesiredUsernameIfCustom(selectedPlan.productId);
                        if (!chk.ok) return;
                      }
                      await ensureSecondary();
                      setPayMode('card');
                    }}
                  >
                    {copy.actions.payUnified} ({formatFaNumber(payableAmount, loc)}{' '}
                    {copy.labels.toman})
                  </Button>
                );
              })()}
              <Button
                small
                onClick={() => {
                  setWalletConfirmOpen(false);
                  setSelectedPlan(null);
                }}
              >
                {copy.actions.back}
              </Button>
            </Card>
          )}

          {selectedPlan && payMode === 'choose' && walletConfirmOpen && (() => {
            const payableAmount = appliedPromo
              ? appliedPromo.finalAmountToman
              : selectedPlan.amountToman;
            const unameDisplay =
              tab === 'buy' && selectedPlan.allowCustomUsername !== false && usernameMode === 'custom' && customUsernameInput.trim()
                ? customUsernameInput.trim()
                : '—';
            const confirmMsg = formatWalletConfirmText(selectedPlan, payableAmount, unameDisplay);
            return (
              <NativeDialog open onClose={() => setWalletConfirmOpen(false)}>
                <p class="m0 pre-line">{confirmMsg}</p>
                {selectedPlan.prePurchaseNotice?.trim() &&
                  !/\{notice\}/i.test(copy.texts.walletConfirmPrompt || '') && (
                    <div class="badge badge-warn banner stack-xs">
                      <strong>{copy.labels.prePurchaseNoticeTitle}</strong>
                      <span>{selectedPlan.prePurchaseNotice}</span>
                    </div>
                  )}
                <div class="grid-2">
                  <Button
                    primary
                    disabled={busy}
                    onClick={() => {
                      setWalletConfirmOpen(false);
                      void handleWalletPay(true);
                    }}
                  >
                    {copy.actions.walletConfirmBtn}
                  </Button>
                  <Button disabled={busy} onClick={() => setWalletConfirmOpen(false)}>
                    {copy.actions.walletCancelBtn}
                  </Button>
                </div>
              </NativeDialog>
            );
          })()}

          {selectedPlan && payMode === 'card' && secMod && (
            <>
              <secMod.CardReceiptForm
                purpose="order_payment"
                copy={copy}
                config={config}
                amountToman={appliedPromo ? appliedPromo.finalAmountToman : selectedPlan.amountToman}
                prePurchaseNotice={selectedPlan.prePurchaseNotice}
                disabled={busy || renewBlockedByAck}
                onSubmitPrepared={handlePreparedReceiptSubmit}
              />
              <Button small disabled={busy} onClick={() => setPayMode('choose')}>
                {copy.actions.back}
              </Button>
            </>
          )}
        </>
      )}
    </main>
  );
}
