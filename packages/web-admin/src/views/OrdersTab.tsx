import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminOrderDetailPayload,
  type AdminOrderListRow,
  type AdminUiCopy,
  type ProviderCapabilityItem,
} from '../api/client.js';
import { Field, fmtNum, fmtTime } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Modal } from '../components/Modal.js';

type StatusTab = 'all' | 'completed' | 'paid_provisioning_failed' | 'in_progress' | 'awaiting_receipt' | 'rejected';

export function OrdersTab(props: {
  uiCopy: AdminUiCopy;
  providers: ProviderCapabilityItem[];
  externalOrderId: number | null;
  onClearExternalOrderId: () => void;
  onOpenUser: (userId: number) => void;
  setFeedback: (msg: string, isErr?: boolean) => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;

  const [statusFilter, setStatusFilter] = useState<StatusTab>('all');
  const [orderType, setOrderType] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [providerKey, setProviderKey] = useState('');
  const [query, setQuery] = useState('');

  const ORDER_PAGE_SIZE = 80;
  const [orders, setOrders] = useState<AdminOrderListRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const [detail, setDetail] = useState<AdminOrderDetailPayload | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [retryUsername, setRetryUsername] = useState('');
  const [dismissReason, setDismissReason] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadOrders = async (override?: { status?: StatusTab; append?: boolean }) => {
    setLoading(true);
    try {
      const st = override?.status ?? statusFilter;
      const append = Boolean(override?.append);
      const nextOffset = append ? orders.length : 0;
      const res = await adminApi.getOrders({
        status: st === 'all' ? undefined : st,
        orderType: orderType || undefined,
        paymentMethod: paymentMethod || undefined,
        providerKey: providerKey || undefined,
        q: query.trim() || undefined,
        limit: ORDER_PAGE_SIZE,
        offset: nextOffset,
      });
      setOrders((prev) => (append ? [...prev, ...res.orders] : res.orders));
      setHasMore(res.orders.length >= ORDER_PAGE_SIZE);
      setCounts(res.counts);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOrders();
  }, [statusFilter, orderType, paymentMethod, providerKey]);

  const openDetailModal = async (orderId: number) => {
    try {
      const res = await adminApi.getOrderDetail(orderId);
      setDetail(res.detail);
      setRetryUsername(res.detail.order.desiredUsername ?? '');
      setDismissReason('');
      setDetailOpen(true);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    }
  };

  useEffect(() => {
    if (props.externalOrderId) {
      void openDetailModal(props.externalOrderId);
      props.onClearExternalOrderId();
    }
  }, [props.externalOrderId]);

  const handleRetry = async (orderId: number) => {
    setBusyId(orderId);
    try {
      const res = await adminApi.retryOrder(orderId, retryUsername.trim() || undefined);
      props.setFeedback(`${uiCopy.statusFeedback.actionOk} (${res.outcome})`);
      await loadOrders();
      if (detail?.order.id === orderId) {
        await openDetailModal(orderId);
      }
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyId(null);
    }
  };

  const handleRefund = async (orderId: number) => {
    setBusyId(orderId);
    try {
      const res = await adminApi.refundOrder(orderId);
      props.setFeedback(`${uiCopy.statusFeedback.actionOk} (${res.outcome})`);
      await loadOrders();
      if (detail?.order.id === orderId) {
        await openDetailModal(orderId);
      }
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyId(null);
    }
  };

  const handleResend = async (orderId: number) => {
    setBusyId(orderId);
    try {
      await adminApi.resendOrder(orderId);
      props.setFeedback(uiCopy.orders.resendOk);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (orderId: number) => {
    if (!dismissReason.trim()) return;
    setBusyId(orderId);
    try {
      await adminApi.dismissOrder(orderId, dismissReason.trim());
      props.setFeedback(uiCopy.statusFeedback.actionOk);
      await loadOrders();
      await openDetailModal(orderId);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyId(null);
    }
  };

  const copySubUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Ignore in non-HTTPS contexts
    }
  };

  const statusBadgeClass = (st: string) => {
    if (st === 'completed') return 'badge-ok';
    if (st === 'paid_provisioning_failed' || st === 'rejected' || st === 'refunded') return 'badge-err';
    return 'badge-warn';
  };

  const tabs: Array<{ key: StatusTab; label: string; countKey?: string }> = [
    { key: 'all', label: uiCopy.orders.filterAll, countKey: 'all' },
    { key: 'paid_provisioning_failed', label: uiCopy.orders.filterFailed, countKey: 'paid_provisioning_failed' },
    { key: 'in_progress', label: uiCopy.orders.filterInProgress, countKey: 'in_progress' },
    { key: 'awaiting_receipt', label: uiCopy.orders.filterAwaitingReceipt, countKey: 'awaiting_receipt' },
    { key: 'completed', label: uiCopy.orders.filterCompleted, countKey: 'completed' },
    { key: 'rejected', label: uiCopy.orders.filterRejectedRefunded, countKey: 'rejected' },
  ];

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="stack-xs">
          <strong>{uiCopy.orders.introTitle}</strong>
          <p class="muted">{uiCopy.orders.introText}</p>
        </div>
      </div>

      <div class="card stack-sm">
        <div class="row-between">
          <div class="tabs">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                class={`btn btn-sm ${statusFilter === t.key ? 'btn-primary' : ''}`}
                onClick={() => setStatusFilter(t.key)}
              >
                {`${t.label} (${fmtNum(counts[t.countKey ?? t.key] ?? 0, loc)})`}
              </button>
            ))}
          </div>
          <HelpTip text={uiCopy.tooltips.ordersHelp} />
        </div>

        <div class="filter-toolbar">
          <Field label={uiCopy.common.search}>
            <input
              type="text"
              class="input"
              placeholder={uiCopy.orders.searchPlaceholder}
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void loadOrders();
              }}
            />
          </Field>
          <Field label={uiCopy.orders.typeAll}>
            <select
              class="select"
              value={orderType}
              onChange={(e) => setOrderType((e.target as HTMLSelectElement).value)}
            >
              <option value="">{uiCopy.orders.typeAll}</option>
              <option value="purchase">{uiCopy.orders.typePurchase}</option>
              <option value="renew">{uiCopy.orders.typeRenew}</option>
              <option value="trial">{uiCopy.orders.typeTrial}</option>
            </select>
          </Field>
          <Field label={uiCopy.orders.methodAll}>
            <select
              class="select"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod((e.target as HTMLSelectElement).value)}
            >
              <option value="">{uiCopy.orders.methodAll}</option>
              <option value="wallet">{uiCopy.orders.methodWallet}</option>
              <option value="card_to_card">{uiCopy.orders.methodCard}</option>
              <option value="free">{uiCopy.orders.methodFree}</option>
            </select>
          </Field>
          <Field label={uiCopy.catalog.provider}>
            <select
              class="select"
              value={providerKey}
              onChange={(e) => setProviderKey((e.target as HTMLSelectElement).value)}
            >
              <option value="">{uiCopy.subscriptions.providerAll}</option>
              {props.providers.map((p) => (
                <option key={p.providerKey} value={p.providerKey}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>
          <button type="button" class="btn btn-primary" disabled={loading} onClick={() => void loadOrders()}>
            {loading ? uiCopy.statusFeedback.loading : uiCopy.common.search}
          </button>
        </div>

        <div class="table-scroll">
          <table class="table">
            <thead>
              <tr>
                <th>{uiCopy.orders.colId}</th>
                <th>{uiCopy.orders.colUser}</th>
                <th>{uiCopy.orders.colTypeMethod}</th>
                <th>{uiCopy.orders.colProductPanel}</th>
                <th>{uiCopy.orders.colAmount}</th>
                <th>{uiCopy.orders.colStatus}</th>
                <th>{uiCopy.orders.colTime}</th>
                <th>{uiCopy.subscriptions.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((row) => (
                <tr key={row.order.id}>
                  <td>
                    <bdi dir="ltr" class="mono">{`#${row.order.id}`}</bdi>
                  </td>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => props.onOpenUser(row.order.userId)}
                    >
                      <bdi dir="ltr">{row.username ? `@${row.username}` : String(row.order.userId)}</bdi>
                    </button>
                  </td>
                  <td>
                    <div class="stack-xs">
                      <span class="badge">
                        {uiCopy.orders.orderTypes[row.order.orderType] ?? row.order.orderType}
                      </span>
                      <span class="muted">
                        {uiCopy.orders.paymentMethods[row.order.paymentMethod] ?? row.order.paymentMethod}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div class="stack-xs">
                      <span>{row.productName ?? '—'}</span>
                      <bdi dir="ltr" class="muted mono">{row.order.providerKey}</bdi>
                    </div>
                  </td>
                  <td class="num">{`${fmtNum(row.order.amountToman, loc)} ${uiCopy.toman}`}</td>
                  <td>
                    <span class={`badge ${statusBadgeClass(row.order.status)}`}>
                      {uiCopy.orders.statuses[row.order.status] ?? row.order.status}
                    </span>
                  </td>
                  <td>{fmtTime(row.order.createdAt, loc)}</td>
                  <td>
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      onClick={() => void openDetailModal(row.order.id)}
                    >
                      {uiCopy.common.details}
                    </button>
                  </td>
                </tr>
              ))}
              {orders.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <div class="empty-box">{uiCopy.orders.emptyList}</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div class="row-between">
            <span class="muted">{fmtNum(orders.length, loc)}</span>
            <button
              type="button"
              class="btn"
              disabled={loading}
              onClick={() => void loadOrders({ append: true })}
            >
              {loading ? uiCopy.statusFeedback.loading : uiCopy.common.loadMoreBtn}
            </button>
          </div>
        )}
      </div>

      <Modal
        open={detailOpen && detail !== null}
        onClose={() => setDetailOpen(false)}
        title={detail ? `${uiCopy.orders.detailModalTitle} #${detail.order.id}` : ''}
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {detail && (
          <div class="stack-md">
            <div class="row-between">
              <div class="row-wrap">
                <span class={`badge ${statusBadgeClass(detail.order.status)}`}>
                  {uiCopy.orders.statuses[detail.order.status] ?? detail.order.status}
                </span>
                <span class="badge">
                  {uiCopy.orders.orderTypes[detail.order.orderType] ?? detail.order.orderType}
                </span>
                <span class="badge">
                  {uiCopy.orders.paymentMethods[detail.order.paymentMethod] ?? detail.order.paymentMethod}
                </span>
                <strong class="num">{`${fmtNum(detail.order.amountToman, loc)} ${uiCopy.toman}`}</strong>
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={() => {
                    setDetailOpen(false);
                    props.onOpenUser(detail.user.id);
                  }}
                >
                  <bdi dir="ltr">
                    {detail.user.username ? `@${detail.user.username}` : String(detail.user.id)}
                  </bdi>
                </button>
              </div>
              <div class="row-wrap">
                {detail.subscription && (
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={busyId === detail.order.id}
                    onClick={() => void handleResend(detail.order.id)}
                  >
                    {uiCopy.orders.resendLinkBtn}
                  </button>
                )}
                {(detail.order.status === 'paid_provisioning_failed' ||
                  detail.order.status === 'paid_provisioning' ||
                  detail.order.status === 'provisioning_in_progress') && (
                  <>
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      disabled={busyId === detail.order.id}
                      onClick={() => void handleRetry(detail.order.id)}
                    >
                      {uiCopy.metrics.retry}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      disabled={busyId === detail.order.id}
                      onClick={() => void handleRefund(detail.order.id)}
                    >
                      {uiCopy.metrics.refund}
                    </button>
                  </>
                )}
              </div>
            </div>

            {detail.order.paymentMethod === 'wallet' && (
              <div class="card muted">{uiCopy.orders.paidViaWalletNotice}</div>
            )}
            {detail.order.paymentMethod === 'card_to_card' && (
              <div class="card muted">{uiCopy.orders.paidViaCardNotice}</div>
            )}
            {detail.order.paymentMethod === 'free' && (
              <div class="card muted">{uiCopy.orders.paidViaFreeNotice}</div>
            )}

            {detail.order.lastError && (
              <div class="alert-banner stack-xs">
                <strong>{uiCopy.orders.errorTraceTitle}</strong>
                <pre class="mono">{detail.order.lastError}</pre>
              </div>
            )}

            {detail.subscription && (
              <div class="card stack-xs">
                <div class="row-between">
                  <strong>{detail.subscription.label}</strong>
                  <div class="row-wrap">
                    <bdi dir="ltr" class="mono">{detail.subscription.upstreamId}</bdi>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => void copySubUrl(detail.subscription!.subscriptionUrl)}
                    >
                      {uiCopy.subscriptions.copyLinkBtn}
                    </button>
                  </div>
                </div>
                <bdi dir="ltr" class="mono muted">{detail.subscription.subscriptionUrl}</bdi>
              </div>
            )}

            {detail.receipt && (
              <div class="card stack-sm">
                <div class="row-between">
                  <strong>{`${uiCopy.orders.receiptImageTitle} #${detail.receipt.id}`}</strong>
                  <span
                    class={`badge ${
                      detail.receipt.status === 'approved'
                        ? 'badge-ok'
                        : detail.receipt.status === 'rejected'
                          ? 'badge-err'
                          : 'badge-warn'
                    }`}
                  >
                    {uiCopy.receipts.statuses[
                      detail.receipt.status as keyof typeof uiCopy.receipts.statuses
                    ] ?? detail.receipt.status}
                  </span>
                </div>
                {detail.receipt.cardNumberSnapshot && (
                  <div class="row-wrap muted">
                    <span>{uiCopy.receipts.cardLabel}:</span>
                    <bdi dir="ltr" class="mono">{detail.receipt.cardNumberSnapshot}</bdi>
                    {detail.receipt.cardHolderSnapshot && <span>{detail.receipt.cardHolderSnapshot}</span>}
                  </div>
                )}
                {detail.receipt.hasImage && (
                  <div class="receipt-viewport">
                    <img
                      class="receipt-stage-img"
                      src={`/api/admin/receipts/${detail.receipt.id}/image`}
                      alt={`#${detail.receipt.id}`}
                    />
                  </div>
                )}
              </div>
            )}

            {detail.walletTransactions.length > 0 && (
              <div class="card stack-xs">
                <strong>{uiCopy.orders.walletTraceTitle}</strong>
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.transactions.colType}</th>
                        <th>{uiCopy.transactions.colAmount}</th>
                        <th>{uiCopy.transactions.colBalanceAfter}</th>
                        <th>{uiCopy.transactions.colNote}</th>
                        <th>{uiCopy.transactions.colTime}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.walletTransactions.map((tx) => (
                        <tr key={tx.id}>
                          <td>{uiCopy.transactions.types[tx.type] ?? tx.type}</td>
                          <td class="num">
                            <bdi dir="ltr">{fmtNum(tx.amountToman, loc)}</bdi>
                          </td>
                          <td class="num">{fmtNum(tx.balanceAfter, loc)}</td>
                          <td>{tx.note ?? '—'}</td>
                          <td>{fmtTime(tx.createdAt, loc)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(detail.order.status === 'paid_provisioning_failed' ||
              detail.order.status === 'paid_provisioning' ||
              detail.order.status === 'provisioning_in_progress') && (
              <div class="card stack-xs">
                <strong>{uiCopy.users.retryOrder}</strong>
                <div class="row-wrap">
                  <input
                    type="text"
                    class="input max-w-240"
                    dir="ltr"
                    placeholder={uiCopy.users.retryWithUsernamePlaceholder}
                    value={retryUsername}
                    onInput={(e) => setRetryUsername((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="btn btn-sm btn-primary"
                    disabled={busyId === detail.order.id}
                    onClick={() => void handleRetry(detail.order.id)}
                  >
                    {uiCopy.users.retryOrder}
                  </button>
                </div>
              </div>
            )}

            {detail.order.status === 'awaiting_receipt' && (
              <div class="card stack-xs">
                <strong>{uiCopy.orders.dismissOrderBtn}</strong>
                <div class="row-wrap">
                  <input
                    type="text"
                    class="input max-w-240"
                    placeholder={uiCopy.users.reason}
                    value={dismissReason}
                    onInput={(e) => setDismissReason((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    disabled={busyId === detail.order.id || !dismissReason.trim()}
                    onClick={() => void handleDismiss(detail.order.id)}
                  >
                    {uiCopy.orders.dismissOrderBtn}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
