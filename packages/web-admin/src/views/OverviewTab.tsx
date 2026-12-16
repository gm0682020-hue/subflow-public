import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminMetricsState,
  type AdminReceiptRow,
  type AdminUiCopy,
  type ComprehensiveAnalytics,
  type SetupChecklistPayload,
} from '../api/client.js';
import brandEmblemImg from '../assets/brand-emblem.png';
import overviewHeroImg from '../assets/overview-hero.webp';
import { BarSeriesChart, LineAreaChart } from '../components/Charts.js';
import { fmtNum, fmtPercent, fmtTime, UserLink } from '../components/Field.js';
import { Icon } from '../components/Icon.js';

export function OverviewTab(props: {
  uiCopy: AdminUiCopy;
  onStatus: (msg: string, isError?: boolean) => void;
  onNavigate?: (tab: string) => void;
  onOpenUserDrawer?: (userId: number) => void;
}) {
  const [metrics, setMetrics] = useState<AdminMetricsState | null>(null);
  const [analytics, setAnalytics] = useState<ComprehensiveAnalytics | null>(null);
  const [checklist, setChecklist] = useState<SetupChecklistPayload | null>(null);
  const [pendingReceipts, setPendingReceipts] = useState<AdminReceiptRow[]>([]);
  const [failedOrders, setFailedOrders] = useState<
    Array<{ order: { id: number; userId: number; orderType: string; amountToman: number; lastError: string | null }; username: string | null }>
  >([]);
  const [failedArchiveCount, setFailedArchiveCount] = useState(0);
  const [providerHealth, setProviderHealth] = useState<Record<string, { ok: boolean; latencyMs: number }>>({});
  const [excludeAdmins, setExcludeAdmins] = useState(false);
  const [windowKey, setWindowKey] = useState<'today' | '7d' | '30d'>('30d');

  const locale = props.uiCopy.locale;
  const mCopy = props.uiCopy.metrics;

  const load = async (ex = excludeAdmins, win = windowKey) => {
    try {
      const [mRes, aRes, rRes, cRes] = await Promise.all([
        adminApi.getMetrics(ex),
        adminApi.getComprehensiveAnalytics(win, ex),
        adminApi.getReceipts('pending').catch(() => ({ receipts: [] })),
        adminApi.getSetupChecklist().catch(() => null),
      ]);
      setMetrics(mRes.metrics);
      setFailedOrders(mRes.failedOrders ?? []);
      setFailedArchiveCount(mRes.failedArchiveCount ?? 0);
      setAnalytics(aRes.analytics);
      setPendingReceipts((rRes.receipts ?? []).slice(0, 6));
      if (cRes) setChecklist(cRes.checklist);
      void adminApi
        .getProviders()
        .then((pRes) => {
          const nextHealth: Record<string, { ok: boolean; latencyMs: number }> = {};
          for (const [k, v] of Object.entries(pRes.health)) {
            nextHealth[k] = { ok: v.ok, latencyMs: v.latencyMs };
          }
          setProviderHealth(nextHealth);
        })
        .catch(() => {});
    } catch (err) {
      props.onStatus(err instanceof Error ? err.message : 'Failed to load dashboard', true);
    }
  };

  useEffect(() => {
    void load(excludeAdmins, windowKey);
  }, [excludeAdmins, windowKey]);

  const dailyRevPoints = (analytics?.dailySeries ?? []).map((d) => ({
    label: d.dayKey,
    primary: d.revenueToman,
    secondary: d.profitToman,
  }));

  const dailyOrderPoints = (analytics?.dailySeries ?? []).map((d) => ({
    label: d.dayKey,
    primary: d.ordersCount,
    secondary: d.newUsersCount,
  }));

  const zeroCostCount = analytics?.financialAnalytics?.zeroCostVariantsCount ?? 0;

  return (
    <div class="stack-md">
      <section class="hero-banner">
        <div class="hero-banner-content">
          <div class="brand-title-row">
            <img src={brandEmblemImg} alt="" class="hero-emblem-img" />
            <div class="stack-xs">
              <h2 class="hero-banner-title">{mCopy.overviewIntroTitle}</h2>
              <p class="hero-banner-sub">{mCopy.overviewIntroText}</p>
            </div>
          </div>
          <div class="row-wrap">
            <button
              type="button"
              class="btn btn-sm btn-primary"
              onClick={() => props.onNavigate?.('receipts')}
            >
              <Icon name="receipts" size="xs" />
              <span>{props.uiCopy.tabs.receipts}</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => props.onNavigate?.('catalog')}
            >
              <Icon name="catalog" size="xs" />
              <span>{props.uiCopy.tabs.catalog}</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => props.onNavigate?.('panels')}
            >
              <Icon name="panels" size="xs" />
              <span>{props.uiCopy.tabs.panels}</span>
            </button>
          </div>
        </div>
        <div class="hero-banner-media">
          <img src={overviewHeroImg} alt="" class="hero-banner-img" />
        </div>
      </section>

      {checklist && !checklist.isReady && (
        <div class="alert-banner row-between">
          <div class="stack-xs">
            <strong>{mCopy.setupBannerTitle}</strong>
            <span>{mCopy.setupBannerSubtitle}</span>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            onClick={() => props.onNavigate?.('settings:setup')}
          >
            {mCopy.setupBannerBtn} ({fmtNum(checklist.completedCount, locale)}/{fmtNum(checklist.totalCount, locale)})
          </button>
        </div>
      )}

      {zeroCostCount > 0 && (
        <div class="alert-banner row-between">
          <div>
            <strong>{mCopy.zeroCostWarningTitle}: </strong>
            <span>{mCopy.zeroCostWarningBody} </span>
            <strong class="num">{fmtNum(zeroCostCount, locale)}</strong>
          </div>
          <button type="button" class="btn btn-sm" onClick={() => props.onNavigate?.('catalog')}>
            {props.uiCopy.tabs.catalog}
          </button>
        </div>
      )}

      {failedArchiveCount > 0 && (
        <div class="alert-banner row-between">
          <div>
            <span>{mCopy.failedArchivesBanner} </span>
            <strong class="num">{fmtNum(failedArchiveCount, locale)}</strong>
          </div>
          <button
            type="button"
            class="btn btn-sm"
            onClick={async () => {
              try {
                await adminApi.retryFailedArchives();
                props.onStatus(props.uiCopy.statusFeedback.actionOk);
                await load();
              } catch (err) {
                props.onStatus(err instanceof Error ? err.message : 'Failed', true);
              }
            }}
          >
            {mCopy.retryFailedArchives}
          </button>
        </div>
      )}

      <div class="card row-between">
        <div class="tabs">
          {(['today', '7d', '30d'] as const).map((w) => (
            <button
              key={w}
              type="button"
              class={`btn btn-sm ${windowKey === w ? 'btn-primary' : ''}`}
              onClick={() => setWindowKey(w)}
            >
              {w === 'today' ? mCopy.pnlWindowToday : w === '7d' ? mCopy.pnlWindow7d : mCopy.pnlWindow30d}
            </button>
          ))}
        </div>

        <div class="row-wrap">
          <label class="check-inline">
            <input
              type="checkbox"
              checked={excludeAdmins}
              onChange={(e) => setExcludeAdmins((e.target as HTMLInputElement).checked)}
            />
            <span>{mCopy.excludeAdminsLabel}</span>
          </label>
          <button
            type="button"
            class="btn btn-sm"
            onClick={async () => {
              try {
                await adminApi.runOrderAssurance();
                props.onStatus(props.uiCopy.statusFeedback.actionOk);
                await load();
              } catch (err) {
                props.onStatus(err instanceof Error ? err.message : 'Failed', true);
              }
            }}
          >
            {mCopy.assuranceRunBtn}
          </button>
        </div>
      </div>

      {metrics && (
        <div class="metrics-grid">
          <div class="kpi card-accent-top">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.activeSubscriptions}</span>
              <span class="kpi-icon"><Icon name="subscriptions" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(metrics.activeSubscriptions, locale)}</strong>
            <div class="row-wrap muted num">
              <span class="badge badge-warn">
                {mCopy.expiringSoon24h}: {fmtNum(metrics.expiringSoon24hCount ?? 0, locale)}
              </span>
              <span class="badge">
                {mCopy.highUsage85}: {fmtNum(metrics.highUsage85Count ?? 0, locale)}
              </span>
            </div>
          </div>

          <div class="kpi card-success-top">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.totalRevenue}</span>
              <span class="kpi-icon kpi-icon-success"><Icon name="wallet" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(metrics.totalRevenueToman, locale)} {props.uiCopy.toman}</strong>
            <span class="kpi-sub num">
              {mCopy.last24hRevenue}: {fmtNum(metrics.revenueBreakdown?.todayRevenueToman ?? 0, locale)} {props.uiCopy.toman}
            </span>
          </div>

          <div class={`kpi ${(metrics.provisionalPendingCount ?? 0) > 0 ? 'card-warn-top' : ''}`}>
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.pendingReceipts}</span>
              <span class={`kpi-icon ${(metrics.provisionalPendingCount ?? 0) > 0 ? 'kpi-icon-warn' : 'kpi-icon-info'}`}>
                <Icon name="receipts" size="sm" />
              </span>
            </div>
            <strong class="num">{fmtNum(metrics.pendingReceipts, locale)}</strong>
            <div class="row-wrap num">
              {(metrics.provisionalPendingCount ?? 0) > 0 && (
                <span class="badge badge-warn">
                  {mCopy.provisionalPending}: {fmtNum(metrics.provisionalPendingCount ?? 0, locale)} ({fmtNum(metrics.provisionalPendingToman ?? 0, locale)})
                </span>
              )}
              {(metrics.manualPendingCount ?? 0) > 0 && (
                <span class="badge badge-err">
                  {mCopy.manualPendingAlerts}: {fmtNum(metrics.manualPendingCount ?? 0, locale)}
                </span>
              )}
            </div>
          </div>

          <div class="kpi">
            <div class="kpi-head">
              <span class="kpi-label">{mCopy.totalUsers}</span>
              <span class="kpi-icon kpi-icon-info"><Icon name="users" size="sm" /></span>
            </div>
            <strong class="num">{fmtNum(metrics.totalUsers, locale)}</strong>
            <span class="kpi-sub num">
              {mCopy.payingUsers}: {fmtNum(metrics.payingUsersCount, locale)} ({fmtPercent(metrics.totalUsers > 0 ? (metrics.payingUsersCount / metrics.totalUsers) * 100 : 0, locale, 1)})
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
          points={dailyOrderPoints}
          primaryLabel={props.uiCopy.tabs.orders}
          secondaryLabel={mCopy.newUsers30d}
          locale={locale}
          emptyText={props.uiCopy.common.noChartData}
          compactUnits={{ k: props.uiCopy.common.compactThousand, m: props.uiCopy.common.compactMillion }}
        />
      </div>

      <div class="grid grid-2">
        <div class="card stack-sm">
          <div class="row-between">
            <strong>{mCopy.actionQueueTitle}</strong>
            <button type="button" class="btn btn-sm" onClick={() => props.onNavigate?.('receipts')}>
              {mCopy.viewAllBtn}
            </button>
          </div>
          {pendingReceipts.length === 0 ? (
            <div class="empty-box">{mCopy.actionQueueEmpty}</div>
          ) : (
            pendingReceipts.map((row) => (
              <div key={row.receipt.id} class="queue-row">
                <div class="row-wrap">
                  <strong class="num">#{row.receipt.id}</strong>
                  <UserLink
                    userId={row.receipt.userId}
                    username={row.username}
                    firstName={row.firstName}
                    onOpen={props.onOpenUserDrawer}
                  />
                  {row.receipt.instantProvisioned === 1 && (
                    <span class="badge badge-info">{props.uiCopy.receipts.instantBadge}</span>
                  )}
                  {row.duplicates?.hasDuplicate && (
                    <span class="badge badge-err">{props.uiCopy.receipts.duplicateWarning}</span>
                  )}
                </div>
                <div class="row-wrap num">
                  <strong>{fmtNum(row.receipt.amountToman, locale)} {props.uiCopy.toman}</strong>
                  <span class="muted">{fmtTime(row.receipt.createdAt, locale)}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <div class="card stack-sm">
          <div class="row-between">
            <strong>{mCopy.upstreamHealth}</strong>
            <button type="button" class="btn btn-sm" onClick={() => props.onNavigate?.('panels')}>
              {props.uiCopy.tabs.panels}
            </button>
          </div>
          <div class="row-wrap">
            {Object.entries(providerHealth).length === 0 ? (
              <span class="muted">{props.uiCopy.common.noData}</span>
            ) : (
              Object.entries(providerHealth).map(([k, h]) => (
                <div key={k} class="queue-row">
                  <span class="mono">{k}</span>
                  <span class={`badge ${h.ok ? 'badge-ok' : 'badge-err'}`}>
                    {h.ok ? mCopy.healthy : mCopy.unhealthy} ({fmtNum(h.latencyMs, locale)} ms)
                  </span>
                </div>
              ))
            )}
          </div>

          {failedOrders.length > 0 && (
            <div class="stack-xs">
              <div class="row-between">
                <strong>{mCopy.failedOrders}</strong>
                <button type="button" class="btn btn-sm" onClick={() => props.onNavigate?.('orders')}>
                  {mCopy.viewFailedOrdersBtn}
                </button>
              </div>
              {failedOrders.slice(0, 4).map((fo) => (
                <div key={fo.order.id} class="queue-row">
                  <div class="row-wrap">
                    <strong class="num">#{fo.order.id}</strong>
                    <UserLink
                      userId={fo.order.userId}
                      username={fo.username}
                      onOpen={props.onOpenUserDrawer}
                    />
                  </div>
                  <div class="row-wrap">
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      onClick={async () => {
                        try {
                          await adminApi.retryOrder(fo.order.id);
                          props.onStatus(props.uiCopy.statusFeedback.actionOk);
                          await load();
                        } catch (err) {
                          props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                        }
                      }}
                    >
                      {mCopy.retry}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm btn-danger"
                      onClick={async () => {
                        try {
                          await adminApi.refundOrder(fo.order.id);
                          props.onStatus(props.uiCopy.statusFeedback.actionOk);
                          await load();
                        } catch (err) {
                          props.onStatus(err instanceof Error ? err.message : 'Failed', true);
                        }
                      }}
                    >
                      {mCopy.refund}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
