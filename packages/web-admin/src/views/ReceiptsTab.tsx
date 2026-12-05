import { useState } from 'preact/hooks';
import { adminApi, type AdminReceiptRow, type AdminUiCopy } from '../api/client.js';
import { Field, fmtNum, fmtTime, normalizeDigitsInput } from '../components/Field.js';
import { Modal } from '../components/Modal.js';

type ZoomLevel = 100 | 150 | 200 | 250;
type RotDeg = 0 | 90 | 180 | 270;

const ZOOM_STEPS: readonly ZoomLevel[] = [100, 150, 200, 250];
const ROT_STEPS: readonly RotDeg[] = [0, 90, 180, 270];

export function ReceiptsTab(props: {
  uiCopy: AdminUiCopy;
  receiptFilter: string;
  receiptSearch: string;
  receiptCounts: { pending: number; approved: number; rejected: number; all: number };
  receipts: AdminReceiptRow[];
  busyKey: string | null;
  onChangeFilter: (next: string) => void;
  onChangeSearch: (next: string) => void;
  onRunSearch: () => Promise<void>;
  onOpenUser: (userId: number) => Promise<void>;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const [rejectReasons, setRejectReasons] = useState<Record<number, string>>({});
  const [approvedAmounts, setApprovedAmounts] = useState<Record<number, string>>({});
  const [viewTransforms, setViewTransforms] = useState<Record<number, { zoom: ZoomLevel; rot: RotDeg }>>({});

  const [zoomImgSrc, setZoomImgSrc] = useState<string | null>(null);
  const [zoomTitle, setZoomTitle] = useState<string>('');
  const [modalZoom, setModalZoom] = useState<ZoomLevel>(100);
  const [modalRot, setModalRot] = useState<RotDeg>(0);

  const statuses = ['pending', 'approved', 'rejected', 'all'] as const;

  const getTransform = (id: number) => viewTransforms[id] ?? { zoom: 100 as ZoomLevel, rot: 0 as RotDeg };

  const stepZoom = (id: number, dir: 1 | -1) => {
    const cur = getTransform(id);
    const idx = ZOOM_STEPS.indexOf(cur.zoom);
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + dir));
    setViewTransforms((prev) => ({ ...prev, [id]: { ...cur, zoom: ZOOM_STEPS[nextIdx]! } }));
  };

  const rotateCard = (id: number) => {
    const cur = getTransform(id);
    const next = ROT_STEPS[(ROT_STEPS.indexOf(cur.rot) + 1) % ROT_STEPS.length]!;
    setViewTransforms((prev) => ({ ...prev, [id]: { ...cur, rot: next } }));
  };

  const resetCard = (id: number) => {
    setViewTransforms((prev) => ({ ...prev, [id]: { zoom: 100, rot: 0 } }));
  };

  const openLightbox = (src: string, title: string, init: { zoom: ZoomLevel; rot: RotDeg }) => {
    setZoomImgSrc(src);
    setZoomTitle(title);
    setModalZoom(init.zoom);
    setModalRot(init.rot);
  };

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{uiCopy.receipts.introTitle}</h2>
          <p>{uiCopy.receipts.introText}</p>
        </div>
      </div>

      <section class="card stack-md">
        <div class="row-between">
          <div class="tabs">
            {statuses.map((st) => (
              <button
                key={st}
                type="button"
                class={`btn ${props.receiptFilter === st ? 'btn-primary' : ''}`}
                disabled={props.busyKey !== null}
                onClick={() => props.onChangeFilter(st)}
              >
                {uiCopy.receipts[st]}{' '}
                <span class="num">({fmtNum(props.receiptCounts[st] ?? 0, loc)})</span>
              </button>
            ))}
          </div>
          <div class="row-inline">
            <Field label={uiCopy.receipts.searchPlaceholder} tip={uiCopy.tooltips.receiptSearch}>
              <input
                class="input search-input"
                placeholder={uiCopy.receipts.searchPlaceholder}
                value={props.receiptSearch}
                onInput={(e) => props.onChangeSearch((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void props.onRunSearch();
                }}
              />
            </Field>
            <button
              type="button"
              class="btn btn-primary"
              disabled={props.busyKey !== null}
              onClick={() => void props.onRunSearch()}
            >
              {props.busyKey === 'rcpt-search' ? uiCopy.statusFeedback.loading : uiCopy.users.search}
            </button>
          </div>
        </div>

        {props.receipts.length === 0 && (
          <div class="empty-box">{uiCopy.receipts.emptyList}</div>
        )}

        {props.receipts.map((row) => {
          const r = row.receipt;
          const rawAmt = approvedAmounts[r.id] ?? '';
          const parsedAmt = Number(normalizeDigitsInput(rawAmt));
          const isValidUnderpay = Number.isInteger(parsedAmt) && parsedAmt > 0 && parsedAmt < r.amountToman;
          const reasonVal = rejectReasons[r.id] ?? '';
          const imgUrl = `/api/admin/receipts/${r.id}/image`;
          const tr = getTransform(r.id);

          return (
            <div key={r.id} class="card stack-sm">
              <div class="row-between">
                <div class="row-wrap">
                  <strong class="num">
                    #{r.id} — {fmtNum(r.amountToman, loc)} {uiCopy.toman}
                  </strong>
                  <span class={`badge ${r.purpose === 'order_payment' ? 'badge-warn' : ''}`}>
                    {r.purpose === 'wallet_topup'
                      ? uiCopy.receipts.purposeTopup
                      : uiCopy.receipts.purposeOrder}
                  </span>
                  <span
                    class={`badge ${
                      r.status === 'approved'
                        ? 'badge-ok'
                        : r.status === 'rejected'
                          ? 'badge-err'
                          : 'badge-warn'
                    }`}
                  >
                    {uiCopy.receipts.statuses[r.status] ?? uiCopy.receipts[r.status]}
                  </span>
                  {row.orderProviderKey && (
                    <span class="badge ltr-code">
                      {row.orderProviderKey} • {row.orderGb ?? '—'}G / {row.orderDays ?? '—'}d
                    </span>
                  )}
                  {row.orderDesiredUsername && (
                    <span class="badge">
                      {uiCopy.receipts.desiredUsernameLabel}:{' '}
                      <bdi dir="ltr" class="ltr-code">
                        {row.orderDesiredUsername}
                      </bdi>
                    </span>
                  )}
                </div>

                <div class="row-wrap">
                  <bdi dir="ltr" class="ltr-code">
                    {row.username ? `@${row.username} (${r.userId})` : r.userId}
                  </bdi>
                  {typeof row.walletBalance === 'number' && (
                    <span class="badge num">
                      {uiCopy.users.balance}: {fmtNum(row.walletBalance, loc)} {uiCopy.toman}
                    </span>
                  )}
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={props.busyKey !== null}
                    onClick={() => void props.onOpenUser(r.userId)}
                  >
                    {uiCopy.receipts.openUserProfile}
                  </button>
                </div>
              </div>

              <div class="row-between muted">
                <div class="row-wrap">
                  <span>{fmtTime(r.createdAt, loc)}</span>
                  {r.cardNumberSnapshot && (
                    <span>
                      • {uiCopy.receipts.cardLabel}:{' '}
                      <bdi dir="ltr" class="ltr-code">
                        {r.cardNumberSnapshot}
                      </bdi>
                    </span>
                  )}
                  {r.referenceCode && (
                    <span>
                      • <bdi dir="ltr" class="ltr-code">{r.referenceCode}</bdi>
                    </span>
                  )}
                </div>
                <span
                  class={`badge ${
                    r.archiveStatus === 'archived'
                      ? 'badge-ok'
                      : r.archiveStatus === 'failed'
                        ? 'badge-err'
                        : 'badge-warn'
                  }`}
                >
                  {uiCopy.receipts.archiveStatusLabel}:{' '}
                  {uiCopy.receipts.archiveStatuses[r.archiveStatus] ?? r.archiveStatus}
                </span>
              </div>

              {r.approvedAmountToman != null && r.approvedAmountToman !== r.amountToman && (
                <div class="badge badge-warn num">
                  {uiCopy.receipts.adjustedAmountLabel}: {fmtNum(r.approvedAmountToman, loc)} {uiCopy.toman}
                </div>
              )}
              {r.rejectionReason && (
                <div class="muted">
                  {uiCopy.receipts.reasonNoteLabel}: {r.rejectionReason}
                </div>
              )}
              {r.archiveError && <div class="badge badge-err ltr-code">{r.archiveError}</div>}

              <div class={r.status === 'pending' ? 'receipt-grid' : 'receipt-grid-readonly'}>
                <div class="stack-sm min-w-0">
                  {r.status !== 'pending' && (
                    <div class="card stack-xs">
                      <div class="row-between">
                        <strong>#{r.id}</strong>
                        <span
                          class={`badge ${
                            r.status === 'approved' ? 'badge-ok' : 'badge-err'
                          }`}
                        >
                          {uiCopy.receipts.statuses[r.status] ?? uiCopy.receipts[r.status]}
                        </span>
                      </div>
                      <div class="kpi-strip">
                        <div class="kpi">
                          <span class="muted">{uiCopy.orders.colAmount}</span>
                          <strong class="num">
                            {fmtNum(r.approvedAmountToman ?? r.amountToman, loc)} {uiCopy.toman}
                          </strong>
                        </div>
                        <div class="kpi">
                          <span class="muted">{uiCopy.orders.colTypeMethod}</span>
                          <strong>
                            {r.purpose === 'wallet_topup'
                              ? uiCopy.receipts.purposeTopup
                              : uiCopy.receipts.purposeOrder}
                          </strong>
                        </div>
                      </div>
                      {r.cardNumberSnapshot && (
                        <div class="row-between">
                          <span class="muted">{uiCopy.receipts.cardLabel}</span>
                          <bdi dir="ltr" class="ltr-code">{r.cardNumberSnapshot}</bdi>
                        </div>
                      )}
                      {r.referenceCode && (
                        <div class="row-between">
                          <span class="muted">{uiCopy.transactions.colRef}</span>
                          <bdi dir="ltr" class="ltr-code">{r.referenceCode}</bdi>
                        </div>
                      )}
                    </div>
                  )}
                  {r.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        class="btn btn-success"
                        disabled={props.busyKey !== null}
                        onClick={() =>
                          void props.onRunAction(
                            `rcpt-app-${r.id}`,
                            async () => {
                              const rawEdited = rawAmt.trim()
                                ? Number(normalizeDigitsInput(rawAmt))
                                : undefined;
                              const res = await adminApi.reviewReceipt(
                                r.id,
                                'approved',
                                reasonVal || undefined,
                                rawEdited,
                              );
                              await props.onReload();
                              return res.underpaid
                                ? uiCopy.receipts.underpaidSavedMsg
                                : `${uiCopy.receipts.approvedMsg} (#${r.id})`;
                            },
                          )
                        }
                      >
                        {props.busyKey === `rcpt-app-${r.id}`
                          ? uiCopy.statusFeedback.processing
                          : uiCopy.receipts.approve}
                      </button>

                      <div class="card stack-xs">
                        <span class="muted">{uiCopy.receipts.presetReasonsTitle}</span>
                        <div class="chip-row">
                          {uiCopy.receipts.presetRejectionReasons.map((preset, idx) => (
                            <button
                              key={idx}
                              type="button"
                              class="btn btn-sm btn-danger"
                              disabled={props.busyKey !== null}
                              onClick={() =>
                                void props.onRunAction(
                                  `rcpt-rej-p-${r.id}-${idx}`,
                                  async () => {
                                    await adminApi.reviewReceipt(r.id, 'rejected', preset);
                                    await props.onReload();
                                    return `${uiCopy.receipts.rejectedMsg} (#${r.id})`;
                                  },
                                )
                              }
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        <div class="row-between">
                          <Field label={uiCopy.receipts.reasonPlaceholder} tip={uiCopy.tooltips.rejectionReason}>
                            <input
                              class="input"
                              placeholder={uiCopy.receipts.reasonPlaceholder}
                              value={reasonVal}
                              onInput={(e) =>
                                setRejectReasons({
                                  ...rejectReasons,
                                  [r.id]: (e.target as HTMLInputElement).value,
                                })
                              }
                            />
                          </Field>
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
                                    reasonVal || undefined,
                                  );
                                  await props.onReload();
                                  return `${uiCopy.receipts.rejectedMsg} (#${r.id})`;
                                },
                              )
                            }
                          >
                            {props.busyKey === `rcpt-rej-${r.id}`
                              ? uiCopy.statusFeedback.processing
                              : uiCopy.receipts.reject}
                          </button>
                        </div>
                      </div>

                      <div class="card stack-xs">
                        <div class="row-between">
                          <Field
                            label={uiCopy.receipts.editApprovedAmountLabel}
                            tip={uiCopy.tooltips.approvedAmountEdit}
                          >
                            <input
                              class="input num max-w-240"
                              placeholder={String(r.amountToman)}
                              value={rawAmt}
                              onInput={(e) =>
                                setApprovedAmounts({
                                  ...approvedAmounts,
                                  [r.id]: (e.target as HTMLInputElement).value,
                                })
                              }
                            />
                          </Field>
                          <button
                            type="button"
                            class="btn"
                            disabled={props.busyKey !== null || !isValidUnderpay}
                            onClick={() =>
                              void props.onRunAction(
                                `rcpt-under-${r.id}`,
                                async () => {
                                  const res = await adminApi.reviewReceipt(
                                    r.id,
                                    'approved',
                                    reasonVal || undefined,
                                    parsedAmt,
                                  );
                                  await props.onReload();
                                  return res.underpaid
                                    ? uiCopy.receipts.underpaidSavedMsg
                                    : `${uiCopy.receipts.approvedMsg} (#${r.id})`;
                                },
                              )
                            }
                          >
                            {uiCopy.receipts.underpayBtn}
                          </button>
                        </div>
                        <span class="muted">{uiCopy.receipts.underpayPreviewHint}</span>
                      </div>
                    </>
                  )}

                  {r.archiveStatus === 'failed' && (
                    <button
                      type="button"
                      class="btn btn-primary"
                      disabled={props.busyKey !== null}
                      onClick={() =>
                        void props.onRunAction(
                          `rcpt-arch-${r.id}`,
                          async () => {
                            await adminApi.retryReceiptArchive(r.id);
                            await props.onReload();
                          },
                          uiCopy.statusFeedback.actionOk,
                        )
                      }
                    >
                      {props.busyKey === `rcpt-arch-${r.id}`
                        ? uiCopy.statusFeedback.processing
                        : uiCopy.receipts.archiveRetryOne}
                    </button>
                  )}
                </div>

                <div class="stack-xs min-w-0">
                  {r.imagePath ? (
                    <>
                      <div class="receipt-viewport">
                        <img
                          src={imgUrl}
                          alt={`#${r.id}`}
                          class={`receipt-stage-img zoom-${tr.zoom} rot-${tr.rot}`}
                          onClick={() =>
                            openLightbox(
                              imgUrl,
                              `#${r.id} — ${fmtNum(r.amountToman, loc)} ${uiCopy.toman}`,
                              tr,
                            )
                          }
                        />
                      </div>
                      <div class="row-wrap">
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => stepZoom(r.id, 1)}
                        >
                          {uiCopy.receipts.zoomInBtn}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => stepZoom(r.id, -1)}
                        >
                          {uiCopy.receipts.zoomOutBtn}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => rotateCard(r.id)}
                        >
                          {uiCopy.receipts.rotateBtn}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => resetCard(r.id)}
                        >
                          {uiCopy.receipts.resetViewBtn}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-primary"
                          onClick={() =>
                            openLightbox(
                              imgUrl,
                              `#${r.id} — ${fmtNum(r.amountToman, loc)} ${uiCopy.toman}`,
                              tr,
                            )
                          }
                        >
                          {uiCopy.receipts.zoomBtn}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div class="card">
                      <span class="muted">{uiCopy.receipts.noImage}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      <Modal
        open={zoomImgSrc !== null}
        onClose={() => setZoomImgSrc(null)}
        title={zoomTitle}
        closeLabel={uiCopy.receipts.closeZoom}
        wide
      >
        {zoomImgSrc && (
          <div class="stack-sm">
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => {
                  const idx = ZOOM_STEPS.indexOf(modalZoom);
                  setModalZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, idx + 1)]!);
                }}
              >
                {uiCopy.receipts.zoomInBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => {
                  const idx = ZOOM_STEPS.indexOf(modalZoom);
                  setModalZoom(ZOOM_STEPS[Math.max(0, idx - 1)]!);
                }}
              >
                {uiCopy.receipts.zoomOutBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() =>
                  setModalRot(ROT_STEPS[(ROT_STEPS.indexOf(modalRot) + 1) % ROT_STEPS.length]!)
                }
              >
                {uiCopy.receipts.rotateBtn}
              </button>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => {
                  setModalZoom(100);
                  setModalRot(0);
                }}
              >
                {uiCopy.receipts.resetViewBtn}
              </button>
              <span class="badge mono">{`${modalZoom}% / ${modalRot}°`}</span>
            </div>
            <div class="receipt-lightbox-viewport">
              <img
                src={zoomImgSrc}
                alt={zoomTitle}
                class={`receipt-stage-img zoom-${modalZoom} rot-${modalRot}`}
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
