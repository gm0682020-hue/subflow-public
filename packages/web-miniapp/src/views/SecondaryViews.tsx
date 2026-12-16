import { useEffect, useState } from 'preact/hooks';
import {
  miniappApi,
  type BootstrapPayload,
  type CatalogProduct,
  type FaqItem,
  type PricedSelection,
} from '../api/client.js';
import {
  Button,
  Card,
  CopyField,
  QrModal,
  formatFaNumber,
  formatJalali,
} from '../components/Primitives.js';
import { resizeReceiptImage } from '../utils/image-resize.js';

export type SecondaryTab = 'renew' | 'wallet' | 'subs' | 'trial' | 'apps' | 'guides' | 'referral' | 'faq';
export type OsKey = 'android' | 'ios' | 'windows' | 'macos' | 'linux';
const OS_LIST: OsKey[] = ['android', 'ios', 'windows', 'macos', 'linux'];

export interface PendingSelection {
  title: string;
  productId: number;
  variantId?: number;
  days: number;
  gb: number;
  amountToman: number;
  allowCustomUsername?: boolean;
  prePurchaseNotice?: string | null;
}

function buildTgLink(handle: string): string | null {
  const clean = handle.trim().replace(/^@/, '');
  if (!clean) return null;
  return /^\d+$/.test(clean) ? `tg://user?id=${clean}` : `https://t.me/${clean}`;
}

function getAlignedPresets(presets: number[], min: number, max: number, step: number): number[] {
  return presets.filter((val) => val >= min && val <= max && (val - min) % Math.max(1, step) === 0);
}

