import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminProduct,
  type AdminUiCopy,
  type PanelPricingSummary,
  type ProviderCapabilityItem,
} from '../api/client.js';
import { Field, fmtNum, fmtPercent, normalizeDigitsInput } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Icon } from '../components/Icon.js';
import { Modal } from '../components/Modal.js';

interface ProductFormState {
  editId: number;
  name: string;
  description: string;
  prePurchaseMessageFa: string;
  deliveryMessageFa: string;
  allowInstantDelivery: boolean;
  providerKey: string;
  pricingMode: 'fixed_variants' | 'custom_builder' | 'both';
  usePanelPricing: boolean;
  costMode: 'inherit_panel' | 'per_gb' | 'fixed';
  costPricePerGbToman: string;
  costPriceToman: string;
  minDays: string;
  maxDays: string;
  daysStep: string;
  minGb: string;
  maxGb: string;
  gbStep: string;
  customBasePriceToman: string;
  customPricePerDayToman: string;
  customPricePerGbToman: string;
  selectedOptionIds: number[];
  allowCustomUsername: boolean;
  initialStatus: 'active' | 'on_hold';
  dataLimitResetStrategy: string;
  hwidLimit: string;
  graceDays: string;
  graceGb: string;
  flow: string;
  limitIp: string;
  limitHwid: string;
  group: string;
  autoResetDays: string;
  extraJsonRaw: string;
}

function emptyProductForm(defaultProviderKey: string, hasPanelPrice = false): ProductFormState {
  return {
    editId: 0,
    name: '',
    description: '',
    prePurchaseMessageFa: '',
    deliveryMessageFa: '',
    allowInstantDelivery: true,
    providerKey: defaultProviderKey,
    pricingMode: 'both',
    usePanelPricing: hasPanelPrice,
    costMode: 'inherit_panel',
    costPricePerGbToman: '0',
    costPriceToman: '0',
    minDays: '1',
    maxDays: '90',
    daysStep: '1',
    minGb: '1',
    maxGb: '500',
    gbStep: '1',
    customBasePriceToman: '0',
    customPricePerDayToman: '0',
    customPricePerGbToman: '5000',
    selectedOptionIds: [],
    allowCustomUsername: true,
    initialStatus: 'active',
    dataLimitResetStrategy: 'no_reset',
    hwidLimit: '0',
    graceDays: '0',
    graceGb: '0',
    flow: '',
    limitIp: '0',
    limitHwid: '0',
    group: '',
    autoResetDays: '0',
    extraJsonRaw: '{}',
  };
}

