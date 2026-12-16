import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminMetricsState,
  type AdminUiCopy,
  type ComprehensiveAnalytics,
} from '../api/client.js';
import { BarSeriesChart, LineAreaChart, SvgProgressBar } from '../components/Charts.js';
import { fmtNum, fmtPercent, UserLink } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Icon } from '../components/Icon.js';

export function FinancialReportsTab(props: {
  uiCopy: AdminUiCopy;
  onStatus: (msg: string, isError?: boolean) => void;
  onOpenUserDrawer: (userId: number) => void;
}) {
  const [windowKey, setWindowKey] = useState<'today' | '7d' | '30d' | 'all'>('30d');
  const [excludeAdmins, setExcludeAdmins] = useState(false);
  const [metrics, setMetrics] = useState<AdminMetricsState | null>(null);
  const [analytics, setAnalytics] = useState<ComprehensiveAnalytics | null>(null);

  const locale = props.uiCopy.locale;
  const mCopy = props.uiCopy.metrics;

  const load = async (win = windowKey, ex = excludeAdmins) => {
    try {
      const [mRes, aRes] = await Promise.all([
        adminApi.getMetrics(ex),
        adminApi.getComprehensiveAnalytics(win, ex),
      ]);
      setMetrics(mRes.metrics);
      setAnalytics(aRes.analytics);
    } catch (err) {
      props.onStatus(err instanceof Error ? err.message : 'Failed to load financial reports', true);
    }
  };

  useEffect(() => {
    void load(windowKey, excludeAdmins);
  }, [windowKey, excludeAdmins]);

  const fa = analytics?.financialAnalytics;
  const ua = analytics?.userAnalytics;
  const rev = metrics?.revenueBreakdown;

  const dailyRevPoints = (analytics?.dailySeries ?? []).map((d) => ({
    label: d.dayKey,
    primary: d.revenueToman,
    secondary: d.profitToman,
  }));
  const dailyOrdersPoints = (analytics?.dailySeries ?? []).map((d) => ({
    label: d.dayKey,
    primary: d.ordersCount,
    secondary: d.newUsersCount,
  }));

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div class="row-between">
          <div>
            <h2>{props.uiCopy.tabs.reports}</h2>
            <p>{mCopy.overviewIntroText}</p>
          </div>
          <div class="row-wrap">
            <a href="/api/admin/export/ledger.csv" class="btn btn-sm">
              {props.uiCopy.users.exportLedgerCsvBtn}
            </a>
            <a href="/api/admin/export/users.csv" class="btn btn-sm">
              {props.uiCopy.users.exportUsersCsvBtn}
            </a>
          </div>
        </div>
      </div>

      <div class="card row-between">
        <div class="tabs">
          {(['today', '7d', '30d', 'all'] as const).map((w) => (
            <button
              key={w}
              type="button"
              class={`btn btn-sm ${windowKey === w ? 'btn-primary' : ''}`}
              onClick={() => setWindowKey(w)}
            >
              {w === 'today'
                ? mCopy.pnlWindowToday
                : w === '7d'
                  ? mCopy.pnlWindow7d
                  : w === '30d'
                    ? mCopy.pnlWindow30d
                    : mCopy.pnlWindowAll}
            </button>
          ))}
        </div>

        <label class="check-inline">
          <input
            type="checkbox"
            checked={excludeAdmins}
            onChange={(e) => setExcludeAdmins((e.target as HTMLInputElement).checked)}
          />
          <span>{mCopy.excludeAdminsLabel}</span>
          <HelpTip text={props.uiCopy.tooltips.pnlHelp} />
        </label>
      </div>

      {fa && (
        <div class="metrics-grid">
          <div class="kpi card-accent-top">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.pnlGross}</span>
              <span class="kpi-icon"><Icon name="reports" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(fa.grossRevenueToman, locale)} {props.uiCopy.toman}</strong>
            <span class="kpi-sub num">{fmtNum(fa.ordersCount, locale)} {props.uiCopy.tabs.orders}</span>
          </div>
          <div class="kpi card-success-top">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.pnlNetMargin}</span>
              <span class="kpi-icon kpi-icon-success"><Icon name="zap" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(fa.netProfitToman, locale)} {props.uiCopy.toman}</strong>
            <span class="kpi-sub num">{mCopy.profitMarginPct}: {fmtPercent(fa.marginPercent, locale, 1)}</span>
          </div>
          <div class="kpi">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.pnlCost}</span>
              <span class="kpi-icon kpi-icon-info"><Icon name="wallet" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(fa.estimatedCostToman, locale)} {props.uiCopy.toman}</strong>
            <span class="kpi-sub num">
              {mCopy.pnlDiscounts}: {fmtNum(fa.promoDiscountsToman, locale)}
            </span>
          </div>
          <div class="kpi card-warn-top">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.provisionalPending}</span>
              <span class="kpi-icon kpi-icon-warn"><Icon name="alert" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(fa.provisionalPendingToman ?? 0, locale)} {props.uiCopy.toman}</strong>
            <span class="kpi-sub num">
              {fmtNum(fa.provisionalPendingCount ?? 0, locale)} | {mCopy.fraudClawbackLabel}: {fmtNum(fa.fraudClawbackToman ?? 0, locale)}
            </span>
          </div>
        </div>
      )}

      <div class="grid grid-2">
        <LineAreaChart
          title={mCopy.chartsRevenueTitle}
          points={dailyRevPoints}
          primaryLabel={mCopy.pnlGross}
          secondaryLabel={mCopy.pnlNetMargin}
          locale={locale}
          emptyText={props.uiCopy.common.noChartData}
          compactUnits={{ k: props.uiCopy.common.compactThousand, m: props.uiCopy.common.compactMillion }}
        />
        <BarSeriesChart
          title={mCopy.chartsUsersTitle}
          points={dailyOrdersPoints}
          primaryLabel={props.uiCopy.tabs.orders}
          secondaryLabel={mCopy.newUsers30d}
          locale={locale}
          emptyText={props.uiCopy.common.noChartData}
          compactUnits={{ k: props.uiCopy.common.compactThousand, m: props.uiCopy.common.compactMillion }}
        />
      </div>

      {rev && (
        <div class="card stack-sm">
          <strong>{mCopy.revenueBreakdownTitle}</strong>
          <div class="kpi-strip">
            <div class="kpi">
              <span class="kpi-label">{mCopy.customerRevenue}</span>
              <strong class="num">{fmtNum(rev.customerRevenueToman, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.adminRevenue}</span>
              <strong class="num">{fmtNum(rev.adminRevenueToman, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.walletOrdersRevenue}</span>
              <strong class="num">{fmtNum(rev.walletOrderRevenueToman, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.directReceiptsRevenue}</span>
              <strong class="num">{fmtNum(rev.directReceiptRevenueToman, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.walletTopupsApproved}</span>
              <strong class="num">{fmtNum(rev.walletTopupApprovedToman, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.last24hRevenue}</span>
              <strong class="num">{fmtNum(rev.todayRevenueToman, locale)}</strong>
            </div>
          </div>
        </div>
      )}

      {ua && (
        <div class="card stack-sm">
          <strong>{mCopy.userAnalyticsTitle}</strong>
          <div class="kpi-strip">
            <div class="kpi">
              <span class="kpi-label">{mCopy.newUsers7d}</span>
              <strong class="num">{fmtNum(ua.newUsers7d, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.conversionRate}</span>
              <strong class="num">{fmtPercent(ua.conversionRatePct, locale, 1)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.repeatBuyers}</span>
              <strong class="num">{fmtNum(ua.repeatBuyersCount, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.trialOnlyUsers}</span>
              <strong class="num">{fmtNum(ua.trialOnlyUsersCount, locale)}</strong>
            </div>
            <div class="kpi">
              <span class="kpi-label">{mCopy.walletLiability}</span>
              <strong class="num">{fmtNum(ua.totalWalletLiabilityToman, locale)}</strong>
            </div>
          </div>
        </div>
      )}

      {analytics && (
        <div class="grid grid-3">
          <div class="card stack-sm">
            <strong>{mCopy.topProductsTitle}</strong>
            {fa?.topProducts.length ? (
              fa.topProducts.map((p) => (
                <div key={p.productId} class="row-between">
                  <span>{p.name}</span>
                  <span class="num muted">
                    {fmtNum(p.ordersCount, locale)} — {fmtNum(p.revenueToman, locale)} {props.uiCopy.toman}
                  </span>
                </div>
              ))
            ) : (
              <div class="empty-box">{props.uiCopy.common.noData}</div>
            )}
          </div>

          <div class="card stack-sm">
            <strong>{mCopy.topSpendersTitle}</strong>
            {ua?.topSpenders.length ? (
              ua.topSpenders.map((s) => (
                <div key={s.userId} class="row-between">
                  <UserLink
                    userId={s.userId}
                    username={s.username}
                    firstName={s.firstName}
                    onOpen={props.onOpenUserDrawer}
                  />
                  <span class="num muted">
                    {fmtNum(s.spentToman, locale)} {props.uiCopy.toman}
                  </span>
                </div>
              ))
            ) : (
              <div class="empty-box">{props.uiCopy.common.noData}</div>
            )}
          </div>

          <div class="card stack-sm">
            <strong>{mCopy.topReferrersTitle}</strong>
            {ua?.topReferrers.length ? (
              ua.topReferrers.map((r) => (
                <div key={r.userId} class="row-between">
                  <UserLink
                    userId={r.userId}
                    username={r.username}
                    onOpen={props.onOpenUserDrawer}
                  />
                  <span class="num muted">
                    {fmtNum(r.invitedCount, locale)} — {fmtNum(r.commissionToman, locale)}
                  </span>
                </div>
              ))
            ) : (
              <div class="empty-box">{mCopy.emptyReferrers}</div>
            )}
          </div>
        </div>
      )}

      {(analytics?.panelAnalytics.length ?? 0) > 0 && (
        <div class="card stack-sm">
          <strong>{mCopy.panelAnalyticsTitle}</strong>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>{props.uiCopy.catalog.provider}</th>
                  <th>{props.uiCopy.tabs.orders}</th>
                  <th>{props.uiCopy.panels.successRateLabel}</th>
                  <th>{mCopy.pnlGross}</th>
                  <th>{mCopy.pnlCost}</th>
                  <th>{mCopy.pnlNetMargin}</th>
                  <th>{props.uiCopy.tabs.subscriptions}</th>
                </tr>
              </thead>
              <tbody>
                {analytics!.panelAnalytics.map((pa) => (
                  <tr key={pa.providerKey}>
                    <td class="mono">{pa.providerKey}</td>
                    <td class="num">
                      {fmtNum(pa.completedOrders, locale)} / {fmtNum(pa.totalOrders, locale)}
                    </td>
                    <td class="num">
                      <div class="stack-xs">
                        <span>{fmtPercent(pa.successRatePct, locale, 1)}</span>
                        <SvgProgressBar percent={pa.successRatePct} />
                      </div>
                    </td>
                    <td class="num">{fmtNum(pa.revenueToman, locale)}</td>
                    <td class="num">{fmtNum(pa.costToman, locale)}</td>
                    <td class="num">{fmtNum(pa.profitToman, locale)}</td>
                    <td class="num">{fmtNum(pa.activeSubs, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
