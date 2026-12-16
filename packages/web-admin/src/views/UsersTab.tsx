import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminUiCopy,
  type AdminUserListItem,
  type AdminUserMessageRow,
  type ProviderCapabilityItem,
  type TelegramAdminEntry,
} from '../api/client.js';
import { Field, fmtNum, fmtTime, normalizeDigitsInput, UserLink } from '../components/Field.js';
import { Icon } from '../components/Icon.js';
import { Modal } from '../components/Modal.js';

export type UserFilterType =
  | 'all'
  | 'banned'
  | 'has_subs'
  | 'active_subs'
  | 'zero_orders'
  | 'trial_no_purchase'
  | 'tg_admins'
  | 'bot_blocked'
  | 'has_pending_ticket'
  | 'instant_blocked'
  | 'has_rejected_receipt';

export interface AdminUserDetailPayload {
  user: {
    id: number;
    username: string | null;
    firstName?: string | null;
    walletBalance: number;
    isBanned: number;
    adminNotes?: string | null;
    customCommissionPercent?: number | null;
  };
  hasActiveTrial: boolean;
  telegramAdminRecord?: TelegramAdminEntry | null;
  stats?: {
    completedPurchaseCount: number;
    totalSpentToman: number;
    averagePurchaseToman: number;
  };
  subscriptions: Array<{
    id: number;
    label: string;
    productName?: string;
    providerKey: string;
    upstreamId: string;
    subscriptionUrl?: string;
    status: string;
    isTrial?: boolean;
  }>;
  orders?: Array<{
    id: number;
    orderType: string;
    providerKey: string;
    amountToman: number;
    status: string;
    desiredUsername?: string | null;
    lastError?: string | null;
    cardNumberSnapshot: string | null;
    createdAt: number;
  }>;
  receipts?: Array<{
    id: number;
    purpose: string;
    amountToman: number;
    approvedAmountToman: number | null;
    status: string;
    cardNumberSnapshot: string | null;
    imagePath: string | null;
    createdAt: number;
  }>;
  transactions: Array<{
    id: number;
    type: string;
    amountToman: number;
    note: string | null;
    createdAt?: number;
  }>;
  messages?: AdminUserMessageRow[];
  messagesTotal?: number;
}

