import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminCampaign,
  type AdminProduct,
  type AdminPromoCode,
  type AdminUiCopy,
  type CampaignAudienceType,
} from '../api/client.js';
import { Field, fmtNum, fmtTime, normalizeDigitsInput } from '../components/Field.js';
import { Modal } from '../components/Modal.js';

type FormatAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'pre'
  | 'quote'
  | 'spoiler'
  | 'link'
  | 'clear';

const TAG_MAP: Record<Exclude<FormatAction, 'link' | 'clear'>, string> = {
  bold: 'b',
  italic: 'i',
  underline: 'u',
  strike: 's',
  code: 'code',
  pre: 'pre',
  quote: 'blockquote',
  spoiler: 'tg-spoiler',
};

function sanitizeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^(https?:\/\/|tg:\/\/)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function renderTelegramHtmlNodes(input: string, keyPrefix = 'n'): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let cursor = 0;
  let seq = 0;
  const openRe = /<(b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote|tg-spoiler|a)(\s+[^>]*)?>/gi;

  while (cursor < input.length) {
    openRe.lastIndex = cursor;
    const match = openRe.exec(input);
    if (!match) {
      if (cursor < input.length) {
        out.push(input.slice(cursor));
      }
      break;
    }

    if (match.index > cursor) {
      out.push(input.slice(cursor, match.index));
    }

    const tagName = match[1]!.toLowerCase();
    const attrStr = match[2] ?? '';
    const innerStart = openRe.lastIndex;

    // Find matching close tag respecting simple nesting of same tag
    let depth = 1;
    let searchPos = innerStart;
    let closeStart = -1;
    let closeEnd = -1;
    const stepRe = new RegExp(`<(/?)${tagName}(\\s+[^>]*)?>`, 'gi');
    stepRe.lastIndex = searchPos;
    while (depth > 0) {
      const m = stepRe.exec(input);
      if (!m) break;
      if (m[1] === '/') {
        depth -= 1;
        if (depth === 0) {
          closeStart = m.index;
          closeEnd = stepRe.lastIndex;
          break;
        }
      } else {
        depth += 1;
      }
    }

    if (closeStart === -1) {
      // Unclosed tag: render literally as text and advance past `<`
      out.push(input[match.index]!);
      cursor = match.index + 1;
      continue;
    }

    const innerText = input.slice(innerStart, closeStart);
    const children = renderTelegramHtmlNodes(innerText, `${keyPrefix}-${seq}`);
    const k = `${keyPrefix}-${seq++}`;

    if (tagName === 'b' || tagName === 'strong') {
      out.push(<strong key={k} class="tg-b">{children}</strong>);
    } else if (tagName === 'i' || tagName === 'em') {
      out.push(<em key={k} class="tg-i">{children}</em>);
    } else if (tagName === 'u' || tagName === 'ins') {
      out.push(<span key={k} class="tg-u">{children}</span>);
    } else if (tagName === 's' || tagName === 'strike' || tagName === 'del') {
      out.push(<span key={k} class="tg-s">{children}</span>);
    } else if (tagName === 'code') {
      out.push(<code key={k} class="tg-code">{children}</code>);
    } else if (tagName === 'pre') {
      out.push(<pre key={k} class="tg-pre">{children}</pre>);
    } else if (tagName === 'blockquote') {
      out.push(<blockquote key={k} class="tg-quote">{children}</blockquote>);
    } else if (tagName === 'tg-spoiler') {
      out.push(<span key={k} class="tg-spoiler">{children}</span>);
    } else if (tagName === 'a') {
      const hrefMatch = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrStr);
      const safeUrl = sanitizeHref(hrefMatch?.[1] ?? hrefMatch?.[2] ?? '');
      if (safeUrl) {
        out.push(
          <a key={k} class="tg-link" href={safeUrl} target="_blank" rel="noopener noreferrer">
            {children}
          </a>,
        );
      } else {
        out.push(<span key={k}>{children}</span>);
      }
    }

    cursor = closeEnd;
  }

  return out;
}

