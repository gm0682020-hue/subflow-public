import { useMemo, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminMetricsState,
  type AdminUiCopy,
  type ComprehensiveAnalytics,
  type ProviderCapabilityItem,
  type SetupChecklistPayload,
} from '../api/client.js';
import { BarSeriesChart, LineAreaChart, SvgProgressBar } from '../components/Charts.js';
import { fmtNum } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';

export function OverviewTab(props: {
  uiCopy: AdminUiCopy;
  metrics: AdminMetricsState | null;
  analytics: ComprehensiveAnalytics | null;
  setupChecklist: SetupChecklistPayload | null;
  providers: ProviderCapabilityItem[];
  health: Record<string, { ok: boolean; latencyMs: number; detail?: string }>;
  failedOrders: Array<{
    order: { id: number; userId: number; orderType: string; amountToman: number; lastError: string | null };
    username: string | null;
  }>;
  failedArchiveCount: number;
  excludeAdmins: boolean;
  pnlWindow: 'today' | '7d' | '30d' | 'all';
  onToggleExcludeAdmins: (next: boolean) => void;
  onChangeWindow: (win: 'today' | '7d' | '30d' | 'all') => void;
  onOpenUser: (userId: number) => void;
  onOpenOrder: (orderId: number) => void;
  onNavigateTab: (
    tab: 'orders' | 'receipts' | 'panels' | 'catalog' | 'audit' | 'settings',
    subtab?: 'system' | 'audit' | 'database' | 'setup' | 'apis',
  ) => void;
  onReload: () => Promise<void>;
  setFeedback: (msg: string, isErr?: boolean) => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const [busyAction, setBusyAction] = useState(false);

  const revenueChartPoints = useMemo(
    () =>
      (props.analytics?.dailySeries ?? []).map((d) => ({
        label: d.dayKey,
        primary: d.revenueToman,
        secondary: d.profitToman,
      })),
    [props.analytics?.dailySeries],
  );

  const usersOrdersPoints = useMemo(
    () =>
      (props.analytics?.dailySeries ?? []).map((d) => ({
        label: d.dayKey,
        primary: d.ordersCount,
        secondary: d.newUsersCount,
      })),
    [props.analytics?.dailySeries],
  );

  const handleRunAssurance = async () => {
    setBusyAction(true);
    try {
      const res = await adminApi.runOrderAssurance();
      const rep = res.report;
      props.setFeedback(
        `${uiCopy.statusFeedback.actionOk} (${rep.recovered}/${rep.retried} - ${rep.delivered})`,
      );
      await props.onReload();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyAction(false);
    }
  };

  const handleRetryArchives = async () => {
    setBusyAction(true);
    try {
      const res = await adminApi.retryFailedArchives();
      props.setFeedback(`${uiCopy.statusFeedback.actionOk} (${res.archived}/${res.attempted})`);
      await props.onReload();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusyAction(false);
    }
  };

  const fin = props.analytics?.financialAnalytics;
  const ua = props.analytics?.userAnalytics;
  const rb = props.metrics?.revenueBreakdown;

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="stack-xs">
          <strong>{uiCopy.metrics.overviewIntroTitle}</strong>
          <p class="muted">{uiCopy.metrics.overviewIntroText}</p>
        </div>
        <div class="row-wrap">
          {(['today', '7d', '30d', 'all'] as const).map((win) => (
            <button
              key={win}
              type="button"
              class={`btn btn-sm ${props.pnlWindow === win ? 'btn-primary' : ''}`}
              onClick={() => props.onChangeWindow(win)}
            >
              {win === 'today'
                ? uiCopy.metrics.pnlWindowToday
                : win === '7d'
                  ? uiCopy.metrics.pnlWindow7d
                  : win === '30d'
                    ? uiCopy.metrics.pnlWindow30d
                    : uiCopy.metrics.pnlWindowAll}
            </button>
          ))}
        </div>
      </div>

      <div class="card row-between">
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={props.excludeAdmins}
            onChange={(e) => props.onToggleExcludeAdmins((e.target as HTMLInputElement).checked)}
          />
          <span>{uiCopy.metrics.excludeAdminsLabel}</span>
        </label>
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-sm"
            disabled={busyAction}
            onClick={() => void handleRunAssurance()}
          >
            {uiCopy.metrics.assuranceRunBtn}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => props.onNavigateTab('audit', 'database')}
          >
            {uiCopy.metrics.goToDbBackupsBtn}
          </button>
        </div>
      </div>

      {props.setupChecklist && !props.setupChecklist.isReady && (
        <div class="alert-banner row-between">
          <div class="stack-xs">
            <strong>
              {`${uiCopy.metrics.setupBannerTitle} (${fmtNum(props.setupChecklist.completedCount, loc)} / ${fmtNum(props.setupChecklist.totalCount, loc)})`}
            </strong>
            <span class="muted">{uiCopy.metrics.setupBannerSubtitle}</span>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            onClick={() => props.onNavigateTab('settings', 'setup')}
          >
            {uiCopy.metrics.setupBannerBtn}
          </button>
        </div>
      )}

      {props.failedArchiveCount > 0 && (
        <div class="alert-banner row-between">
          <span>{`${uiCopy.metrics.failedArchivesBanner} ${fmtNum(props.failedArchiveCount, loc)}`}</span>
          <button
            type="button"
            class="btn btn-sm"
            disabled={busyAction}
            onClick={() => void handleRetryArchives()}
          >
            {uiCopy.metrics.retryFailedArchives}
          </button>
        </div>
      )}

      {props.failedOrders.length > 0 && (
        <div class="alert-banner row-between">
          <div class="stack-xs">
            <strong>{`${uiCopy.metrics.failedOrders}: ${fmtNum(props.failedOrders.length, loc)}`}</strong>
            <div class="row-wrap">
              {props.failedOrders.slice(0, 4).map((row) => (
                <button
                  key={row.order.id}
                  type="button"
                  class="btn btn-sm"
                  onClick={() => props.onOpenOrder(row.order.id)}
                >
                  <bdi dir="ltr">{`#${row.order.id}`}</bdi>
                  <span>{row.username ? `@${row.username}` : String(row.order.userId)}</span>
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            onClick={() => props.onNavigateTab('orders')}
          >
            {uiCopy.metrics.viewFailedOrdersBtn}
          </button>
        </div>
      )}

      {props.metrics && (
        <div class="kpi-strip">
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.totalUsers}</span>
            <strong>{fmtNum(props.metrics.totalUsers, loc)}</strong>
          </div>
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.activeSubscriptions}</span>
            <strong>{fmtNum(props.metrics.activeSubscriptions, loc)}</strong>
          </div>
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.totalRevenue}</span>
            <strong>{`${fmtNum(props.metrics.totalRevenueToman, loc)} ${uiCopy.toman}`}</strong>
          </div>
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.pendingReceipts}</span>
            <div class="row-between">
              <strong>{fmtNum(props.metrics.pendingReceipts, loc)}</strong>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => props.onNavigateTab('receipts')}
              >
                {uiCopy.common.details}
              </button>
            </div>
          </div>
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.payingUsers}</span>
            <strong>{fmtNum(props.metrics.payingUsersCount, loc)}</strong>
          </div>
          <div class="kpi">
            <span class="muted">{uiCopy.metrics.avgPurchase}</span>
            <strong>{`${fmtNum(props.metrics.averagePurchasePerPayingUserToman, loc)} ${uiCopy.toman}`}</strong>
          </div>
        </div>
      )}

      <div class="grid grid-2">
        <div class="card stack-sm">
          <strong>{uiCopy.metrics.chartsRevenueTitle}</strong>
          <LineAreaChart
            points={revenueChartPoints}
            primaryLabel={uiCopy.metrics.pnlGross}
            secondaryLabel={uiCopy.metrics.pnlNetMargin}
            locale={loc}
            emptyLabel={uiCopy.common.noData}
          />
        </div>
        <div class="card stack-sm">
          <strong>{uiCopy.metrics.chartsUsersTitle}</strong>
          <BarSeriesChart
            points={usersOrdersPoints}
            primaryLabel={uiCopy.users.ordersLabel}
            secondaryLabel={uiCopy.metrics.newUsers7d}
            locale={loc}
            emptyLabel={uiCopy.common.noData}
          />
        </div>
      </div>

      {fin && (
        <div class="card stack-sm">
          <div class="row-between">
            <span class="row-inline">
              <strong>{uiCopy.metrics.pnlTitle}</strong>
              <HelpTip text={uiCopy.tooltips.pnlHelp} />
            </span>
            <span class="badge">{`${uiCopy.metrics.profitMarginPct}: ${fin.marginPercent.toFixed(1)}%`}</span>
          </div>
          <div class="kpi-strip">
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.pnlGross}</span>
              <strong>{`${fmtNum(fin.grossRevenueToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.pnlCost}</span>
              <strong>{`${fmtNum(fin.estimatedCostToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.pnlDiscounts}</span>
              <strong>{`${fmtNum(fin.promoDiscountsToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.pnlCommissions}</span>
              <strong>{`${fmtNum(fin.referralCommissionsToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.pnlNetMargin}</span>
              <strong>{`${fmtNum(fin.netProfitToman, loc)} ${uiCopy.toman}`}</strong>
            </div>
          </div>
          {(fin.zeroCostVariantsCount ?? 0) > 0 && (
            <div class="badge badge-warn banner row-between">
              <span>
                <strong>{uiCopy.metrics.zeroCostWarningTitle}:</strong>{' '}
                {uiCopy.metrics.zeroCostWarningBody} {fmtNum(fin.zeroCostVariantsCount ?? 0, loc)}
              </span>
              <button
                type="button"
                class="btn btn-sm"
                onClick={() => props.onNavigateTab('catalog')}
              >
                {uiCopy.tabs.catalog}
              </button>
            </div>
          )}

          {rb && (
            <div class="stack-xs">
              <strong>{uiCopy.metrics.revenueBreakdownTitle}</strong>
              <div class="grid grid-4">
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.customerRevenue}</span>
                  <strong>{`${fmtNum(rb.customerRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.adminRevenue}</span>
                  <strong>{`${fmtNum(rb.adminRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.walletOrdersRevenue}</span>
                  <strong>{`${fmtNum(rb.walletOrderRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.directReceiptsRevenue}</span>
                  <strong>{`${fmtNum(rb.directReceiptRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.walletTopupsApproved}</span>
                  <strong>{`${fmtNum(rb.walletTopupApprovedToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.last24hRevenue}</span>
                  <strong>{`${fmtNum(rb.todayRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.last30dRevenue}</span>
                  <strong>{`${fmtNum(rb.monthRevenueToman, loc)} ${uiCopy.toman}`}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.metrics.excludedAdminsCount}</span>
                  <strong>{fmtNum(rb.adminUsersCount, loc)}</strong>
                </div>
              </div>
            </div>
          )}

          <div class="stack-xs">
            <strong>{uiCopy.metrics.topProductsTitle}</strong>
            {fin.topProducts.length > 0 ? (
              <div class="table-scroll">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.catalog.name}</th>
                      <th>{uiCopy.users.ordersLabel}</th>
                      <th>{uiCopy.metrics.totalRevenue}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fin.topProducts.map((tp) => (
                      <tr key={tp.productId}>
                        <td>{tp.name}</td>
                        <td class="num">{fmtNum(tp.ordersCount, loc)}</td>
                        <td class="num">{`${fmtNum(tp.revenueToman, loc)} ${uiCopy.toman}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div class="empty-box">{uiCopy.common.noData}</div>
            )}
          </div>
        </div>
      )}

      {ua && (
        <div class="card stack-sm">
          <div class="row-between">
            <strong>{uiCopy.metrics.userAnalyticsTitle}</strong>
            <span class="muted">{uiCopy.metrics.analyticsRangeNote}</span>
          </div>
          <div class="kpi-strip">
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.newUsers7d}</span>
              <strong>{fmtNum(ua.newUsers7d, loc)}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.newUsers30d}</span>
              <strong>{fmtNum(ua.newUsers30d, loc)}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.conversionRate}</span>
              <strong>{`${ua.conversionRatePct.toFixed(1)}%`}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.repeatBuyers}</span>
              <strong>{fmtNum(ua.repeatBuyersCount, loc)}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.trialOnlyUsers}</span>
              <strong>{fmtNum(ua.trialOnlyUsersCount, loc)}</strong>
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.walletLiability}</span>
              <strong>{`${fmtNum(ua.totalWalletLiabilityToman, loc)} ${uiCopy.toman}`}</strong>
              {(ua.adminWalletLiabilityToman ?? 0) > 0 && (
                <span class="muted num">
                  {`${uiCopy.metrics.adminWalletLiability}: ${fmtNum(ua.adminWalletLiabilityToman ?? 0, loc)} ${uiCopy.toman}`}
                </span>
              )}
            </div>
            <div class="kpi">
              <span class="muted">{uiCopy.metrics.botBlockedLabel}</span>
              <strong>{fmtNum(ua.botBlockedUsers, loc)}</strong>
            </div>
          </div>

          <div class="grid grid-2">
            <div class="stack-xs">
              <strong>{uiCopy.metrics.topSpendersTitle}</strong>
              {ua.topSpenders.length > 0 ? (
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.orders.colUser}</th>
                        <th>{uiCopy.users.ordersLabel}</th>
                        <th>{uiCopy.metrics.totalRevenue}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ua.topSpenders.slice(0, 6).map((s) => (
                        <tr key={s.userId}>
                          <td>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={() => props.onOpenUser(s.userId)}
                            >
                              <bdi dir="ltr">{s.username ? `@${s.username}` : `#${s.userId}`}</bdi>
                            </button>
                          </td>
                          <td class="num">{fmtNum(s.ordersCount, loc)}</td>
                          <td class="num">{`${fmtNum(s.spentToman, loc)} ${uiCopy.toman}`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div class="empty-box">{uiCopy.common.noData}</div>
              )}
            </div>

            <div class="stack-xs">
              <strong>{uiCopy.metrics.topReferrersTitle}</strong>
              {ua.topReferrers.length > 0 ? (
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.orders.colUser}</th>
                        <th>{uiCopy.users.invitedCountLabel}</th>
                        <th>{uiCopy.transactions.totalCommissions}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ua.topReferrers.slice(0, 6).map((r) => (
                        <tr key={r.userId}>
                          <td>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={() => props.onOpenUser(r.userId)}
                            >
                              <bdi dir="ltr">{r.username ? `@${r.username}` : `#${r.userId}`}</bdi>
                            </button>
                          </td>
                          <td class="num">{fmtNum(r.invitedCount, loc)}</td>
                          <td class="num">{`${fmtNum(r.commissionToman, loc)} ${uiCopy.toman}`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div class="empty-box">{uiCopy.metrics.emptyReferrers}</div>
              )}
            </div>
          </div>
        </div>
      )}

      {props.analytics && props.analytics.panelAnalytics.length > 0 && (
        <div class="card stack-sm">
          <div class="row-between">
            <strong>{uiCopy.metrics.panelAnalyticsTitle}</strong>
            <button type="button" class="btn btn-sm" onClick={() => props.onNavigateTab('panels')}>
              {uiCopy.tabs.panels}
            </button>
          </div>
          <div class="table-scroll">
            <table class="table">
              <thead>
                <tr>
                  <th>{uiCopy.catalog.provider}</th>
                  <th>{uiCopy.users.ordersLabel}</th>
                  <th>{uiCopy.panels.successRateLabel}</th>
                  <th>{uiCopy.metrics.totalRevenue}</th>
                  <th>{uiCopy.metrics.pnlNetMargin}</th>
                  <th>{uiCopy.metrics.activeSubscriptions}</th>
                </tr>
              </thead>
              <tbody>
                {props.analytics.panelAnalytics.map((pa) => {
                  const healthEntry = props.health[pa.providerKey];
                  const label =
                    props.providers.find((p) => p.providerKey === pa.providerKey)?.displayName ??
                    pa.providerKey;
                  return (
                    <tr key={pa.providerKey}>
                      <td>
                        <div class="row-wrap">
                          <strong>{label}</strong>
                          {healthEntry && (
                            <span class={`badge ${healthEntry.ok ? 'badge-ok' : 'badge-err'}`}>
                              {healthEntry.ok ? uiCopy.metrics.healthy : uiCopy.metrics.unhealthy}
                            </span>
                          )}
                        </div>
                      </td>
                      <td class="num">{`${fmtNum(pa.completedOrders, loc)} / ${fmtNum(pa.totalOrders, loc)}`}</td>
                      <td>
                        <div class="stack-xs">
                          <span class="num">{`${pa.successRatePct.toFixed(1)}%`}</span>
                          <SvgProgressBar percent={pa.successRatePct} />
                        </div>
                      </td>
                      <td class="num">{`${fmtNum(pa.revenueToman, loc)} ${uiCopy.toman}`}</td>
                      <td class="num">{`${fmtNum(pa.profitToman, loc)} ${uiCopy.toman}`}</td>
                      <td class="num">
                        {`${fmtNum(pa.activeSubs, loc)} / +${fmtNum(pa.onHoldSubs, loc)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