function FaqAccordion(props: {
  items: FaqItem[];
  title: string;
  intro: string;
  emptyLabel: string;
  loc: string;
}) {
  return (
    <Card>
      <strong>{props.title}</strong>
      {props.items.length === 0 ? (
        <span class="muted">{props.emptyLabel}</span>
      ) : (
        <>
          <span class="muted">{props.intro}</span>
          <div class="stack-sm">
            {props.items.map((item, idx) => (
              <details key={item.id} class="card faq-details">
                <summary class="faq-summary">
                  <span>
                    {formatFaNumber(idx + 1, props.loc)}. {item.question}
                  </span>
                </summary>
                <p class="faq-answer">{item.answer}</p>
              </details>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

export function CustomPackageBuilder(props: {
  product: CatalogProduct;
  copy: BootstrapPayload['copy'];
  customDays: number;
  customGb: number;
  liveQuote: PricedSelection | null;
  quoteBusy: boolean;
  renewBlockedByAck: boolean;
  onChangeDays: (days: number) => void;
  onChangeGb: (gb: number) => void;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const { product, copy } = props;
  const loc = copy.locale;
  const gbCost = props.customGb * product.customPricePerGbToman;
  const daysCost = props.customDays * product.customPricePerDayToman;
  const dayPresets = getAlignedPresets([15, 30, 60, 90], product.minDays, product.maxDays, product.daysStep);
  const gbPresets = getAlignedPresets([10, 20, 50, 100, 200], product.minGb, product.maxGb, product.gbStep);

  return (
    <Card>
      <strong>
        {product.name} — {copy.actions.customPackageMode}
      </strong>
      <div class="stack-sm">
        <label class="muted">
          {copy.labels.customDays} ({formatFaNumber(product.minDays, loc)} -{' '}
          {formatFaNumber(product.maxDays, loc)} {copy.labels.days}
          {product.daysStep > 1 ? ` • ${copy.labels.stepHint} ${formatFaNumber(product.daysStep, loc)}` : ''})
        </label>
        <input
          class="range-input"
          type="range"
          min={product.minDays}
          max={product.maxDays}
          step={product.daysStep}
          value={props.customDays}
          onInput={(e) => props.onChangeDays(Number((e.target as HTMLInputElement).value))}
        />
        {dayPresets.length > 0 && (
          <div class="flex-wrap">
            {dayPresets.map((d) => (
              <Button key={d} small primary={props.customDays === d} onClick={() => props.onChangeDays(d)}>
                {formatFaNumber(d, loc)} {copy.labels.days}
              </Button>
            ))}
          </div>
        )}
        <input
          class="input num"
          type="number"
          min={product.minDays}
          max={product.maxDays}
          step={product.daysStep}
          value={props.customDays}
          onInput={(e) => props.onChangeDays(Number((e.target as HTMLInputElement).value))}
        />
      </div>

      <div class="stack-sm">
        <label class="muted">
          {copy.labels.customGb} ({formatFaNumber(product.minGb, loc)} -{' '}
          {formatFaNumber(product.maxGb, loc)} {copy.labels.gb}
          {product.gbStep > 1 ? ` • ${copy.labels.stepHint} ${formatFaNumber(product.gbStep, loc)}` : ''})
        </label>
        <input
          class="range-input"
          type="range"
          min={product.minGb}
          max={product.maxGb}
          step={product.gbStep}
          value={props.customGb}
          onInput={(e) => props.onChangeGb(Number((e.target as HTMLInputElement).value))}
        />
        {gbPresets.length > 0 && (
          <div class="flex-wrap">
            {gbPresets.map((g) => (
              <Button key={g} small primary={props.customGb === g} onClick={() => props.onChangeGb(g)}>
                {formatFaNumber(g, loc)} {copy.labels.gb}
              </Button>
            ))}
          </div>
        )}
        <input
          class="input num"
          type="number"
          min={product.minGb}
          max={product.maxGb}
          step={product.gbStep}
          value={props.customGb}
          onInput={(e) => props.onChangeGb(Number((e.target as HTMLInputElement).value))}
        />
      </div>

      {props.liveQuote && (
        <div class="breakdown-box">
          <strong>{copy.labels.breakdownTitle}</strong>
          <div class="row-between muted num">
            <span>
              {formatFaNumber(props.liveQuote.gb, loc)} {copy.labels.gb} ×{' '}
              {formatFaNumber(product.customPricePerGbToman, loc)}
            </span>
            <span>
              {formatFaNumber(gbCost, loc)} {copy.labels.toman}
            </span>
          </div>
          <div class="row-between muted num">
            <span>
              {formatFaNumber(props.liveQuote.days, loc)} {copy.labels.days} ×{' '}
              {formatFaNumber(product.customPricePerDayToman, loc)}
            </span>
            <span>
              {formatFaNumber(daysCost, loc)} {copy.labels.toman}
            </span>
          </div>
          <div class="row-between item-divider">
            <strong>{copy.labels.amountToPay}</strong>
            <strong class="num">
              {formatFaNumber(props.liveQuote.amountToman, loc)} {copy.labels.toman}
            </strong>
          </div>
        </div>
      )}

      <Button
        primary
        disabled={props.quoteBusy || !props.liveQuote || props.renewBlockedByAck}
        onClick={props.onConfirm}
      >
        {copy.actions.confirmContinue}
      </Button>
      <Button small onClick={props.onBack}>
        {copy.actions.back}
      </Button>
    </Card>
  );
}

export function CardReceiptForm(props: {
  purpose: 'wallet_topup' | 'order_payment';
  copy: BootstrapPayload['copy'];
  config: BootstrapPayload['config'];
  amountToman?: number;
  initialTopupAmount?: number;
  prePurchaseNotice?: string | null;
  disabled?: boolean;
  onSubmitPrepared: (form: FormData) => Promise<void>;
}) {
  const { copy, config } = props;
  const loc = copy.locale;
  const [topupAmount, setTopupAmount] = useState(
    String(props.initialTopupAmount && props.initialTopupAmount > 0 ? props.initialTopupAmount : 200000),
  );
  const [refCode, setRefCode] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [ticketCard, setTicketCard] = useState<{
    loaded: boolean;
    cardAvailable: boolean;
    cardNumber: string | null;
    cardHolder: string | null;
    snapshotToken: string | null;
    cardlessMessage?: string;
  }>({
    loaded: false,
    cardAvailable: false,
    cardNumber: null,
    cardHolder: null,
    snapshotToken: null,
  });

  useEffect(() => {
    if (props.initialTopupAmount && props.initialTopupAmount > 0) {
      setTopupAmount(String(props.initialTopupAmount));
    }
  }, [props.initialTopupAmount]);

  useEffect(() => {
    let active = true;
    void miniappApi
      .requestCardTicket()
      .then((res) => {
        if (active) {
          setTicketCard({
            loaded: true,
            cardAvailable: res.cardAvailable,
            cardNumber: res.cardNumber,
            cardHolder: res.cardHolder,
            snapshotToken: res.snapshotToken,
            cardlessMessage: res.cardlessMessage,
          });
        }
      })
      .catch(() => {
        if (active) {
          setTicketCard((prev) => ({ ...prev, loaded: true, cardAvailable: false }));
        }
      });
    return () => {
      active = false;
    };
  }, [props.purpose, props.amountToman]);

  const supportUrl = buildTgLink(config.supportTelegram);

  const handleSubmit = async () => {
    if (!receiptFile) return;
    setCompressing(true);
    try {
      const prepared = await resizeReceiptImage(receiptFile, 1600, 0.78);
      const form = new FormData();
      form.set('purpose', props.purpose);
      form.set('image', prepared);
      if (ticketCard.snapshotToken) {
        form.set('snapshotToken', ticketCard.snapshotToken);
      }
      if (refCode.trim()) form.set('referenceCode', refCode.trim());
      if (props.purpose === 'wallet_topup') {
        form.set('amountToman', topupAmount.trim());
      }
      await props.onSubmitPrepared(form);
      setReceiptFile(null);
      setRefCode('');
    } finally {
      setCompressing(false);
    }
  };

  return (
    <Card>
      {props.purpose === 'order_payment' && props.amountToman !== undefined && (
        <div class="row-between">
          <span class="muted">{copy.labels.amountToPay}</span>
          <strong class="num">
            {formatFaNumber(props.amountToman, loc)} {copy.labels.toman}
          </strong>
        </div>
      )}

      {props.purpose === 'order_payment' && props.prePurchaseNotice?.trim() && (
        <div class="badge badge-warn banner stack-xs">
          <strong>{copy.labels.prePurchaseNoticeTitle}</strong>
          <span>{props.prePurchaseNotice}</span>
        </div>
      )}

      {!ticketCard.loaded ? (
        <span class="muted">{copy.labels.loadingPaymentInfo}</span>
      ) : ticketCard.cardAvailable && ticketCard.cardNumber ? (
        <>
          <p class="muted m0 pre-line">{copy.texts.cardInstructions}</p>
          <p class="muted m0">{copy.texts.cardSubmitReceiptHint}</p>
          <div class="row-between">
            <span class="muted">{copy.labels.cardHolder}</span>
            <strong>{ticketCard.cardHolder ?? '—'}</strong>
          </div>
          <CopyField
            value={ticketCard.cardNumber}
            copyLabel={copy.actions.copyText || copy.actions.copyLink}
            copiedLabel={copy.actions.copied}
          />
        </>
      ) : (
        <div class="stack-sm">
          <div class="badge badge-warn banner">
            {ticketCard.cardlessMessage ?? copy.texts.supportMessage}
          </div>
          {supportUrl && (
            <a class="btn" href={supportUrl} target="_blank" rel="noreferrer">
              {copy.actions.support}
            </a>
          )}
        </div>
      )}

      {props.purpose === 'wallet_topup' && (
        <div class="stack-sm">
          {Array.isArray(config.walletTopupPresets) && config.walletTopupPresets.length > 0 && (
            <div class="flex-wrap">
              {config.walletTopupPresets.map((amt) => (
                <Button
                  key={amt}
                  small
                  primary={Number(topupAmount) === amt}
                  onClick={() => setTopupAmount(String(amt))}
                >
                  {formatFaNumber(amt, loc)} {copy.labels.toman}
                </Button>
              ))}
            </div>
          )}
          <input
            class="input num"
            type="number"
            min={config.walletMinTopupToman ?? 10000}
            step="1000"
            value={topupAmount}
            onInput={(e) => setTopupAmount((e.target as HTMLInputElement).value)}
          />
          <span class="muted num">
            {copy.labels.minTopupPrefix}: {formatFaNumber(config.walletMinTopupToman ?? 10000, loc)}{' '}
            {copy.labels.toman}
          </span>
        </div>
      )}
      <input
        class="input"
        placeholder={copy.labels.referenceCodeOptional}
        value={refCode}
        onInput={(e) => setRefCode((e.target as HTMLInputElement).value)}
      />
      <label class="file-picker">
        <span>{copy.labels.receiptPhoto}</span>
        <span class="muted num">{receiptFile ? receiptFile.name : copy.labels.chooseImageFile}</span>
        <input
          class="sr-only-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => setReceiptFile((e.target as HTMLInputElement).files?.[0] ?? null)}
        />
      </label>
      <Button
        primary
        disabled={
          Boolean(props.disabled) ||
          compressing ||
          !receiptFile ||
          (props.purpose === 'wallet_topup' &&
            Number(topupAmount) < (config.walletMinTopupToman ?? 10000))
        }
        onClick={handleSubmit}
      >
        {props.purpose === 'wallet_topup' ? copy.actions.topupWallet : copy.actions.submitReceipt}
      </Button>
    </Card>
  );
}

export function SecondaryViews(props: {
  tab: SecondaryTab;
  data: BootstrapPayload;
  busy: boolean;
  subs: Awaited<ReturnType<typeof miniappApi.getSubscriptions>>['subscriptions'];
  walletTxs: Awaited<ReturnType<typeof miniappApi.getWallet>>['transactions'];
  historyData?: Awaited<ReturnType<typeof miniappApi.getHistory>> | null;
  appsData: Awaited<ReturnType<typeof miniappApi.getApps>>['apps'] | null;
  guidesData: Awaited<ReturnType<typeof miniappApi.getGuides>>['guides'] | null;
  renewSubId: number | null;
  renewWarning: string | null;
  renewAck: boolean;
  selectedSubId: number | null;
  initialTopupAmount?: number;
  setRenewAck: (ack: boolean) => void;
  onSelectSubId: (id: number | null) => void;
  onNavigateTab?: (tab: 'guides' | 'apps') => void;
  onSelectSubscriptionForRenew: (subId: number) => Promise<void>;
  onStartRenewForSub: (subId: number) => Promise<void>;
  onResetSubscriptionLink?: (subId: number) => Promise<void>;
  onSubmitTopupForm: (form: FormData) => Promise<void>;
  onClaimTrial: (productId?: number, providerKey?: string) => Promise<void>;
  onSendAppToTelegram: (os: OsKey) => Promise<void>;
}) {
  const { copy, user, config, catalog, referral } = props.data;
  const loc = copy.locale;
  const [selectedOs, setSelectedOs] = useState<OsKey>('android');
  const [qrView, setQrView] = useState<{ svg: string; url: string } | null>(null);
  const [subCategory, setSubCategory] = useState<string>('all');
  const [confirmResetSubId, setConfirmResetSubId] = useState<number | null>(null);

  const trialOptions = props.data.trialOptions ?? config.trialOptions ?? [];
  const filteredSubs =
    subCategory === 'all'
      ? props.subs
      : props.subs.filter(
          (s) =>
            String(s.productId ?? '') === subCategory ||
            s.productName === catalog.find((p) => String(p.id) === subCategory)?.name,
        );
  const selectedSub = props.selectedSubId !== null ? props.subs.find((s) => s.id === props.selectedSubId) ?? null : null;

  const statusBadge = (st: string) => {
    if (st === 'active') return <span class="badge badge-ok">{copy.labels.active}</span>;
    if (st === 'on_hold') return <span class="badge badge-warn">{copy.labels.onHold}</span>;
    const labelMap: Record<string, string> = {
      expired: copy.labels.expired,
      limited: copy.labels.limited,
      disabled: copy.labels.disabled,
    };
    return <span class="badge badge-err">{labelMap[st] ?? st}</span>;
  };

  return (
    <>
      {props.tab === 'renew' && (
        <>
          {props.renewSubId === null && (
            <Card>
              <strong>{copy.actions.renewSubscription}</strong>
              {props.subs.filter((s) => !s.isTrial).length === 0 ? (
                <span class="muted">{copy.labels.noSubscriptions}</span>
              ) : (
                props.subs
                  .filter((s) => !s.isTrial)
                  .map((s) => (
                    <Button
                      key={s.id}
                      disabled={props.busy}
                      onClick={() => props.onSelectSubscriptionForRenew(s.id)}
                    >
                      {s.label} (<bdi dir="ltr">{s.upstreamId}</bdi>)
                    </Button>
                  ))
              )}
            </Card>
          )}

          {props.renewSubId !== null && props.renewWarning && (
            <Card>
              <div class="badge badge-warn banner">{props.renewWarning}</div>
              <label class="check-row">
                <input
                  type="checkbox"
                  checked={props.renewAck}
                  onChange={(e) => props.setRenewAck((e.target as HTMLInputElement).checked)}
                />
                <span>{copy.labels.replacementWarningAck}</span>
              </label>
            </Card>
          )}
        </>
      )}

      {props.tab === 'wallet' && (
        <>
          <Card>
            <div class="row-between">
              <span class="muted">{copy.labels.balance}</span>
              <strong class="num">
                {formatFaNumber(user.walletBalance, loc)} {copy.labels.toman}
              </strong>
            </div>
          </Card>

          <CardReceiptForm
            purpose="wallet_topup"
            copy={copy}
            config={config}
            initialTopupAmount={props.initialTopupAmount}
            disabled={props.busy}
            onSubmitPrepared={props.onSubmitTopupForm}
          />

          <Card>
            <strong>{copy.labels.transactions}</strong>
            {props.walletTxs.map((tx) => (
              <div key={tx.id} class="row-between item-divider">
                <div>
                  <div>{tx.note ?? tx.type}</div>
                  <div class="muted num">{formatJalali(tx.createdAt, loc)}</div>
                </div>
                <strong class="num">
                  {tx.amountToman > 0 ? '+' : ''}
                  {formatFaNumber(tx.amountToman, loc)}
                </strong>
              </div>
            ))}
          </Card>

          <Card>
            <strong>{copy.labels.orderHistoryTitle}</strong>
            {!props.historyData ||
            (props.historyData.orders.length === 0 && props.historyData.receipts.length === 0) ? (
              <span class="muted">{copy.labels.historyEmpty}</span>
            ) : (
              <>
                {props.historyData.orders.slice(0, 8).map((o) => {
                  const typeLabel =
                    o.orderType === 'renew'
                      ? copy.labels.orderTypeRenew
                      : o.orderType === 'trial'
                        ? copy.labels.orderTypeTrial
                        : copy.labels.orderTypePurchase;
                  const statusText =
                    o.status === 'completed'
                      ? copy.labels.statusCompleted
                      : o.status === 'refunded'
                        ? copy.labels.statusRefunded
                        : o.status === 'paid_provisioning_failed'
                          ? copy.labels.statusFailed
                          : o.status === 'awaiting_receipt'
                            ? copy.labels.statusPending
                            : copy.labels.statusProcessing;
                  const badgeCls =
                    o.status === 'completed'
                      ? 'badge-ok'
                      : o.status === 'paid_provisioning_failed'
                        ? 'badge-err'
                        : 'badge-warn';
                  return (
                    <div key={`ord-${o.id}`} class="row-between item-divider">
                      <div class="stack-xs">
                        <span>
                          #<bdi dir="ltr">{o.id}</bdi> • {typeLabel}
                        </span>
                        <span class="muted num">
                          {formatJalali(o.createdAt, loc)}
                          {o.requestedGb ? ` • ${formatFaNumber(o.requestedGb, loc)} ${copy.labels.gb}` : ''}
                        </span>
                      </div>
                      <div class="stack-xs">
                        <span class={`badge ${badgeCls}`}>{statusText}</span>
                        {o.amountToman > 0 && (
                          <span class="muted num">
                            {formatFaNumber(o.amountToman, loc)} {copy.labels.toman}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                {props.historyData.receipts.slice(0, 6).map((r) => {
                  const rLabel =
                    r.purpose === 'wallet_topup'
                      ? copy.labels.orderTypeTopup
                      : copy.labels.orderTypePurchase;
                  const rStatus =
                    r.status === 'approved'
                      ? copy.labels.statusApproved
                      : r.status === 'rejected'
                        ? copy.labels.statusRejected
                        : copy.labels.statusPending;
                  const rCls =
                    r.status === 'approved'
                      ? 'badge-ok'
                      : r.status === 'rejected'
                        ? 'badge-err'
                        : 'badge-warn';
                  return (
                    <div key={`rcpt-${r.id}`} class="row-between item-divider">
                      <div class="stack-xs">
                        <span>
                          #<bdi dir="ltr">{r.id}</bdi> • {rLabel}
                        </span>
                        <span class="muted num">{formatJalali(r.createdAt, loc)}</span>
                        {r.rejectionReason && <span class="muted">{r.rejectionReason}</span>}
                      </div>
                      <div class="stack-xs">
                        <span class={`badge ${rCls}`}>{rStatus}</span>
                        <span class="muted num">
                          {formatFaNumber(r.approvedAmountToman ?? r.amountToman, loc)} {copy.labels.toman}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </Card>
        </>
      )}

      {props.tab === 'subs' && (
        <>
          {props.subs.length === 0 ? (
            <Card>
              <span class="muted">{copy.labels.noSubscriptions}</span>
            </Card>
          ) : selectedSub ? (
            (() => {
              const s = selectedSub;
              const usedGb = (s.usedBytes / (1024 * 1024 * 1024)).toFixed(2);
              const totalGb =
                s.totalBytes > 0
                  ? (s.totalBytes / (1024 * 1024 * 1024)).toFixed(1)
                  : copy.labels.unlimitedLabel;
              const remGb =
                s.totalBytes > 0
                  ? (Math.max(0, s.totalBytes - s.usedBytes) / (1024 * 1024 * 1024)).toFixed(1)
                  : null;
              const pct =
                s.totalBytes > 0
                  ? Math.min(100, Math.round((s.usedBytes * 100) / s.totalBytes))
                  : 0;
              const diffMs = s.expiresAtMs ? s.expiresAtMs - Date.now() : null;
              const remDur =
                diffMs === null
                  ? null
                  : diffMs <= 0
                    ? copy.labels.expired
                    : diffMs < 86_400_000
                      ? `${formatFaNumber(Math.max(1, Math.floor(diffMs / 3600_000)), loc)} ${copy.labels.hoursRemainingSuffix}`
                      : `${formatFaNumber(Math.ceil(diffMs / 86_400_000), loc)} ${copy.labels.daysRemainingSuffix}`;
              return (
                <Card>
                  <div class="row-between">
                    <strong>{s.upstreamId || s.label}</strong>
                    {statusBadge(s.status)}
                  </div>
                  <div class="muted">{s.productName ?? s.label}</div>
                  <div class="row-between muted num item-divider">
                    <span>
                      {usedGb} / {totalGb} {s.totalBytes > 0 ? copy.labels.gb : ''}
                      {remGb !== null ? ` (${remGb} ${copy.labels.usageRemainingLabel})` : ''}
                    </span>
                    <span>
                      {s.expiresAtMs ? formatJalali(s.expiresAtMs, loc) : '—'}
                      {remDur ? ` • ${remDur}` : ''}
                    </span>
                  </div>
                  {s.totalBytes > 0 && (
                    <progress
                      class={`usage-progress${pct >= 95 ? ' err' : pct >= 80 ? ' warn' : ''}`}
                      max={100}
                      value={pct}
                    />
                  )}
                  <CopyField
                    value={s.subscriptionUrl}
                    copyLabel={copy.actions.copyLink}
                    copiedLabel={copy.actions.copied}
                  />
                  <div class="grid-2">
                    <Button small onClick={() => setQrView({ svg: s.qrSvg, url: s.subscriptionUrl })}>
                      {copy.actions.showQr}
                    </Button>
                    {!s.isTrial && (
                      <Button
                        small
                        primary
                        disabled={props.busy || Boolean(props.data.maintenance?.enabled || config.maintenanceMode)}
                        onClick={() => props.onStartRenewForSub(s.id)}
                      >
                        {copy.actions.renewSubscription}
                      </Button>
                    )}
                    {!s.isTrial && props.onResetSubscriptionLink && (
                      <Button
                        small
                        disabled={props.busy}
                        onClick={() => setConfirmResetSubId(s.id)}
                      >
                        {copy.actions.resetLink}
                      </Button>
                    )}
                    {props.onNavigateTab && (
                      <>
                        <Button small onClick={() => props.onNavigateTab?.('guides')}>
                          {copy.actions.connectionGuide}
                        </Button>
                        <Button small onClick={() => props.onNavigateTab?.('apps')}>
                          {copy.actions.applications}
                        </Button>
                      </>
                    )}
                  </div>
                  {confirmResetSubId === s.id && props.onResetSubscriptionLink && (
                    <div class="card item-divider">
                      <span class="muted">{copy.labels.confirmResetLink}</span>
                      <div class="grid-2">
                        <Button
                          small
                          primary
                          disabled={props.busy}
                          onClick={async () => {
                            setConfirmResetSubId(null);
                            await props.onResetSubscriptionLink?.(s.id);
                          }}
                        >
                          {copy.actions.confirmContinue}
                        </Button>
                        <Button small onClick={() => setConfirmResetSubId(null)}>
                          {copy.actions.back}
                        </Button>
                      </div>
                    </div>
                  )}
                  <Button
                    small
                    onClick={() => {
                      setConfirmResetSubId(null);
                      props.onSelectSubId(null);
                    }}
                  >
                    {copy.actions.back}
                  </Button>
                </Card>
              );
            })()
          ) : (
            <Card>
              <div class="flex-wrap">
                <Button
                  small
                  primary={subCategory === 'all'}
                  onClick={() => setSubCategory('all')}
                >
                  {copy.labels.allCategories} ({formatFaNumber(props.subs.length, loc)})
                </Button>
                {catalog.map((p) => {
                  const cnt = props.subs.filter(
                    (s) => s.productId === p.id || s.productName === p.name,
                  ).length;
                  return (
                    <Button
                      key={p.id}
                      small
                      primary={subCategory === String(p.id)}
                      onClick={() => setSubCategory(String(p.id))}
                    >
                      {p.name} ({formatFaNumber(cnt, loc)})
                    </Button>
                  );
                })}
              </div>
              <div class="stack-sm item-divider">
                {filteredSubs.map((s) => {
                  const totalGb =
                    s.totalBytes > 0 ? `${(s.totalBytes / (1024 * 1024 * 1024)).toFixed(0)} ${copy.labels.gb}` : '∞';
                  return (
                    <Button
                      key={s.id}
                      onClick={() => props.onSelectSubId(s.id)}
                    >
                      <div class="row-between">
                        <span>{s.upstreamId || s.label}</span>
                        {statusBadge(s.status)}
                      </div>
                    </Button>
                  );
                })}
              </div>
            </Card>
          )}
        </>
      )}

      {props.tab === 'trial' && (
        <Card>
          <strong>{copy.actions.freeTrial}</strong>
          <div class="muted num">
            {formatFaNumber(config.trialVolumeGb, loc)} {copy.labels.gb} •{' '}
            {formatFaNumber(config.trialDurationHours, loc)} {copy.labels.hours}
          </div>
          {!config.trialEnabled ? (
            <span class="muted">{copy.labels.trialDisabled}</span>
          ) : trialOptions.length === 0 ? (
            props.data.hasActiveTrial ? (
              <span class="muted">{copy.labels.trialAlreadyClaimed}</span>
            ) : (
              <Button primary disabled={props.busy} onClick={() => props.onClaimTrial(undefined)}>
                {copy.actions.claimTrial}
              </Button>
            )
          ) : (
            <div class="stack-sm item-divider">
              {trialOptions.map((opt) => (
                <div key={opt.providerKey || String(opt.productId ?? opt.name)} class="row-between item-divider">
                  <div class="stack-xs">
                    <strong>{opt.name}</strong>
                    <span class="muted num">
                      {formatFaNumber(opt.volumeGb, loc)} {copy.labels.gb} •{' '}
                      {formatFaNumber(opt.durationHours, loc)} {copy.labels.hours}
                      {opt.maxClaims > 1 &&
                        ` • ${formatFaNumber(opt.remainingClaims, loc)}/${formatFaNumber(opt.maxClaims, loc)} ${copy.labels.trialQuotaRemaining}`}
                    </span>
                  </div>
                  {opt.claimed ? (
                    <span class="badge badge-ok">{copy.labels.claimedBadge}</span>
                  ) : !opt.available ? (
                    <span class="badge badge-err">{copy.labels.providerStopped}</span>
                  ) : (
                    <Button
                      small
                      primary
                      disabled={props.busy}
                      onClick={() => props.onClaimTrial(opt.productId || undefined, opt.providerKey)}
                    >
                      {copy.actions.claimTrial}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {props.tab === 'referral' && referral && (
        <Card>
          <strong>{copy.actions.referral}</strong>
          <p class="muted m0">{referral.inviteText || copy.texts.referralMessage}</p>
          <div class="stat-grid">
            <div class="stat-box">
              <span class="muted">{copy.labels.referralInvitedLabel}</span>
              <strong class="num">{formatFaNumber(referral.invitedCount, loc)}</strong>
            </div>
            <div class="stat-box">
              <span class="muted">{copy.labels.referralEarnedLabel}</span>
              <strong class="num">
                {formatFaNumber(referral.totalCommissionToman, loc)} {copy.labels.toman}
              </strong>
            </div>
          </div>
          <div class="row-between">
            <span class="muted">{copy.labels.referralCommissionLabel}</span>
            <strong class="num">{formatFaNumber(referral.commissionPercent, loc)}%</strong>
          </div>
          <CopyField
            value={referral.referralLink}
            copyLabel={copy.actions.copyText}
            copiedLabel={copy.actions.copied}
          />
          {referral.referralLink.startsWith('https://') && (
            <a
              class="btn btn-primary"
              href={`https://t.me/share/url?url=${encodeURIComponent(referral.referralLink)}&text=${encodeURIComponent(referral.inviteText || copy.texts.referralMessage)}`}
              target="_blank"
              rel="noreferrer"
            >
              {copy.labels.referralShareBtn}
            </a>
          )}
        </Card>
      )}

      {props.tab === 'apps' && props.appsData && (
        <Card>
          <div class="flex-wrap">
            {OS_LIST.map((os) => (
              <Button
                key={os}
                small
                primary={selectedOs === os}
                onClick={() => setSelectedOs(os)}
              >
                {os.toUpperCase()}
              </Button>
            ))}
          </div>
          {(() => {
            const entry = props.appsData[selectedOs];
            return (
              <>
                <strong>{entry.label}</strong>
                {entry.note && <span class="muted">{entry.note}</span>}
                {entry.deliveryType === 'url' && entry.url && (
                  <a class="btn btn-primary" href={entry.url} target="_blank" rel="noreferrer">
                    {entry.label}
                  </a>
                )}
                {entry.deliveryType === 'telegram_file_id' && entry.fileId && (
                  <Button
                    primary
                    disabled={props.busy}
                    onClick={() => props.onSendAppToTelegram(selectedOs)}
                  >
                    {copy.actions.sendFileToTelegram}
                  </Button>
                )}
              </>
            );
          })()}
        </Card>
      )}

      {props.tab === 'guides' && props.guidesData && (
        <Card>
          <div class="flex-wrap">
            {OS_LIST.map((os) => (
              <Button
                key={os}
                small
                primary={selectedOs === os}
                onClick={() => setSelectedOs(os)}
              >
                {os.toUpperCase()}
              </Button>
            ))}
          </div>
          <strong>{props.guidesData[selectedOs].title}</strong>
          <ol class="guide-list">
            {props.guidesData[selectedOs].steps.map((step, idx) => (
              <li key={idx} class="guide-item">
                {step}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {props.tab === 'faq' && (
        <FaqAccordion
          items={config.faqItems ?? []}
          title={copy.labels.faqTitle || copy.actions.faq}
          intro={copy.texts.faqIntro}
          emptyLabel={copy.labels.faqEmpty}
          loc={loc}
        />
      )}

      {qrView && (
        <QrModal
          svg={qrView.svg}
          url={qrView.url}
          closeLabel={copy.actions.back}
          onClose={() => setQrView(null)}
        />
      )}
    </>
  );
}