function parseUserIdsCsv(raw: string): number[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => Number(normalizeDigitsInput(s)))
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function MarketingTab(props: {
  uiCopy: AdminUiCopy;
  promos: AdminPromoCode[];
  campaigns: AdminCampaign[];
  targetCounts: {
    all: number;
    active_subs: number;
    no_orders: number;
    trial_no_purchase?: number;
    has_wallet_balance?: number;
    expiring_soon_3d?: number;
    expired_subs?: number;
  };
  products: AdminProduct[];
  busyKey: string | null;
  onRunAction: (key: string, fn: () => Promise<void>, successMsg?: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { uiCopy } = props;
  const mk = uiCopy.marketing;
  const loc = uiCopy.locale;
  const [subtab, setSubtab] = useState<'promos' | 'campaigns'>('promos');

  // Create Promo state
  const [code, setCode] = useState('');
  const [discountType, setDiscountType] = useState<'percent' | 'fixed_toman'>('percent');
  const [discountValue, setDiscountValue] = useState('20');
  const [maxDiscountToman, setMaxDiscountToman] = useState('0');
  const [minOrderToman, setMinOrderToman] = useState('0');
  const [maxTotalUses, setMaxTotalUses] = useState('0');
  const [maxUsesPerUser, setMaxUsesPerUser] = useState('1');
  const [appliesToProductId, setAppliesToProductId] = useState('');
  const [appliesToFlow, setAppliesToFlow] = useState<'all' | 'new' | 'renewal'>('all');
  const [firstOrderOnly, setFirstOrderOnly] = useState(false);
  const [restrictedUsersRaw, setRestrictedUsersRaw] = useState('');
  const [requiredReferrerRaw, setRequiredReferrerRaw] = useState('');
  const [startsAtDays, setStartsAtDays] = useState('');
  const [expiresDays, setExpiresDays] = useState('');
  const [promoNote, setPromoNote] = useState('');

  // Edit Promo Modal state
  const [editPromo, setEditPromo] = useState<AdminPromoCode | null>(null);
  const [edCode, setEdCode] = useState('');
  const [edType, setEdType] = useState<'percent' | 'fixed_toman'>('percent');
  const [edValue, setEdValue] = useState('0');
  const [edMaxDisc, setEdMaxDisc] = useState('0');
  const [edMinOrder, setEdMinOrder] = useState('0');
  const [edMaxTotal, setEdMaxTotal] = useState('0');
  const [edMaxUser, setEdMaxUser] = useState('1');
  const [edProductId, setEdProductId] = useState('');
  const [edFlow, setEdFlow] = useState<'all' | 'new' | 'renewal'>('all');
  const [edFirstOnly, setEdFirstOnly] = useState(false);
  const [edRestrictedRaw, setEdRestrictedRaw] = useState('');
  const [edReferrerRaw, setEdReferrerRaw] = useState('');
  const [edNote, setEdNote] = useState('');
  const [edStartsDays, setEdStartsDays] = useState('');
  const [edExpiresDays, setEdExpiresDays] = useState('');
  const [edIsActive, setEdIsActive] = useState(true);

  // Campaign HTML Editor state
  const [campTitle, setCampTitle] = useState('');
  const [campMsg, setCampMsg] = useState('');
  const [campAudience, setCampAudience] = useState<CampaignAudienceType>('all');
  const [campCtaType, setCampCtaType] = useState<'none' | 'shop' | 'url'>('none');
  const [campCtaLabel, setCampCtaLabel] = useState(mk.ctaDefaultLabel);
  const [campCtaUrl, setCampCtaUrl] = useState('');
  const msgAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const [contextDock, setContextDock] = useState<{ start: number; end: number } | null>(null);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkPromptRange, setLinkPromptRange] = useState<{ start: number; end: number } | null>(null);

  const openEditModal = (p: AdminPromoCode) => {
    setEditPromo(p);
    setEdCode(p.code);
    setEdType(p.discountType);
    setEdValue(String(p.discountValue));
    setEdMaxDisc(String(p.maxDiscountToman));
    setEdMinOrder(String(p.minOrderToman));
    setEdMaxTotal(String(p.maxTotalUses));
    setEdMaxUser(String(p.maxUsesPerUser));
    setEdProductId(p.appliesToProductId ? String(p.appliesToProductId) : '');
    setEdFlow(p.appliesToFlow ?? 'all');
    setEdFirstOnly(Boolean(p.firstOrderOnly));
    setEdRestrictedRaw((p.restrictedUserIds ?? []).join(','));
    setEdReferrerRaw(p.requiredReferrerUserId ? String(p.requiredReferrerUserId) : '');
    setEdNote(p.note ?? '');
    setEdStartsDays('');
    setEdExpiresDays('');
    setEdIsActive(Boolean(p.isActive));
  };

  const applyHtmlFormat = (
    action: FormatAction,
    explicitRange?: { start: number; end: number },
    explicitHref?: string,
  ) => {
    const el = msgAreaRef.current;
    const start = explicitRange?.start ?? el?.selectionStart ?? campMsg.length;
    const end = explicitRange?.end ?? el?.selectionEnd ?? campMsg.length;
    const before = campMsg.slice(0, start);
    const selected = campMsg.slice(start, end);
    const after = campMsg.slice(end);

    if (action === 'link' && !explicitHref) {
      setLinkPromptRange({ start, end });
      setLinkUrlInput('https://');
      return;
    }

    let replaced = selected;
    if (action === 'clear') {
      replaced = selected.replace(/<\/?(b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote|tg-spoiler|a)(\s+[^>]*)?>/gi, '');
    } else if (action === 'link') {
      const safe = sanitizeHref(explicitHref ?? '');
      if (!safe) return;
      const body = selected || safe;
      replaced = `<a href="${safe}">${body}</a>`;
    } else {
      const tag = TAG_MAP[action];
      replaced = `<${tag}>${selected}</${tag}>`;
    }

    const next = before + replaced + after;
    setCampMsg(next);
    setContextDock(null);
    setLinkPromptRange(null);

    window.setTimeout(() => {
      if (msgAreaRef.current) {
        msgAreaRef.current.focus();
        msgAreaRef.current.setSelectionRange(start, start + replaced.length);
      }
    }, 0);
  };

  const formatButtons: Array<{ key: FormatAction; label: string }> = [
    { key: 'bold', label: mk.htmlFormats.bold },
    { key: 'italic', label: mk.htmlFormats.italic },
    { key: 'underline', label: mk.htmlFormats.underline },
    { key: 'strike', label: mk.htmlFormats.strike },
    { key: 'code', label: mk.htmlFormats.code },
    { key: 'pre', label: mk.htmlFormats.pre },
    { key: 'quote', label: mk.htmlFormats.quote },
    { key: 'spoiler', label: mk.htmlFormats.spoiler },
    { key: 'link', label: mk.htmlFormats.link },
    { key: 'clear', label: mk.htmlFormats.clear },
  ];

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{uiCopy.tabs.marketing}</h2>
          <p>{mk.promoCodeTip}</p>
        </div>
      </div>

      <section class="stack-md">
      <div class="subtabs">
        <button
          type="button"
          class={`btn ${subtab === 'promos' ? 'btn-primary' : ''}`}
          onClick={() => setSubtab('promos')}
        >
          {mk.subtabPromos} ({fmtNum(props.promos.length, loc)})
        </button>
        <button
          type="button"
          class={`btn ${subtab === 'campaigns' ? 'btn-primary' : ''}`}
          onClick={() => setSubtab('campaigns')}
        >
          {mk.subtabCampaigns} ({fmtNum(props.campaigns.length, loc)})
        </button>
      </div>

      {subtab === 'promos' && (
        <div class="stack-md">
          <div class="card stack-sm">
            <strong>{mk.createPromoTitle}</strong>
            <div class="grid grid-3">
              <Field label={mk.promoCodeLabel} tip={mk.promoCodeTip}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={code}
                  onInput={(e) => setCode((e.target as HTMLInputElement).value.toUpperCase())}
                />
              </Field>
              <Field label={mk.discountTypeLabel} tip={mk.discountTypeTip}>
                <select
                  class="select"
                  value={discountType}
                  onChange={(e) =>
                    setDiscountType((e.target as HTMLSelectElement).value as 'percent' | 'fixed_toman')
                  }
                >
                  <option value="percent">{mk.typePercent}</option>
                  <option value="fixed_toman">{mk.typeFixed}</option>
                </select>
              </Field>
              <Field label={mk.discountValueLabel} tip={mk.discountValueTip}>
                <input
                  class="input"
                  dir="ltr"
                  value={discountValue}
                  onInput={(e) => setDiscountValue((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxDiscountLabel} tip={mk.maxDiscountTip}>
                <input
                  class="input"
                  dir="ltr"
                  value={maxDiscountToman}
                  onInput={(e) => setMaxDiscountToman((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.minOrderLabel} tip={mk.minOrderTip}>
                <input
                  class="input"
                  dir="ltr"
                  value={minOrderToman}
                  onInput={(e) => setMinOrderToman((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxTotalLabel} tip={mk.maxTotalTip}>
                <input
                  class="input"
                  dir="ltr"
                  value={maxTotalUses}
                  onInput={(e) => setMaxTotalUses((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxUserLabel} tip={mk.maxUserTip}>
                <input
                  class="input"
                  dir="ltr"
                  value={maxUsesPerUser}
                  onInput={(e) => setMaxUsesPerUser((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.productScopeLabel} tip={mk.productScopeTip}>
                <select
                  class="select"
                  value={appliesToProductId}
                  onChange={(e) => setAppliesToProductId((e.target as HTMLSelectElement).value)}
                >
                  <option value="">{mk.allProductsOpt}</option>
                  {props.products.map((pr) => (
                    <option key={pr.id} value={String(pr.id)}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={mk.flowScopeLabel}>
                <select
                  class="select"
                  value={appliesToFlow}
                  onChange={(e) =>
                    setAppliesToFlow((e.target as HTMLSelectElement).value as 'all' | 'new' | 'renewal')
                  }
                >
                  <option value="all">{mk.flowAll}</option>
                  <option value="new">{mk.flowNew}</option>
                  <option value="renewal">{mk.flowRenewal}</option>
                </select>
              </Field>
              <Field label={mk.restrictedUsersLabel} tip={mk.restrictedUsersTip}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  placeholder="123456, 789012"
                  value={restrictedUsersRaw}
                  onInput={(e) => setRestrictedUsersRaw((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.requiredReferrerLabel} tip={mk.requiredReferrerTip}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  placeholder={mk.optionalPlaceholder}
                  value={requiredReferrerRaw}
                  onInput={(e) => setRequiredReferrerRaw((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.startsAtDaysLabel}>
                <input
                  class="input"
                  dir="ltr"
                  placeholder={mk.optionalPlaceholder}
                  value={startsAtDays}
                  onInput={(e) => setStartsAtDays((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.expiresDaysLabel} tip={mk.expiresDaysTip}>
                <input
                  class="input"
                  dir="ltr"
                  placeholder={mk.optionalPlaceholder}
                  value={expiresDays}
                  onInput={(e) => setExpiresDays((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.promoNoteLabel}>
                <input
                  class="input"
                  value={promoNote}
                  onInput={(e) => setPromoNote((e.target as HTMLInputElement).value)}
                />
              </Field>
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={firstOrderOnly}
                  onChange={(e) => setFirstOrderOnly((e.target as HTMLInputElement).checked)}
                />
                <span>{mk.firstOrderOnlyLabel}</span>
              </label>
            </div>
            <div>
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null || !code.trim()}
                onClick={() =>
                  void props.onRunAction(
                    'promo-create',
                    async () => {
                      const sDays = Number(normalizeDigitsInput(startsAtDays));
                      const eDays = Number(normalizeDigitsInput(expiresDays));
                      const refId = Number(normalizeDigitsInput(requiredReferrerRaw));
                      await adminApi.createPromo({
                        code: code.trim(),
                        discountType,
                        discountValue: Number(normalizeDigitsInput(discountValue)) || 0,
                        maxDiscountToman: Number(normalizeDigitsInput(maxDiscountToman)) || 0,
                        minOrderToman: Number(normalizeDigitsInput(minOrderToman)) || 0,
                        maxTotalUses: Number(normalizeDigitsInput(maxTotalUses)) || 0,
                        maxUsesPerUser: Number(normalizeDigitsInput(maxUsesPerUser)) || 1,
                        appliesToProductId: appliesToProductId ? Number(appliesToProductId) : null,
                        appliesToFlow,
                        firstOrderOnly,
                        restrictedUserIds: parseUserIdsCsv(restrictedUsersRaw),
                        requiredReferrerUserId: Number.isInteger(refId) && refId > 0 ? refId : null,
                        startsAt: Number.isFinite(sDays) && sDays > 0 ? Date.now() + sDays * 3600_000 : null,
                        expiresAt: Number.isFinite(eDays) && eDays > 0 ? Date.now() + eDays * 86400_000 : null,
                        note: promoNote.trim() || null,
                      });
                      setCode('');
                      setRestrictedUsersRaw('');
                      setRequiredReferrerRaw('');
                      setPromoNote('');
                      await props.onReload();
                    },
                    uiCopy.statusFeedback.savedOk,
                  )
                }
              >
                {mk.createPromoBtn}
              </button>
            </div>
          </div>

          <div class="card stack-sm">
            <strong>{mk.promoListTitle}</strong>
            <div class="table-scroll">
              <table class="table">
                <thead>
                  <tr>
                    <th>{mk.colCode}</th>
                    <th>{mk.colValue}</th>
                    <th>{mk.colUsage}</th>
                    <th>{mk.restrictionsCol}</th>
                    <th>{mk.colTotalDiscount}</th>
                    <th>{mk.colStatus}</th>
                    <th>{mk.colActions}</th>
                  </tr>
                </thead>
                <tbody>
                  {props.promos.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <div class="empty-box">{mk.emptyPromos}</div>
                      </td>
                    </tr>
                  )}
                  {props.promos.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <bdi dir="ltr" class="ltr-code">{p.code}</bdi>
                      </td>
                      <td class="num">
                        {p.discountType === 'percent'
                          ? `${p.discountValue}%`
                          : `${fmtNum(p.discountValue, loc)} ${uiCopy.toman}`}
                      </td>
                      <td class="num">
                        <bdi dir="ltr">
                          {`${fmtNum(p.usedCount, loc)} / ${p.maxTotalUses > 0 ? fmtNum(p.maxTotalUses, loc) : '∞'}`}
                        </bdi>
                      </td>
                      <td>
                        <div class="row-wrap muted">
                          {p.appliesToFlow && p.appliesToFlow !== 'all' && (
                            <span class="badge">
                              {p.appliesToFlow === 'new' ? mk.flowNew : mk.flowRenewal}
                            </span>
                          )}
                          {p.firstOrderOnly && <span class="badge">{mk.firstOrderOnlyLabel}</span>}
                          {p.restrictedUserIds && p.restrictedUserIds.length > 0 && (
                            <span class="badge ltr-code">{`users:${p.restrictedUserIds.length}`}</span>
                          )}
                          {p.requiredReferrerUserId && (
                            <span class="badge ltr-code">{`ref:${p.requiredReferrerUserId}`}</span>
                          )}
                          {p.note && <span>{p.note}</span>}
                        </div>
                      </td>
                      <td class="num">{`${fmtNum(p.totalDiscountGrantedToman, loc)} ${uiCopy.toman}`}</td>
                      <td>
                        <span class={`badge ${p.isActive ? 'badge-ok' : 'badge-warn'}`}>
                          {p.isActive ? mk.activeBadge : mk.inactiveBadge}
                        </span>
                      </td>
                      <td>
                        <div class="row-wrap">
                          <button type="button" class="btn btn-sm" onClick={() => openEditModal(p)}>
                            {uiCopy.common.edit}
                          </button>
                          <button
                            type="button"
                            class="btn btn-sm"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `promo-tog-${p.id}`,
                                async () => {
                                  await adminApi.togglePromo(p.id, !p.isActive);
                                  await props.onReload();
                                },
                                uiCopy.statusFeedback.savedOk,
                              )
                            }
                          >
                            {p.isActive ? mk.disableBtn : mk.enableBtn}
                          </button>
                          <button
                            type="button"
                            class="btn btn-sm btn-danger"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `promo-del-${p.id}`,
                                async () => {
                                  await adminApi.deletePromo(p.id);
                                  await props.onReload();
                                },
                                uiCopy.statusFeedback.actionOk,
                              )
                            }
                          >
                            {mk.deleteBtn}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subtab === 'campaigns' && (
        <div class="stack-md">
          <div class="card stack-sm">
            <strong>{mk.campaignCreateTitle}</strong>
            <div class="grid grid-2">
              <Field label={mk.campTitleLabel} tip={mk.campTitleTip}>
                <input
                  class="input"
                  placeholder={mk.campTitlePlaceholder}
                  value={campTitle}
                  onInput={(e) => setCampTitle((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.audienceLabel} tip={mk.audienceTip}>
                <select
                  class="select"
                  value={campAudience}
                  onChange={(e) =>
                    setCampAudience((e.target as HTMLSelectElement).value as CampaignAudienceType)
                  }
                >
                  <option value="all">{`${mk.audAll} (${fmtNum(props.targetCounts.all, loc)})`}</option>
                  <option value="active_subs">{`${mk.audActive} (${fmtNum(props.targetCounts.active_subs, loc)})`}</option>
                  <option value="no_orders">{`${mk.audNoOrders} (${fmtNum(props.targetCounts.no_orders, loc)})`}</option>
                  <option value="trial_no_purchase">{`${mk.audTrialNoPurchase} (${fmtNum(props.targetCounts.trial_no_purchase ?? 0, loc)})`}</option>
                  <option value="has_wallet_balance">{`${mk.audHasWalletBalance} (${fmtNum(props.targetCounts.has_wallet_balance ?? 0, loc)})`}</option>
                  <option value="expiring_soon_3d">{`${mk.audExpiringSoon3d} (${fmtNum(props.targetCounts.expiring_soon_3d ?? 0, loc)})`}</option>
                  <option value="expired_subs">{`${mk.audExpiredSubs} (${fmtNum(props.targetCounts.expired_subs ?? 0, loc)})`}</option>
                </select>
              </Field>
              <Field label={mk.ctaTypeLabel} tip={mk.ctaTypeTip}>
                <select
                  class="select"
                  value={campCtaType}
                  onChange={(e) =>
                    setCampCtaType((e.target as HTMLSelectElement).value as 'none' | 'shop' | 'url')
                  }
                >
                  <option value="none">{mk.ctaNone}</option>
                  <option value="shop">{mk.ctaShop}</option>
                  <option value="url">{mk.ctaUrl}</option>
                </select>
              </Field>
              {campCtaType !== 'none' && (
                <Field label={mk.ctaLabelField} tip={mk.ctaLabelTip}>
                  <input
                    class="input"
                    value={campCtaLabel}
                    onInput={(e) => setCampCtaLabel((e.target as HTMLInputElement).value)}
                  />
                </Field>
              )}
              {campCtaType === 'url' && (
                <Field label={mk.ctaUrlField} tip={mk.ctaUrlTip}>
                  <input
                    class="input"
                    dir="ltr"
                    value={campCtaUrl}
                    onInput={(e) => setCampCtaUrl((e.target as HTMLInputElement).value)}
                  />
                </Field>
              )}
            </div>

            <div class="html-editor-wrap">
              <div class="row-between">
                <span class="field-label muted">{mk.campMsgLabel}</span>
                <span class="muted">{mk.htmlToolbarHint}</span>
              </div>

              <div class="row-wrap">
                {formatButtons.map((btn) => (
                  <button
                    key={btn.key}
                    type="button"
                    class="btn btn-sm"
                    onClick={() => applyHtmlFormat(btn.key)}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>

              <textarea
                ref={msgAreaRef}
                class="textarea"
                rows={6}
                value={campMsg}
                onInput={(e) => {
                  setCampMsg((e.target as HTMLTextAreaElement).value);
                  setContextDock(null);
                }}
                onContextMenu={(e) => {
                  const el = e.currentTarget;
                  if (el.selectionStart !== el.selectionEnd) {
                    e.preventDefault();
                    setContextDock({ start: el.selectionStart, end: el.selectionEnd });
                  } else {
                    setContextDock(null);
                  }
                }}
              />

              {contextDock && (
                <div class="html-context-dock">
                  <div class="row-wrap">
                    {formatButtons.map((btn) => (
                      <button
                        key={btn.key}
                        type="button"
                        class="btn btn-sm btn-primary"
                        onClick={() => applyHtmlFormat(btn.key, contextDock)}
                      >
                        {btn.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setContextDock(null)}
                    >
                      {uiCopy.common.closeModal}
                    </button>
                  </div>
                </div>
              )}

              {linkPromptRange && (
                <div class="bulk-bar">
                  <input
                    type="text"
                    class="input"
                    dir="ltr"
                    placeholder={mk.htmlFormats.linkPrompt}
                    value={linkUrlInput}
                    onInput={(e) => setLinkUrlInput((e.target as HTMLInputElement).value)}
                  />
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      onClick={() => applyHtmlFormat('link', linkPromptRange, linkUrlInput)}
                    >
                      {uiCopy.common.apply}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setLinkPromptRange(null)}
                    >
                      {uiCopy.common.cancel}
                    </button>
                  </div>
                </div>
              )}

              {campMsg.trim() && (
                <div class="stack-xs">
                  <strong class="muted">{mk.htmlPreviewTitle}</strong>
                  <div class="html-preview-bubble">{renderTelegramHtmlNodes(campMsg)}</div>
                </div>
              )}
            </div>

            <div>
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null || !campTitle.trim() || !campMsg.trim()}
                onClick={() =>
                  void props.onRunAction(
                    'camp-launch',
                    async () => {
                      await adminApi.launchCampaign({
                        title: campTitle.trim(),
                        messageText: campMsg.trim(),
                        audience: campAudience,
                        ctaType: campCtaType,
                        ctaLabel: campCtaType !== 'none' ? campCtaLabel.trim() : undefined,
                        ctaUrl: campCtaType === 'url' ? campCtaUrl.trim() : undefined,
                      });
                      setCampTitle('');
                      setCampMsg('');
                      await props.onReload();
                    },
                    mk.launchOk,
                  )
                }
              >
                {mk.launchBtn}
              </button>
            </div>
          </div>

          <div class="card stack-sm">
            <div class="row-between">
              <strong>{mk.campHistoryTitle}</strong>
              <button type="button" class="btn btn-sm" onClick={() => void props.onReload()}>
                {mk.refreshBtn}
              </button>
            </div>
            <div class="table-scroll">
              <table class="table">
                <thead>
                  <tr>
                    <th>{mk.colTitle}</th>
                    <th>{mk.colAudience}</th>
                    <th>{mk.colSentTotal}</th>
                    <th>{mk.colFailed}</th>
                    <th>{mk.colStatus}</th>
                    <th>{mk.colTime}</th>
                  </tr>
                </thead>
                <tbody>
                  {props.campaigns.length === 0 && (
                    <tr>
                      <td colSpan={6}>
                        <div class="empty-box">{mk.emptyCampaigns}</div>
                      </td>
                    </tr>
                  )}
                  {props.campaigns.map((c) => (
                    <tr key={c.id}>
                      <td>{c.title}</td>
                      <td>{mk.audienceNames[c.audience] ?? c.audience}</td>
                      <td class="num">
                        <bdi dir="ltr">{`${fmtNum(c.sentCount, loc)} / ${fmtNum(c.totalTargets, loc)}`}</bdi>
                      </td>
                      <td class="num">{fmtNum(c.failedCount, loc)}</td>
                      <td>
                        <span class={`badge ${c.status === 'completed' ? 'badge-ok' : 'badge-warn'}`}>
                          {c.status === 'completed' ? mk.statusCompleted : mk.statusSending}
                        </span>
                      </td>
                      <td>{fmtTime(c.createdAt, loc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <Modal
        open={editPromo !== null}
        onClose={() => setEditPromo(null)}
        title={editPromo ? `${mk.editPromoTitle}: ${editPromo.code}` : ''}
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {editPromo && (
          <div class="stack-sm">
            <div class="grid grid-3">
              <Field label={mk.promoCodeLabel}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={edCode}
                  onInput={(e) => setEdCode((e.target as HTMLInputElement).value.toUpperCase())}
                />
              </Field>
              <Field label={mk.discountTypeLabel}>
                <select
                  class="select"
                  value={edType}
                  onChange={(e) =>
                    setEdType((e.target as HTMLSelectElement).value as 'percent' | 'fixed_toman')
                  }
                >
                  <option value="percent">{mk.typePercent}</option>
                  <option value="fixed_toman">{mk.typeFixed}</option>
                </select>
              </Field>
              <Field label={mk.discountValueLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={edValue}
                  onInput={(e) => setEdValue((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxDiscountLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={edMaxDisc}
                  onInput={(e) => setEdMaxDisc((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.minOrderLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={edMinOrder}
                  onInput={(e) => setEdMinOrder((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxTotalLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={edMaxTotal}
                  onInput={(e) => setEdMaxTotal((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.maxUserLabel}>
                <input
                  class="input"
                  dir="ltr"
                  value={edMaxUser}
                  onInput={(e) => setEdMaxUser((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.productScopeLabel}>
                <select
                  class="select"
                  value={edProductId}
                  onChange={(e) => setEdProductId((e.target as HTMLSelectElement).value)}
                >
                  <option value="">{mk.allProductsOpt}</option>
                  {props.products.map((pr) => (
                    <option key={pr.id} value={String(pr.id)}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={mk.flowScopeLabel}>
                <select
                  class="select"
                  value={edFlow}
                  onChange={(e) =>
                    setEdFlow((e.target as HTMLSelectElement).value as 'all' | 'new' | 'renewal')
                  }
                >
                  <option value="all">{mk.flowAll}</option>
                  <option value="new">{mk.flowNew}</option>
                  <option value="renewal">{mk.flowRenewal}</option>
                </select>
              </Field>
              <Field label={mk.restrictedUsersLabel} tip={mk.restrictedUsersTip}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={edRestrictedRaw}
                  onInput={(e) => setEdRestrictedRaw((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.requiredReferrerLabel} tip={mk.requiredReferrerTip}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={edReferrerRaw}
                  onInput={(e) => setEdReferrerRaw((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.startsAtDaysLabel}>
                <input
                  class="input"
                  dir="ltr"
                  placeholder={mk.optionalPlaceholder}
                  value={edStartsDays}
                  onInput={(e) => setEdStartsDays((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.expiresDaysLabel}>
                <input
                  class="input"
                  dir="ltr"
                  placeholder={mk.optionalPlaceholder}
                  value={edExpiresDays}
                  onInput={(e) => setEdExpiresDays((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={mk.promoNoteLabel}>
                <input
                  class="input"
                  value={edNote}
                  onInput={(e) => setEdNote((e.target as HTMLInputElement).value)}
                />
              </Field>
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={edFirstOnly}
                  onChange={(e) => setEdFirstOnly((e.target as HTMLInputElement).checked)}
                />
                <span>{mk.firstOrderOnlyLabel}</span>
              </label>
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={edIsActive}
                  onChange={(e) => setEdIsActive((e.target as HTMLInputElement).checked)}
                />
                <span>{mk.activeBadge}</span>
              </label>
            </div>

            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null || !edCode.trim()}
                onClick={() =>
                  void props.onRunAction(
                    `promo-upd-${editPromo.id}`,
                    async () => {
                      const refId = Number(normalizeDigitsInput(edReferrerRaw));
                      const sDays = Number(normalizeDigitsInput(edStartsDays));
                      const eDays = Number(normalizeDigitsInput(edExpiresDays));
                      await adminApi.updatePromo(editPromo.id, {
                        code: edCode.trim(),
                        discountType: edType,
                        discountValue: Number(normalizeDigitsInput(edValue)) || 0,
                        maxDiscountToman: Number(normalizeDigitsInput(edMaxDisc)) || 0,
                        minOrderToman: Number(normalizeDigitsInput(edMinOrder)) || 0,
                        maxTotalUses: Number(normalizeDigitsInput(edMaxTotal)) || 0,
                        maxUsesPerUser: Number(normalizeDigitsInput(edMaxUser)) || 1,
                        appliesToProductId: edProductId ? Number(edProductId) : null,
                        appliesToFlow: edFlow,
                        firstOrderOnly: edFirstOnly,
                        isActive: edIsActive,
                        restrictedUserIds: parseUserIdsCsv(edRestrictedRaw),
                        requiredReferrerUserId: Number.isInteger(refId) && refId > 0 ? refId : null,
                        ...(edStartsDays.trim()
                          ? { startsAt: Number.isFinite(sDays) && sDays > 0 ? Date.now() + sDays * 86400_000 : null }
                          : {}),
                        ...(edExpiresDays.trim()
                          ? { expiresAt: Number.isFinite(eDays) && eDays > 0 ? Date.now() + eDays * 86400_000 : null }
                          : {}),
                        note: edNote.trim() || null,
                      });
                      setEditPromo(null);
                      await props.onReload();
                    },
                    uiCopy.statusFeedback.savedOk,
                  )
                }
              >
                {mk.savePromoBtn}
              </button>
              <button type="button" class="btn" onClick={() => setEditPromo(null)}>
                {uiCopy.common.cancel}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
    </div>
  );
}
