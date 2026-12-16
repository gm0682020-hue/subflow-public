import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminReceiptRow,
  type AdminUiCopy,
  type ReceiptImpactSummary,
} from '../api/client.js';
import { Field, fmtNum, fmtTime, normalizeDigitsInput, UserLink } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Modal } from '../components/Modal.js';

export type ReceiptFilterValue =
  | 'pending'
  | 'instant_pending'
  | 'manual_pending'
  | 'approved'
  | 'rejected'
  | 'all';

export function ReceiptsTab(props: {
  uiCopy: AdminUiCopy;
  receiptFilter: ReceiptFilterValue;
  receiptSearch: string;
  receiptCounts: {
    pending: number;
    approved: number;
    rejected: number;
    instantPending?: number;
    manualPending?: number;
    all: number;
  };
  receipts: AdminReceiptRow[];
  busyKey: string | null;
  onChangeFilter: (next: ReceiptFilterValue) => void;
  onChangeSearch: (next: string) => void;
  onRunSearch: () => void;
  onOpenUser: (userId: number) => void;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const rCopy = uiCopy.receipts;

  const [rejectReasons, setRejectReasons] = useState<Record<number, string>>({});
  const [approvedAmounts, setApprovedAmounts] = useState<Record<number, string>>({});
  const [restrictUsers, setRestrictUsers] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [impacts, setImpacts] = useState<Record<number, ReceiptImpactSummary>>({});
  const [lightboxImgUrl, setLightboxImgUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState<100 | 150 | 200 | 250>(100);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);

  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => props.receipts.some((r) => r.receipt.id === id)));
  }, [props.receipts]);

  const loadImpact = async (receiptId: number) => {
    try {
      const res = await adminApi.getReceiptImpact(receiptId);
      setImpacts((prev) => ({ ...prev, [receiptId]: res.impact }));
    } catch {
      // Ignore impact fetch error
    }
  };

  const pendingVisibleIds = props.receipts
    .filter((r) => r.receipt.status === 'pending')
    .map((r) => r.receipt.id);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allPendingSelected =
    pendingVisibleIds.length > 0 && pendingVisibleIds.every((id) => selectedIds.includes(id));

  const tabs: Array<{ key: ReceiptFilterValue; label: string; count?: number; warn?: boolean }> = [
    { key: 'pending', label: rCopy.pending, count: props.receiptCounts.pending },
    {
      key: 'instant_pending',
      label: rCopy.filterInstantPending,
      count: props.receiptCounts.instantPending ?? 0,
      warn: (props.receiptCounts.instantPending ?? 0) > 0,
    },
    {
      key: 'manual_pending',
      label: rCopy.filterManualPending,
      count: props.receiptCounts.manualPending ?? 0,
      warn: (props.receiptCounts.manualPending ?? 0) > 0,
    },
    { key: 'approved', label: rCopy.approved, count: props.receiptCounts.approved },
    { key: 'rejected', label: rCopy.rejected, count: props.receiptCounts.rejected },
    { key: 'all', label: rCopy.all, count: props.receiptCounts.all },
  ];

  const exportCsv = () => {
    const header = ['id', 'userId', 'username', 'purpose', 'amountToman', 'status', 'instantProvisioned', 'enforcementStatus', 'createdAt'];
    const lines = [header.join(',')];
    for (const row of props.receipts) {
      const r = row.receipt;
      lines.push(
        [
          r.id,
          r.userId,
          JSON.stringify(row.username ?? ''),
          r.purpose,
          r.amountToman,
          r.status,
          r.instantProvisioned ?? 0,
          r.enforcementStatus ?? 'none',
          new Date(r.createdAt).toISOString(),
        ].join(','),
      );
    }
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipts-${props.receiptFilter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="row-between">
          <div>
            <h2>{rCopy.introTitle}</h2>
            <p>{rCopy.introText}</p>
          </div>
          <button type="button" class="btn btn-sm" onClick={exportCsv}>
            {uiCopy.common.exportCsv}
          </button>
        </div>
      </div>

      <div class="card stack-sm">
        <div class="tabs">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              class={`btn btn-sm ${props.receiptFilter === t.key ? 'btn-primary' : ''}`}
              onClick={() => props.onChangeFilter(t.key)}
            >
              <span>{t.label}</span>
              {typeof t.count === 'number' && (
                <span class={`badge num ${t.warn ? 'badge-err' : ''}`}>{fmtNum(t.count, loc)}</span>
              )}
            </button>
          ))}
        </div>

        <div class="row-between">
          <div class="row-inline">
            <Field label={uiCopy.common.search} tip={uiCopy.tooltips.receiptSearch}>
              <input
                class="input search-input"
                placeholder={rCopy.searchPlaceholder}
                value={props.receiptSearch}
                onInput={(e) => props.onChangeSearch((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') props.onRunSearch();
                }}
              />
            </Field>
            <button type="button" class="btn" onClick={props.onRunSearch}>
              {uiCopy.common.search}
            </button>
          </div>

          {pendingVisibleIds.length > 0 && (
            <label class="check-inline">
              <input
                type="checkbox"
                checked={allPendingSelected}
                onChange={() => {
                  if (allPendingSelected) {
                    setSelectedIds((prev) => prev.filter((id) => !pendingVisibleIds.includes(id)));
                  } else {
                    setSelectedIds((prev) => Array.from(new Set([...prev, ...pendingVisibleIds])));
                  }
                }}
              />
              <span>{uiCopy.common.selectAll}</span>
            </label>
          )}
        </div>
      </div>

      {selectedIds.length > 0 && (
        <div class="bulk-bar">
          <strong class="num">
            {fmtNum(selectedIds.length, loc)} {uiCopy.common.selectedCount}
          </strong>
          <div class="row-wrap">
            <button
              type="button"
              class="btn btn-sm btn-success"
              disabled={props.busyKey !== null}
              onClick={() => {
                if (!window.confirm(rCopy.batchApproveConfirm)) return;
                void props.onRunAction('rcpt-batch-approve', async () => {
                  const res = await adminApi.batchApproveReceipts(selectedIds);
                  setSelectedIds([]);
                  await props.onReload();
                  return `${rCopy.batchApprovedMsg}: ${fmtNum(res.approved, loc)}/${fmtNum(res.total, loc)}`;
                });
              }}
            >
              {rCopy.batchApproveBtn}
            </button>
            <button type="button" class="btn btn-sm" onClick={() => setSelectedIds([])}>
              {uiCopy.common.clearSelection}
            </button>
          </div>
        </div>
      )}

      {props.receipts.length === 0 ? (
        <div class="empty-box">{rCopy.emptyList}</div>
      ) : (
        <div class="stack-md">
          {props.receipts.map((row) => {
            const r = row.receipt;
            const imgUrl = r.imagePath ? `/api/admin/receipts/${r.id}/image` : null;
            const statusClass =
              r.status === 'approved' ? 'badge-ok' : r.status === 'rejected' ? 'badge-err' : 'badge-warn';
            const impact = impacts[r.id];
            const editedRaw = approvedAmounts[r.id] ?? '';
            const editedNum = Number(normalizeDigitsInput(editedRaw));
            const isValidCustomAmt =
              Number.isInteger(editedNum) && editedNum > 0 && editedNum < r.amountToman;
            const restrictChecked =
              restrictUsers[r.id] !== undefined ? restrictUsers[r.id]! : true;

            return (
              <div
                key={r.id}
                class={`card stack-sm ${r.instantProvisioned === 1 && r.status === 'pending' ? 'card-warn-top' : ''}`}
              >
                <div class="row-between">
                  <div class="row-wrap">
                    {r.status === 'pending' && (
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(r.id)}
                        onChange={() => toggleSelect(r.id)}
                      />
                    )}
                    <strong class="num">#{r.id}</strong>
                    <UserLink
                      userId={r.userId}
                      username={row.username}
                      firstName={row.firstName}
                      onOpen={props.onOpenUser}
                    />
                    <span class={`badge ${statusClass}`}>{rCopy.statuses[r.status] ?? r.status}</span>
                    {r.instantProvisioned === 1 && (
                      <span class="badge badge-info">{rCopy.instantBadge}</span>
                    )}
                    {r.enforcementStatus && r.enforcementStatus !== 'none' && (
                      <span class={`badge ${r.enforcementStatus === 'manual_pending' ? 'badge-err' : 'badge-warn'}`}>
                        {rCopy.enforcementStatuses[r.enforcementStatus] ?? r.enforcementStatus}
                      </span>
                    )}
                    {row.instantDeliveryBlocked === 1 && (
                      <span class="badge badge-err">{uiCopy.users.instantBlockedBadge}</span>
                    )}
                    <span class="badge">
                      {r.purpose === 'wallet_topup' ? rCopy.purposeTopup : rCopy.purposeOrder}
                    </span>
                  </div>
                  <span class="num muted">{fmtTime(r.createdAt, loc)}</span>
                </div>

                {row.duplicates?.hasDuplicate && (
                  <div class="dup-alert">
                    {rCopy.duplicateWarning} — {rCopy.duplicateMatchesLabel}{' '}
                    <span class="num">
                      {[...row.duplicates.duplicateImageReceiptIds, ...row.duplicates.duplicateRefReceiptIds]
                        .map((id) => `#${id}`)
                        .join(', ')}
                    </span>
                  </div>
                )}

                <div class="receipt-grid">
                  <div class="stack-xs">
                    <div class="receipt-viewport">
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={`#${r.id}`}
                          class="receipt-stage-img zoom-100"
                          onClick={() => {
                            setZoom(100);
                            setRotation(0);
                            setLightboxImgUrl(imgUrl);
                          }}
                        />
                      ) : (
                        <span class="muted">{rCopy.noImage}</span>
                      )}
                    </div>
                    {imgUrl && (
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() => {
                          setZoom(100);
                          setRotation(0);
                          setLightboxImgUrl(imgUrl);
                        }}
                      >
                        {rCopy.zoomBtn}
                      </button>
                    )}
                  </div>

                  <div class="stack-sm">
                    <div class="row-between">
                      <div>
                        <strong class="num">
                          {fmtNum(r.amountToman, loc)} {uiCopy.toman}
                        </strong>
                        {r.approvedAmountToman && r.approvedAmountToman !== r.amountToman && (
                          <div class="badge badge-warn num">
                            {rCopy.adjustedAmountLabel}: {fmtNum(r.approvedAmountToman, loc)} {uiCopy.toman}
                          </div>
                        )}
                      </div>
                      <div class="row-wrap muted num">
                        {r.cardNumberSnapshot && (
                          <span>
                            {rCopy.cardLabel}: <span class="mono">{r.cardNumberSnapshot}</span>
                          </span>
                        )}
                        {r.referenceCode && (
                          <span>
                            Ref: <span class="mono">{r.referenceCode}</span>
                          </span>
                        )}
                        <span>
                          {uiCopy.users.balance}: {fmtNum(row.walletBalance ?? 0, loc)} {uiCopy.toman}
                        </span>
                      </div>
                    </div>

                    {row.orderType && (
                      <div class="row-wrap muted num">
                        <span>{uiCopy.orders.orderTypes[row.orderType] ?? row.orderType}</span>
                        {row.orderProviderKey && <span class="mono">{row.orderProviderKey}</span>}
                        {row.orderGb && (
                          <span>
                            {fmtNum(row.orderGb, loc)} {uiCopy.common.unitGb}
                          </span>
                        )}
                        {row.orderDays && (
                          <span>
                            {fmtNum(row.orderDays, loc)} {uiCopy.common.unitDay}
                          </span>
                        )}
                        {row.orderDesiredUsername && (
                          <span>
                            {rCopy.desiredUsernameLabel}: <span class="mono">{row.orderDesiredUsername}</span>
                          </span>
                        )}
                      </div>
                    )}

                    {(r.instantProvisioned === 1 || r.enforcementStatus === 'manual_pending') && !impact && (
                      <div>
                        <button type="button" class="btn btn-sm" onClick={() => void loadImpact(r.id)}>
                          {rCopy.impactTitle}
                        </button>
                      </div>
                    )}

                    {impact && (
                      <div class="impact-box">
                        <strong>{rCopy.impactTitle}</strong>
                        {impact.linkedOrder && (
                          <div class="row-between num">
                            <span>{rCopy.impactProvisionalOrder}</span>
                            <span>
                              #{impact.linkedOrder.id} ({uiCopy.orders.statuses[impact.linkedOrder.status] ?? impact.linkedOrder.status})
                            </span>
                          </div>
                        )}
                        {impact.linkedSubscription && (
                          <div class="row-between num">
                            <span>{rCopy.impactProvisionalSub}</span>
                            <span>
                              #{impact.linkedSubscription.id} ({impact.linkedSubscription.label}) —{' '}
                              {uiCopy.subscriptions.statuses[impact.linkedSubscription.status] ?? impact.linkedSubscription.status}
                            </span>
                          </div>
                        )}
                        {impact.provisionalWalletCreditToman > 0 && (
                          <div class="row-between num">
                            <span>{rCopy.impactWalletCredit}</span>
                            <span>
                              {fmtNum(impact.provisionalWalletCreditToman, loc)} {uiCopy.toman}
                            </span>
                          </div>
                        )}
                        {impact.downstreamWalletOrders.length > 0 && (
                          <div class="row-between num">
                            <span>{rCopy.impactDownstreamOrders}</span>
                            <span>{fmtNum(impact.downstreamWalletOrders.length, loc)}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <div class="row-between muted">
                      <span>
                        {rCopy.archiveStatusLabel}:{' '}
                        {rCopy.archiveStatuses[r.archiveStatus] ?? r.archiveStatus}
                      </span>
                      {r.archiveStatus === 'failed' && (
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() =>
                            void props.onRunAction(`arch-${r.id}`, async () => {
                              await adminApi.retryReceiptArchive(r.id);
                              await props.onReload();
                            })
                          }
                        >
                          {rCopy.archiveRetryOne}
                        </button>
                      )}
                    </div>

                    {r.rejectionReason && (
                      <div class="muted">
                        {rCopy.reasonNoteLabel}: {r.rejectionReason}
                      </div>
                    )}

                    {r.status === 'pending' && (
                      <div class="stack-sm">
                        <div class="chip-row">
                          {rCopy.presetRejectionReasons.map((reason) => (
                            <button
                              key={reason}
                              type="button"
                              class="btn btn-sm"
                              onClick={() => setRejectReasons((prev) => ({ ...prev, [r.id]: reason }))}
                            >
                              {reason}
                            </button>
                          ))}
                        </div>

                        <div class="grid grid-2">
                          <Field label={rCopy.reasonNoteLabel} tip={uiCopy.tooltips.rejectionReason}>
                            <input
                              class="input"
                              placeholder={rCopy.reasonPlaceholder}
                              value={rejectReasons[r.id] ?? ''}
                              onInput={(e) =>
                                setRejectReasons((prev) => ({
                                  ...prev,
                                  [r.id]: (e.target as HTMLInputElement).value,
                                }))
                              }
                            />
                          </Field>
                          <Field label={rCopy.editApprovedAmountLabel} tip={uiCopy.tooltips.approvedAmountEdit}>
                            <input
                              class="input num"
                              placeholder={fmtNum(r.amountToman, loc)}
                              value={editedRaw}
                              onInput={(e) =>
                                setApprovedAmounts((prev) => ({
                                  ...prev,
                                  [r.id]: (e.target as HTMLInputElement).value,
                                }))
                              }
                            />
                          </Field>
                        </div>

                        <label class="check-inline">
                          <input
                            type="checkbox"
                            checked={restrictChecked}
                            onChange={(e) =>
                              setRestrictUsers((prev) => ({
                                ...prev,
                                [r.id]: (e.target as HTMLInputElement).checked,
                              }))
                            }
                          />
                          <span>{rCopy.restrictUserInstantCheck}</span>
                        </label>

                        <div class="row-wrap">
                          <button
                            type="button"
                            class="btn btn-success"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `rcpt-app-${r.id}`,
                                async () => {
                                  await adminApi.reviewReceipt(r.id, 'approved');
                                  await props.onReload();
                                },
                                rCopy.approvedMsg,
                              )
                            }
                          >
                            {rCopy.approve}
                          </button>

                          {isValidCustomAmt && (
                            <button
                              type="button"
                              class="btn btn-warn"
                              disabled={props.busyKey !== null}
                              onClick={() =>
                                void props.onRunAction(
                                  `rcpt-under-${r.id}`,
                                  async () => {
                                    await adminApi.reviewReceipt(r.id, 'approved', undefined, editedNum);
                                    await props.onReload();
                                  },
                                  rCopy.underpaidSavedMsg,
                                )
                              }
                            >
                              {rCopy.underpayBtn}
                            </button>
                          )}

                          <button
                            type="button"
                            class="btn btn-danger"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `rcpt-rej-${r.id}`,
                                async () => {
                                  await adminApi.reviewReceipt(
                                    r.id,
                                    'rejected',
                                    rejectReasons[r.id]?.trim() || undefined,
                                    undefined,
                                    {
                                      enforcementMode: 'auto_revoke',
                                      restrictUserInstant: restrictChecked,
                                    },
                                  );
                                  await props.onReload();
                                },
                                rCopy.rejectedMsg,
                              )
                            }
                          >
                            {rCopy.rejectAutoRevokeBtn}
                          </button>

                          <button
                            type="button"
                            class="btn btn-warn"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(
                                `rcpt-soft-${r.id}`,
                                async () => {
                                  await adminApi.reviewReceipt(
                                    r.id,
                                    'rejected',
                                    rejectReasons[r.id]?.trim() || undefined,
                                    undefined,
                                    {
                                      enforcementMode: 'manual_only',
                                      restrictUserInstant: restrictChecked,
                                    },
                                  );
                                  await props.onReload();
                                },
                                rCopy.rejectedMsg,
                              )
                            }
                          >
                            {rCopy.rejectSoftManualBtn}
                          </button>
                        </div>
                      </div>
                    )}

                    {r.status === 'rejected' && r.enforcementStatus === 'manual_pending' && (
                      <div class="row-wrap">
                        <button
                          type="button"
                          class="btn btn-sm btn-danger"
                          disabled={props.busyKey !== null}
                          onClick={() =>
                            void props.onRunAction(`enf-auto-${r.id}`, async () => {
                              await adminApi.enforceReceipt(r.id, {
                                mode: 'auto_revoke',
                                restrictUserInstant: restrictChecked,
                              });
                              await props.onReload();
                              await loadImpact(r.id);
                            })
                          }
                        >
                          {rCopy.enforceAutoBtn}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          disabled={props.busyKey !== null}
                          onClick={() =>
                            void props.onRunAction(`enf-man-${r.id}`, async () => {
                              await adminApi.enforceReceipt(r.id, {
                                mode: 'manual_resolved',
                                restrictUserInstant: restrictChecked,
                              });
                              await props.onReload();
                              await loadImpact(r.id);
                            })
                          }
                        >
                          {rCopy.enforceResolvedBtn}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(lightboxImgUrl)}
        title={rCopy.zoomBtn}
        closeLabel={rCopy.closeZoom}
        wide
        onClose={() => setLightboxImgUrl(null)}
      >
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => setZoom((z) => (z === 100 ? 150 : z === 150 ? 200 : 250))}
          >
            {rCopy.zoomInBtn}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => setZoom((z) => (z === 250 ? 200 : z === 200 ? 150 : 100))}
          >
            {rCopy.zoomOutBtn}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => setRotation((rot) => ((rot + 90) % 360) as 0 | 90 | 180 | 270)}
          >
            {rCopy.rotateBtn}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => {
              setZoom(100);
              setRotation(0);
            }}
          >
            {rCopy.resetViewBtn}
          </button>
        </div>
        {lightboxImgUrl && (
          <div class="receipt-lightbox-viewport">
            <img
              src={lightboxImgUrl}
              alt="Receipt"
              class={`receipt-stage-img zoom-${zoom} rot-${rotation}`}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