export function UsersTab(props: {
  uiCopy: AdminUiCopy;
  userQuery: string;
  userFilter: UserFilterType;
  usersList: AdminUserListItem[];
  usersTotalMatched?: number;
  userSummary?: {
    totalUsers: number;
    activeSubUsers: number;
    payingUsers: number;
    bannedUsers: number;
    botBlockedUsers: number;
    totalWalletLiabilityToman: number;
  } | null;
  minBalance: string;
  minSpent: string;
  filterProviderKey: string;
  sortBy: 'createdAt' | 'walletBalance' | 'spent' | 'ordersCount';
  sortDir: 'asc' | 'desc';
  providers: ProviderCapabilityItem[];
  selectedUser: AdminUserDetailPayload | null;
  products: Array<{ id: number; name: string; providerKey: string; isActive: boolean }>;
  busyKey: string | null;
  onChangeQuery: (q: string) => void;
  onChangeFilter: (f: UserFilterType) => void;
  onChangeMinBalance: (val: string) => void;
  onChangeMinSpent: (val: string) => void;
  onChangeProviderFilter: (val: string) => void;
  onChangeSort: (
    sortBy: 'createdAt' | 'walletBalance' | 'spent' | 'ordersCount',
    sortDir: 'asc' | 'desc',
  ) => void;
  onSearch: () => Promise<void>;
  onLoadMore?: () => Promise<void>;
  onSelectUser: (id: number) => Promise<void>;
  onCloseUserModal: () => void;
  onOpenUserConfigs: (userId: number) => void;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkWalletDelta, setBulkWalletDelta] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkDmText, setBulkDmText] = useState('');

  const [walletDelta, setWalletDelta] = useState('');
  const [walletReason, setWalletReason] = useState('');
  const [retryUsernames, setRetryUsernames] = useState<Record<number, string>>({});
  const [extraMessages, setExtraMessages] = useState<AdminUserMessageRow[]>([]);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const [giftProductId, setGiftProductId] = useState<number>(props.products[0]?.id ?? 0);
  const [giftGb, setGiftGb] = useState('10');
  const [giftDays, setGiftDays] = useState('30');
  const [giftUsername, setGiftUsername] = useState('');
  const [giftNotify, setGiftNotify] = useState(true);
  const [dmText, setDmText] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [commDraft, setCommDraft] = useState('');

  useEffect(() => {
    if (props.selectedUser) {
      setNotesDraft(props.selectedUser.user.adminNotes ?? '');
      setCommDraft(
        props.selectedUser.user.customCommissionPercent !== null &&
          props.selectedUser.user.customCommissionPercent !== undefined
          ? String(props.selectedUser.user.customCommissionPercent)
          : '',
      );
    }
  }, [props.selectedUser?.user.id]);

  useEffect(() => {
    if (!giftProductId && props.products.length > 0) {
      setGiftProductId(props.products[0]!.id);
    }
  }, [props.products, giftProductId]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === props.usersList.length && props.usersList.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(props.usersList.map((u) => u.id));
    }
  };

  const runBulk = async (action: 'ban' | 'unban' | 'wallet_adjust' | 'dm') => {
    if (selectedIds.length === 0) return;
    await props.onRunAction(
      `users-bulk-${action}`,
      async () => {
        const res = await adminApi.bulkUsers({
          userIds: selectedIds,
          action,
          reason: bulkReason.trim() || undefined,
          deltaToman:
            action === 'wallet_adjust'
              ? Number(normalizeDigitsInput(bulkWalletDelta))
              : undefined,
          messageText: action === 'dm' ? bulkDmText.trim() : undefined,
        });
        setSelectedIds([]);
        await props.onSearch();
        return `${res.succeeded}/${res.total}`;
      },
      uiCopy.statusFeedback.actionOk,
    );
  };

  const handleCopyLink = async (url: string | undefined) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Ignore in non-HTTPS contexts
    }
  };

  useEffect(() => {
    setExtraMessages([]);
  }, [props.selectedUser?.user.id]);

  const uDetail = props.selectedUser;
  const userMessages = uDetail
    ? [...(uDetail.messages ?? []), ...extraMessages]
    : [];
  const totalUserMessages = uDetail?.messagesTotal ?? userMessages.length;

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{uiCopy.users.introTitle}</h2>
          <p>{uiCopy.users.introText}</p>
        </div>
        <div class="row-inline">
          <a class="btn btn-sm" href="/api/admin/export/users.csv" target="_blank" rel="noopener noreferrer">
            {uiCopy.users.exportUsersCsvBtn}
          </a>
          <a class="btn btn-sm" href="/api/admin/export/ledger.csv" target="_blank" rel="noopener noreferrer">
            {uiCopy.users.exportLedgerCsvBtn}
          </a>
        </div>
      </div>

      {props.userSummary && (
        <div class="kpi-strip">
          <div class="kpi card-accent-top">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.metrics.totalUsers}</span>
              <span class="kpi-icon"><Icon name="users" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(props.userSummary.totalUsers, loc)}</strong>
          </div>
          <div class="kpi card-success-top">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.users.filterActiveSubs}</span>
              <span class="kpi-icon kpi-icon-success"><Icon name="subscriptions" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(props.userSummary.activeSubUsers, loc)}</strong>
          </div>
          <div class="kpi">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.metrics.payingUsers}</span>
              <span class="kpi-icon kpi-icon-info"><Icon name="orders" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(props.userSummary.payingUsers, loc)}</strong>
          </div>
          <div class="kpi">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.users.filterBanned}</span>
              <span class="kpi-icon kpi-icon-danger"><Icon name="alert" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(props.userSummary.bannedUsers, loc)}</strong>
          </div>
          <div class="kpi">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.users.filterBotBlocked}</span>
              <span class="kpi-icon kpi-icon-warn"><Icon name="alert" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(props.userSummary.botBlockedUsers, loc)}</strong>
          </div>
          <div class="kpi card-accent-top">
            <div class="kpi-head">
              <span class="kpi-label">{uiCopy.metrics.walletLiability}</span>
              <span class="kpi-icon kpi-icon-info"><Icon name="wallet" size="sm" /></span>
            </div>
            <strong class="num">{`${fmtNum(props.userSummary.totalWalletLiabilityToman, loc)} ${uiCopy.toman}`}</strong>
          </div>
        </div>
      )}

      <section class="card stack-sm">
        <div class="row-wrap">
          {(
            [
              { key: 'all', label: uiCopy.users.filterAll },
              { key: 'has_subs', label: uiCopy.users.filterHasSubs },
              { key: 'active_subs', label: uiCopy.users.filterActiveSubs },
              { key: 'zero_orders', label: uiCopy.users.filterZeroOrders },
              { key: 'trial_no_purchase', label: uiCopy.users.filterTrialNoPurchase },
              { key: 'banned', label: uiCopy.users.filterBanned },
              { key: 'tg_admins', label: uiCopy.users.filterTgAdmins },
              { key: 'bot_blocked', label: uiCopy.users.filterBotBlocked },
              { key: 'has_pending_ticket', label: uiCopy.users.filterPendingTicket },
              { key: 'instant_blocked', label: uiCopy.users.filterInstantBlocked },
              { key: 'has_rejected_receipt', label: uiCopy.users.filterHasRejectedReceipt },
            ] as const
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              class={`btn btn-sm ${props.userFilter === f.key ? 'btn-primary' : ''}`}
              disabled={props.busyKey !== null}
              onClick={() => props.onChangeFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div class="filter-toolbar">
          <Field label={uiCopy.users.searchPlaceholder} tip={uiCopy.tooltips.userSearchInput}>
            <input
              class="input"
              placeholder={uiCopy.users.searchPlaceholder}
              value={props.userQuery}
              onInput={(e) => props.onChangeQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void props.onSearch();
              }}
            />
          </Field>
          <Field label={uiCopy.users.minBalanceLabel}>
            <input
              class="input"
              dir="ltr"
              value={props.minBalance}
              onInput={(e) => props.onChangeMinBalance((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.users.minSpentLabel}>
            <input
              class="input"
              dir="ltr"
              value={props.minSpent}
              onInput={(e) => props.onChangeMinSpent((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.catalog.provider}>
            <select
              class="select ltr-code"
              value={props.filterProviderKey}
              onChange={(e) => props.onChangeProviderFilter((e.target as HTMLSelectElement).value)}
            >
              <option value="">{uiCopy.subscriptions.providerAll}</option>
              {props.providers.map((p) => (
                <option key={p.providerKey} value={p.providerKey}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>
          <Field label={uiCopy.users.sortByLabel}>
            <select
              class="select"
              value={`${props.sortBy}:${props.sortDir}`}
              onChange={(e) => {
                const [by, dir] = (e.target as HTMLSelectElement).value.split(':') as [
                  'createdAt' | 'walletBalance' | 'spent' | 'ordersCount',
                  'asc' | 'desc',
                ];
                props.onChangeSort(by, dir);
              }}
            >
              <option value="createdAt:desc">{uiCopy.users.sortCreated}</option>
              <option value="walletBalance:desc">{uiCopy.users.sortWallet}</option>
              <option value="spent:desc">{uiCopy.users.sortSpent}</option>
              <option value="ordersCount:desc">{uiCopy.users.sortOrders}</option>
            </select>
          </Field>
          <button
            type="button"
            class="btn btn-primary"
            disabled={props.busyKey !== null}
            onClick={() => void props.onSearch()}
          >
            {props.busyKey === 'users-search' ? uiCopy.statusFeedback.loading : uiCopy.users.search}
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
              <input
                type="text"
                class="input"
                dir="ltr"
                placeholder={uiCopy.users.adjustWallet}
                value={bulkWalletDelta}
                onInput={(e) => setBulkWalletDelta((e.target as HTMLInputElement).value)}
              />
              <input
                type="text"
                class="input"
                placeholder={uiCopy.users.reason}
                value={bulkReason}
                onInput={(e) => setBulkReason((e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn btn-sm btn-primary"
                disabled={props.busyKey !== null || !normalizeDigitsInput(bulkWalletDelta)}
                onClick={() => void runBulk('wallet_adjust')}
              >
                {uiCopy.users.bulkCreditBtn}
              </button>
              <input
                type="text"
                class="input"
                placeholder={uiCopy.users.dmPlaceholder}
                value={bulkDmText}
                onInput={(e) => setBulkDmText((e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null || !bulkDmText.trim()}
                onClick={() => void runBulk('dm')}
              >
                {uiCopy.users.bulkDmBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm btn-danger"
                disabled={props.busyKey !== null}
                onClick={() => void runBulk('ban')}
              >
                {uiCopy.users.bulkBanBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                disabled={props.busyKey !== null}
                onClick={() => void runBulk('unban')}
              >
                {uiCopy.users.bulkUnbanBtn}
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
                    checked={selectedIds.length > 0 && selectedIds.length === props.usersList.length}
                    onChange={toggleSelectAll}
                  />
                </th>
                <th>{uiCopy.users.colIdUser}</th>
                <th>{uiCopy.users.colWallet}</th>
                <th>{uiCopy.users.colOrdersSpent}</th>
                <th>{uiCopy.users.colSubsTrial}</th>
                <th>{uiCopy.users.colStatus}</th>
                <th>{uiCopy.subscriptions.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {props.usersList.map((u) => (
                <tr key={u.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(u.id)}
                      onChange={() => toggleSelect(u.id)}
                    />
                  </td>
                  <td>
                    <UserLink
                      userId={u.id}
                      username={u.username}
                      firstName={u.firstName}
                      onOpen={(uid) => void props.onSelectUser(uid)}
                    />
                  </td>
                  <td class="num">{`${fmtNum(u.walletBalance, loc)} ${uiCopy.toman}`}</td>
                  <td class="num">
                    {u.completedOrdersCount !== undefined
                      ? `${fmtNum(u.completedOrdersCount, loc)} / ${fmtNum(u.totalSpentToman ?? 0, loc)}`
                      : '—'}
                  </td>
                  <td>
                    <div class="row-wrap">
                      {u.activeSubsCount !== undefined && (
                        <span class="badge">{`${fmtNum(u.activeSubsCount, loc)}/${fmtNum(u.totalSubsCount ?? 0, loc)}`}</span>
                      )}
                      {u.hasActiveTrial !== undefined && (
                        <span class={`badge ${u.hasActiveTrial ? 'badge-warn' : ''}`}>
                          {u.hasActiveTrial ? uiCopy.users.trialUsed : uiCopy.users.trialAvailable}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div class="row-wrap">
                      {u.isTelegramAdmin && <span class="badge badge-ok">{uiCopy.users.tgAdminBadge}</span>}
                      {u.isBanned === 1 && <span class="badge badge-err">{uiCopy.users.ban}</span>}
                      {u.botBlockedAt && <span class="badge badge-warn">{uiCopy.users.filterBotBlocked}</span>}
                      {u.instantDeliveryBlocked ? (
                        <span class="badge badge-err">{uiCopy.users.instantBlockedBadge}</span>
                      ) : (
                        <span class="badge badge-ok">{uiCopy.users.instantAllowedBadge}</span>
                      )}
                      {(u.rejectedReceiptsCount ?? 0) > 0 && (
                        <span class="badge badge-warn num">
                          {fmtNum(u.rejectedReceiptsCount ?? 0, loc)} {uiCopy.receipts.rejected}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div class="row-wrap">
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        disabled={props.busyKey !== null}
                        onClick={() => void props.onSelectUser(u.id)}
                      >
                        {uiCopy.users.details}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() => props.onOpenUserConfigs(u.id)}
                      >
                        {uiCopy.users.viewConfigsBtn}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {props.usersList.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <div class="empty-box">{uiCopy.users.emptyList}</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {(props.usersTotalMatched ?? 0) > props.usersList.length && props.onLoadMore && (
          <div class="row-between">
            <span class="muted">{`${fmtNum(props.usersList.length, loc)} / ${fmtNum(props.usersTotalMatched ?? props.usersList.length, loc)}`}</span>
            <button
              type="button"
              class="btn"
              disabled={props.busyKey !== null}
              onClick={() => void props.onLoadMore?.()}
            >
              {uiCopy.common.loadMoreBtn}
            </button>
          </div>
        )}
      </section>

      <Modal
        open={uDetail !== null}
        onClose={props.onCloseUserModal}
        title={
          uDetail
            ? `${uiCopy.users.detailModalTitle}: ${uDetail.user.username ? `@${uDetail.user.username}` : uDetail.user.id}`
            : ''
        }
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {uDetail && (
          <div class="stack-md">
            <div class="row-between">
              <div class="row-wrap">
                <bdi dir="ltr" class="ltr-code">{`#${uDetail.user.id}`}</bdi>
                <span class="badge num">{`${uiCopy.users.balance}: ${fmtNum(uDetail.user.walletBalance, loc)} ${uiCopy.toman}`}</span>
                <span class={`badge ${uDetail.hasActiveTrial ? 'badge-warn' : 'badge-ok'}`}>
                  {uDetail.hasActiveTrial ? uiCopy.users.trialUsed : uiCopy.users.trialAvailable}
                </span>
                {uDetail.telegramAdminRecord && (
                  <span class="badge badge-ok">{uiCopy.users.tgAdminBadge}</span>
                )}
              </div>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={() => {
                    props.onCloseUserModal();
                    props.onOpenUserConfigs(uDetail.user.id);
                  }}
                >
                  {uiCopy.users.viewConfigsBtn}
                </button>
                <button
                  type="button"
                  class={`btn btn-sm ${uDetail.user.isBanned ? '' : 'btn-danger'}`}
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `u-ban-${uDetail.user.id}`,
                      async () => {
                        await adminApi.banUser(uDetail.user.id, uDetail.user.isBanned === 0);
                        await props.onSelectUser(uDetail.user.id);
                        await props.onSearch();
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {uDetail.user.isBanned ? uiCopy.users.unban : uiCopy.users.ban}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `u-trial-${uDetail.user.id}`,
                      async () => {
                        await adminApi.resetTrial(uDetail.user.id);
                        await props.onSelectUser(uDetail.user.id);
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {uiCopy.users.resetTrial}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `u-tgadmin-${uDetail.user.id}`,
                      async () => {
                        if (uDetail.telegramAdminRecord) {
                          await adminApi.removeTelegramAdmin(uDetail.telegramAdminRecord.id);
                        } else {
                          await adminApi.addTelegramAdmin(String(uDetail.user.id), 'admin');
                        }
                        await props.onSelectUser(uDetail.user.id);
                        await props.onSearch();
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {uDetail.telegramAdminRecord ? uiCopy.users.demoteTgAdmin : uiCopy.users.promoteTgAdmin}
                </button>
              </div>
            </div>

            {uDetail.stats && (
              <div class="kpi-strip">
                <div class="card kpi">
                  <span class="muted">{uiCopy.users.statsSuccess}</span>
                  <strong>{fmtNum(uDetail.stats.completedPurchaseCount, loc)}</strong>
                </div>
                <div class="card kpi">
                  <span class="muted">{uiCopy.users.statsTotal}</span>
                  <strong>{`${fmtNum(uDetail.stats.totalSpentToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="card kpi">
                  <span class="muted">{uiCopy.users.statsAvg}</span>
                  <strong>{`${fmtNum(uDetail.stats.averagePurchaseToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
              </div>
            )}

            <div class="card stack-sm">
              <strong>{uiCopy.users.adjustWallet}</strong>
              <div class="chip-row">
                {uiCopy.users.walletQuickReasons.map((qr, i) => (
                  <button
                    key={i}
                    type="button"
                    class="btn btn-sm"
                    onClick={() => setWalletReason(qr)}
                  >
                    {qr}
                  </button>
                ))}
              </div>
              <div class="filter-toolbar">
                <Field label={uiCopy.tooltips.walletDeltaLabel ?? uiCopy.toman} tip={uiCopy.tooltips.userWalletAdjust}>
                  <input
                    class="input"
                    dir="ltr"
                    placeholder="+50000 / -10000"
                    value={walletDelta}
                    onInput={(e) => setWalletDelta((e.target as HTMLInputElement).value)}
                  />
                </Field>
                <Field label={uiCopy.users.reason}>
                  <input
                    class="input"
                    placeholder={uiCopy.users.reason}
                    value={walletReason}
                    onInput={(e) => setWalletReason((e.target as HTMLInputElement).value)}
                  />
                </Field>
                <button
                  type="button"
                  class="btn btn-primary"
                  disabled={props.busyKey !== null || !normalizeDigitsInput(walletDelta)}
                  onClick={() =>
                    void props.onRunAction(
                      `u-wal-${uDetail.user.id}`,
                      async () => {
                        await adminApi.adjustWallet(
                          uDetail.user.id,
                          Number(normalizeDigitsInput(walletDelta)),
                          walletReason || undefined,
                        );
                        setWalletDelta('');
                        setWalletReason('');
                        await props.onSelectUser(uDetail.user.id);
                        await props.onSearch();
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {uiCopy.users.apply}
                </button>
              </div>
            </div>

            <div class="grid grid-2">
              <div class="card stack-xs">
                <strong>{uiCopy.users.giftTitle}</strong>
                <Field label={uiCopy.users.giftProductLabel} tip={uiCopy.users.giftProductTip}>
                  <select
                    class="select"
                    value={giftProductId}
                    onChange={(e) => setGiftProductId(Number((e.target as HTMLSelectElement).value))}
                  >
                    {props.products.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <div class="grid grid-2">
                  <Field label={uiCopy.users.giftGbLabel} tip={uiCopy.users.giftGbTip}>
                    <input
                      class="input"
                      dir="ltr"
                      value={giftGb}
                      onInput={(e) => setGiftGb((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <Field label={uiCopy.users.giftDaysLabel} tip={uiCopy.users.giftDaysTip}>
                    <input
                      class="input"
                      dir="ltr"
                      value={giftDays}
                      onInput={(e) => setGiftDays((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                </div>
                <Field label={uiCopy.users.giftUsernameLabel} tip={uiCopy.users.giftUsernameTip}>
                  <input
                    class="input"
                    dir="ltr"
                    value={giftUsername}
                    onInput={(e) => setGiftUsername((e.target as HTMLInputElement).value)}
                  />
                </Field>
                <label class="checkbox-row">
                  <input
                    type="checkbox"
                    checked={giftNotify}
                    onChange={(e) => setGiftNotify((e.target as HTMLInputElement).checked)}
                  />
                  <span>{uiCopy.users.giftNotifyLabel}</span>
                </label>
                <button
                  type="button"
                  class="btn btn-primary"
                  disabled={props.busyKey !== null || !giftProductId}
                  onClick={() =>
                    void props.onRunAction(
                      `u-gift-${uDetail.user.id}`,
                      async () => {
                        await adminApi.giftUserSubscription(uDetail.user.id, {
                          productId: giftProductId,
                          trafficGb: Number(normalizeDigitsInput(giftGb)) || 10,
                          durationDays: Number(normalizeDigitsInput(giftDays)) || 30,
                          desiredUsername: giftUsername.trim() || undefined,
                          notifyUser: giftNotify,
                        });
                        setGiftUsername('');
                        await props.onSelectUser(uDetail.user.id);
                        return uiCopy.users.giftSuccess;
                      },
                      uiCopy.users.giftSuccess,
                    )
                  }
                >
                  {uiCopy.users.giftSubmitBtn}
                </button>
              </div>

              <div class="card stack-sm">
                <strong>{uiCopy.users.dmTitle}</strong>
                <Field label={uiCopy.users.dmLabel} tip={uiCopy.users.dmTip}>
                  <textarea
                    class="textarea"
                    rows={3}
                    placeholder={uiCopy.users.dmPlaceholder}
                    value={dmText}
                    onInput={(e) => setDmText((e.target as HTMLTextAreaElement).value)}
                  />
                </Field>
                <button
                  type="button"
                  class="btn btn-primary"
                  disabled={props.busyKey !== null || !dmText.trim()}
                  onClick={() =>
                    void props.onRunAction(
                      `u-dm-${uDetail.user.id}`,
                      async () => {
                        await adminApi.messageUser(uDetail.user.id, dmText.trim());
                        setDmText('');
                        return uiCopy.users.dmSuccess;
                      },
                      uiCopy.users.dmSuccess,
                    )
                  }
                >
                  {uiCopy.users.dmSendBtn}
                </button>

                <Field label={uiCopy.users.notesLabel} tip={uiCopy.users.notesTip}>
                  <textarea
                    class="textarea"
                    rows={2}
                    value={notesDraft}
                    onInput={(e) => setNotesDraft((e.target as HTMLTextAreaElement).value)}
                  />
                </Field>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction(
                      `u-notes-${uDetail.user.id}`,
                      async () => {
                        await adminApi.updateUserNotes(uDetail.user.id, notesDraft.trim() || null);
                        await props.onSelectUser(uDetail.user.id);
                      },
                      uiCopy.statusFeedback.savedOk,
                    )
                  }
                >
                  {uiCopy.users.saveNotesBtn}
                </button>

                <Field label={uiCopy.users.customCommissionLabel} tip={uiCopy.users.customCommissionTip}>
                  <div class="row-wrap">
                    <input
                      class="input max-w-240"
                      dir="ltr"
                      value={commDraft}
                      onInput={(e) => setCommDraft((e.target as HTMLInputElement).value)}
                    />
                    <button
                      type="button"
                      class="btn btn-sm nowrap-col"
                      disabled={props.busyKey !== null}
                      onClick={() =>
                        void props.onRunAction(
                          `u-comm-${uDetail.user.id}`,
                          async () => {
                            const parsed = commDraft.trim() ? Number(normalizeDigitsInput(commDraft)) : null;
                            await adminApi.updateUserCommission(uDetail.user.id, parsed);
                            await props.onSelectUser(uDetail.user.id);
                          },
                          uiCopy.statusFeedback.savedOk,
                        )
                      }
                    >
                      {uiCopy.users.saveCommissionBtn}
                    </button>
                  </div>
                </Field>
              </div>
            </div>

            {uDetail.subscriptions.length > 0 && (
              <div class="card stack-xs">
                <strong>{`${uiCopy.users.subscriptionsCount}: ${fmtNum(uDetail.subscriptions.length, loc)}`}</strong>
                {uDetail.subscriptions.map((s) => (
                  <div key={s.id} class="row-between">
                    <div class="row-wrap">
                      <strong>{s.label}</strong>
                      <bdi dir="ltr" class="mono muted">{`${s.providerKey} / ${s.upstreamId}`}</bdi>
                      <span class="badge">
                        {uiCopy.subscriptions.statuses[s.status] ?? s.status}
                      </span>
                    </div>
                    <div class="row-wrap">
                      {s.subscriptionUrl && (
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => void handleCopyLink(s.subscriptionUrl)}
                        >
                          {uiCopy.users.copyLinkSub}
                        </button>
                      )}
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() =>
                          void props.onRunAction(
                            `u-sub-sync-${s.id}`,
                            async () => {
                              await adminApi.syncSubscription(s.id);
                              await props.onSelectUser(uDetail.user.id);
                            },
                            uiCopy.statusFeedback.actionOk,
                          )
                        }
                      >
                        {uiCopy.users.syncSub}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {uDetail.orders && uDetail.orders.length > 0 && (
              <div class="card stack-xs">
                <strong>{uiCopy.users.ordersLabel}</strong>
                {uDetail.orders.map((o) => (
                  <div key={o.id} class="row-between">
                    <div class="row-wrap">
                      <bdi dir="ltr" class="mono">{`#${o.id}`}</bdi>
                      <span>{`${fmtNum(o.amountToman, loc)} ${uiCopy.toman}`}</span>
                      <span class="badge">{uiCopy.orders.statuses[o.status] ?? o.status}</span>
                    </div>
                    {o.status === 'paid_provisioning_failed' && (
                      <div class="row-wrap">
                        <input
                          class="input"
                          dir="ltr"
                          placeholder={uiCopy.users.retryWithUsernamePlaceholder}
                          value={retryUsernames[o.id] ?? ''}
                          onInput={(e) =>
                            setRetryUsernames((prev) => ({
                              ...prev,
                              [o.id]: (e.target as HTMLInputElement).value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          class="btn btn-sm btn-primary"
                          onClick={() =>
                            void props.onRunAction(
                              `u-retry-${o.id}`,
                              async () => {
                                await adminApi.retryOrder(o.id, retryUsernames[o.id]);
                                await props.onSelectUser(uDetail.user.id);
                              },
                              uiCopy.statusFeedback.actionOk,
                            )
                          }
                        >
                          {uiCopy.users.retryOrder}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-danger"
                          onClick={() =>
                            void props.onRunAction(
                              `u-refund-${o.id}`,
                              async () => {
                                await adminApi.refundOrder(o.id);
                                await props.onSelectUser(uDetail.user.id);
                              },
                              uiCopy.statusFeedback.actionOk,
                            )
                          }
                        >
                          {uiCopy.users.refundOrder}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {uDetail.transactions.length > 0 && (
              <div class="card stack-xs">
                <strong>{uiCopy.users.transactionsLabel}</strong>
                <div class="table-scroll">
                  <table class="table">
                    <tbody>
                      {uDetail.transactions.slice(0, 12).map((tx) => (
                        <tr key={tx.id}>
                          <td>{uiCopy.transactions.types[tx.type] ?? tx.type}</td>
                          <td class="num">{fmtNum(tx.amountToman, loc)}</td>
                          <td>{tx.note ?? '—'}</td>
                          <td>{fmtTime(tx.createdAt, loc)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div class="card stack-xs">
              <div class="row-between">
                <strong>{uiCopy.users.sentMessagesLabel}</strong>
                <span class="badge mono">{fmtNum(totalUserMessages, loc)}</span>
              </div>
              {userMessages.length === 0 ? (
                <span class="muted">{uiCopy.users.noMessages}</span>
              ) : (
                <div class="stack-xs">
                  {userMessages.map((msg) => (
                    <div key={msg.id} class="card stack-xs">
                      <div class="row-between">
                        <div class="row-wrap">
                          <span class="badge">
                            {uiCopy.users.messageKinds[msg.kind] ?? msg.kind}
                          </span>
                          <span
                            class={`badge ${msg.deliveryStatus === 'sent' ? 'badge-ok' : 'badge-err'}`}
                          >
                            {msg.deliveryStatus === 'sent'
                              ? uiCopy.users.messageSentBadge
                              : uiCopy.users.messageFailedBadge}
                          </span>
                        </div>
                        <span class="muted">{fmtTime(msg.createdAt, loc)}</span>
                      </div>
                      <div class="preline">{msg.text}</div>
                      {msg.errorMessage && (
                        <span class="muted ltr-code">{msg.errorMessage}</span>
                      )}
                    </div>
                  ))}
                  {userMessages.length < totalUserMessages && (
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={loadingMoreMessages}
                      onClick={async () => {
                        setLoadingMoreMessages(true);
                        try {
                          const res = await adminApi.getUserMessages(
                            uDetail.user.id,
                            50,
                            userMessages.length,
                          );
                          setExtraMessages((prev) => [...prev, ...res.messages]);
                        } finally {
                          setLoadingMoreMessages(false);
                        }
                      }}
                    >
                      {uiCopy.users.loadMoreMessagesBtn}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
