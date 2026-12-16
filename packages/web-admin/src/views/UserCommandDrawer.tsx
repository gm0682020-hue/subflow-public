import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminProduct,
  type AdminUiCopy,
  type SanaeiClientDiagnostics,
} from '../api/client.js';
import { Field, fmtGb, fmtNum, fmtPercent, fmtTime, normalizeDigitsInput, UsagePair } from '../components/Field.js';
import { SvgProgressBar } from '../components/Charts.js';
import { Modal } from '../components/Modal.js';

type DrawerSubtab = 'receipts' | 'subs' | 'wallet' | 'orders' | 'tools';

export function UserCommandDrawer(props: {
  userId: number | null;
  uiCopy: AdminUiCopy;
  onClose: () => void;
  onStatus: (msg: string, isError?: boolean) => void;
  onDataChanged?: () => void;
  onNavigateTab?: (tab: string) => void;
}) {
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof adminApi.getUserDetail>> | null>(null);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<DrawerSubtab>('receipts');
  const [lightboxImg, setLightboxImg] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [restrictInstantOnReject, setRestrictInstantOnReject] = useState(true);
  const [trustNote, setTrustNote] = useState('');
  const [walletDelta, setWalletDelta] = useState('');
  const [walletReason, setWalletReason] = useState('');
  const [dmText, setDmText] = useState('');
  const [adminNotes, setAdminNotes] = useState('');
  const [customComm, setCustomComm] = useState('');
  const [giftProdId, setGiftProdId] = useState<number>(0);
  const [giftGb, setGiftGb] = useState('20');
  const [giftDays, setGiftDays] = useState('30');
  const [giftUser, setGiftUser] = useState('');
  const [giftNotify, setGiftNotify] = useState(true);
  const [sanaeiDiag, setSanaeiDiag] = useState<Record<number, SanaeiClientDiagnostics>>({});

  const locale = props.uiCopy.locale;

  const load = async (uid: number) => {
    setLoading(true);
    try {
      const [d, cat] = await Promise.all([adminApi.getUserDetail(uid), adminApi.getCatalog()]);
      setDetail(d);
      setProducts(cat.products);
      setTrustNote(d.user.instantTrustNote ?? '');
      setAdminNotes(d.user.adminNotes ?? '');
      setCustomComm(d.user.customCommissionPercent != null ? String(d.user.customCommissionPercent) : '');
      if (cat.products.length > 0 && giftProdId === 0) {
        setGiftProdId(cat.products[0]!.id);
      }
    } catch (err) {
      props.onStatus(err instanceof Error ? err.message : 'Load failed', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (props.userId) {
      setTab('receipts');
      void load(props.userId);
    } else {
      setDetail(null);
    }
  }, [props.userId]);

  if (!props.userId) return null;

  const refreshAll = async () => {
    if (props.userId) await load(props.userId);
    props.onDataChanged?.();
  };

  const u = detail?.user;
  const stats = detail?.stats;

  const handleReviewReceipt = async (
    receiptId: number,
    decision: 'approved' | 'rejected',
    enforcementMode?: 'auto_revoke' | 'manual_only',
  ) => {
    try {
      await adminApi.reviewReceipt(
        receiptId,
        decision,
        decision === 'rejected' ? rejectReason.trim() || undefined : undefined,
        undefined,
        decision === 'rejected'
          ? { enforcementMode, restrictUserInstant: restrictInstantOnReject }
          : undefined,
      );
      setRejectReason('');
      props.onStatus(decision === 'approved' ? props.uiCopy.receipts.approvedMsg : props.uiCopy.receipts.rejectedMsg);
      await refreshAll();
    } catch (err) {
      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
    }
  };

  const handleEnforce = async (receiptId: number, mode: 'auto_revoke' | 'manual_resolved') => {
    try {
      await adminApi.enforceReceipt(receiptId, {
        mode,
        restrictUserInstant: restrictInstantOnReject,
      });
      props.onStatus(props.uiCopy.statusFeedback.actionOk);
      await refreshAll();
    } catch (err) {
      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
    }
  };

  const uCopy = props.uiCopy.users;
  const rCopy = props.uiCopy.receipts;
  const sCopy = props.uiCopy.subscriptions;

  return (
    <div
      class="user-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div class="user-drawer-panel">
        <div class="user-drawer-header">
          <div class="row-between">
            <div class="row-wrap">
              <strong>{uCopy.drawerTitle}</strong>
              {u && (
                <span class="badge badge-info row-inline-tight">
                  {u.username ? (
                    <bdi dir="ltr" class="mono">@{u.username}</bdi>
                  ) : (
                    <span>{u.firstName || `#${u.id}`}</span>
                  )}
                  <bdi dir="ltr" class="num">(#{u.id})</bdi>
                </span>
              )}
              {u?.instantDeliveryBlocked ? (
                <span class="badge badge-err">{uCopy.instantBlockedBadge}</span>
              ) : (
                <span class="badge badge-ok">{uCopy.instantAllowedBadge}</span>
              )}
              {u?.isBanned === 1 && <span class="badge badge-err">{uCopy.filterBanned}</span>}
              {u?.botBlockedAt && <span class="badge badge-warn">{uCopy.filterBotBlocked}</span>}
            </div>
            <button type="button" class="btn btn-sm" onClick={props.onClose}>
              {props.uiCopy.common.closeModal}
            </button>
          </div>

          {u && (
            <div class="row-between">
              <div class="row-wrap">
                <button
                  type="button"
                  class={`btn btn-sm ${u.instantDeliveryBlocked ? 'btn-success' : 'btn-danger'}`}
                  onClick={async () => {
                    try {
                      await adminApi.updateUserInstantTrust(u.id, !u.instantDeliveryBlocked, trustNote.trim() || null);
                      props.onStatus(props.uiCopy.statusFeedback.savedOk);
                      await refreshAll();
                    } catch (err) {
                      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                    }
                  }}
                >
                  {u.instantDeliveryBlocked ? uCopy.toggleInstantUnblockBtn : uCopy.toggleInstantBlockBtn}
                </button>
                <button
                  type="button"
                  class={`btn btn-sm ${u.isBanned ? 'btn-success' : 'btn-danger'}`}
                  onClick={async () => {
                    try {
                      await adminApi.banUser(u.id, u.isBanned !== 1);
                      props.onStatus(props.uiCopy.statusFeedback.actionOk);
                      await refreshAll();
                    } catch (err) {
                      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                    }
                  }}
                >
                  {u.isBanned === 1 ? uCopy.unban : uCopy.ban}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={async () => {
                    try {
                      await adminApi.resetTrial(u.id);
                      props.onStatus(props.uiCopy.statusFeedback.actionOk);
                      await refreshAll();
                    } catch (err) {
                      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                    }
                  }}
                >
                  {uCopy.resetTrial}
                </button>
                <button
                  type="button"
                  class={`btn btn-sm ${detail?.telegramAdminRecord ? 'badge-info' : ''}`}
                  onClick={async () => {
                    try {
                      if (detail?.telegramAdminRecord) {
                        await adminApi.removeTelegramAdmin(detail.telegramAdminRecord.id);
                      } else {
                        await adminApi.addTelegramAdmin(String(u.id), 'admin');
                      }
                      props.onStatus(props.uiCopy.statusFeedback.actionOk);
                      await refreshAll();
                    } catch (err) {
                      props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                    }
                  }}
                >
                  {detail?.telegramAdminRecord ? uCopy.demoteTgAdmin : uCopy.promoteTgAdmin}
                </button>
              </div>
              <input
                class="input max-w-240"
                placeholder={uCopy.trustNotePlaceholder}
                value={trustNote}
                onInput={(e) => setTrustNote((e.target as HTMLInputElement).value)}
              />
            </div>
          )}

          {u && stats && (
            <div class="kpi-strip">
              <div class="kpi">
                <span class="kpi-label">{uCopy.balance}</span>
                <strong class="num">{fmtNum(u.walletBalance, locale)} {props.uiCopy.toman}</strong>
              </div>
              <div class="kpi">
                <span class="kpi-label">{uCopy.statsTotal}</span>
                <strong class="num">{fmtNum(stats.totalSpentToman, locale)} {props.uiCopy.toman}</strong>
                <span class="kpi-sub num">{fmtNum(stats.completedPurchaseCount, locale)} {uCopy.statsSuccess}</span>
              </div>
              <div class="kpi">
                <span class="kpi-label">{uCopy.receiptsLabel}</span>
                <strong class="num">
                  <bdi dir="ltr">
                    {fmtNum(stats.approvedReceiptsCount ?? 0, locale)} / {fmtNum(stats.rejectedReceiptsCount ?? 0, locale)}
                  </bdi>
                </strong>
                <span class="kpi-sub num">{fmtNum(stats.pendingInstantCount ?? 0, locale)} {rCopy.instantBadge}</span>
              </div>
            </div>
          )}

          <div class="subtabs">
            {(['receipts', 'subs', 'wallet', 'orders', 'tools'] as DrawerSubtab[]).map((k) => (
              <button
                key={k}
                type="button"
                class={`subtab-pill ${tab === k ? 'subtab-pill-active' : ''}`}
                onClick={() => setTab(k)}
              >
                {uCopy.drawerTabs[k]}
              </button>
            ))}
          </div>
        </div>

        <div class="user-drawer-body">
          {loading && !detail ? (
            <div class="empty-box">{props.uiCopy.statusFeedback.loading}</div>
          ) : !detail ? (
            <div class="empty-box">{props.uiCopy.common.noData}</div>
          ) : (
            <>
              {tab === 'receipts' && (
                <div class="stack-sm">
                  <div class="row-between">
                    <input
                      class="input"
                      placeholder={rCopy.reasonPlaceholder}
                      value={rejectReason}
                      onInput={(e) => setRejectReason((e.target as HTMLInputElement).value)}
                    />
                    <label class="check-inline">
                      <input
                        type="checkbox"
                        checked={restrictInstantOnReject}
                        onChange={(e) => setRestrictInstantOnReject((e.target as HTMLInputElement).checked)}
                      />
                      <span>{rCopy.restrictUserInstantCheck}</span>
                    </label>
                  </div>

                  {(detail.receipts ?? []).length === 0 ? (
                    <div class="empty-box">{props.uiCopy.common.noData}</div>
                  ) : (
                    (detail.receipts ?? []).map((r) => {
                      const imgUrl = r.imagePath ? `/api/admin/receipts/${r.id}/image` : null;
                      return (
                        <div key={r.id} class="card stack-xs">
                          <div class="row-between">
                            <div class="row-wrap">
                              <strong class="num">#{r.id}</strong>
                              <span class={`badge ${r.status === 'approved' ? 'badge-ok' : r.status === 'rejected' ? 'badge-err' : 'badge-warn'}`}>
                                {rCopy.statuses[r.status] ?? r.status}
                              </span>
                              {r.instantProvisioned === 1 && (
                                <span class="badge badge-info">{rCopy.instantBadge}</span>
                              )}
                              {r.enforcementStatus && r.enforcementStatus !== 'none' && (
                                <span class={`badge ${r.enforcementStatus === 'manual_pending' ? 'badge-err' : 'badge-warn'}`}>
                                  {rCopy.enforcementStatuses[r.enforcementStatus as keyof typeof rCopy.enforcementStatuses] ?? r.enforcementStatus}
                                </span>
                              )}
                            </div>
                            <span class="num muted">{fmtTime(r.createdAt, locale)}</span>
                          </div>

                          <div class="row-between">
                            <span class="num">
                              <strong>{fmtNum(r.amountToman, locale)} {props.uiCopy.toman}</strong>
                              {r.purpose === 'wallet_topup' ? ` (${rCopy.purposeTopup})` : ` (${rCopy.purposeOrder})`}
                            </span>
                            {imgUrl && (
                              <button type="button" class="btn btn-sm" onClick={() => setLightboxImg(imgUrl)}>
                                {rCopy.zoomBtn}
                              </button>
                            )}
                          </div>

                          {r.rejectionReason && (
                            <div class="muted">{rCopy.reasonNoteLabel}: {r.rejectionReason}</div>
                          )}

                          {r.status === 'pending' && (
                            <div class="row-wrap">
                              <button
                                type="button"
                                class="btn btn-sm btn-success"
                                onClick={() => void handleReviewReceipt(r.id, 'approved')}
                              >
                                {rCopy.approve}
                              </button>
                              <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                onClick={() => void handleReviewReceipt(r.id, 'rejected', 'auto_revoke')}
                              >
                                {rCopy.rejectAutoRevokeBtn}
                              </button>
                              <button
                                type="button"
                                class="btn btn-sm btn-warn"
                                onClick={() => void handleReviewReceipt(r.id, 'rejected', 'manual_only')}
                              >
                                {rCopy.rejectSoftManualBtn}
                              </button>
                            </div>
                          )}

                          {r.status === 'rejected' && r.enforcementStatus === 'manual_pending' && (
                            <div class="row-wrap">
                              <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                onClick={() => void handleEnforce(r.id, 'auto_revoke')}
                              >
                                {rCopy.enforceAutoBtn}
                              </button>
                              <button
                                type="button"
                                class="btn btn-sm"
                                onClick={() => void handleEnforce(r.id, 'manual_resolved')}
                              >
                                {rCopy.enforceResolvedBtn}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {tab === 'subs' && (
                <div class="stack-sm">
                  {detail.subscriptions.length === 0 ? (
                    <div class="empty-box">{uCopy.noSubs}</div>
                  ) : (
                    detail.subscriptions.map((sub) => {
                      const used = sub.usedBytes ?? 0;
                      const total = sub.totalBytes ?? 0;
                      const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
                      const isActive = sub.status === 'active' || sub.status === 'on_hold';
                      const diag = sanaeiDiag[sub.id];
                      return (
                        <div key={sub.id} class="card stack-xs">
                          <div class="row-between">
                            <div class="row-wrap">
                              <strong class="num">#{sub.id} — {sub.label}</strong>
                              <span class={`badge ${isActive ? 'badge-ok' : 'badge-warn'}`}>
                                {sCopy.statuses[sub.status] ?? sub.status}
                              </span>
                              <span class="badge mono">{sub.providerKey}</span>
                            </div>
                            <span class="num muted">{sub.expiresAtMs ? fmtTime(sub.expiresAtMs, locale) : sCopy.noExpiry}</span>
                          </div>

                          <div class="stack-xs">
                            <div class="row-between muted num">
                              <UsagePair
                                usedBytes={used}
                                totalBytes={total}
                                unitLabel={props.uiCopy.common.unitGb}
                                ofLabel={props.uiCopy.common.unitOf}
                                noLimitLabel={sCopy.noLimit}
                                locale={locale}
                              />
                              <span>{fmtPercent(pct, locale, 0)}</span>
                            </div>
                            {total > 0 && <SvgProgressBar percent={pct} />}
                          </div>

                          {sub.subscriptionUrl && (
                            <div class="ltr-code muted">{sub.subscriptionUrl}</div>
                          )}

                          <div class="row-wrap">
                            <button
                              type="button"
                              class={`btn btn-sm ${isActive ? 'btn-danger' : 'btn-success'}`}
                              onClick={async () => {
                                try {
                                  await adminApi.toggleSubscription(sub.id, !isActive);
                                  props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                  await refreshAll();
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {isActive ? sCopy.disableBtn : sCopy.enableBtn}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={async () => {
                                try {
                                  await adminApi.syncSubscription(sub.id);
                                  props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                  await refreshAll();
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {sCopy.syncOneBtn}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={async () => {
                                try {
                                  await adminApi.resetSubscriptionUsage(sub.id);
                                  props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                  await refreshAll();
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {sCopy.resetUsageBtn}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={async () => {
                                try {
                                  const res = await adminApi.resendSubscription(sub.id);
                                  props.onStatus(res.sent ? sCopy.resendOk : 'Delivery failed', !res.sent);
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {sCopy.resendBtn}
                            </button>
                            {sub.canRevoke && (
                              <button
                                type="button"
                                class="btn btn-sm"
                                onClick={async () => {
                                  try {
                                    await adminApi.revokeSubscriptionLink(sub.id);
                                    props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                    await refreshAll();
                                  } catch (err) {
                                    props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                  }
                                }}
                              >
                                {sCopy.revokeLinkBtn}
                              </button>
                            )}
                            <button
                              type="button"
                              class="btn btn-sm btn-warn"
                              onClick={async () => {
                                if (!window.confirm(sCopy.rollbackRenewalConfirm)) return;
                                try {
                                  await adminApi.rollbackSubscriptionRenewal(sub.id);
                                  props.onStatus(sCopy.rollbackRenewalOk);
                                  await refreshAll();
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {sCopy.rollbackRenewalBtn}
                            </button>
                            {sub.isSanaei && (
                              <button
                                type="button"
                                class="btn btn-sm"
                                onClick={async () => {
                                  try {
                                    const res = await adminApi.getSanaeiSubDiagnostics(sub.id);
                                    setSanaeiDiag((prev) => ({ ...prev, [sub.id]: res.diagnostics }));
                                  } catch (err) {
                                    props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                  }
                                }}
                              >
                                {sCopy.sanaeiLoadDiagBtn}
                              </button>
                            )}
                          </div>

                          {diag && (
                            <div class="impact-box">
                              <div class="row-between">
                                <span class={`badge ${diag.isOnline ? 'badge-ok' : 'badge-warn'}`}>
                                  {diag.isOnline ? sCopy.sanaeiOnlineBadge : sCopy.sanaeiOfflineBadge}
                                </span>
                                <span class="num muted">
                                  {sCopy.sanaeiConnectedIpsTitle}: {fmtNum(diag.connectedIps.length, locale)}
                                </span>
                              </div>
                              {diag.connectedIps.length > 0 && (
                                <div class="ltr-code">{diag.connectedIps.join(', ')}</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {tab === 'wallet' && (
                <div class="stack-md">
                  <div class="card stack-sm">
                    <strong>{uCopy.adjustWallet}</strong>
                    <div class="chip-row">
                      {uCopy.walletQuickReasons.map((r) => (
                        <button
                          key={r}
                          type="button"
                          class="btn btn-sm"
                          onClick={() => setWalletReason(r)}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                    <div class="row-inline">
                      <input
                        class="input max-w-240 num"
                        placeholder="+100000 / -50000"
                        value={walletDelta}
                        onInput={(e) => setWalletDelta(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                      />
                      <input
                        class="input"
                        placeholder={uCopy.reason}
                        value={walletReason}
                        onInput={(e) => setWalletReason((e.target as HTMLInputElement).value)}
                      />
                      <button
                        type="button"
                        class="btn btn-primary"
                        onClick={async () => {
                          const delta = Number(walletDelta.trim());
                          if (!Number.isInteger(delta) || delta === 0) return;
                          try {
                            await adminApi.adjustWallet(u!.id, delta, walletReason.trim() || undefined);
                            setWalletDelta('');
                            setWalletReason('');
                            props.onStatus(props.uiCopy.statusFeedback.savedOk);
                            await refreshAll();
                          } catch (err) {
                            props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                          }
                        }}
                      >
                        {uCopy.apply}
                      </button>
                    </div>
                  </div>

                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>{props.uiCopy.transactions.colType}</th>
                          <th>{props.uiCopy.transactions.colAmount}</th>
                          <th>{props.uiCopy.transactions.colNote}</th>
                          <th>{props.uiCopy.transactions.colTime}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.transactions.map((t) => (
                          <tr key={t.id}>
                            <td>{props.uiCopy.transactions.types[t.type] ?? t.type}</td>
                            <td class="num">{fmtNum(t.amountToman, locale)}</td>
                            <td>{t.note ?? '-'}</td>
                            <td class="num">{fmtTime(t.createdAt, locale)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === 'orders' && (
                <div class="stack-sm">
                  {(detail.orders ?? []).length === 0 ? (
                    <div class="empty-box">{props.uiCopy.common.noData}</div>
                  ) : (
                    (detail.orders ?? []).map((o) => (
                      <div key={o.id} class="card stack-xs">
                        <div class="row-between">
                          <div class="row-wrap">
                            <strong class="num">#{o.id}</strong>
                            <span class="badge">{props.uiCopy.orders.orderTypes[o.orderType] ?? o.orderType}</span>
                            <span class={`badge ${o.status === 'completed' ? 'badge-ok' : o.status.includes('failed') || o.status === 'rejected' ? 'badge-err' : 'badge-warn'}`}>
                              {props.uiCopy.orders.statuses[o.status] ?? o.status}
                            </span>
                            {o.isProvisional === 1 && <span class="badge badge-info">{rCopy.instantBadge}</span>}
                          </div>
                          <span class="num">{fmtNum(o.amountToman, locale)} {props.uiCopy.toman}</span>
                        </div>
                        <div class="row-between muted num">
                          <span class="mono">{o.providerKey}</span>
                          <span>{fmtTime(o.createdAt, locale)}</span>
                        </div>
                        {o.lastError && <div class="dup-alert">{o.lastError}</div>}
                        <div class="row-wrap">
                          {o.status === 'completed' && (
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={async () => {
                                try {
                                  const res = await adminApi.resendOrder(o.id);
                                  props.onStatus(res.sent ? props.uiCopy.orders.resendOk : 'Delivery failed', !res.sent);
                                } catch (err) {
                                  props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                }
                              }}
                            >
                              {props.uiCopy.orders.resendLinkBtn}
                            </button>
                          )}
                          {(o.status === 'paid_provisioning_failed' || o.status === 'paid_provisioning') && (
                            <>
                              <button
                                type="button"
                                class="btn btn-sm btn-primary"
                                onClick={async () => {
                                  try {
                                    await adminApi.retryOrder(o.id);
                                    props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                    await refreshAll();
                                  } catch (err) {
                                    props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                  }
                                }}
                              >
                                {uCopy.retryOrder}
                              </button>
                              <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                onClick={async () => {
                                  try {
                                    await adminApi.refundOrder(o.id);
                                    props.onStatus(props.uiCopy.statusFeedback.actionOk);
                                    await refreshAll();
                                  } catch (err) {
                                    props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                                  }
                                }}
                              >
                                {uCopy.refundOrder}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'tools' && (
                <div class="stack-md">
                  <div class="card stack-sm">
                    <strong>{uCopy.giftTitle}</strong>
                    <div class="grid grid-3">
                      <Field label={uCopy.giftProductLabel}>
                        <select
                          class="select"
                          value={giftProdId}
                          onChange={(e) => setGiftProdId(Number((e.target as HTMLSelectElement).value))}
                        >
                          {products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.providerKey})
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label={uCopy.giftGbLabel}>
                        <input
                          class="input num"
                          value={giftGb}
                          onInput={(e) => setGiftGb(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                        />
                      </Field>
                      <Field label={uCopy.giftDaysLabel}>
                        <input
                          class="input num"
                          value={giftDays}
                          onInput={(e) => setGiftDays(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                        />
                      </Field>
                    </div>
                    <div class="row-between">
                      <input
                        class="input max-w-240"
                        placeholder={uCopy.giftUsernameLabel}
                        value={giftUser}
                        onInput={(e) => setGiftUser((e.target as HTMLInputElement).value)}
                      />
                      <label class="check-inline">
                        <input
                          type="checkbox"
                          checked={giftNotify}
                          onChange={(e) => setGiftNotify((e.target as HTMLInputElement).checked)}
                        />
                        <span>{uCopy.giftNotifyLabel}</span>
                      </label>
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        onClick={async () => {
                          if (!giftProdId) return;
                          try {
                            await adminApi.giftUserSubscription(u!.id, {
                              productId: giftProdId,
                              trafficGb: Number(giftGb),
                              durationDays: Number(giftDays),
                              desiredUsername: giftUser.trim() || undefined,
                              notifyUser: giftNotify,
                            });
                            setGiftUser('');
                            props.onStatus(uCopy.giftSuccess);
                            await refreshAll();
                          } catch (err) {
                            props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                          }
                        }}
                      >
                        {uCopy.giftSubmitBtn}
                      </button>
                    </div>
                  </div>

                  <div class="card stack-sm">
                    <strong>{uCopy.dmTitle}</strong>
                    <textarea
                      class="textarea"
                      placeholder={uCopy.dmPlaceholder}
                      value={dmText}
                      onInput={(e) => setDmText((e.target as HTMLTextAreaElement).value)}
                    />
                    <div class="row-between">
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        onClick={async () => {
                          if (!dmText.trim()) return;
                          try {
                            await adminApi.messageUser(u!.id, dmText.trim());
                            setDmText('');
                            props.onStatus(uCopy.dmSuccess);
                            await refreshAll();
                          } catch (err) {
                            props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                          }
                        }}
                      >
                        {uCopy.dmSendBtn}
                      </button>
                    </div>
                  </div>

                  <div class="card stack-sm">
                    <div class="grid grid-2">
                      <Field label={uCopy.notesLabel} tip={uCopy.notesTip}>
                        <textarea
                          class="textarea"
                          value={adminNotes}
                          onInput={(e) => setAdminNotes((e.target as HTMLTextAreaElement).value)}
                        />
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={async () => {
                            try {
                              await adminApi.updateUserNotes(u!.id, adminNotes.trim() || null);
                              props.onStatus(props.uiCopy.statusFeedback.savedOk);
                              await refreshAll();
                            } catch (err) {
                              props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                            }
                          }}
                        >
                          {uCopy.saveNotesBtn}
                        </button>
                      </Field>
                      <Field label={uCopy.customCommissionLabel} tip={uCopy.customCommissionTip}>
                        <input
                          class="input num"
                          value={customComm}
                          onInput={(e) => setCustomComm(normalizeDigitsInput((e.target as HTMLInputElement).value))}
                        />
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={async () => {
                            const val = customComm.trim() === '' ? null : Number(customComm.trim());
                            try {
                              await adminApi.updateUserCommission(u!.id, val);
                              props.onStatus(props.uiCopy.statusFeedback.savedOk);
                              await refreshAll();
                            } catch (err) {
                              props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                            }
                          }}
                        >
                          {uCopy.saveCommissionBtn}
                        </button>
                      </Field>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <Modal
        open={Boolean(lightboxImg)}
        title={rCopy.zoomBtn}
        closeLabel={props.uiCopy.common.closeModal}
        wide
        onClose={() => setLightboxImg(null)}
      >
        {lightboxImg && (
          <div class="receipt-lightbox-viewport">
            <img src={lightboxImg} alt="Receipt" class="receipt-stage-img zoom-100" />
          </div>
        )}
      </Modal>
    </div>
  );
}