export function CatalogTab(props: {
  uiCopy: AdminUiCopy;
  products: AdminProduct[];
  panelPricing?: Record<string, PanelPricingSummary>;
  providers: ProviderCapabilityItem[];
  providerOptions: Record<string, Array<{ id: number | string; name: string }>>;
  quickCreateProviderKey?: string | null;
  onConsumeQuickCreate?: () => void;
  busyKey: string | null;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const panelPricing = props.panelPricing ?? {};

  const [panelDrafts, setPanelDrafts] = useState<Record<string, { sell: string; cost: string }>>({});
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [prodForm, setProdForm] = useState<ProductFormState>(() => {
    const dk = props.providers[0]?.providerKey ?? '';
    return emptyProductForm(dk, (panelPricing[dk]?.defaultPricePerGbToman ?? 0) > 0);
  });

  useEffect(() => {
    if (props.quickCreateProviderKey) {
      const qk = props.quickCreateProviderKey;
      setProdForm(emptyProductForm(qk, (panelPricing[qk]?.defaultPricePerGbToman ?? 0) > 0));
      setProdModalOpen(true);
      props.onConsumeQuickCreate?.();
    }
  }, [props.quickCreateProviderKey]);

  const [varModalOpen, setVarModalOpen] = useState(false);
  const [varForm, setVarForm] = useState({
    editId: 0,
    productId: props.products[0]?.id ?? 0,
    name: '',
    trafficGb: '10',
    durationDays: '30',
    priceToman: '50000',
    costPriceToman: '0',
    inheritPrice: false,
    inheritCost: true,
    isActive: true,
    idsRaw: '',
  });

  const [bulkScope, setBulkScope] = useState<'all' | 'provider' | 'product'>('all');
  const [bulkProviderKey, setBulkProviderKey] = useState(props.providers[0]?.providerKey ?? '');
  const [bulkProductId, setBulkProductId] = useState<number>(props.products[0]?.id ?? 0);
  const [bulkMultiplier, setBulkMultiplier] = useState('1.1');
  const [bulkRoundStep, setBulkRoundStep] = useState('1000');
  const [bulkApplyVariants, setBulkApplyVariants] = useState(true);
  const [bulkApplyCustom, setBulkApplyCustom] = useState(true);
  const [bulkPreview, setBulkPreview] = useState<{
    variantChanges: Array<{
      id: number;
      productId: number;
      productName: string;
      name: string;
      beforePriceToman: number;
      afterPriceToman: number;
    }>;
    productRateChanges: Array<{
      id: number;
      name: string;
      beforePerGb: number;
      afterPerGb: number;
      beforePerDay: number;
      afterPerDay: number;
      beforeBase: number;
      afterBase: number;
    }>;
  } | null>(null);

  const [calcForm, setCalcForm] = useState({
    productId: props.products[0]?.id ?? 0,
    days: '30',
    gb: '20',
  });
  const [calcResult, setCalcResult] = useState<{
    amountToman: number;
    days: number;
    gb: number;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const firstProdId = props.products[0]?.id ?? 0;
    const firstProvKey = props.providers[0]?.providerKey ?? '';
    if (firstProdId > 0) {
      setVarForm((prev) => (prev.productId ? prev : { ...prev, productId: firstProdId }));
      setBulkProductId((prev) => prev || firstProdId);
      setCalcForm((prev) => (prev.productId ? prev : { ...prev, productId: firstProdId }));
    }
    if (firstProvKey) {
      setBulkProviderKey((prev) => prev || firstProvKey);
    }
  }, [props.products, props.providers]);

  const activeProviderKey = prodForm.providerKey || props.providers[0]?.providerKey || '';
  const activeProviderCap = props.providers.find((p) => p.providerKey === activeProviderKey);
  const availOptions = activeProviderKey ? (props.providerOptions[activeProviderKey] ?? []) : [];
  const optField = activeProviderCap?.planOptionField ?? 'services';
  const showLifecycleFields = Boolean(activeProviderCap?.supportsAccountLifecycleFields);

  const openCreateProduct = () => {
    const dk = props.providers[0]?.providerKey ?? '';
    setProdForm(emptyProductForm(dk, (panelPricing[dk]?.defaultPricePerGbToman ?? 0) > 0));
    setProdModalOpen(true);
  };

  const openEditProduct = (p: AdminProduct) => {
    const cfg = p.providerConfig ?? {};
    const optArr = Array.isArray(cfg.services)
      ? cfg.services
      : Array.isArray(cfg.group_ids)
        ? cfg.group_ids
        : Array.isArray(cfg.inbound_ids)
          ? cfg.inbound_ids
          : [];
    setProdForm({
      editId: p.id,
      name: p.name,
      description: p.description,
      prePurchaseMessageFa: p.prePurchaseMessageFa ?? '',
      deliveryMessageFa: p.deliveryMessageFa ?? '',
      allowInstantDelivery: p.allowInstantDelivery !== false,
      providerKey: p.providerKey,
      pricingMode: p.pricingMode,
      usePanelPricing: Boolean(p.usePanelPricing),
      costMode: p.costMode ?? 'inherit_panel',
      costPricePerGbToman: String(p.costPricePerGbToman ?? 0),
      costPriceToman: String(p.costPriceToman ?? 0),
      minDays: String(p.minDays),
      maxDays: String(p.maxDays),
      daysStep: String(p.daysStep),
      minGb: String(p.minGb),
      maxGb: String(p.maxGb),
      gbStep: String(p.gbStep),
      customBasePriceToman: String(p.customBasePriceToman),
      customPricePerDayToman: String(p.customPricePerDayToman),
      customPricePerGbToman: String(p.ownCustomPricePerGbToman ?? p.customPricePerGbToman),
      selectedOptionIds: optArr.map((x) => Number(x)).filter((n) => Number.isInteger(n)),
      allowCustomUsername: cfg.allowCustomUsername !== false,
      initialStatus: cfg.initial_status === 'on_hold' ? 'on_hold' : 'active',
      dataLimitResetStrategy:
        typeof cfg.data_limit_reset_strategy === 'string'
          ? cfg.data_limit_reset_strategy
          : 'no_reset',
      hwidLimit: String(typeof cfg.hwid_limit === 'number' ? cfg.hwid_limit : 0),
      graceDays: String(typeof cfg.graceDays === 'number' ? cfg.graceDays : 0),
      graceGb: String(typeof cfg.graceGb === 'number' ? cfg.graceGb : 0),
      flow: typeof cfg.flow === 'string' ? cfg.flow : '',
      limitIp: String(
        typeof cfg.limit_ip === 'number'
          ? cfg.limit_ip
          : typeof cfg.limitIp === 'number'
            ? cfg.limitIp
            : 0,
      ),
      limitHwid: String(typeof cfg.limit_hwid === 'number' ? cfg.limit_hwid : 0),
      group: typeof cfg.group === 'string' ? cfg.group : '',
      autoResetDays: String(typeof cfg.auto_reset_days === 'number' ? cfg.auto_reset_days : 0),
      extraJsonRaw: JSON.stringify(cfg),
    });
    setProdModalOpen(true);
  };

  const openCreateVariant = (product: AdminProduct) => {
    const defaultDays = 30;
    const defaultGb = 10;
    const formulaPrice =
      product.customBasePriceToman +
      defaultDays * product.customPricePerDayToman +
      defaultGb * product.customPricePerGbToman;
    const shouldInheritPrice = Boolean(product.usePanelPricing) || formulaPrice > 0;
    setVarForm({
      editId: 0,
      productId: product.id,
      name: `${defaultGb} ${uiCopy.catalog.gbUnit} — ${defaultDays} ${uiCopy.catalog.dayUnit}`,
      trafficGb: String(defaultGb),
      durationDays: String(defaultDays),
      priceToman: String(formulaPrice > 0 ? formulaPrice : 50000),
      costPriceToman: '0',
      inheritPrice: shouldInheritPrice,
      inheritCost: true,
      isActive: true,
      idsRaw: '',
    });
    setVarModalOpen(true);
  };

  const handleCreateStandardPresets = (product: AdminProduct) =>
    props.onRunAction(
      `cat-presets-${product.id}`,
      async () => {
        const specs = [
          { gb: 10, days: 30 },
          { gb: 20, days: 30 },
          { gb: 50, days: 30 },
          { gb: 100, days: 30 },
        ];
        const existingGbs = new Set(
          product.variants.filter((v) => v.durationDays === 30).map((v) => v.trafficGb),
        );
        const shouldInheritPrice = Boolean(product.usePanelPricing || product.customPricePerGbToman > 0);
        for (const s of specs) {
          if (existingGbs.has(s.gb)) continue;
          const formulaPrice =
            product.customBasePriceToman +
            s.days * product.customPricePerDayToman +
            s.gb * product.customPricePerGbToman;
          const priceToman = formulaPrice > 0 ? formulaPrice : s.gb * 5000;
          await adminApi.createVariant({
            productId: product.id,
            name: `${s.gb} ${uiCopy.catalog.gbUnit} — ${s.days} ${uiCopy.catalog.dayUnit}`,
            trafficGb: s.gb,
            durationDays: s.days,
            priceToman,
            costPriceToman: 0,
            inheritPrice: shouldInheritPrice && formulaPrice > 0,
            inheritCost: true,
            upstreamParams: {},
          });
        }
        await props.onReload();
      },
      uiCopy.statusFeedback.savedOk,
    );

  const openEditVariant = (product: AdminProduct, v: AdminProduct['variants'][number]) => {
    const up = v.upstreamParams ?? {};
    const ids = Array.isArray(up.services)
      ? up.services
      : Array.isArray(up.group_ids)
        ? up.group_ids
        : Array.isArray(up.inbound_ids)
          ? up.inbound_ids
          : [];
    setVarForm({
      editId: v.id,
      productId: product.id,
      name: v.name,
      trafficGb: String(v.trafficGb),
      durationDays: String(v.durationDays),
      priceToman: String(v.rawPriceToman ?? v.priceToman),
      costPriceToman: String(v.rawCostPriceToman ?? v.costPriceToman ?? 0),
      inheritPrice: Boolean(v.inheritPrice),
      inheritCost: v.inheritCost !== false,
      isActive: v.isActive,
      idsRaw: ids.map(String).join(','),
    });
    setVarModalOpen(true);
  };

  const toggleOptionId = (id: number) => {
    setProdForm((prev) => ({
      ...prev,
      selectedOptionIds: prev.selectedOptionIds.includes(id)
        ? prev.selectedOptionIds.filter((x) => x !== id)
        : [...prev.selectedOptionIds, id],
    }));
  };

  const buildProviderConfig = (): Record<string, unknown> => {
    let base: Record<string, unknown> = {};
    try {
      base = JSON.parse(prodForm.extraJsonRaw) as Record<string, unknown>;
    } catch {
      base = {};
    }
    delete base.services;
    delete base.group_ids;
    delete base.inbound_ids;
    const out: Record<string, unknown> = {
      ...base,
      allowCustomUsername: prodForm.allowCustomUsername,
    };

    if (optField === 'group_ids') {
      out.group_ids = prodForm.selectedOptionIds;
      out.initial_status = prodForm.initialStatus;
      out.data_limit_reset_strategy = prodForm.dataLimitResetStrategy;
      const hwid = Number(normalizeDigitsInput(prodForm.hwidLimit));
      if (Number.isInteger(hwid) && hwid > 0) out.hwid_limit = hwid;
      else delete out.hwid_limit;
    } else if (optField === 'inbound_ids') {
      out.inbound_ids = prodForm.selectedOptionIds;
      if (prodForm.flow.trim()) out.flow = prodForm.flow.trim();
      else delete out.flow;
      const lip = Number(normalizeDigitsInput(prodForm.limitIp));
      if (Number.isInteger(lip) && lip > 0) out.limit_ip = lip;
      else delete out.limit_ip;
      delete out.limitIp;
      const lhwid = Number(normalizeDigitsInput(prodForm.limitHwid));
      if (Number.isInteger(lhwid) && lhwid > 0) out.limit_hwid = lhwid;
      else delete out.limit_hwid;
      if (prodForm.group.trim()) out.group = prodForm.group.trim();
      else delete out.group;
      const areset = Number(normalizeDigitsInput(prodForm.autoResetDays));
      if (Number.isInteger(areset) && areset > 0) out.auto_reset_days = areset;
      else delete out.auto_reset_days;
      delete out.initial_status;
      delete out.data_limit_reset_strategy;
      delete out.hwid_limit;
    } else {
      out.services = prodForm.selectedOptionIds;
      delete out.initial_status;
      delete out.data_limit_reset_strategy;
      delete out.hwid_limit;
    }

    const gDays = Number(normalizeDigitsInput(prodForm.graceDays));
    if (Number.isInteger(gDays) && gDays > 0) out.graceDays = gDays;
    else delete out.graceDays;
    const gGb = Number(normalizeDigitsInput(prodForm.graceGb));
    if (Number.isInteger(gGb) && gGb > 0) out.graceGb = gGb;
    else delete out.graceGb;
    return out;
  };

  const runBulkMultiplier = async (previewOnly: boolean) => {
    const mult = Number(normalizeDigitsInput(bulkMultiplier));
    const step = Number(normalizeDigitsInput(bulkRoundStep)) || 1000;
    if (!Number.isFinite(mult) || mult <= 0) return;

    await props.onRunAction(
      previewOnly ? 'cat-mult-preview' : 'cat-mult-apply',
      async () => {
        const res = await adminApi.bulkMultiplyPrices({
          scopeType: bulkScope,
          providerKey: bulkScope === 'provider' ? bulkProviderKey : undefined,
          productId: bulkScope === 'product' ? bulkProductId : undefined,
          multiplier: mult,
          roundStepToman: step,
          applyToVariants: bulkApplyVariants,
          applyToCustomRates: bulkApplyCustom,
          previewOnly,
        });
        if (previewOnly) {
          setBulkPreview(res.result);
        } else {
          setBulkPreview(null);
          await props.onReload();
        }
      },
      previewOnly ? uiCopy.statusFeedback.actionOk : uiCopy.statusFeedback.savedOk,
    );
  };

  const optionPickerLabel =
    optField === 'group_ids'
      ? uiCopy.catalog.groupsPickerTitle
      : optField === 'inbound_ids'
        ? uiCopy.catalog.inboundsPickerTitle
        : uiCopy.catalog.servicesPickerTitle;

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{uiCopy.tabs.catalog}</h2>
          <p>{uiCopy.tooltips.customBounds}</p>
        </div>
        <button
          type="button"
          class="btn btn-primary"
          disabled={props.providers.length === 0}
          onClick={openCreateProduct}
        >
          {uiCopy.catalog.newProductToggleBtn}
        </button>
      </div>

      {props.providers.length === 0 && (
        <div class="alert-banner">{uiCopy.settings.noPanelsHint}</div>
      )}

      {props.providers.length > 0 && (
        <section class="card stack-sm">
          <div class="row-inline">
            <Icon name="panels" size="sm" />
            <strong>{uiCopy.catalog.panelPricingBannerTitle ?? uiCopy.panels.pricingStepTitle}</strong>
          </div>
          <div class="grid grid-2">
            {props.providers.map((prov) => {
              const cur = panelPricing[prov.providerKey];
              const draft = panelDrafts[prov.providerKey] ?? {
                sell: String(cur?.defaultPricePerGbToman ?? 0),
                cost: String(cur?.defaultCostPerGbToman ?? 0),
              };
              const savePanelRate = async (alsoSync: boolean) => {
                const sellVal = Math.max(0, Math.trunc(Number(normalizeDigitsInput(draft.sell)) || 0));
                const costVal = Math.max(0, Math.trunc(Number(normalizeDigitsInput(draft.cost)) || 0));
                const panelsRes = await adminApi.getPanels();
                const targetPanel = panelsRes.panels.find((x) => x.instanceKey === prov.providerKey);
                if (!targetPanel) throw new Error(uiCopy.common.noData);
                await adminApi.updatePanel(targetPanel.id, {
                  config: {
                    ...targetPanel.config,
                    defaultPricePerGbToman: sellVal,
                    defaultCostPerGbToman: costVal,
                  },
                });
                if (alsoSync) {
                  await adminApi.applyPanelPricing(targetPanel.id, {
                    applyPrice: sellVal > 0,
                    applyCost: true,
                  });
                }
                setPanelDrafts((prev) => {
                  const next = { ...prev };
                  delete next[prov.providerKey];
                  return next;
                });
                await props.onReload();
              };
              return (
                <div key={prov.providerKey} class="step-card stack-xs">
                  <div class="row-between">
                    <div class="row-wrap">
                      <strong>{prov.displayName}</strong>
                      <span class="badge ltr-code">{prov.providerKey}</span>
                    </div>
                  </div>
                  <div class="grid grid-2">
                    <Field label={uiCopy.panels.defaultPricePerGbLabel ?? uiCopy.catalog.gbPrice}>
                      <input
                        class="input num"
                        dir="ltr"
                        inputMode="numeric"
                        value={draft.sell}
                        onInput={(e) =>
                          setPanelDrafts((prev) => ({
                            ...prev,
                            [prov.providerKey]: { ...draft, sell: (e.target as HTMLInputElement).value },
                          }))
                        }
                      />
                    </Field>
                    <Field label={uiCopy.panels.defaultCostPerGbLabel ?? uiCopy.catalog.costPriceLabel}>
                      <input
                        class="input num"
                        dir="ltr"
                        inputMode="numeric"
                        value={draft.cost}
                        onInput={(e) =>
                          setPanelDrafts((prev) => ({
                            ...prev,
                            [prov.providerKey]: { ...draft, cost: (e.target as HTMLInputElement).value },
                          }))
                        }
                      />
                    </Field>
                  </div>
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={props.busyKey !== null}
                      onClick={() =>
                        void props.onRunAction(
                          `panel-rate-save-${prov.providerKey}`,
                          () => savePanelRate(false),
                          uiCopy.statusFeedback.savedOk,
                        )
                      }
                    >
                      {uiCopy.catalog.save}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={props.busyKey !== null}
                      onClick={() =>
                        void props.onRunAction(
                          `panel-rate-sync-${prov.providerKey}`,
                          () => savePanelRate(true),
                          uiCopy.statusFeedback.savedOk,
                        )
                      }
                    >
                      {uiCopy.catalog.applyPanelPricingBtn ?? uiCopy.panels.applyPricingNowBtn}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div class="stack-sm">
        {props.products.length === 0 && (
          <div class="empty-box">{uiCopy.common.noData}</div>
        )}
        {props.products.map((p) => {
          const cfg = p.providerConfig ?? {};
          const boundIds = Array.isArray(cfg.services)
            ? cfg.services
            : Array.isArray(cfg.group_ids)
              ? cfg.group_ids
              : Array.isArray(cfg.inbound_ids)
                ? cfg.inbound_ids
                : [];
          const pOptions = props.providerOptions[p.providerKey] ?? [];
          return (
          <div key={p.id} class="card stack-sm">
            <div class="row-between">
              <div class="row-wrap">
                <strong>{p.name}</strong>
                <span class="badge ltr-code">{p.providerKey}</span>
                <span class={`badge ${p.isActive ? 'badge-ok' : 'badge-warn'}`}>
                  {p.isActive ? uiCopy.common.active : uiCopy.common.inactive}
                </span>
                {p.allowInstantDelivery !== false && (
                  <span class="badge badge-info">{uiCopy.receipts.instantBadge}</span>
                )}
                <span class="badge">
                  {p.pricingMode === 'fixed_variants'
                    ? uiCopy.catalog.pricingFixed
                    : p.pricingMode === 'custom_builder'
                      ? uiCopy.catalog.pricingCustom
                      : uiCopy.catalog.pricingBoth}
                </span>
              </div>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() => openEditProduct(p)}
                >
                  {uiCopy.catalog.edit}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `cat-toggle-p-${p.id}`,
                      async () => {
                        await adminApi.updateProduct(p.id, { isActive: !p.isActive });
                        await props.onReload();
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {p.isActive ? uiCopy.common.disable : uiCopy.common.enable}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() => openCreateVariant(p)}
                >
                  <Icon name="plus" size="xs" />
                  <span>{uiCopy.catalog.addVariant}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  title={uiCopy.catalog.quickPresetsTitle}
                  onClick={() => void handleCreateStandardPresets(p)}
                >
                  <Icon name="zap" size="xs" />
                  <span>{uiCopy.catalog.quickPresetsBtn}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-danger"
                  disabled={props.busyKey !== null}
                  onClick={() => {
                    if (!window.confirm(uiCopy.catalog.deleteConfirm)) return;
                    void props.onRunAction(
                      `cat-del-p-${p.id}`,
                      async () => {
                        await adminApi.deleteProduct(p.id);
                        await props.onReload();
                      },
                      uiCopy.statusFeedback.actionOk,
                    );
                  }}
                >
                  {uiCopy.catalog.delete}
                </button>
              </div>
            </div>

            {p.description && <p class="muted">{p.description}</p>}

            <div class="row-wrap muted num">
              <span>{`${uiCopy.catalog.basePrice}: ${fmtNum(p.customBasePriceToman, loc)}`}</span>
              <span>{`${uiCopy.catalog.dayPrice}: ${fmtNum(p.customPricePerDayToman, loc)}`}</span>
              <span>
                {`${uiCopy.catalog.effectiveSellBadgePrefix ?? uiCopy.catalog.gbPrice}: ${fmtNum(p.customPricePerGbToman, loc)}${p.usePanelPricing ? ` (${uiCopy.catalog.inheritedBadge ?? ''})` : ''}`}
              </span>
              <span>
                {`${uiCopy.catalog.effectiveCostBadgePrefix ?? ''} ${
                  (p.costMode ?? 'inherit_panel') === 'fixed'
                    ? `${fmtNum(p.effectiveCostFixedToman ?? p.costPriceToman ?? 0, loc)} ${uiCopy.toman}`
                    : `${fmtNum(p.effectiveCostPerGbToman ?? 0, loc)} ${uiCopy.catalog.perGbUnit ?? ''}${(p.costMode ?? 'inherit_panel') === 'inherit_panel' ? ` (${uiCopy.catalog.inheritedBadge ?? ''})` : ''}`
                }`}
              </span>
              <span>{`${p.minGb}-${p.maxGb} ${uiCopy.catalog.gbUnit}`}</span>
              <span>{`${p.minDays}-${p.maxDays} ${uiCopy.catalog.dayUnit}`}</span>
            </div>

            <div class="row-wrap">
              {boundIds.map((rawId) => {
                const match = pOptions.find((o) => String(o.id) === String(rawId));
                return (
                  <span key={String(rawId)} class="badge">
                    {match ? `${match.name} (#${rawId})` : `#${String(rawId)}`}
                  </span>
                );
              })}
              {typeof cfg.flow === 'string' && cfg.flow && (
                <span class="badge ltr-code">{cfg.flow}</span>
              )}
              {(typeof cfg.limit_ip === 'number' ? cfg.limit_ip : typeof cfg.limitIp === 'number' ? cfg.limitIp : 0) > 0 && (
                <span class="badge num">
                  IP: {typeof cfg.limit_ip === 'number' ? cfg.limit_ip : cfg.limitIp}
                </span>
              )}
              {typeof cfg.limit_hwid === 'number' && cfg.limit_hwid > 0 && (
                <span class="badge num">HWID: {cfg.limit_hwid}</span>
              )}
              {typeof cfg.group === 'string' && cfg.group && (
                <span class="badge ltr-code">{cfg.group}</span>
              )}
              {typeof cfg.initial_status === 'string' && cfg.initial_status && (
                <span class="badge">
                  {uiCopy.subscriptions.statuses[cfg.initial_status] ?? cfg.initial_status}
                </span>
              )}
            </div>

            {p.variants.length > 0 && (
              <div class="table-scroll">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.catalog.name}</th>
                      <th>{uiCopy.catalog.trafficGb}</th>
                      <th>{uiCopy.catalog.durationDays}</th>
                      <th>{uiCopy.catalog.priceToman}</th>
                      <th>{uiCopy.catalog.costPriceLabel}</th>
                      <th>{uiCopy.catalog.profitCol ?? uiCopy.metrics.pnlNetMargin}</th>
                      <th>{uiCopy.common.active}</th>
                      <th>{uiCopy.subscriptions.colActions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.variants.map((v) => (
                      <tr key={v.id}>
                        <td>{v.name}</td>
                        <td class="num">{`${fmtNum(v.trafficGb, loc)} ${uiCopy.catalog.gbUnit}`}</td>
                        <td class="num">{`${fmtNum(v.durationDays, loc)} ${uiCopy.catalog.dayUnit}`}</td>
                        <td class="num">
                          <div class="row-wrap">
                            <span>{`${fmtNum(v.priceToman, loc)} ${uiCopy.toman}`}</span>
                            {v.inheritPrice && (
                              <span class="badge badge-info">{uiCopy.catalog.inheritedBadge}</span>
                            )}
                          </div>
                        </td>
                        <td class="num">
                          <div class="row-wrap">
                            <span>{`${fmtNum(v.costPriceToman ?? 0, loc)} ${uiCopy.toman}`}</span>
                            {v.inheritCost !== false && (v.costPriceToman ?? 0) > 0 && (
                              <span class="badge">{uiCopy.catalog.inheritedBadge}</span>
                            )}
                            {(v.costPriceToman ?? 0) <= 0 && (
                              <span class="badge badge-warn">{uiCopy.catalog.zeroCostWarningBadge}</span>
                            )}
                          </div>
                        </td>
                        <td class="num">
                          {(() => {
                            const cost = v.costPriceToman ?? 0;
                            const net = v.priceToman - cost;
                            const pct = v.priceToman > 0 ? (net / v.priceToman) * 100 : 0;
                            if (cost <= 0) return <span class="muted">—</span>;
                            return (
                              <span class={`badge ${net > 0 ? 'badge-ok' : net === 0 ? 'badge-warn' : 'badge-err'}`}>
                                {`${fmtNum(net, loc)} ${uiCopy.toman} (${fmtPercent(pct, loc, 0)})`}
                              </span>
                            );
                          })()}
                        </td>
                        <td>
                          <span class={`badge ${v.isActive ? 'badge-ok' : 'badge-warn'}`}>
                            {v.isActive ? uiCopy.common.active : uiCopy.common.inactive}
                          </span>
                        </td>
                        <td>
                          <div class="row-wrap">
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={() => openEditVariant(p, v)}
                            >
                              {uiCopy.catalog.edit}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={() => {
                                const up = v.upstreamParams ?? {};
                                const ids = Array.isArray(up.services)
                                  ? up.services
                                  : Array.isArray(up.group_ids)
                                    ? up.group_ids
                                    : Array.isArray(up.inbound_ids)
                                      ? up.inbound_ids
                                      : [];
                                setVarForm({
                                  editId: 0,
                                  productId: p.id,
                                  name: `${v.name} (2)`,
                                  trafficGb: String(v.trafficGb),
                                  durationDays: String(v.durationDays),
                                  priceToman: String(v.rawPriceToman ?? v.priceToman),
                                  costPriceToman: String(v.rawCostPriceToman ?? v.costPriceToman ?? 0),
                                  inheritPrice: Boolean(v.inheritPrice),
                                  inheritCost: v.inheritCost !== false,
                                  isActive: true,
                                  idsRaw: ids.map(String).join(','),
                                });
                                setVarModalOpen(true);
                              }}
                            >
                              {uiCopy.catalog.duplicateVariantBtn}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm btn-danger"
                              disabled={props.busyKey !== null}
                              onClick={() => {
                                if (!window.confirm(uiCopy.catalog.deleteVariantConfirm)) return;
                                void props.onRunAction(
                                  `cat-del-v-${v.id}`,
                                  async () => {
                                    await adminApi.deleteVariant(v.id);
                                    await props.onReload();
                                  },
                                  uiCopy.statusFeedback.actionOk,
                                );
                              }}
                            >
                              {uiCopy.catalog.delete}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          );
        })}
      </div>

      <section class="card stack-sm">
        <span class="row-inline">
          <strong>{uiCopy.catalog.quickMultiplierTitle}</strong>
          <HelpTip text={uiCopy.tooltips.multiplierHelp} />
        </span>
        <div class="grid grid-3">
          <Field label={uiCopy.catalog.quickMultiplierScopeLabel}>
            <select
              class="select"
              value={bulkScope}
              onChange={(e) => setBulkScope((e.target as HTMLSelectElement).value as 'all' | 'provider' | 'product')}
            >
              <option value="all">{uiCopy.catalog.scopeAll}</option>
              <option value="provider">{uiCopy.catalog.scopeProvider}</option>
              <option value="product">{uiCopy.catalog.scopeProduct}</option>
            </select>
          </Field>

          {bulkScope === 'provider' && (
            <Field label={uiCopy.catalog.provider}>
              <select
                class="select ltr-code"
                value={bulkProviderKey}
                onChange={(e) => setBulkProviderKey((e.target as HTMLSelectElement).value)}
              >
                {props.providers.map((p) => (
                  <option key={p.providerKey} value={p.providerKey}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {bulkScope === 'product' && (
            <Field label={uiCopy.tooltips.productSelectLabel}>
              <select
                class="select"
                value={bulkProductId}
                onChange={(e) => setBulkProductId(Number((e.target as HTMLSelectElement).value))}
              >
                {props.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <Field label={uiCopy.catalog.multiplierLabel}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={bulkMultiplier}
              onInput={(e) => setBulkMultiplier((e.target as HTMLInputElement).value)}
            />
          </Field>

          <Field label={uiCopy.catalog.roundStepLabel}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={bulkRoundStep}
              onInput={(e) => setBulkRoundStep((e.target as HTMLInputElement).value)}
            />
          </Field>
        </div>

        <div class="row-wrap">
          <label class="checkbox-row">
            <input
              type="checkbox"
              checked={bulkApplyVariants}
              onChange={(e) => setBulkApplyVariants((e.target as HTMLInputElement).checked)}
            />
            <span>{uiCopy.catalog.applyToVariantsCheck}</span>
          </label>
          <label class="checkbox-row">
            <input
              type="checkbox"
              checked={bulkApplyCustom}
              onChange={(e) => setBulkApplyCustom((e.target as HTMLInputElement).checked)}
            />
            <span>{uiCopy.catalog.applyToCustomCheck}</span>
          </label>
          <button
            type="button"
            class="btn btn-sm"
            disabled={props.busyKey !== null}
            onClick={() => void runBulkMultiplier(true)}
          >
            {uiCopy.catalog.previewPricesBtn}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            disabled={props.busyKey !== null}
            onClick={() => void runBulkMultiplier(false)}
          >
            {uiCopy.catalog.applyBulkPricesBtn}
          </button>
        </div>

        {bulkPreview && (
          <div class="stack-sm">
            {bulkPreview.variantChanges.length > 0 && (
              <div class="table-scroll">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.catalog.name}</th>
                      <th>{uiCopy.common.before}</th>
                      <th>{uiCopy.common.after}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkPreview.variantChanges.map((vc) => (
                      <tr key={vc.id}>
                        <td>{`${vc.productName} / ${vc.name}`}</td>
                        <td class="num">{fmtNum(vc.beforePriceToman, loc)}</td>
                        <td class="num">
                          <strong>{fmtNum(vc.afterPriceToman, loc)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {bulkPreview.productRateChanges.length > 0 && (
              <div class="table-scroll">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.catalog.name}</th>
                      <th>{`${uiCopy.catalog.gbPrice} (${uiCopy.common.before} -> ${uiCopy.common.after})`}</th>
                      <th>{`${uiCopy.catalog.dayPrice} (${uiCopy.common.before} -> ${uiCopy.common.after})`}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkPreview.productRateChanges.map((pr) => (
                      <tr key={pr.id}>
                        <td>{pr.name}</td>
                        <td class="num">{`${fmtNum(pr.beforePerGb, loc)} -> ${fmtNum(pr.afterPerGb, loc)}`}</td>
                        <td class="num">{`${fmtNum(pr.beforePerDay, loc)} -> ${fmtNum(pr.afterPerDay, loc)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      <section class="card stack-sm">
        <span class="row-inline">
          <strong>{uiCopy.catalog.calculatorTitle}</strong>
          <HelpTip text={uiCopy.tooltips.calculatorHelp} />
        </span>
        <div class="grid grid-3">
          <Field label={uiCopy.tooltips.productSelectLabel}>
            <select
              class="select"
              value={calcForm.productId}
              onChange={(e) => setCalcForm({ ...calcForm, productId: Number((e.target as HTMLSelectElement).value) })}
            >
              {props.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={uiCopy.catalog.durationDays}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={calcForm.days}
              onInput={(e) => setCalcForm({ ...calcForm, days: (e.target as HTMLInputElement).value })}
            />
          </Field>
          <Field label={uiCopy.catalog.trafficGb}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={calcForm.gb}
              onInput={(e) => setCalcForm({ ...calcForm, gb: (e.target as HTMLInputElement).value })}
            />
          </Field>
        </div>
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => {
              const pid = calcForm.productId || props.products[0]?.id;
              if (!pid) return;
              void adminApi
                .quoteCatalog({
                  productId: pid,
                  days: Number(normalizeDigitsInput(calcForm.days)),
                  gb: Number(normalizeDigitsInput(calcForm.gb)),
                })
                .then((res) => setCalcResult({ amountToman: res.quote.amountToman, days: res.quote.days, gb: res.quote.gb }))
                .catch((err) => setCalcResult({ amountToman: 0, days: 0, gb: 0, error: err instanceof Error ? err.message : 'Error' }));
            }}
          >
            {uiCopy.catalog.calculateBtn}
          </button>
          {calcResult && (
            <span class="badge">
              {calcResult.error
                ? `${uiCopy.catalog.errorPrefix}: ${calcResult.error}`
                : `${uiCopy.catalog.calculatedResult}: ${fmtNum(calcResult.amountToman, loc)} ${uiCopy.toman}`}
            </span>
          )}
        </div>
      </section>

      <Modal
        open={prodModalOpen}
        onClose={() => setProdModalOpen(false)}
        title={
          prodForm.editId > 0
            ? `${uiCopy.catalog.editingProductBanner}: #${prodForm.editId} (${prodForm.name})`
            : uiCopy.catalog.addProduct
        }
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        <div class="stack-sm">
          <div class="grid grid-2">
            <Field label={uiCopy.catalog.name} tip={uiCopy.tooltips.productName}>
              <input
                class="input"
                value={prodForm.name}
                onInput={(e) => setProdForm({ ...prodForm, name: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.description} tip={uiCopy.tooltips.productDescription}>
              <input
                class="input"
                value={prodForm.description}
                onInput={(e) => setProdForm({ ...prodForm, description: (e.target as HTMLInputElement).value })}
              />
            </Field>
          </div>
          <Field
            label={uiCopy.catalog.prePurchaseMessageLabel}
            tip={uiCopy.catalog.prePurchaseMessageTip}
          >
            <textarea
              class="textarea"
              rows={3}
              value={prodForm.prePurchaseMessageFa}
              onInput={(e) =>
                setProdForm({
                  ...prodForm,
                  prePurchaseMessageFa: (e.target as HTMLTextAreaElement).value,
                })
              }
            />
          </Field>
          <Field
            label={uiCopy.catalog.deliveryMessageLabel}
            tip={uiCopy.catalog.deliveryMessageTip}
          >
            <textarea
              class="textarea"
              rows={3}
              value={prodForm.deliveryMessageFa}
              onInput={(e) =>
                setProdForm({
                  ...prodForm,
                  deliveryMessageFa: (e.target as HTMLTextAreaElement).value,
                })
              }
            />
          </Field>
          <div class="grid grid-2">
            <Field label={uiCopy.catalog.provider} tip={uiCopy.tooltips.productProvider}>
              <select
                class="select ltr-code"
                value={activeProviderKey}
                onChange={(e) =>
                  setProdForm({
                    ...prodForm,
                    providerKey: (e.target as HTMLSelectElement).value,
                    selectedOptionIds: [],
                  })
                }
              >
                {props.providers.map((p) => (
                  <option key={p.providerKey} value={p.providerKey}>
                    {`${p.displayName} (${p.providerKey})`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={uiCopy.catalog.pricingMode} tip={uiCopy.tooltips.productPricingMode}>
              <select
                class="select"
                value={prodForm.pricingMode}
                onChange={(e) =>
                  setProdForm({
                    ...prodForm,
                    pricingMode: (e.target as HTMLSelectElement).value as ProductFormState['pricingMode'],
                  })
                }
              >
                <option value="fixed_variants">{uiCopy.catalog.pricingFixed}</option>
                <option value="custom_builder">{uiCopy.catalog.pricingCustom}</option>
                <option value="both">{uiCopy.catalog.pricingBoth}</option>
              </select>
            </Field>
          </div>

          <div class="step-card">
            <div class="step-card-header">
              <Icon name="reports" size="sm" />
              <strong>{uiCopy.catalog.serviceCostSectionTitle ?? uiCopy.catalog.costPriceLabel}</strong>
            </div>
            {(() => {
              const pRates = panelPricing[activeProviderKey];
              const pSellPerGb = pRates?.defaultPricePerGbToman ?? 0;
              const pCostPerGb = pRates?.defaultCostPerGbToman ?? 0;
              const effPerGbSell = prodForm.usePanelPricing
                ? pSellPerGb
                : (Number(normalizeDigitsInput(prodForm.customPricePerGbToman)) || 0);
              const effCost20 =
                prodForm.costMode === 'fixed'
                  ? (Number(normalizeDigitsInput(prodForm.costPriceToman)) || 0)
                  : 20 *
                    (prodForm.costMode === 'per_gb'
                      ? (Number(normalizeDigitsInput(prodForm.costPricePerGbToman)) || 0)
                      : pCostPerGb);
              const effSell20 =
                (Number(normalizeDigitsInput(prodForm.customBasePriceToman)) || 0) +
                30 * (Number(normalizeDigitsInput(prodForm.customPricePerDayToman)) || 0) +
                20 * effPerGbSell;
              return (
                <div class="stack-sm">
                  <label class="checkbox-row">
                    <input
                      type="checkbox"
                      checked={prodForm.usePanelPricing}
                      onChange={(e) =>
                        setProdForm({
                          ...prodForm,
                          usePanelPricing: (e.target as HTMLInputElement).checked,
                        })
                      }
                    />
                    <span>
                      {uiCopy.catalog.usePanelPricingLabel}
                      {pSellPerGb > 0
                        ? ` (${uiCopy.catalog.panelRateHintPrefix ?? ''} ${fmtNum(pSellPerGb, loc)} ${uiCopy.catalog.perGbUnit ?? ''})`
                        : ''}
                    </span>
                  </label>
                  <div class="grid grid-2">
                    <Field label={uiCopy.catalog.costModeLabel}>
                      <select
                        class="select"
                        value={prodForm.costMode}
                        onChange={(e) =>
                          setProdForm({
                            ...prodForm,
                            costMode: (e.target as HTMLSelectElement).value as ProductFormState['costMode'],
                          })
                        }
                      >
                        <option value="inherit_panel">
                          {`${uiCopy.catalog.costModeInherit} (${fmtNum(pCostPerGb, loc)} ${uiCopy.catalog.perGbUnit ?? ''})`}
                        </option>
                        <option value="per_gb">{uiCopy.catalog.costModePerGb}</option>
                        <option value="fixed">{uiCopy.catalog.costModeFixed}</option>
                      </select>
                    </Field>
                    {prodForm.costMode === 'per_gb' && (
                      <Field label={uiCopy.catalog.costPricePerGbLabel}>
                        <input
                          class="input num"
                          dir="ltr"
                          value={prodForm.costPricePerGbToman}
                          onInput={(e) =>
                            setProdForm({ ...prodForm, costPricePerGbToman: (e.target as HTMLInputElement).value })
                          }
                        />
                      </Field>
                    )}
                    {prodForm.costMode === 'fixed' && (
                      <Field label={uiCopy.catalog.costFixedLabel}>
                        <input
                          class="input num"
                          dir="ltr"
                          value={prodForm.costPriceToman}
                          onInput={(e) =>
                            setProdForm({ ...prodForm, costPriceToman: (e.target as HTMLInputElement).value })
                          }
                        />
                      </Field>
                    )}
                  </div>
                  {(effSell20 > 0 || effCost20 > 0) && (
                    <div class="calc-preview-bar row-wrap">
                      <span>{uiCopy.catalog.sampleQuoteLabel ?? ''}</span>
                      <strong class="num">{`${fmtNum(effSell20, loc)} ${uiCopy.toman}`}</strong>
                      <span class="muted">{`| ${uiCopy.catalog.sampleCostLabel ?? ''}`}</span>
                      <strong class="num">{`${fmtNum(effCost20, loc)} ${uiCopy.toman}`}</strong>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {prodForm.pricingMode !== 'fixed_variants' && (
            <div class="step-card">
              <div class="step-card-header">
                <Icon name="sliders" size="sm" />
                <strong>{uiCopy.catalog.customSectionTitle ?? uiCopy.catalog.pricingCustom}</strong>
              </div>
              <div class="grid grid-3">
                <Field label={uiCopy.catalog.minDays}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.minDays}
                    onInput={(e) => setProdForm({ ...prodForm, minDays: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.maxDays}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.maxDays}
                    onInput={(e) => setProdForm({ ...prodForm, maxDays: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.daysStep}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.daysStep}
                    onInput={(e) => setProdForm({ ...prodForm, daysStep: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.minGb}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.minGb}
                    onInput={(e) => setProdForm({ ...prodForm, minGb: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.maxGb}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.maxGb}
                    onInput={(e) => setProdForm({ ...prodForm, maxGb: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.gbStep}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.gbStep}
                    onInput={(e) => setProdForm({ ...prodForm, gbStep: (e.target as HTMLInputElement).value })}
                  />
                </Field>
                <Field label={uiCopy.catalog.basePrice}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.customBasePriceToman}
                    onInput={(e) =>
                      setProdForm({ ...prodForm, customBasePriceToman: (e.target as HTMLInputElement).value })
                    }
                  />
                </Field>
                <Field label={uiCopy.catalog.dayPrice}>
                  <input
                    class="input"
                    dir="ltr"
                    value={prodForm.customPricePerDayToman}
                    onInput={(e) =>
                      setProdForm({ ...prodForm, customPricePerDayToman: (e.target as HTMLInputElement).value })
                    }
                  />
                </Field>
                <Field label={uiCopy.catalog.gbPrice}>
                  <input
                    class="input"
                    dir="ltr"
                    disabled={prodForm.usePanelPricing}
                    value={
                      prodForm.usePanelPricing
                        ? String(panelPricing[activeProviderKey]?.defaultPricePerGbToman ?? 0)
                        : prodForm.customPricePerGbToman
                    }
                    onInput={(e) =>
                      setProdForm({ ...prodForm, customPricePerGbToman: (e.target as HTMLInputElement).value })
                    }
                  />
                </Field>
              </div>
              {(() => {
                const sampleBase = Number(normalizeDigitsInput(prodForm.customBasePriceToman)) || 0;
                const sampleDay = Number(normalizeDigitsInput(prodForm.customPricePerDayToman)) || 0;
                const sampleGb = prodForm.usePanelPricing
                  ? (panelPricing[activeProviderKey]?.defaultPricePerGbToman ?? 0)
                  : (Number(normalizeDigitsInput(prodForm.customPricePerGbToman)) || 0);
                const sampleTotal = sampleBase + 30 * sampleDay + 20 * sampleGb;
                return (
                  <div class="calc-preview-bar">
                    <div class="row-wrap">
                      <span>{uiCopy.catalog.sampleQuoteLabel ?? ''}</span>
                      <strong class="num">{`${fmtNum(sampleTotal, loc)} ${uiCopy.toman}`}</strong>
                    </div>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() =>
                        setProdForm({
                          ...prodForm,
                          customBasePriceToman: '0',
                          customPricePerDayToman: '0',
                        })
                      }
                    >
                      {uiCopy.catalog.applyNoDailyFormulaBtn}
                    </button>
                  </div>
                );
              })()}
            </div>
          )}

          <div class="row-wrap">
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={prodForm.allowCustomUsername}
                onChange={(e) =>
                  setProdForm({ ...prodForm, allowCustomUsername: (e.target as HTMLInputElement).checked })
                }
              />
              <span>{uiCopy.catalog.allowCustomUsername}</span>
              <HelpTip text={uiCopy.tooltips.allowCustomUsername} />
            </label>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={prodForm.allowInstantDelivery}
                onChange={(e) =>
                  setProdForm({ ...prodForm, allowInstantDelivery: (e.target as HTMLInputElement).checked })
                }
              />
              <span>{uiCopy.catalog.allowInstantDeliveryLabel}</span>
            </label>
          </div>

          <div class="step-card">
            <div class="row-between">
              <strong>{optionPickerLabel}</strong>
              <div class="row-wrap">
                {availOptions.length > 0 && (
                  <>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() =>
                        setProdForm({
                          ...prodForm,
                          selectedOptionIds: availOptions.map((o) => Number(o.id)).filter((n) => Number.isInteger(n)),
                        })
                      }
                    >
                      {uiCopy.catalog.selectAllOptionsBtn ?? uiCopy.common.apply}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setProdForm({ ...prodForm, selectedOptionIds: [] })}
                    >
                      {uiCopy.catalog.clearOptionsBtn ?? uiCopy.common.clearSelection}
                    </button>
                  </>
                )}
                <button type="button" class="btn btn-sm" onClick={() => void props.onReload()}>
                  <Icon name="refresh" size="xs" />
                  <span>{uiCopy.catalog.reloadOptionsBtn ?? uiCopy.common.refresh}</span>
                </button>
              </div>
            </div>
            {availOptions.length === 0 ? (
              <span class="muted">{uiCopy.catalog.noOptionsHint}</span>
            ) : (
              <div class="chip-row">
                {availOptions.map((opt) => {
                  const id = Number(opt.id);
                  const checked = prodForm.selectedOptionIds.includes(id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      class={`btn btn-sm ${checked ? 'btn-primary' : ''}`}
                      onClick={() => toggleOptionId(id)}
                    >
                      {`${opt.name} (#${opt.id})`}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {showLifecycleFields && (
            <div class="grid grid-3">
              <Field label={uiCopy.catalog.initialStatusLabel} tip={uiCopy.tooltips.initialStatus}>
                <select
                  class="select"
                  value={prodForm.initialStatus}
                  onChange={(e) =>
                    setProdForm({
                      ...prodForm,
                      initialStatus: (e.target as HTMLSelectElement).value as 'active' | 'on_hold',
                    })
                  }
                >
                  <option value="active">active</option>
                  <option value="on_hold">on_hold</option>
                </select>
              </Field>
              <Field label={uiCopy.catalog.dataLimitResetLabel} tip={uiCopy.tooltips.dataLimitResetStrategy}>
                <select
                  class="select"
                  value={prodForm.dataLimitResetStrategy}
                  onChange={(e) =>
                    setProdForm({ ...prodForm, dataLimitResetStrategy: (e.target as HTMLSelectElement).value })
                  }
                >
                  <option value="no_reset">no_reset</option>
                  <option value="day">day</option>
                  <option value="week">week</option>
                  <option value="month">month</option>
                  <option value="year">year</option>
                </select>
              </Field>
              <Field label={uiCopy.catalog.hwidLimitLabel} tip={uiCopy.tooltips.hwidLimit}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.hwidLimit}
                  onInput={(e) => setProdForm({ ...prodForm, hwidLimit: (e.target as HTMLInputElement).value })}
                />
              </Field>
            </div>
          )}

          {optField === 'inbound_ids' && (
            <div class="grid grid-2">
              <Field label={uiCopy.catalog.flowLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.flow}
                  onInput={(e) => setProdForm({ ...prodForm, flow: (e.target as HTMLInputElement).value })}
                />
              </Field>
              <Field label={uiCopy.catalog.limitIpLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.limitIp}
                  onInput={(e) => setProdForm({ ...prodForm, limitIp: (e.target as HTMLInputElement).value })}
                />
              </Field>
              <Field label={uiCopy.catalog.limitHwidLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.limitHwid}
                  onInput={(e) => setProdForm({ ...prodForm, limitHwid: (e.target as HTMLInputElement).value })}
                />
              </Field>
              <Field label={uiCopy.catalog.groupLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.group}
                  onInput={(e) => setProdForm({ ...prodForm, group: (e.target as HTMLInputElement).value })}
                />
              </Field>
              <Field label={uiCopy.catalog.autoResetDaysLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={prodForm.autoResetDays}
                  onInput={(e) =>
                    setProdForm({ ...prodForm, autoResetDays: (e.target as HTMLInputElement).value })
                  }
                />
              </Field>
            </div>
          )}

          <div class="grid grid-2">
            <Field label={uiCopy.catalog.graceDaysLabel} tip={uiCopy.tooltips.graceDays}>
              <input
                class="input"
                dir="ltr"
                value={prodForm.graceDays}
                onInput={(e) => setProdForm({ ...prodForm, graceDays: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.graceGbLabel} tip={uiCopy.tooltips.graceGb}>
              <input
                class="input"
                dir="ltr"
                value={prodForm.graceGb}
                onInput={(e) => setProdForm({ ...prodForm, graceGb: (e.target as HTMLInputElement).value })}
              />
            </Field>
          </div>

          <Field label={uiCopy.catalog.extraJsonLabel} tip={uiCopy.tooltips.providerConfig}>
            <textarea
              class="textarea ltr-code"
              dir="ltr"
              rows={3}
              value={prodForm.extraJsonRaw}
              onInput={(e) => setProdForm({ ...prodForm, extraJsonRaw: (e.target as HTMLTextAreaElement).value })}
            />
          </Field>

          <div class="row-wrap">
            <button
              type="button"
              class="btn btn-primary"
              disabled={props.busyKey !== null || !prodForm.name.trim() || !activeProviderKey}
              onClick={() =>
                void props.onRunAction(
                  'cat-save-prod',
                  async () => {
                    const body = {
                      name: prodForm.name.trim(),
                      description: prodForm.description.trim(),
                      prePurchaseMessageFa: prodForm.prePurchaseMessageFa.trim() || null,
                      deliveryMessageFa: prodForm.deliveryMessageFa.trim() || null,
                      allowInstantDelivery: prodForm.allowInstantDelivery,
                      providerKey: activeProviderKey,
                      pricingMode: prodForm.pricingMode,
                      minDays: Number(normalizeDigitsInput(prodForm.minDays)) || 1,
                      maxDays: Number(normalizeDigitsInput(prodForm.maxDays)) || 90,
                      daysStep: Number(normalizeDigitsInput(prodForm.daysStep)) || 1,
                      minGb: Number(normalizeDigitsInput(prodForm.minGb)) || 1,
                      maxGb: Number(normalizeDigitsInput(prodForm.maxGb)) || 500,
                      gbStep: Number(normalizeDigitsInput(prodForm.gbStep)) || 1,
                      customBasePriceToman: Number(normalizeDigitsInput(prodForm.customBasePriceToman)) || 0,
                      customPricePerDayToman: Number(normalizeDigitsInput(prodForm.customPricePerDayToman)) || 0,
                      customPricePerGbToman: Number(normalizeDigitsInput(prodForm.customPricePerGbToman)) || 0,
                      usePanelPricing: prodForm.usePanelPricing,
                      costMode: prodForm.costMode,
                      costPricePerGbToman: Number(normalizeDigitsInput(prodForm.costPricePerGbToman)) || 0,
                      costPriceToman: Number(normalizeDigitsInput(prodForm.costPriceToman)) || 0,
                      providerConfig: buildProviderConfig(),
                    };
                    if (prodForm.editId > 0) {
                      await adminApi.updateProduct(prodForm.editId, body);
                    } else {
                      await adminApi.createProduct(body);
                    }
                    setProdModalOpen(false);
                    await props.onReload();
                  },
                  uiCopy.statusFeedback.savedOk,
                )
              }
            >
              {prodForm.editId > 0 ? uiCopy.catalog.saveChangesBtn : uiCopy.catalog.save}
            </button>
            <button type="button" class="btn" onClick={() => setProdModalOpen(false)}>
              {uiCopy.catalog.cancel}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={varModalOpen}
        onClose={() => setVarModalOpen(false)}
        title={varForm.editId > 0 ? `${uiCopy.catalog.edit} #${varForm.editId}` : uiCopy.catalog.addVariant}
        closeLabel={uiCopy.common.closeModal}
      >
        {(() => {
          const varProd = props.products.find((x) => x.id === varForm.productId);
          const varOptions = varProd ? (props.providerOptions[varProd.providerKey] ?? []) : [];
          const selectedVarIds = varForm.idsRaw
            .split(',')
            .map((x) => normalizeDigitsInput(x).trim())
            .filter(Boolean);
          const toggleVarOption = (idVal: number | string) => {
            const idStr = String(idVal);
            const exists = selectedVarIds.includes(idStr);
            const next = exists
              ? selectedVarIds.filter((x) => x !== idStr)
              : [...selectedVarIds, idStr];
            setVarForm({ ...varForm, idsRaw: next.join(',') });
          };
          const formulaSell = varProd
            ? varProd.customBasePriceToman +
              (Number(normalizeDigitsInput(varForm.durationDays)) || 0) * varProd.customPricePerDayToman +
              (Number(normalizeDigitsInput(varForm.trafficGb)) || 0) * varProd.customPricePerGbToman
            : 0;
          const inheritedCostVal = varProd
            ? (varProd.costMode ?? 'inherit_panel') === 'fixed'
              ? (varProd.effectiveCostFixedToman ?? varProd.costPriceToman ?? 0)
              : (Number(normalizeDigitsInput(varForm.trafficGb)) || 0) * (varProd.effectiveCostPerGbToman ?? 0)
            : 0;
          return (
        <div class="stack-sm">
          <div class="grid grid-2">
            <Field label={uiCopy.catalog.name}>
              <input
                class="input"
                value={varForm.name}
                onInput={(e) => setVarForm({ ...varForm, name: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.trafficGb}>
              <input
                class="input"
                dir="ltr"
                value={varForm.trafficGb}
                onInput={(e) => setVarForm({ ...varForm, trafficGb: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.durationDays}>
              <input
                class="input"
                dir="ltr"
                value={varForm.durationDays}
                onInput={(e) => setVarForm({ ...varForm, durationDays: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.priceToman}>
              <input
                class="input"
                dir="ltr"
                disabled={varForm.inheritPrice}
                value={varForm.inheritPrice ? String(formulaSell) : varForm.priceToman}
                onInput={(e) => setVarForm({ ...varForm, priceToman: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.costPriceLabel}>
              <input
                class="input"
                dir="ltr"
                disabled={varForm.inheritCost}
                value={varForm.inheritCost ? String(inheritedCostVal) : varForm.costPriceToman}
                onInput={(e) => setVarForm({ ...varForm, costPriceToman: (e.target as HTMLInputElement).value })}
              />
            </Field>
            <Field label={uiCopy.catalog.serviceIds} tip={uiCopy.tooltips.variantParams}>
              <input
                class="input"
                dir="ltr"
                value={varForm.idsRaw}
                onInput={(e) => setVarForm({ ...varForm, idsRaw: (e.target as HTMLInputElement).value })}
              />
            </Field>
          </div>
          <div class="stack-xs">
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={varForm.inheritPrice}
                onChange={(e) => setVarForm({ ...varForm, inheritPrice: (e.target as HTMLInputElement).checked })}
              />
              <span>{`${uiCopy.catalog.inheritVariantPriceLabel ?? ''} (${fmtNum(formulaSell, loc)} ${uiCopy.toman})`}</span>
            </label>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={varForm.inheritCost}
                onChange={(e) => setVarForm({ ...varForm, inheritCost: (e.target as HTMLInputElement).checked })}
              />
              <span>{`${uiCopy.catalog.inheritVariantCostLabel ?? ''} (${fmtNum(inheritedCostVal, loc)} ${uiCopy.toman})`}</span>
            </label>
          </div>
          {(() => {
            const sell = varForm.inheritPrice ? formulaSell : (Number(normalizeDigitsInput(varForm.priceToman)) || 0);
            const cost = varForm.inheritCost ? inheritedCostVal : (Number(normalizeDigitsInput(varForm.costPriceToman)) || 0);
            const net = sell - cost;
            const marginPct = sell > 0 ? (net / sell) * 100 : 0;
            return (
              <div class="calc-preview-bar">
                <div class="row-wrap">
                  <span>{uiCopy.catalog.profitCol ?? uiCopy.metrics.pnlNetMargin}:</span>
                  <strong class={`badge ${cost <= 0 ? '' : net > 0 ? 'badge-ok' : 'badge-err'}`}>
                    {cost <= 0
                      ? '—'
                      : `${fmtNum(net, loc)} ${uiCopy.toman} (${fmtPercent(marginPct, loc, 0)})`}
                  </strong>
                </div>
                <div class="row-wrap">
                  {!varForm.inheritPrice && varProd && formulaSell > 0 && (
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setVarForm({ ...varForm, priceToman: String(formulaSell) })}
                    >
                      {`${uiCopy.catalog.calcFromProductBtn ?? ''} (${fmtNum(formulaSell, loc)})`}
                    </button>
                  )}
                  {!varForm.inheritPrice && cost > 0 &&
                    [25, 50, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        class="btn btn-sm"
                        onClick={() =>
                          setVarForm({
                            ...varForm,
                            priceToman: String(Math.round((cost * (100 + pct)) / 100 / 1000) * 1000),
                          })
                        }
                      >
                        {`${uiCopy.catalog.marginPresetBtnPrefix ?? ''}${fmtNum(pct, loc)}%`}
                      </button>
                    ))}
                </div>
              </div>
            );
          })()}
          {varOptions.length > 0 && (
            <div class="stack-xs">
              <div class="row-inline">
                <span class="muted">{uiCopy.catalog.serviceIds}</span>
                <HelpTip text={uiCopy.tooltips.variantParams} />
              </div>
              <div class="chip-row">
                {varOptions.map((opt) => {
                  const active = selectedVarIds.includes(String(opt.id));
                  return (
                    <button
                      key={String(opt.id)}
                      type="button"
                      class={`chip ${active ? 'chip-active' : ''}`}
                      onClick={() => toggleVarOption(opt.id)}
                    >
                      {opt.name} (#{opt.id})
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {varForm.editId > 0 && (
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={varForm.isActive}
                onChange={(e) => setVarForm({ ...varForm, isActive: (e.target as HTMLInputElement).checked })}
              />
              <span>{uiCopy.common.active}</span>
            </label>
          )}
          <div class="row-wrap">
            <button
              type="button"
              class="btn btn-primary"
              disabled={props.busyKey !== null || !varForm.name.trim()}
              onClick={() =>
                void props.onRunAction(
                  'cat-save-var',
                  async () => {
                    const parsedIds = varForm.idsRaw
                      .split(',')
                      .map((x) => Number(normalizeDigitsInput(x)))
                      .filter((n) => Number.isInteger(n) && n > 0);
                    const prod = props.products.find((x) => x.id === varForm.productId);
                    const cap = prod
                      ? props.providers.find((pr) => pr.providerKey === prod.providerKey)
                      : undefined;
                    const keyName = cap?.planOptionField ?? 'services';
                    const upstreamParams: Record<string, unknown> =
                      parsedIds.length > 0 ? { [keyName]: parsedIds } : {};
                    if (varForm.editId > 0) {
                      await adminApi.updateVariant(varForm.editId, {
                        name: varForm.name.trim(),
                        trafficGb: Number(normalizeDigitsInput(varForm.trafficGb)) || 1,
                        durationDays: Number(normalizeDigitsInput(varForm.durationDays)) || 1,
                        priceToman: varForm.inheritPrice ? formulaSell : (Number(normalizeDigitsInput(varForm.priceToman)) || 0),
                        costPriceToman: varForm.inheritCost ? 0 : (Number(normalizeDigitsInput(varForm.costPriceToman)) || 0),
                        inheritPrice: varForm.inheritPrice,
                        inheritCost: varForm.inheritCost,
                        isActive: varForm.isActive,
                        upstreamParams,
                      });
                    } else {
                      await adminApi.createVariant({
                        productId: varForm.productId,
                        name: varForm.name.trim(),
                        trafficGb: Number(normalizeDigitsInput(varForm.trafficGb)) || 1,
                        durationDays: Number(normalizeDigitsInput(varForm.durationDays)) || 1,
                        priceToman: varForm.inheritPrice ? formulaSell : (Number(normalizeDigitsInput(varForm.priceToman)) || 0),
                        costPriceToman: varForm.inheritCost ? 0 : (Number(normalizeDigitsInput(varForm.costPriceToman)) || 0),
                        inheritPrice: varForm.inheritPrice,
                        inheritCost: varForm.inheritCost,
                        upstreamParams,
                      });
                    }
                    setVarModalOpen(false);
                    await props.onReload();
                  },
                  uiCopy.statusFeedback.savedOk,
                )
              }
            >
              {uiCopy.catalog.save}
            </button>
            <button type="button" class="btn" onClick={() => setVarModalOpen(false)}>
              {uiCopy.catalog.cancel}
            </button>
          </div>
        </div>
          );
        })()}
      </Modal>
    </div>
  );
}
