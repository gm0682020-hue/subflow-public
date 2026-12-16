import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminSubscriptionRow,
  type AdminUiCopy,
  type ProviderCapabilityItem,
  type SanaeiClientDiagnostics,
} from '../api/client.js';
import { SvgProgressBar } from '../components/Charts.js';
import {
  Field,
  fmtGb,
  fmtNum,
  fmtPercent,
  fmtTime,
  normalizeDigitsInput,
  UsagePair,
  UserLink,
} from '../components/Field.js';
import { Modal } from '../components/Modal.js';

const SUB_PAGE_SIZE = 80;

export function SubscriptionsTab(props: {
  uiCopy: AdminUiCopy;
  initialUserId?: number | null;
  busyKey: string | null;
  onOpenUser: (userId: number) => void;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
}) {
  const { uiCopy } = props;
  const subCopy = uiCopy.subscriptions;
  const loc = uiCopy.locale;

  const [rows, setRows] = useState<AdminSubscriptionRow[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [summary, setSummary] = useState<{
    total: number;
    active: number;
    onHold: number;
    expired: number;
    limited: number;
    disabled: number;
    trial: number;
    expiringSoon3d: number;
    highUsage80: number;
    totalUsedBytes: number;
    totalAllocatedBytes: number;
    byProvider: Array<{
      providerKey: string;
      total: number;
      active: number;
      usedBytes: number;
      allocatedBytes: number;
    }>;
  } | null>(null);
  const [providers, setProviders] = useState<ProviderCapabilityItem[]>([]);

  const [searchQ, setSearchQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<'' | 'normal' | 'trial'>('');
  const [expiryHours, setExpiryHours] = useState<string>('');
  const [minUsagePct, setMinUsagePct] = useState<string>('');
  const [sortBy, setSortBy] = useState<'newest' | 'usage_desc' | 'expiry_asc'>('newest');
  const [userIdFilter, setUserIdFilter] = useState<number | null>(props.initialUserId ?? null);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkDays, setBulkDays] = useState('');
  const [bulkGb, setBulkGb] = useState('');

  const [inspectedRow, setInspectedRow] = useState<AdminSubscriptionRow | null>(null);
  const [qrSubId, setQrSubId] = useState<number | null>(null);
  const [addGb, setAddGb] = useState('');
  const [addDays, setAddDays] = useState('');
  const [totalGb, setTotalGb] = useState('');
  const [totalDays, setTotalDays] = useState('');
  const [sanaeiDiag, setSanaeiDiag] = useState<SanaeiClientDiagnostics | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);

  const loadSanaeiDiagnostics = async (subId: number) => {
    setDiagLoading(true);
    setDiagError(null);
    try {
      const res = await adminApi.getSanaeiSubDiagnostics(subId);
      setSanaeiDiag(res.diagnostics);
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : 'Error');
    } finally {
      setDiagLoading(false);
    }
  };

  const openInspector = (row: AdminSubscriptionRow) => {
    setInspectedRow(row);
    setSanaeiDiag(null);
    setDiagError(null);
    const cap = providers.find((p) => p.providerKey === row.subscription.providerKey);
    if (cap?.adapterType === 'sanaei') {
      void loadSanaeiDiagnostics(row.subscription.id);
    }
  };

  useEffect(() => {
    if (props.initialUserId !== undefined) {
      setUserIdFilter(props.initialUserId);
    }
  }, [props.initialUserId]);

  const loadList = async (append = false) => {
    const nextOffset = append ? rows.length : 0;
    const [subRes, provRes] = await Promise.all([
      adminApi.getSubscriptions({
        q: searchQ.trim() || undefined,
        status: statusFilter || undefined,
        providerKey: providerFilter || undefined,
        isTrial: typeFilter === 'trial' ? true : typeFilter === 'normal' ? false : undefined,
        userId: userIdFilter ?? undefined,
        expiryWindowHours: expiryHours ? Number(expiryHours) : undefined,
        minUsagePercent: minUsagePct ? Number(minUsagePct) : undefined,
        sortBy,
        limit: SUB_PAGE_SIZE,
        offset: nextOffset,
      }),
      providers.length === 0 ? adminApi.getProviders({ quick: true }).catch(() => null) : Promise.resolve(null),
    ]);
    const nextRows = append ? [...rows, ...subRes.subscriptions] : subRes.subscriptions;
    setRows(nextRows);
    setTotalMatched(subRes.totalMatched ?? nextRows.length);
    setSummary(subRes.summary ?? null);
    if (provRes) setProviders(provRes.providers);
    if (inspectedRow) {
      const updated = subRes.subscriptions.find((x) => x.subscription.id === inspectedRow.subscription.id);
      if (updated) setInspectedRow(updated);
    }
  };

  useEffect(() => {
    void loadList(false);
  }, [statusFilter, providerFilter, typeFilter, userIdFilter, expiryHours, minUsagePct, sortBy]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === rows.length && rows.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(rows.map((r) => r.subscription.id));
    }
  };

  const runBulk = async (action: 'sync' | 'enable' | 'disable' | 'adjust') => {
    if (selectedIds.length === 0) return;
    await props.onRunAction(
      `sub-bulk-${action}`,
      async () => {
        const res = await adminApi.bulkSubscriptions({
          ids: selectedIds,
          action,
          addDays: action === 'adjust' && bulkDays.trim() ? Number(normalizeDigitsInput(bulkDays)) : undefined,
          addGb: action === 'adjust' && bulkGb.trim() ? Number(normalizeDigitsInput(bulkGb)) : undefined,
        });
        setSelectedIds([]);
        await loadList();
        return `${res.succeeded}/${res.total}`;
      },
      uiCopy.statusFeedback.actionOk,
    );
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Ignore in insecure origin
    }
  };

  const inspCap = inspectedRow
    ? providers.find((p) => p.providerKey === inspectedRow.subscription.providerKey)
    : undefined;

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{subCopy.introTitle}</h2>
          <p>{subCopy.introText}</p>
        </div>
        <div class="row-wrap">
          {userIdFilter && (
            <button type="button" class="btn btn-sm" onClick={() => setUserIdFilter(null)}>
              <bdi dir="ltr">{`#${userIdFilter} ✕`}</bdi>
            </button>
          )}
          <button
            type="button"
            class="btn btn-primary"
            disabled={props.busyKey !== null}
            onClick={() =>
              void props.onRunAction(
                'sub-sync-all',
                async () => {
                  const res = await adminApi.syncAllSubscriptions();
                  await loadList();
                  return `${subCopy.syncAllDone} (${res.synced}/${res.total})`;
                },
              )
            }
          >
            {subCopy.syncAllBtn}
          </button>
        </div>
      </div>

      {summary && (
        <>
          <div class="kpi-strip">
            <div class="card kpi">
              <span class="muted">{subCopy.statusAll}</span>
              <strong>{fmtNum(summary.total, loc)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.statusActive}</span>
              <strong>{fmtNum(summary.active, loc)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.statusOnHold}</span>
              <strong>{fmtNum(summary.onHold, loc)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.expiry72h}</span>
              <strong>{fmtNum(summary.expiringSoon3d, loc)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.usage80}</span>
              <strong>{fmtNum(summary.highUsage80, loc)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.totalTrafficUsed}</span>
              <strong>{fmtGb(summary.totalUsedBytes, loc, uiCopy.common.unitGb)}</strong>
            </div>
            <div class="card kpi">
              <span class="muted">{subCopy.totalTrafficQuota}</span>
              <strong>{fmtGb(summary.totalAllocatedBytes, loc, uiCopy.common.unitGb)}</strong>
            </div>
          </div>

          {summary.byProvider.length > 0 && (
            <div class="card stack-sm">
              <div class="row-between">
                <strong>{subCopy.providerBreakdownTitle}</strong>
                <span class="muted">{`${subCopy.totalRowsLabel}: ${fmtNum(totalMatched, loc)}`}</span>
              </div>
              <div class="grid grid-3">
                {summary.byProvider.map((bp) => {
                  const usedPct =
                    bp.allocatedBytes > 0
                      ? Math.min(100, Math.round((bp.usedBytes * 1000) / bp.allocatedBytes) / 10)
                      : 0;
                  return (
                    <div key={bp.providerKey} class="stack-xs">
                      <div class="row-between">
                        <bdi dir="ltr" class="ltr-code">{bp.providerKey}</bdi>
                        <span class="badge">
                          <bdi dir="ltr" class="num">{`${fmtNum(bp.active, loc)} / ${fmtNum(bp.total, loc)}`}</bdi>
                        </span>
                      </div>
                      <SvgProgressBar percent={usedPct} />
                      <div class="row-between muted">
                        <UsagePair
                          usedBytes={bp.usedBytes}
                          totalBytes={bp.allocatedBytes}
                          unitLabel={uiCopy.common.unitGb}
                          ofLabel={uiCopy.common.unitOf}
                          noLimitLabel={subCopy.noLimit}
                          locale={loc}
                        />
                        <span class="num">{fmtPercent(usedPct, loc, 1)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <section class="card stack-sm">
        <div class="filter-toolbar">
          <Field label={subCopy.searchLabel} tip={subCopy.searchTip}>
            <input
              class="input"
              placeholder={subCopy.searchPlaceholder}
              value={searchQ}
              onInput={(e) => setSearchQ((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadList();
              }}
            />
          </Field>
          <Field label={subCopy.filterStatusLabel} tip={subCopy.filterStatusTip}>
            <select
              class="select"
              value={statusFilter}
              onChange={(e) => setStatusFilter((e.target as HTMLSelectElement).value)}
            >
              <option value="">{subCopy.statusAll}</option>
              <option value="active">{subCopy.statusActive}</option>
              <option value="on_hold">{subCopy.statusOnHold}</option>
              <option value="expired">{subCopy.statusExpired}</option>
              <option value="limited">{subCopy.statusLimited}</option>
              <option value="disabled">{subCopy.statusDisabled}</option>
            </select>
          </Field>
          <Field label={subCopy.filterProviderLabel} tip={subCopy.filterProviderTip}>
            <select
              class="select ltr-code"
              value={providerFilter}
              onChange={(e) => setProviderFilter((e.target as HTMLSelectElement).value)}
            >
              <option value="">{subCopy.providerAll}</option>
              {providers.map((p) => (
                <option key={p.providerKey} value={p.providerKey}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>
          <Field label={subCopy.filterTypeLabel} tip={subCopy.filterTypeTip}>
            <select
              class="select"
              value={typeFilter}
              onChange={(e) => setTypeFilter((e.target as HTMLSelectElement).value as '' | 'normal' | 'trial')}
            >
              <option value="">{subCopy.typeAll}</option>
              <option value="normal">{subCopy.typeNormal}</option>
              <option value="trial">{subCopy.typeTrial}</option>
            </select>
          </Field>
          <Field label={subCopy.filterExpiryLabel}>
            <select
              class="select"
              value={expiryHours}
              onChange={(e) => setExpiryHours((e.target as HTMLSelectElement).value)}
            >
              <option value="">{subCopy.expiryAny}</option>
              <option value="24">{subCopy.expiry24h}</option>
              <option value="72">{subCopy.expiry72h}</option>
              <option value="168">{subCopy.expiry7d}</option>
            </select>
          </Field>
          <Field label={subCopy.filterUsageLabel}>
            <select
              class="select"
              value={minUsagePct}
              onChange={(e) => setMinUsagePct((e.target as HTMLSelectElement).value)}
            >
              <option value="">{subCopy.usageAny}</option>
              <option value="50">{subCopy.usage50}</option>
              <option value="80">{subCopy.usage80}</option>
              <option value="95">{subCopy.usage95}</option>
            </select>
          </Field>
          <Field label={subCopy.sortByLabel}>
            <select
              class="select"
              value={sortBy}
              onChange={(e) =>
                setSortBy((e.target as HTMLSelectElement).value as 'newest' | 'usage_desc' | 'expiry_asc')
              }
            >
              <option value="newest">{subCopy.sortNewest}</option>
              <option value="usage_desc">{subCopy.sortUsageDesc}</option>
              <option value="expiry_asc">{subCopy.sortExpiryAsc}</option>
            </select>
          </Field>
        </div>

        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-primary"
            disabled={props.busyKey !== null}
            onClick={() => void loadList(false)}
          >
            {uiCopy.users.search}
          </button>
        </div>

        {selectedIds.length > 0 && (
          <div class="bulk-bar">
            <div class="row-wrap">
              <strong>{`${fmtNum(selectedIds.length, loc)} ${uiCopy.common.selectedCount}`}</strong>
              <button type="button" class="btn btn-sm" onClick={() => setSelectedIds([])}>
                {uiCopy.common.clearSelection}
              </button>
            </div>
            <div class="row-wrap">
              <button type="button" class="btn btn-sm" disabled={props.busyKey !== null} onClick={() => void runBulk('sync')}>
                {subCopy.bulkSyncBtn}
              </button>
              <button type="button" class="btn btn-sm" disabled={props.busyKey !== null} onClick={() => void runBulk('enable')}>
                {subCopy.bulkEnableBtn}
              </button>
              <button type="button" class="btn btn-sm" disabled={props.busyKey !== null} onClick={() => void runBulk('disable')}>
                {subCopy.bulkDisableBtn}
              </button>
              <input
                class="input"
                dir="ltr"
                placeholder={subCopy.addGbLabel}
                value={bulkGb}
                onInput={(e) => setBulkGb((e.target as HTMLInputElement).value)}
              />
              <input
                class="input"
                dir="ltr"
                placeholder={subCopy.addDaysLabel}
                value={bulkDays}
                onInput={(e) => setBulkDays((e.target as HTMLInputElement).value)}
              />
              <button type="button" class="btn btn-sm btn-primary" disabled={props.busyKey !== null} onClick={() => void runBulk('adjust')}>
                {subCopy.bulkAdjustBtn}
              </button>
            </div>
          </div>
        )}

        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={selectedIds.length > 0 && selectedIds.length === rows.length}
                    onChange={toggleSelectAll}
                  />
                </th>
                <th>{subCopy.colId}</th>
                <th>{subCopy.colOwner}</th>
                <th>{subCopy.colConfig}</th>
                <th>{subCopy.colProduct}</th>
                <th>{subCopy.colUsage}</th>
                <th>{subCopy.colExpiry}</th>
                <th>{subCopy.colStatus}</th>
                <th>{subCopy.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const sub = r.subscription;
                const usedPct =
                  sub.cachedTotalBytes > 0 ? (sub.cachedUsedBytes / sub.cachedTotalBytes) * 100 : 0;
                return (
                  <tr key={sub.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(sub.id)}
                        onChange={() => toggleSelect(sub.id)}
                      />
                    </td>
                    <td>
                      <bdi dir="ltr" class="mono">{`#${sub.id}`}</bdi>
                    </td>
                    <td>
                      <UserLink
                        userId={sub.userId}
                        username={r.username}
                        firstName={r.firstName}
                        onOpen={props.onOpenUser}
                      />
                    </td>
                    <td>
                      <div class="stack-xs">
                        <strong>{sub.label}</strong>
                        <bdi dir="ltr" class="muted mono">{`${sub.providerKey} / ${sub.upstreamId}`}</bdi>
                      </div>
                    </td>
                    <td>
                      <div class="stack-xs">
                        <span>{r.productName ?? '—'}</span>
                        <span class={`badge ${sub.isTrial === 1 ? 'badge-warn' : ''}`}>
                          {sub.isTrial === 1 ? subCopy.trialTag : subCopy.paidTag}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div class="stack-xs">
                        <UsagePair
                          usedBytes={sub.cachedUsedBytes}
                          totalBytes={sub.cachedTotalBytes}
                          unitLabel={uiCopy.common.unitGb}
                          ofLabel={uiCopy.common.unitOf}
                          noLimitLabel={subCopy.noLimit}
                          locale={loc}
                        />
                        {sub.cachedTotalBytes > 0 && <SvgProgressBar percent={usedPct} />}
                      </div>
                    </td>
                    <td>{sub.cachedExpiresAt ? fmtTime(sub.cachedExpiresAt, loc) : subCopy.noExpiry}</td>
                    <td>
                      <span
                        class={`badge ${
                          sub.cachedStatus === 'active'
                            ? 'badge-ok'
                            : sub.cachedStatus === 'on_hold'
                              ? 'badge-warn'
                              : 'badge-err'
                        }`}
                      >
                        {subCopy.statuses[sub.cachedStatus] ?? sub.cachedStatus}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        onClick={() => openInspector(r)}
                      >
                        {uiCopy.common.details}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9}>
                    <div class="empty-box">{subCopy.emptyList}</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {rows.length < totalMatched && (
          <div class="row-between">
            <span class="muted">{`${fmtNum(rows.length, loc)} / ${fmtNum(totalMatched, loc)}`}</span>
            <button
              type="button"
              class="btn"
              disabled={props.busyKey !== null}
              onClick={() => void loadList(true)}
            >
              {uiCopy.common.loadMoreBtn}
            </button>
          </div>
        )}
      </section>

      <Modal
        open={inspectedRow !== null}
        onClose={() => setInspectedRow(null)}
        title={
          inspectedRow
            ? `${subCopy.inspectorTitle}: #${inspectedRow.subscription.id} (${inspectedRow.subscription.label})`
            : ''
        }
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {inspectedRow && (
          <div class="stack-md">
            <div class="row-between">
              <div class="row-wrap">
                <bdi dir="ltr" class="mono">{`${inspectedRow.subscription.providerKey} / ${inspectedRow.subscription.upstreamId}`}</bdi>
                <span class="badge">
                  {subCopy.statuses[inspectedRow.subscription.cachedStatus] ??
                    inspectedRow.subscription.cachedStatus}
                </span>
              </div>
              <span class="muted">
                {`${subCopy.lastSyncLabel}: ${
                  inspectedRow.subscription.lastSyncedAt
                    ? fmtTime(inspectedRow.subscription.lastSyncedAt, loc)
                    : subCopy.neverSynced
                }`}
              </span>
            </div>

            <div class="kpi-strip">
              <div class="kpi">
                <span class="muted">{subCopy.colUsage}</span>
                <strong class="num">
                  <UsagePair
                    usedBytes={inspectedRow.subscription.cachedUsedBytes}
                    totalBytes={inspectedRow.subscription.cachedTotalBytes}
                    unitLabel={uiCopy.common.unitGb}
                    ofLabel={uiCopy.common.unitOf}
                    noLimitLabel={subCopy.noLimit}
                    locale={loc}
                  />
                </strong>
              </div>
              <div class="kpi">
                <span class="muted">{subCopy.colExpiry}</span>
                <strong>
                  {inspectedRow.subscription.cachedExpiresAt
                    ? fmtTime(inspectedRow.subscription.cachedExpiresAt, loc)
                    : subCopy.noExpiry}
                </strong>
              </div>
            </div>

            <Field label={subCopy.subUrlLabel}>
              <div class="row-wrap">
                <input
                  class="input ltr-code"
                  dir="ltr"
                  readOnly
                  value={inspectedRow.subscription.subscriptionUrl}
                />
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={() => void copyUrl(inspectedRow.subscription.subscriptionUrl)}
                >
                  {subCopy.copyLinkBtn}
                </button>
              </div>
            </Field>

            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    `insp-sync-${inspectedRow.subscription.id}`,
                    async () => {
                      await adminApi.syncSubscription(inspectedRow.subscription.id);
                      await loadList();
                    },
                    uiCopy.statusFeedback.actionOk,
                  )
                }
              >
                {subCopy.syncOneBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    `insp-toggle-${inspectedRow.subscription.id}`,
                    async () => {
                      await adminApi.toggleSubscription(
                        inspectedRow.subscription.id,
                        inspectedRow.subscription.cachedStatus === 'disabled',
                      );
                      await loadList();
                    },
                    uiCopy.statusFeedback.actionOk,
                  )
                }
              >
                {inspectedRow.subscription.cachedStatus === 'disabled'
                  ? subCopy.enableBtn
                  : subCopy.disableBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    `insp-reset-${inspectedRow.subscription.id}`,
                    async () => {
                      await adminApi.resetSubscriptionUsage(inspectedRow.subscription.id);
                      await loadList();
                    },
                    uiCopy.statusFeedback.actionOk,
                  )
                }
              >
                {subCopy.resetUsageBtn}
              </button>
              {inspCap?.supportsResetLink && (
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `insp-resetlink-${inspectedRow.subscription.id}`,
                      async () => {
                        await adminApi.revokeSubscriptionLink(inspectedRow.subscription.id);
                        await loadList();
                      },
                      uiCopy.statusFeedback.actionOk,
                    )
                  }
                >
                  {subCopy.revokeLinkBtn}
                </button>
              )}
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    `insp-resend-${inspectedRow.subscription.id}`,
                    async () => {
                      const res = await adminApi.resendSubscription(inspectedRow.subscription.id);
                      if (!res.sent) throw new Error('Telegram delivery failed');
                    },
                    subCopy.resendOk,
                  )
                }
              >
                {subCopy.resendBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => setQrSubId(inspectedRow.subscription.id)}
              >
                {subCopy.qrBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm btn-warn"
                disabled={props.busyKey !== null}
                onClick={() => {
                  if (!window.confirm(subCopy.rollbackRenewalConfirm)) return;
                  void props.onRunAction(
                    `insp-rollback-${inspectedRow.subscription.id}`,
                    async () => {
                      await adminApi.rollbackSubscriptionRenewal(inspectedRow.subscription.id);
                      await loadList();
                    },
                    subCopy.rollbackRenewalOk,
                  );
                }}
              >
                {subCopy.rollbackRenewalBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => {
                  const uid = inspectedRow.subscription.userId;
                  setInspectedRow(null);
                  props.onOpenUser(uid);
                }}
              >
                {subCopy.openOwnerBtn}
              </button>
            </div>

            <div class="card stack-sm">
              <strong>{subCopy.editLimitsTitle}</strong>
              <div class="grid grid-2">
                <Field label={subCopy.addGbLabel} tip={subCopy.addGbTip}>
                  <input
                    class="input ltr-code"
                    dir="ltr"
                    placeholder="+10"
                    value={addGb}
                    onInput={(e) => setAddGb(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                  />
                </Field>
                <Field label={subCopy.addDaysLabel} tip={subCopy.addDaysTip}>
                  <input
                    class="input ltr-code"
                    dir="ltr"
                    placeholder="+7"
                    value={addDays}
                    onInput={(e) => setAddDays(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                  />
                </Field>
                <Field label={subCopy.totalGbLabel} tip={subCopy.totalGbTip}>
                  <input
                    class="input num"
                    inputMode="numeric"
                    value={totalGb}
                    onInput={(e) => setTotalGb(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                  />
                </Field>
                <Field label={subCopy.totalDaysLabel} tip={subCopy.totalDaysTip}>
                  <input
                    class="input num"
                    inputMode="numeric"
                    value={totalDays}
                    onInput={(e) => setTotalDays(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                  />
                </Field>
              </div>
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    `insp-limits-${inspectedRow.subscription.id}`,
                    async () => {
                      const patch: {
                        addGb?: number;
                        addDays?: number;
                        totalGb?: number;
                        totalDays?: number;
                      } = {};
                      if (totalGb.trim() !== '') patch.totalGb = Number(totalGb);
                      else if (addGb.trim() !== '') patch.addGb = Number(addGb);
                      if (totalDays.trim() !== '') patch.totalDays = Number(totalDays);
                      else if (addDays.trim() !== '') patch.addDays = Number(addDays);

                      await adminApi.updateSubscriptionLimits(inspectedRow.subscription.id, patch);
                      setAddGb('');
                      setAddDays('');
                      setTotalGb('');
                      setTotalDays('');
                      await loadList();
                      return subCopy.limitsUpdated;
                    },
                    subCopy.limitsUpdated,
                  )
                }
              >
                {subCopy.applyLimitsBtn}
              </button>
            </div>

            {providers.find((p) => p.providerKey === inspectedRow.subscription.providerKey)
              ?.adapterType === 'sanaei' && (
              <div class="card stack-sm">
                <div class="row-between">
                  <div class="row-wrap">
                    <strong>{subCopy.sanaeiDiagTitle}</strong>
                    {sanaeiDiag && (
                      <span class={`badge ${sanaeiDiag.isOnline ? 'badge-ok' : 'badge-warn'}`}>
                        {sanaeiDiag.isOnline ? subCopy.sanaeiOnlineBadge : subCopy.sanaeiOfflineBadge}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={diagLoading || props.busyKey !== null}
                    onClick={() => void loadSanaeiDiagnostics(inspectedRow.subscription.id)}
                  >
                    {subCopy.sanaeiLoadDiagBtn}
                  </button>
                </div>

                {diagError && <div class="banner banner-err">{diagError}</div>}

                {sanaeiDiag && (
                  <div class="stack-sm">
                    <div class="row-wrap">
                      <span class="badge mono">
                        {`${subCopy.sanaeiAttachedInbounds}: ${sanaeiDiag.inboundIds.join(', ') || '-'}`}
                      </span>
                      {sanaeiDiag.group && (
                        <span class="badge ltr-code">
                          {`${subCopy.sanaeiGroupLabel}: ${sanaeiDiag.group}`}
                        </span>
                      )}
                      {sanaeiDiag.flow && (
                        <span class="badge ltr-code">
                          {`${subCopy.sanaeiFlowLabel}: ${sanaeiDiag.flow}`}
                        </span>
                      )}
                      <span class="badge num">
                        {`${subCopy.sanaeiLimitIpLabel}: ${fmtNum(sanaeiDiag.limitIp, loc)}`}
                      </span>
                      <span class="badge num">
                        {`${subCopy.sanaeiLimitHwidLabel}: ${fmtNum(sanaeiDiag.limitHwid, loc)}`}
                      </span>
                      <span class="badge num">
                        {`${subCopy.sanaeiAutoResetLabel}: ${fmtNum(sanaeiDiag.autoResetDays, loc)}`}
                      </span>
                    </div>

                    {sanaeiDiag.usageHistory && (
                      <div class="row-wrap muted">
                        <span>{`${subCopy.sanaeiLifetimeTotalLabel}:`}</span>
                        <bdi dir="ltr" class="num">
                          {fmtGb(sanaeiDiag.usageHistory.total, loc, uiCopy.common.unitGb)}
                        </bdi>
                      </div>
                    )}

                    <div class="stack-xs">
                      <div class="row-between">
                        <strong>{`${subCopy.sanaeiConnectedIpsTitle} (${fmtNum(sanaeiDiag.connectedIps.length, loc)})`}</strong>
                        {sanaeiDiag.connectedIps.length > 0 && (
                          <button
                            type="button"
                            class="btn btn-sm"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `sanaei-clear-ips-${inspectedRow.subscription.id}`,
                                async () => {
                                  await adminApi.clearSanaeiSubIps(inspectedRow.subscription.id);
                                  await loadSanaeiDiagnostics(inspectedRow.subscription.id);
                                },
                                subCopy.sanaeiClearIpsOk,
                              )
                            }
                          >
                            {subCopy.sanaeiClearIpsBtn}
                          </button>
                        )}
                      </div>
                      {sanaeiDiag.connectedIps.length === 0 ? (
                        <span class="muted">{subCopy.sanaeiNoIps}</span>
                      ) : (
                        <div class="chip-row">
                          {sanaeiDiag.connectedIps.map((ip) => (
                            <span key={ip} class="badge ltr-code">
                              {ip}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div class="stack-xs">
                      <strong>{`${subCopy.sanaeiHwidsTitle} (${fmtNum(sanaeiDiag.hwids.length, loc)})`}</strong>
                      {sanaeiDiag.hwids.length === 0 ? (
                        <span class="muted">{subCopy.sanaeiNoHwids}</span>
                      ) : (
                        <div class="stack-xs">
                          {sanaeiDiag.hwids.map((dev) => (
                            <div key={String(dev.id)} class="row-between card">
                              <div class="row-wrap">
                                <bdi dir="ltr" class="mono">{dev.hwid}</bdi>
                                {(dev.deviceOs || dev.deviceModel) && (
                                  <span class="muted">
                                    {[dev.deviceOs, dev.deviceModel].filter(Boolean).join(' / ')}
                                  </span>
                                )}
                                <span class={`badge ${dev.blocked ? 'badge-err' : 'badge-ok'}`}>
                                  {dev.blocked ? subCopy.sanaeiBlockedTag : subCopy.sanaeiActiveTag}
                                </span>
                              </div>
                              <div class="row-wrap">
                                <button
                                  type="button"
                                  class="btn btn-sm"
                                  disabled={props.busyKey !== null}
                                  onClick={() =>
                                    void props.onRunAction(
                                      `hwid-blk-${String(dev.id)}`,
                                      async () => {
                                        await adminApi.setSanaeiSubHwidBlocked(
                                          inspectedRow.subscription.id,
                                          dev.id,
                                          !dev.blocked,
                                        );
                                        await loadSanaeiDiagnostics(inspectedRow.subscription.id);
                                      },
                                      uiCopy.statusFeedback.actionOk,
                                    )
                                  }
                                >
                                  {dev.blocked ? subCopy.sanaeiUnblockBtn : subCopy.sanaeiBlockBtn}
                                </button>
                                <button
                                  type="button"
                                  class="btn btn-sm btn-danger"
                                  disabled={props.busyKey !== null}
                                  onClick={() =>
                                    void props.onRunAction(
                                      `hwid-del-${String(dev.id)}`,
                                      async () => {
                                        await adminApi.deleteSanaeiSubHwid(
                                          inspectedRow.subscription.id,
                                          dev.id,
                                        );
                                        await loadSanaeiDiagnostics(inspectedRow.subscription.id);
                                      },
                                      uiCopy.statusFeedback.actionOk,
                                    )
                                  }
                                >
                                  {subCopy.sanaeiRemoveHwidBtn}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={qrSubId !== null}
        onClose={() => setQrSubId(null)}
        title={qrSubId ? `${subCopy.qrBtn} #${qrSubId}` : ''}
        closeLabel={uiCopy.common.closeModal}
      >
        {qrSubId && (
          <img
            src={`/api/admin/subscriptions/${qrSubId}/qr`}
            alt={`QR #${qrSubId}`}
            class="qr-preview-img"
          />
        )}
      </Modal>
    </div>
  );
}
