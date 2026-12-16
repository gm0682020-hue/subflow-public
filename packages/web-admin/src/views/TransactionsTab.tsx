import { useEffect, useState } from 'preact/hooks';
import { adminApi, type AdminTransactionRow, type AdminUiCopy } from '../api/client.js';
import { SvgProgressBar } from '../components/Charts.js';
import { Field, fmtNum, fmtTime, normalizeDigitsInput, UserLink } from '../components/Field.js';
import { Modal } from '../components/Modal.js';

function dateInputToTehranMs(dateStr: string, endOfDay: boolean): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return undefined;
  const suffix = endOfDay ? 'T23:59:59.999+03:30' : 'T00:00:00.000+03:30';
  const ms = Date.parse(`${dateStr}${suffix}`);
  return Number.isFinite(ms) ? ms : undefined;
}

const TX_PAGE_SIZE = 80;

export function TransactionsTab(props: {
  uiCopy: AdminUiCopy;
  onOpenUser: (userId: number) => void;
  onOpenOrder: (orderId: number) => void;
  setFeedback: (msg: string, isErr?: boolean) => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;

  const [category, setCategory] = useState<'deposits' | 'in_app' | 'all'>('deposits');
  const [query, setQuery] = useState('');
  const [txType, setTxType] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'amount_desc' | 'amount_asc'>('newest');
  const [rows, setRows] = useState<AdminTransactionRow[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<AdminTransactionRow | null>(null);
  const [deleteAdjustBalance, setDeleteAdjustBalance] = useState(false);
  const [summary, setSummary] = useState<{
    totalCount: number;
    totalCreditsToman: number;
    totalDebitsToman: number;
    totalTopupsToman: number;
    totalCommissionsToman: number;
    totalRefundsToman: number;
    totalClawbacksToman?: number;
    netFlowToman: number;
    byType?: Array<{
      type: string;
      txCount: number;
      sumAmountToman: number;
      absAmountToman: number;
    }>;
  }>({
    totalCount: 0,
    totalCreditsToman: 0,
    totalDebitsToman: 0,
    totalTopupsToman: 0,
    totalCommissionsToman: 0,
    totalRefundsToman: 0,
    totalClawbacksToman: 0,
    netFlowToman: 0,
    byType: [],
  });
  const [loading, setLoading] = useState(false);
  const [selectedTx, setSelectedTx] = useState<AdminTransactionRow | null>(null);
  const [quickUid, setQuickUid] = useState('');
  const [quickDelta, setQuickDelta] = useState('');
  const [quickReason, setQuickReason] = useState('');

  const load = async (append = false) => {
    setLoading(true);
    try {
      const minNum = Number(normalizeDigitsInput(minAmount));
      const maxNum = Number(normalizeDigitsInput(maxAmount));
      const uidNum = Number(normalizeDigitsInput(userIdInput));
      const nextOffset = append ? rows.length : 0;
      const res = await adminApi.getTransactions({
        q: query.trim() || undefined,
        category,
        type: txType || undefined,
        userId: Number.isInteger(uidNum) && uidNum > 0 ? uidNum : undefined,
        minAmount: Number.isFinite(minNum) && minNum > 0 ? minNum : undefined,
        maxAmount: Number.isFinite(maxNum) && maxNum > 0 ? maxNum : undefined,
        dateFromMs: dateInputToTehranMs(dateFrom, false),
        dateToMs: dateInputToTehranMs(dateTo, true),
        sortBy,
        limit: TX_PAGE_SIZE,
        offset: nextOffset,
      });
      setRows((prev) => (append ? [...prev, ...res.transactions] : res.transactions));
      setSummary(res.summary);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
  }, [category, txType, sortBy]);

  const scopedTypeEntries = Object.entries(uiCopy.transactions.types).filter(([k]) => {
    if (category === 'deposits') {
      return k === 'receipt_topup' || k === 'admin_credit' || k === 'referral_commission';
    }
    if (category === 'in_app') {
      return k === 'order_debit' || k === 'order_refund' || k === 'admin_debit' || k === 'fraud_clawback';
    }
    return true;
  });

  const handleConfirmDeleteTx = async () => {
    if (!deleteTarget) return;
    setLoading(true);
    try {
      await adminApi.deleteTransaction(deleteTarget.id, deleteAdjustBalance);
      if (selectedTx?.id === deleteTarget.id) setSelectedTx(null);
      setDeleteTarget(null);
      setDeleteAdjustBalance(false);
      props.setFeedback(uiCopy.transactions.deletedOk);
      await load(false);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setLoading(false);
    }
  };

  const byTypeList = summary.byType ?? [];
  const totalAbsByType = byTypeList.reduce((acc, item) => acc + item.absAmountToman, 0);

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="stack-xs">
          <h2>{uiCopy.transactions.introTitle}</h2>
          <p>{uiCopy.transactions.introText}</p>
        </div>
        <a
          class="btn btn-sm"
          href="/api/admin/export/ledger.csv"
          target="_blank"
          rel="noopener noreferrer"
        >
          {uiCopy.users.exportLedgerCsvBtn}
        </a>
      </div>

      <div class="subtab-bar">
        <button
          type="button"
          class={`btn btn-sm ${category === 'deposits' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('deposits');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryDeposits}
        </button>
        <button
          type="button"
          class={`btn btn-sm ${category === 'in_app' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('in_app');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryInApp}
        </button>
        <button
          type="button"
          class={`btn btn-sm ${category === 'all' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('all');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryAll}
        </button>
      </div>

      <div class="kpi-strip">
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalCredits}</span>
          <strong>{`${fmtNum(summary.totalCreditsToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalDebits}</span>
          <strong>{`${fmtNum(summary.totalDebitsToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalTopups}</span>
          <strong>{`${fmtNum(summary.totalTopupsToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalCommissions}</span>
          <strong>{`${fmtNum(summary.totalCommissionsToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalRefunds}</span>
          <strong>{`${fmtNum(summary.totalRefundsToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.totalClawbacks}</span>
          <strong class="num">{`${fmtNum(summary.totalClawbacksToman ?? 0, loc)} ${uiCopy.toman}`}</strong>
        </div>
        <div class="kpi">
          <span class="muted">{uiCopy.transactions.netFlow}</span>
          <strong>{`${fmtNum(summary.netFlowToman, loc)} ${uiCopy.toman}`}</strong>
        </div>
      </div>

      <div class="card stack-sm">
        <strong>{uiCopy.transactions.quickAdjustTitle}</strong>
        <div class="row-inline">
          <input
            type="text"
            class="input max-w-240 num"
            dir="ltr"
            placeholder={uiCopy.transactions.userIdLabel}
            value={quickUid}
            onInput={(e) => setQuickUid(normalizeDigitsInput((e.target as HTMLInputElement).value))}
          />
          <input
            type="text"
            class="input max-w-240 num"
            dir="ltr"
            placeholder="+100000 / -50000"
            value={quickDelta}
            onInput={(e) => setQuickDelta(normalizeDigitsInput((e.target as HTMLInputElement).value))}
          />
          <input
            type="text"
            class="input"
            placeholder={uiCopy.users.reason}
            value={quickReason}
            onInput={(e) => setQuickReason((e.target as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="btn btn-primary"
            disabled={loading}
            onClick={async () => {
              const uid = Number(quickUid.trim());
              const delta = Number(quickDelta.trim());
              if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(delta) || delta === 0) return;
              setLoading(true);
              try {
                await adminApi.adjustWallet(uid, delta, quickReason.trim() || undefined);
                setQuickUid('');
                setQuickDelta('');
                setQuickReason('');
                props.setFeedback(uiCopy.statusFeedback.savedOk);
                await load(false);
              } catch (err) {
                props.setFeedback(err instanceof Error ? err.message : 'Error', true);
              } finally {
                setLoading(false);
              }
            }}
          >
            {uiCopy.users.apply}
          </button>
        </div>
      </div>

      {byTypeList.length > 0 && (
        <div class="card stack-sm">
          <div class="row-between">
            <strong>{uiCopy.transactions.analyticsBreakdownTitle}</strong>
            <span class="muted">{`${fmtNum(summary.totalCount, loc)} ${uiCopy.tabs.transactions}`}</span>
          </div>
          <div class="grid grid-3">
            {byTypeList.map((b) => {
              const pct = totalAbsByType > 0 ? Math.round((b.absAmountToman * 1000) / totalAbsByType) / 10 : 0;
              return (
                <div key={b.type} class="stack-xs">
                  <div class="row-between">
                    <span>{uiCopy.transactions.types[b.type] ?? b.type}</span>
                    <span class="badge mono">{fmtNum(b.txCount, loc)}</span>
                  </div>
                  <SvgProgressBar percent={pct} />
                  <div class="row-between muted">
                    <span class="num">{`${fmtNum(b.absAmountToman, loc)} ${uiCopy.toman}`}</span>
                    <span class="num">{`${fmtNum(pct, loc)}%`}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div class="card stack-sm">
        <div class="filter-toolbar">
          <Field label={uiCopy.common.search}>
            <input
              type="text"
              class="input"
              placeholder={uiCopy.transactions.searchPlaceholder}
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void load(false);
              }}
            />
          </Field>
          <Field label={uiCopy.transactions.colType} tip={uiCopy.tooltips.ledgerHelp}>
            <select
              class="select"
              value={txType}
              onChange={(e) => setTxType((e.target as HTMLSelectElement).value)}
            >
              <option value="">{uiCopy.transactions.typeAll}</option>
              {scopedTypeEntries.map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label={uiCopy.transactions.userIdLabel}>
            <input
              type="text"
              class="input ltr-code"
              dir="ltr"
              placeholder="123456"
              value={userIdInput}
              onInput={(e) => setUserIdInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void load(false);
              }}
            />
          </Field>
          <Field label={uiCopy.transactions.dateFromLabel}>
            <input
              type="date"
              class="input"
              dir="ltr"
              value={dateFrom}
              onInput={(e) => setDateFrom((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.transactions.dateToLabel}>
            <input
              type="date"
              class="input"
              dir="ltr"
              value={dateTo}
              onInput={(e) => setDateTo((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.transactions.minAmountLabel}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={minAmount}
              onInput={(e) => setMinAmount((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.transactions.maxAmountLabel}>
            <input
              type="text"
              class="input"
              dir="ltr"
              value={maxAmount}
              onInput={(e) => setMaxAmount((e.target as HTMLInputElement).value)}
            />
          </Field>
          <Field label={uiCopy.transactions.sortByLabel}>
            <select
              class="select"
              value={sortBy}
              onChange={(e) =>
                setSortBy((e.target as HTMLSelectElement).value as 'newest' | 'amount_desc' | 'amount_asc')
              }
            >
              <option value="newest">{uiCopy.transactions.sortNewest}</option>
              <option value="amount_desc">{uiCopy.transactions.sortAmountDesc}</option>
              <option value="amount_asc">{uiCopy.transactions.sortAmountAsc}</option>
            </select>
          </Field>
          <button type="button" class="btn btn-primary" disabled={loading} onClick={() => void load(false)}>
            {loading ? uiCopy.statusFeedback.loading : uiCopy.common.search}
          </button>
        </div>

        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>{uiCopy.transactions.colId}</th>
                <th>{uiCopy.transactions.colUser}</th>
                <th>{uiCopy.transactions.colType}</th>
                <th>{uiCopy.transactions.colAmount}</th>
                <th>{uiCopy.transactions.colBalanceAfter}</th>
                <th>{uiCopy.transactions.colRef}</th>
                <th>{uiCopy.transactions.colNote}</th>
                <th>{uiCopy.transactions.colTime}</th>
                <th>{uiCopy.cards.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((tx) => (
                <tr key={tx.id}>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => setSelectedTx(tx)}
                    >
                      <bdi dir="ltr" class="mono">{`#${tx.id}`}</bdi>
                    </button>
                  </td>
                  <td>
                    <UserLink
                      userId={tx.userId}
                      username={tx.username}
                      firstName={tx.firstName}
                      onOpen={props.onOpenUser}
                    />
                  </td>
                  <td>{uiCopy.transactions.types[tx.type] ?? tx.type}</td>
                  <td>
                    <span class={`badge ${tx.amountToman >= 0 ? 'badge-ok' : 'badge-err'}`}>
                      <bdi dir="ltr">{`${tx.amountToman >= 0 ? '+' : ''}${fmtNum(tx.amountToman, loc)}`}</bdi>
                    </span>
                  </td>
                  <td class="num">{`${fmtNum(tx.balanceAfter, loc)} ${uiCopy.toman}`}</td>
                  <td>
                    {tx.referenceType === 'order' && tx.referenceId ? (
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() => props.onOpenOrder(tx.referenceId!)}
                      >
                        <bdi dir="ltr">{`#${tx.referenceId}`}</bdi>
                      </button>
                    ) : tx.referenceType ? (
                      <bdi dir="ltr" class="mono muted">{`${tx.referenceType} #${tx.referenceId ?? ''}`}</bdi>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{tx.note ?? '—'}</td>
                  <td>{fmtTime(tx.createdAt, loc)}</td>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      onClick={() => {
                        setDeleteTarget(tx);
                        setDeleteAdjustBalance(false);
                      }}
                    >
                      {uiCopy.transactions.deleteBtn}
                    </button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9}>
                    <div class="empty-box">{uiCopy.transactions.emptyList}</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {rows.length < summary.totalCount && (
          <div class="row-between">
            <span class="muted">{`${fmtNum(rows.length, loc)} / ${fmtNum(summary.totalCount, loc)}`}</span>
            <button type="button" class="btn" disabled={loading} onClick={() => void load(true)}>
              {loading ? uiCopy.statusFeedback.loading : uiCopy.common.loadMoreBtn}
            </button>
          </div>
        )}
      </div>

      <Modal
        open={selectedTx !== null}
        onClose={() => setSelectedTx(null)}
        title={selectedTx ? `${uiCopy.transactions.detailModalTitle} #${selectedTx.id}` : ''}
        closeLabel={uiCopy.common.closeModal}
      >
        {selectedTx && (
          <div class="stack-sm">
            <div class="subtab-bar">
        <button
          type="button"
          class={`btn btn-sm ${category === 'deposits' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('deposits');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryDeposits}
        </button>
        <button
          type="button"
          class={`btn btn-sm ${category === 'in_app' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('in_app');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryInApp}
        </button>
        <button
          type="button"
          class={`btn btn-sm ${category === 'all' ? 'btn-primary' : ''}`}
          onClick={() => {
            setCategory('all');
            setTxType('');
          }}
        >
          {uiCopy.transactions.categoryAll}
        </button>
      </div>

      <div class="kpi-strip">
              <div class="kpi">
                <span class="muted">{uiCopy.transactions.colType}</span>
                <strong>{uiCopy.transactions.types[selectedTx.type] ?? selectedTx.type}</strong>
              </div>
              <div class="kpi">
                <span class="muted">{uiCopy.transactions.colAmount}</span>
                <strong>{`${fmtNum(selectedTx.amountToman, loc)} ${uiCopy.toman}`}</strong>
              </div>
              <div class="kpi">
                <span class="muted">{uiCopy.transactions.colBalanceAfter}</span>
                <strong>{`${fmtNum(selectedTx.balanceAfter, loc)} ${uiCopy.toman}`}</strong>
              </div>
              <div class="kpi">
                <span class="muted">{uiCopy.transactions.colTime}</span>
                <strong>{fmtTime(selectedTx.createdAt, loc)}</strong>
              </div>
            </div>
            {selectedTx.note && <div class="card">{selectedTx.note}</div>}
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => {
                  const uid = selectedTx.userId;
                  setSelectedTx(null);
                  props.onOpenUser(uid);
                }}
              >
                {uiCopy.receipts.openUserProfile}
              </button>
              {selectedTx.referenceType === 'order' && selectedTx.referenceId && (
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  onClick={() => {
                    const oid = selectedTx.referenceId!;
                    setSelectedTx(null);
                    props.onOpenOrder(oid);
                  }}
                >
                  <bdi dir="ltr">{`#${selectedTx.referenceId}`}</bdi>
                </button>
              )}
              <button
                type="button"
                class="btn btn-sm btn-danger"
                onClick={() => {
                  setDeleteTarget(selectedTx);
                  setDeleteAdjustBalance(false);
                }}
              >
                {uiCopy.transactions.deleteBtn}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `${uiCopy.transactions.deleteConfirmTitle} #${deleteTarget.id}` : ''}
        closeLabel={uiCopy.common.closeModal}
      >
        {deleteTarget && (
          <div class="stack-sm">
            <div class="row-between">
              <span>{uiCopy.transactions.types[deleteTarget.type] ?? deleteTarget.type}</span>
              <strong class="num">{`${fmtNum(deleteTarget.amountToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
            <label class="row-inline">
              <input
                type="checkbox"
                checked={deleteAdjustBalance}
                onChange={(e) => setDeleteAdjustBalance((e.target as HTMLInputElement).checked)}
              />
              <span>{uiCopy.transactions.deleteAdjustBalanceCheck}</span>
            </label>
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-danger"
                disabled={loading}
                onClick={() => void handleConfirmDeleteTx()}
              >
                {uiCopy.transactions.deleteBtn}
              </button>
              <button type="button" class="btn" onClick={() => setDeleteTarget(null)}>
                {uiCopy.catalog.cancel}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
