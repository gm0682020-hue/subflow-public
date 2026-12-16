import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  applyDocumentLocale,
  isEnglishLocale,
  type AdminCampaign,
  type AdminMetricsState,
  type AdminProduct,
  type AdminPromoCode,
  type AdminReceiptRow,
  type AdminUiCopy,
  type AdminUserListItem,
  type BackupDiagnosticsPayload,
  type BankCardEntry,
  type ComprehensiveAnalytics,
  type DatabaseAnalyticsPayload,
  type PanelPricingSummary,
  type SetupChecklistPayload,
  type SystemLogEntry,
  type SystemUpdateStatus,
  type TelegramAdminEntry,
} from '../api/client.js';
import brandEmblemImg from '../assets/brand-emblem.png';
import { Field, fmtNum } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Icon } from '../components/Icon.js';
import { AuditLogsTab } from './AuditLogsTab.js';
import { CatalogTab } from './CatalogTab.js';
import { DocsTab } from './DocsTab.js';
import { FinancialReportsTab } from './FinancialReportsTab.js';
import { MarketingTab } from './MarketingTab.js';
import { OrdersTab } from './OrdersTab.js';
import { OverviewTab } from './OverviewTab.js';
import { PanelsTab } from './PanelsTab.js';
import { ReceiptsTab, type ReceiptFilterValue } from './ReceiptsTab.js';
import { SettingsTab, type SettingsSubtab } from './SettingsTab.js';
import { SubscriptionsTab } from './SubscriptionsTab.js';
import { TransactionsTab } from './TransactionsTab.js';
import { UserCommandDrawer } from './UserCommandDrawer.js';
import { UsersTab, type AdminUserDetailPayload, type UserFilterType } from './UsersTab.js';

type Tab =
  | 'overview'
  | 'reports'
  | 'orders'
  | 'receipts'
  | 'transactions'
  | 'catalog'
  | 'users'
  | 'subscriptions'
  | 'panels'
  | 'marketing'
  | 'settings'
  | 'security'
  | 'audit'
  | 'docs';

interface NavGroupSpec {
  groupKey: keyof AdminUiCopy['navGroups'];
  items: Tab[];
}

const NAV_GROUPS: NavGroupSpec[] = [
  { groupKey: 'overview', items: ['overview', 'reports'] },
  { groupKey: 'finance', items: ['receipts', 'orders', 'transactions'] },
  { groupKey: 'customers', items: ['users', 'subscriptions'] },
  { groupKey: 'store', items: ['catalog', 'marketing'] },
  { groupKey: 'infra', items: ['panels'] },
  { groupKey: 'system', items: ['settings', 'security', 'audit', 'docs'] },
];

export function AdminApp(props: {
  initialAdmin: { id: number; username: string; totpEnabled: boolean };
  appVersion?: string;
  uiCopy: AdminUiCopy;
  onRefreshUiCopy: () => Promise<AdminUiCopy | void>;
  onLogout: () => void;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const [adminState, setAdminState] = useState(props.initialAdmin);
  const [tab, setTab] = useState<Tab>('overview');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [setupChecklist, setSetupChecklist] = useState<SetupChecklistPayload | null>(null);
  const [updateStatus, setUpdateStatus] = useState<SystemUpdateStatus | null>(null);
  const [settingsInitialSubtab, setSettingsInitialSubtab] = useState<SettingsSubtab>('setup');
  const [quickCreateProviderKey, setQuickCreateProviderKey] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('sf_admin_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    applyDocumentLocale(uiCopy.locale);
    document.title = uiCopy.panelTitle;
    let link = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = brandEmblemImg;
  }, [uiCopy.locale, uiCopy.panelTitle]);

  useEffect(() => {
    if (darkMode) {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
    try {
      window.localStorage.setItem('sf_admin_theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage restrictions
    }
  }, [darkMode]);

  useEffect(() => {
    void adminApi
      .getSystemUpdates(false)
      .then((res) => setUpdateStatus(res.updates))
      .catch(() => {});
  }, []);

  // Overview & Analytics state
  const [excludeAdminRevenue, setExcludeAdminRevenue] = useState(true);
  const [pnlWindow, setPnlWindow] = useState<'today' | '7d' | '30d' | 'all'>('30d');
  const [metricsData, setMetricsData] = useState<AdminMetricsState | null>(null);
  const [failedOrdersPreview, setFailedOrdersPreview] = useState<
    Awaited<ReturnType<typeof adminApi.getMetrics>>['failedOrders']
  >([]);
  const [failedArchiveCount, setFailedArchiveCount] = useState(0);
  const [analyticsData, setAnalyticsData] = useState<ComprehensiveAnalytics | null>(null);
  const [databaseData, setDatabaseData] = useState<DatabaseAnalyticsPayload | null>(null);
  const [backupsData, setBackupsData] = useState<BackupDiagnosticsPayload | null>(null);
  const [auditInitialSubtab, setAuditInitialSubtab] = useState<'system' | 'audit' | 'database'>('system');
  const [providersInfo, setProvidersInfo] = useState<Awaited<ReturnType<typeof adminApi.getProviders>> | null>(null);

  // Orders & Receipts state
  const [externalOrderId, setExternalOrderId] = useState<number | null>(null);
  const [receiptFilter, setReceiptFilter] = useState<ReceiptFilterValue>('pending');
  const [receiptSearch, setReceiptSearch] = useState('');
  const [receiptCounts, setReceiptCounts] = useState<{
    pending: number;
    approved: number;
    rejected: number;
    instantPending?: number;
    manualPending?: number;
    all: number;
  }>({ pending: 0, approved: 0, rejected: 0, all: 0 });
  const [receipts, setReceipts] = useState<AdminReceiptRow[]>([]);
  const [drawerUserId, setDrawerUserId] = useState<number | null>(null);
  const [quickQuery, setQuickQuery] = useState('');
  const [quickResults, setQuickResults] = useState<AdminUserListItem[]>([]);
  const [quickOpen, setQuickOpen] = useState(false);

  // Catalog state
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [panelPricing, setPanelPricing] = useState<Record<string, PanelPricingSummary>>({});

  // Users & Subscriptions state
  const [userQuery, setUserQuery] = useState('');
  const [userFilter, setUserFilter] = useState<UserFilterType>('all');
  const [userMinBalance, setUserMinBalance] = useState('');
  const [userMinSpent, setUserMinSpent] = useState('');
  const [userProviderFilter, setUserProviderFilter] = useState('');
  const [userSortBy, setUserSortBy] = useState<'createdAt' | 'walletBalance' | 'spent' | 'ordersCount'>('createdAt');
  const [userSortDir, setUserSortDir] = useState<'asc' | 'desc'>('desc');
  const [usersList, setUsersList] = useState<AdminUserListItem[]>([]);
  const [usersTotalMatched, setUsersTotalMatched] = useState<number>(0);
  const [userSummary, setUserSummary] = useState<Awaited<ReturnType<typeof adminApi.searchUsers>>['summary'] | null>(
    null,
  );
  const [selectedUser, setSelectedUser] = useState<AdminUserDetailPayload | null>(null);
  const [subsUserIdFilter, setSubsUserIdFilter] = useState<number | null>(null);

  // Marketing state
  const [promosList, setPromosList] = useState<AdminPromoCode[]>([]);
  const [campaignsList, setCampaignsList] = useState<AdminCampaign[]>([]);
  const [campaignTargets, setCampaignTargets] = useState<{
    all: number;
    active_subs: number;
    no_orders: number;
    trial_no_purchase?: number;
    has_wallet_balance?: number;
    expiring_soon_3d?: number;
    expired_subs?: number;
  }>({
    all: 0,
    active_subs: 0,
    no_orders: 0,
    trial_no_purchase: 0,
    has_wallet_balance: 0,
    expiring_soon_3d: 0,
    expired_subs: 0,
  });

  // Settings & Telegram Admins state
  const [settingsObj, setSettingsObj] = useState<Record<string, unknown> | null>(null);
  const [cardsList, setCardsList] = useState<BankCardEntry[]>([]);
  const [telegramAdmins, setTelegramAdmins] = useState<TelegramAdminEntry[]>([]);

  // Security (TOTP + Change Password + Sessions + Login Attempts) state
  const [sessionsList, setSessionsList] = useState<Awaited<ReturnType<typeof adminApi.getSessions>>['sessions']>([]);
  const [loginAttempts, setLoginAttempts] = useState<Awaited<ReturnType<typeof adminApi.getLoginAttempts>>['attempts']>([]);
  const [totpSetup, setTotpSetup] = useState<{ secretBase32: string; otpauthUri: string; qrSvg: string } | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disablePw, setDisablePw] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [curPwChange, setCurPwChange] = useState('');
  const [newPwChange, setNewPwChange] = useState('');
  const [confirmPwChange, setConfirmPwChange] = useState('');

  // Audit & System Logs state
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditLogs, setAuditLogs] = useState<Awaited<ReturnType<typeof adminApi.getAuditLogs>>['logs']>([]);
  const [systemLogs, setSystemLogs] = useState<SystemLogEntry[]>([]);
  const [systemCounts, setSystemCounts] = useState({ info: 0, warn: 0, error: 0 });
  const [sysLevel, setSysLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [sysQuery, setSysQuery] = useState('');

  const setFeedback = (text: string, isErr = false) => {
    const stamp = new Date().toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
    if (isErr) {
      setErr(`${text} (${stamp})`);
      setMsg(null);
    } else {
      setMsg(`${text} (${stamp})`);
      setErr(null);
    }
  };

  const runAction = async (
    key: string,
    fn: () => Promise<string | void>,
    defaultOk?: string,
  ): Promise<void> => {
    setBusyKey(key);
    setErr(null);
    setMsg(null);
    try {
      const resultMsg = await fn();
      const text = resultMsg || defaultOk || uiCopy.statusFeedback.actionOk;
      setFeedback(text, false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : uiCopy.catalog.errorPrefix);
    } finally {
      setBusyKey(null);
    }
  };

  const loadTab = async (t: Tab, opts?: { excludeAdmins?: boolean; window?: 'today' | '7d' | '30d' | 'all' }) => {
    setErr(null);
    const exAdm = opts?.excludeAdmins ?? excludeAdminRevenue;
    const win = opts?.window ?? pnlWindow;
    try {
      if (t === 'overview') {
        const [m, an, cl] = await Promise.all([
          adminApi.getMetrics(exAdm),
          adminApi.getComprehensiveAnalytics(win, exAdm).catch(() => null),
          adminApi.getSetupChecklist().catch(() => null),
        ]);
        setMetricsData(m.metrics);
        setFailedOrdersPreview(m.failedOrders);
        setFailedArchiveCount(m.failedArchiveCount);
        if (an) setAnalyticsData(an.analytics);
        if (cl) setSetupChecklist(cl.checklist);
        void adminApi
          .getProviders({ quick: Boolean(providersInfo) })
          .then(setProvidersInfo)
          .catch(() => {});
      } else if (t === 'orders') {
        void adminApi
          .getProviders({ quick: true })
          .then(setProvidersInfo)
          .catch(() => {});
      } else if (t === 'panels') {
        const p = await adminApi.getProviders({ fresh: true }).catch(() => null);
        if (p) setProvidersInfo(p);
      } else if (t === 'receipts') {
        const baseStatus =
          receiptFilter === 'instant_pending' || receiptFilter === 'manual_pending'
            ? undefined
            : receiptFilter;
        const instFilter =
          receiptFilter === 'instant_pending' || receiptFilter === 'manual_pending'
            ? receiptFilter
            : undefined;
        const r = await adminApi.getReceipts(baseStatus, receiptSearch, instFilter);
        setReceipts(r.receipts);
        if (r.counts) setReceiptCounts(r.counts);
      } else if (t === 'catalog') {
        const c = await adminApi.getCatalog();
        setProducts(c.products);
        setPanelPricing(c.panelPricing ?? {});
        void adminApi
          .getProviders({ quick: true })
          .then((quickP) => {
            setProvidersInfo((prev) => prev ?? quickP);
            return adminApi.getProviders().then(setProvidersInfo);
          })
          .catch(() => {});
      } else if (t === 'users') {
        const [u, c] = await Promise.all([
          adminApi.searchUsers(userQuery, userFilter, {
            minBalance: userMinBalance,
            minSpent: userMinSpent,
            providerKey: userProviderFilter,
            sortBy: userSortBy,
            sortDir: userSortDir,
            limit: 100,
            offset: 0,
          }),
          adminApi.getCatalog(),
        ]);
        setUsersList(u.users);
        setUsersTotalMatched(u.totalMatched ?? u.users.length);
        setUserSummary(u.summary ?? null);
        setProducts(c.products);
        if (!providersInfo) {
          void adminApi.getProviders({ quick: true }).then(setProvidersInfo).catch(() => {});
        }
      } else if (t === 'marketing') {
        const [pr, cp, c] = await Promise.all([
          adminApi.getPromos(),
          adminApi.getCampaigns(),
          adminApi.getCatalog(),
        ]);
        setPromosList(pr.promos);
        setCampaignsList(cp.campaigns);
        setCampaignTargets(cp.targetCounts);
        setProducts(c.products);
      } else if (t === 'settings') {
        const [s, cd, ta, cl] = await Promise.all([
          adminApi.getSettings(),
          adminApi.getCards().catch(() => ({ cards: [] })),
          adminApi.getTelegramAdmins().catch(() => ({ admins: [] })),
          adminApi.getSetupChecklist().catch(() => null),
        ]);
        setSettingsObj(s.settings);
        setCardsList(cd.cards);
        setTelegramAdmins(ta.admins);
        if (cl) setSetupChecklist(cl.checklist);
        void adminApi
          .getProviders({ quick: true })
          .then((quickP) => {
            setProvidersInfo((prev) => prev ?? quickP);
            return adminApi.getProviders().then(setProvidersInfo);
          })
          .catch(() => {});
      } else if (t === 'security') {
        const [me, sessRes, attRes] = await Promise.all([
          adminApi.me(),
          adminApi.getSessions().catch(() => ({ sessions: [] })),
          adminApi.getLoginAttempts(50).catch(() => ({ attempts: [] })),
        ]);
        setAdminState(me.admin);
        setSessionsList(sessRes.sessions);
        setLoginAttempts(attRes.attempts);
      } else if (t === 'audit') {
        const [logsRes, sysRes, dbRes, bkRes] = await Promise.all([
          adminApi.getAuditLogs(50, 0, auditActionFilter),
          adminApi.getSystemLogs({ level: sysLevel, q: sysQuery, limit: 50 }),
          adminApi.getDatabaseAnalytics().catch(() => null),
          adminApi.getBackupDiagnostics().catch(() => null),
        ]);
        setAuditLogs(logsRes.logs);
        setSystemLogs(sysRes.logs);
        setSystemCounts(sysRes.counts);
        if (dbRes) setDatabaseData(dbRes.database);
        if (bkRes) setBackupsData(bkRes.backups);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : uiCopy.catalog.errorPrefix);
    }
  };

  useEffect(() => {
    void loadTab(tab);
  }, [tab, receiptFilter, userFilter, userProviderFilter, userSortBy, userSortDir, sysLevel]);

  useEffect(() => {
    const q = quickQuery.trim();
    if (q.length < 2) {
      setQuickResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void adminApi
        .searchUsers(q, 'all', { limit: 6 })
        .then((res) => setQuickResults(res.users))
        .catch(() => setQuickResults([]));
    }, 220);
    return () => window.clearTimeout(timer);
  }, [quickQuery]);

  const selectTab = (next: Tab, subtab?: 'system' | 'audit' | 'database' | 'setup' | 'apis') => {
    if (next === 'subscriptions') setSubsUserIdFilter(null);
    if (next === 'audit') {
      setAuditInitialSubtab(subtab === 'audit' || subtab === 'database' ? subtab : 'system');
    }
    if (next === 'settings' && (subtab === 'setup' || subtab === 'apis')) {
      setSettingsInitialSubtab(subtab);
    }
    setTab(next);
    setDrawerOpen(false);
  };

  const openUserModalById = async (uid: number) => {
    setDrawerOpen(false);
    setDrawerUserId(uid);
  };

  const navigateFromOverview = (target: string) => {
    const [base, sub] = target.split(':');
    selectTab(base as Tab, sub as 'setup' | 'apis' | undefined);
  };

  const openOrderModalById = (oid: number) => {
    setExternalOrderId(oid);
    setTab('orders');
    setDrawerOpen(false);
  };

  const pendingReceiptsBadge = metricsData?.pendingReceipts ?? receiptCounts.pending;
  const failedOrdersBadge = failedOrdersPreview.length;

  return (
    <div class="app-shell">
      {drawerOpen && (
        <div class="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      )}

      <aside class={`sidebar ${drawerOpen ? 'sidebar-open' : ''}`} aria-label={uiCopy.panelTitle}>
        <div class="sidebar-brand">
          <div class="brand-title-row">
            <span class="brand-emblem">
              <img src={brandEmblemImg} alt="" class="brand-emblem-img" />
            </span>
            <span class="brand-title-text">{uiCopy.panelTitle}</span>
            <button
              type="button"
              class="btn btn-sm sidebar-close-btn"
              onClick={() => setDrawerOpen(false)}
              aria-label={uiCopy.common.closeModal}
            >
              ×
            </button>
          </div>
          <div class="row-wrap">
            <bdi dir="ltr" class="badge mono">{adminState.username}</bdi>
            <button
              type="button"
              class={`badge mono ${updateStatus?.updateAvailable ? 'badge-warn' : ''}`}
              onClick={() => selectTab('settings', 'setup')}
            >
              {`v${updateStatus?.currentVersion || props.appVersion || '1.0.0'}${updateStatus?.updateAvailable ? ' ↑' : ''}`}
            </button>
          </div>
        </div>

        <nav class="stack-sm">
          {NAV_GROUPS.map((grp) => (
            <div key={grp.groupKey} class="nav-group">
              <div class="nav-group-label">{uiCopy.navGroups[grp.groupKey]}</div>
              {grp.items.map((itemKey) => {
                const countBadge =
                  itemKey === 'orders' && failedOrdersBadge > 0
                    ? failedOrdersBadge
                    : itemKey === 'receipts' && pendingReceiptsBadge > 0
                      ? pendingReceiptsBadge
                      : 0;
                return (
                  <button
                    key={itemKey}
                    type="button"
                    class={`nav-item ${tab === itemKey ? 'nav-item-active' : ''}`}
                    onClick={() => selectTab(itemKey)}
                  >
                    <span class="nav-item-main">
                      <Icon name={itemKey} size="sm" />
                      <span>{uiCopy.tabs[itemKey]}</span>
                    </span>
                    {countBadge > 0 && <span class="nav-badge num">{fmtNum(countBadge, loc)}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <div class="topbar-title-group">
            <button
              type="button"
              class="btn btn-sm menu-trigger"
              onClick={() => setDrawerOpen((prev) => !prev)}
            >
              <Icon name="menu" size="sm" />
              <span>{uiCopy.navGroups.menuToggle}</span>
            </button>
            <Icon name={tab} size="md" />
            <strong class="topbar-title">{uiCopy.tabs[tab]}</strong>
          </div>

          <div class="topbar-search-wrap">
            <Icon name="search" size="sm" className="topbar-search-icon" />
            <input
              type="text"
              class="topbar-search-input"
              placeholder={uiCopy.common.quickFindPlaceholder}
              value={quickQuery}
              onFocus={() => setQuickOpen(true)}
              onBlur={() => window.setTimeout(() => setQuickOpen(false), 180)}
              onInput={(e) => {
                setQuickQuery((e.target as HTMLInputElement).value);
                setQuickOpen(true);
              }}
            />
            {quickOpen && quickResults.length > 0 && (
              <div class="quick-search-popover">
                {quickResults.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    class="quick-search-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setQuickOpen(false);
                      setQuickQuery('');
                      setDrawerUserId(u.id);
                    }}
                  >
                    <span>
                      {u.username ? (
                        <bdi dir="ltr">{`@${u.username}`}</bdi>
                      ) : (
                        u.firstName || `#${u.id}`
                      )}
                    </span>
                    <span class="badge num">#{u.id} — {fmtNum(u.walletBalance, loc)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div class="row-wrap topbar-actions">
            <button
              type="button"
              class="btn btn-sm"
              disabled={busyKey !== null}
              title={uiCopy.settings.adminLangLabel}
              onClick={() =>
                void runAction('lang-switch', async () => {
                  const nextLocale = isEnglishLocale(uiCopy.locale) ? 'fa' : 'en';
                  const res = await adminApi.updateSettings({ admin_locale: nextLocale });
                  setSettingsObj(res.settings);
                  const freshCopy = await props.onRefreshUiCopy();
                  return freshCopy ? freshCopy.statusFeedback.actionOk : undefined;
                })
              }
            >
              <Icon name="globe" size="xs" />
              <bdi class="mono">{uiCopy.settings.langSwitchBtn}</bdi>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => setDarkMode((prev) => !prev)}
            >
              <Icon name={darkMode ? 'sun' : 'moon'} size="xs" />
              <span>{darkMode ? uiCopy.settings.themeLightBtn : uiCopy.settings.themeDarkBtn}</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              disabled={busyKey !== null}
              onClick={() => void loadTab(tab)}
            >
              <Icon name="refresh" size="xs" />
              <span>{uiCopy.common.refresh}</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              onClick={async () => {
                await adminApi.logout();
                props.onLogout();
              }}
            >
              <Icon name="logout" size="xs" />
              <span>{uiCopy.logout}</span>
            </button>
          </div>
        </header>

        <main class="page-body">
          {busyKey !== null && (
            <div class="status-bar status-bar-busy">
              <span>{uiCopy.statusFeedback.processing}</span>
            </div>
          )}
          {err && <div class="status-bar status-bar-err">{err}</div>}
          {msg && busyKey === null && <div class="status-bar status-bar-ok">{msg}</div>}

          {tab === 'overview' && (
            <OverviewTab
              uiCopy={uiCopy}
              onStatus={setFeedback}
              onNavigate={navigateFromOverview}
              onOpenUserDrawer={(uid) => setDrawerUserId(uid)}
            />
          )}

          {tab === 'reports' && (
            <FinancialReportsTab
              uiCopy={uiCopy}
              onStatus={setFeedback}
              onOpenUserDrawer={(uid) => setDrawerUserId(uid)}
            />
          )}

          {tab === 'orders' && (
            <OrdersTab
              uiCopy={uiCopy}
              providers={providersInfo?.providers ?? []}
              externalOrderId={externalOrderId}
              onClearExternalOrderId={() => setExternalOrderId(null)}
              onOpenUser={(uid) => void openUserModalById(uid)}
              setFeedback={setFeedback}
            />
          )}

          {tab === 'receipts' && (
            <ReceiptsTab
              uiCopy={uiCopy}
              receiptFilter={receiptFilter}
              receiptSearch={receiptSearch}
              receiptCounts={receiptCounts}
              receipts={receipts}
              busyKey={busyKey}
              onChangeFilter={setReceiptFilter}
              onChangeSearch={setReceiptSearch}
              onRunSearch={() =>
                runAction('rcpt-search', async () => {
                  await loadTab('receipts');
                })
              }
              onOpenUser={openUserModalById}
              onRunAction={runAction}
              onReload={() => loadTab('receipts')}
            />
          )}

          {tab === 'transactions' && (
            <TransactionsTab
              uiCopy={uiCopy}
              onOpenUser={(uid) => void openUserModalById(uid)}
              onOpenOrder={openOrderModalById}
              setFeedback={setFeedback}
            />
          )}

          {tab === 'catalog' && (
            <CatalogTab
              uiCopy={uiCopy}
              products={products}
              panelPricing={panelPricing}
              providers={providersInfo?.providers ?? []}
              providerOptions={providersInfo?.options ?? {}}
              quickCreateProviderKey={quickCreateProviderKey}
              onConsumeQuickCreate={() => setQuickCreateProviderKey(null)}
              busyKey={busyKey}
              onRunAction={runAction}
              onReload={() => loadTab('catalog')}
            />
          )}

          {tab === 'users' && (
            <UsersTab
              uiCopy={uiCopy}
              userQuery={userQuery}
              userFilter={userFilter}
              usersList={usersList}
              usersTotalMatched={usersTotalMatched}
              userSummary={userSummary}
              minBalance={userMinBalance}
              minSpent={userMinSpent}
              filterProviderKey={userProviderFilter}
              sortBy={userSortBy}
              sortDir={userSortDir}
              providers={providersInfo?.providers ?? []}
              selectedUser={selectedUser}
              products={products}
              busyKey={busyKey}
              onChangeQuery={setUserQuery}
              onChangeFilter={setUserFilter}
              onChangeMinBalance={setUserMinBalance}
              onChangeMinSpent={setUserMinSpent}
              onChangeProviderFilter={setUserProviderFilter}
              onChangeSort={(by, dir) => {
                setUserSortBy(by);
                setUserSortDir(dir);
              }}
              onSearch={() => runAction('users-search', () => loadTab('users'))}
              onLoadMore={() =>
                runAction('users-more', async () => {
                  const u = await adminApi.searchUsers(userQuery, userFilter, {
                    minBalance: userMinBalance,
                    minSpent: userMinSpent,
                    providerKey: userProviderFilter,
                    sortBy: userSortBy,
                    sortDir: userSortDir,
                    limit: 100,
                    offset: usersList.length,
                  });
                  setUsersList((prev) => [...prev, ...u.users]);
                  setUsersTotalMatched(u.totalMatched ?? usersList.length + u.users.length);
                })
              }
              onSelectUser={openUserModalById}
              onCloseUserModal={() => setSelectedUser(null)}
              onOpenUserConfigs={(uid) => {
                setSubsUserIdFilter(uid);
                selectTab('subscriptions');
              }}
              onRunAction={runAction}
            />
          )}

          {tab === 'subscriptions' && (
            <SubscriptionsTab
              uiCopy={uiCopy}
              initialUserId={subsUserIdFilter}
              busyKey={busyKey}
              onOpenUser={(uid) => void openUserModalById(uid)}
              onRunAction={runAction}
            />
          )}

          {tab === 'panels' && (
            <PanelsTab
              uiCopy={uiCopy}
              providers={providersInfo?.providers ?? []}
              health={providersInfo?.health ?? {}}
              resellerStats={providersInfo?.resellerStats ?? {}}
              extendedTelemetry={providersInfo?.extendedTelemetry ?? {}}
              controls={providersInfo?.controls ?? {}}
              onRefreshProviders={() => loadTab('panels')}
              onQuickCreateService={(providerKey) => {
                setQuickCreateProviderKey(providerKey);
                selectTab('catalog');
              }}
              setFeedback={setFeedback}
            />
          )}

          {tab === 'marketing' && (
            <MarketingTab
              uiCopy={uiCopy}
              promos={promosList}
              campaigns={campaignsList}
              targetCounts={campaignTargets}
              products={products}
              busyKey={busyKey}
              onRunAction={runAction}
              onReload={() => loadTab('marketing')}
            />
          )}

          {tab === 'settings' && !settingsObj && (
            <div class="card muted">{uiCopy.statusFeedback.loading}</div>
          )}

          {tab === 'settings' && settingsObj && (
            <SettingsTab
              uiCopy={uiCopy}
              initialSubtab={settingsInitialSubtab}
              setupChecklist={setupChecklist}
              updateStatus={updateStatus}
              settingsObj={settingsObj}
              cardsList={cardsList}
              telegramAdmins={telegramAdmins}
              providers={providersInfo?.providers ?? []}
              providerOptions={providersInfo?.options ?? {}}
              health={providersInfo?.health ?? {}}
              resellerStats={providersInfo?.resellerStats ?? {}}
              extendedTelemetry={providersInfo?.extendedTelemetry ?? {}}
              controls={providersInfo?.controls ?? {}}
              busyKey={busyKey}
              onChangeSettings={setSettingsObj}
              onReloadCards={async () => {
                const cd = await adminApi.getCards();
                setCardsList(cd.cards);
              }}
              onReloadTelegramAdmins={async () => {
                const ta = await adminApi.getTelegramAdmins();
                setTelegramAdmins(ta.admins);
              }}
              onRefreshProviders={() => loadTab('settings')}
              onRefreshSetup={async () => {
                const [cl, up] = await Promise.all([
                  adminApi.getSetupChecklist().catch(() => null),
                  adminApi.getSystemUpdates(false).catch(() => null),
                  props.onRefreshUiCopy(),
                ]);
                if (cl) setSetupChecklist(cl.checklist);
                if (up) setUpdateStatus(up.updates);
              }}
              onRefreshUpdates={async (forceRefresh = false) => {
                const up = await adminApi.getSystemUpdates(forceRefresh);
                setUpdateStatus(up.updates);
              }}
              onTriggerUpdate={async () => {
                const res = await adminApi.triggerSystemUpdate();
                const up = await adminApi.getSystemUpdates(false).catch(() => null);
                if (up) setUpdateStatus(up.updates);
                return res.message;
              }}
              onNavigateTab={(nextTab) => selectTab(nextTab)}
              onQuickCreateService={(providerKey) => {
                setQuickCreateProviderKey(providerKey);
                selectTab('catalog');
              }}
              setFeedback={setFeedback}
              onRunAction={runAction}
            />
          )}

          {tab === 'security' && (
            <div class="stack-md">
              <div class="page-intro">
                <div class="stack-xs">
                  <strong>{uiCopy.tabs.security}</strong>
                  <p class="muted">{uiCopy.tooltips.securityIntro}</p>
                </div>
              </div>
              <section class="card stack-sm">
                <div class="row-between">
                  <span class="row-inline">
                    <strong>{uiCopy.security.totpTitle}</strong>
                    <HelpTip text={uiCopy.tooltips.totpSecurity} />
                  </span>
                  <span class={`badge ${adminState.totpEnabled ? 'badge-ok' : 'badge-warn'}`}>
                    {adminState.totpEnabled ? uiCopy.security.totpEnabled : uiCopy.security.totpDisabled}
                  </span>
                </div>

                {!adminState.totpEnabled && (
                  <div class="stack-sm">
                    <div>
                      <button
                        type="button"
                        class="btn btn-primary"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void runAction('totp-setup', async () => {
                            const res = await adminApi.setupTotp();
                            setTotpSetup(res);
                            setRecoveryCodes(null);
                          })
                        }
                      >
                        {uiCopy.security.enableTotp}
                      </button>
                    </div>

                    {totpSetup && (
                      <div class="card stack-sm">
                        <div class="totp-qr" dangerouslySetInnerHTML={{ __html: totpSetup.qrSvg }} />
                        <bdi dir="ltr" class="ltr-code">
                          {totpSetup.secretBase32}
                        </bdi>
                        <div class="row-wrap">
                          <Field label={uiCopy.security.totpCodePlaceholder} tip={uiCopy.tooltips.totpCodeInput}>
                            <input
                              class="input num max-w-240"
                              placeholder={uiCopy.security.totpCodePlaceholder}
                              value={totpConfirmCode}
                              onInput={(e) => setTotpConfirmCode((e.target as HTMLInputElement).value)}
                            />
                          </Field>
                          <button
                            type="button"
                            class="btn btn-success"
                            disabled={busyKey !== null}
                            onClick={() =>
                              void runAction('totp-enable', async () => {
                                const res = await adminApi.enableTotp(totpConfirmCode);
                                setRecoveryCodes(res.recoveryCodes);
                                setTotpSetup(null);
                                setTotpConfirmCode('');
                                setAdminState({ ...adminState, totpEnabled: true });
                              })
                            }
                          >
                            {uiCopy.security.confirmTotp}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {recoveryCodes && (
                  <div class="card">
                    <strong>{uiCopy.security.recoveryCodesWarning}</strong>
                    <pre class="ltr-code">{recoveryCodes.join('\n')}</pre>
                  </div>
                )}

                {adminState.totpEnabled && (
                  <div class="metrics-grid">
                    <Field label={uiCopy.security.passwordPlaceholder} tip={uiCopy.tooltips.adminPasswordCurrent}>
                      <input
                        class="input"
                        type="password"
                        placeholder={uiCopy.security.passwordPlaceholder}
                        value={disablePw}
                        onInput={(e) => setDisablePw((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                    <Field label={uiCopy.security.totpCodePlaceholder} tip={uiCopy.tooltips.totpCodeInput}>
                      <input
                        class="input num"
                        placeholder={uiCopy.security.totpCodePlaceholder}
                        value={disableCode}
                        onInput={(e) => setDisableCode((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                    <button
                      type="button"
                      class="btn btn-danger"
                      disabled={busyKey !== null}
                      onClick={() =>
                        void runAction('totp-disable', async () => {
                          await adminApi.disableTotp(disablePw, disableCode);
                          props.onLogout();
                        })
                      }
                    >
                      {uiCopy.security.disableTotp}
                    </button>
                  </div>
                )}
              </section>

              <section class="card stack-sm">
                <strong>{uiCopy.security.changePasswordTitle}</strong>
                <div class="metrics-grid">
                  <Field label={uiCopy.security.currentPasswordLabel} tip={uiCopy.tooltips.adminPasswordCurrent}>
                    <input
                      class="input"
                      type="password"
                      value={curPwChange}
                      onInput={(e) => setCurPwChange((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <Field label={uiCopy.security.newPasswordLabel}>
                    <input
                      class="input"
                      type="password"
                      value={newPwChange}
                      onInput={(e) => setNewPwChange((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <Field label={uiCopy.security.confirmPasswordLabel}>
                    <input
                      class="input"
                      type="password"
                      value={confirmPwChange}
                      onInput={(e) => setConfirmPwChange((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                </div>
                <div class="row-wrap">
                  <button
                    type="button"
                    class="btn btn-primary"
                    disabled={busyKey !== null || !curPwChange || !newPwChange}
                    onClick={() => {
                      if (newPwChange !== confirmPwChange) {
                        setFeedback(uiCopy.security.passwordMismatch, true);
                        return;
                      }
                      void runAction(
                        'change-pw',
                        async () => {
                          await adminApi.changePassword(curPwChange, newPwChange);
                          props.onLogout();
                        },
                        uiCopy.security.passwordChangedOk,
                      );
                    }}
                  >
                    {uiCopy.security.changePasswordBtn}
                  </button>
                  <button
                    type="button"
                    class="btn btn-danger"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void runAction('logout-all', async () => {
                        await adminApi.logoutAll();
                        props.onLogout();
                      })
                    }
                  >
                    {uiCopy.security.logoutAll}
                  </button>
                </div>
              </section>

              <section class="card stack-sm">
                <strong>{uiCopy.security.sessionsTitle}</strong>
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.audit.id}</th>
                        <th>{uiCopy.audit.ip}</th>
                        <th>Agent</th>
                        <th>{uiCopy.subscriptions.colActions}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessionsList.map((s) => (
                        <tr key={s.sessionId}>
                          <td class="ltr-code">{s.sessionIdPrefix}</td>
                          <td class="ltr-code">{s.ipAddress ?? '—'}</td>
                          <td class="ltr-code">{s.userAgent ? s.userAgent.slice(0, 56) : '—'}</td>
                          <td>
                            {s.isCurrent ? (
                              <span class="badge badge-ok">{uiCopy.security.currentSessionBadge}</span>
                            ) : (
                              <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                disabled={busyKey !== null}
                                onClick={() =>
                                  void runAction(`rev-sess-${s.sessionIdPrefix}`, async () => {
                                    await adminApi.revokeSession(s.sessionId);
                                    const res = await adminApi.getSessions();
                                    setSessionsList(res.sessions);
                                  })
                                }
                              >
                                {uiCopy.security.revokeSessionBtn}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {sessionsList.length === 0 && (
                        <tr>
                          <td colSpan={4} class="muted">
                            {uiCopy.common.noData}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section class="card stack-sm">
                <strong>{uiCopy.security.loginAttemptsTitle}</strong>
                <div class="table-scroll">
                  <table class="table">
                    <thead>
                      <tr>
                        <th>{uiCopy.security.colUsername}</th>
                        <th>{uiCopy.audit.ip}</th>
                        <th>{uiCopy.security.colOutcome}</th>
                        <th>{uiCopy.audit.time}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loginAttempts.map((att) => (
                        <tr key={att.id}>
                          <td class="ltr-code">{att.username}</td>
                          <td class="mono">{att.ipAddress}</td>
                          <td>
                            <span class={`badge ${att.succeeded ? 'badge-ok' : 'badge-err'}`}>
                              {att.succeeded ? uiCopy.security.attemptSuccess : uiCopy.security.attemptFailed}
                            </span>
                          </td>
                          <td class="num">{new Date(att.attemptedAt).toLocaleString(loc)}</td>
                        </tr>
                      ))}
                      {loginAttempts.length === 0 && (
                        <tr>
                          <td colSpan={4} class="muted">
                            {uiCopy.common.noData}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {tab === 'audit' && (
            <AuditLogsTab
              uiCopy={uiCopy}
              initialSubtab={auditInitialSubtab}
              auditActionFilter={auditActionFilter}
              auditLogs={auditLogs}
              systemLogs={systemLogs}
              systemCounts={systemCounts}
              sysLevel={sysLevel}
              sysQuery={sysQuery}
              database={databaseData}
              backups={backupsData}
              busyKey={busyKey}
              onChangeAuditFilter={setAuditActionFilter}
              onReloadAudit={() =>
                runAction('audit-logs', async () => {
                  const logsRes = await adminApi.getAuditLogs(100, 0, auditActionFilter);
                  setAuditLogs(logsRes.logs);
                })
              }
              onChangeSysFilter={(lv, q) => {
                setSysLevel(lv);
                setSysQuery(q);
              }}
              onReloadSystem={() =>
                runAction('sys-logs', async () => {
                  const sysRes = await adminApi.getSystemLogs({ level: sysLevel, q: sysQuery, limit: 100 });
                  setSystemLogs(sysRes.logs);
                  setSystemCounts(sysRes.counts);
                })
              }
              onReloadDatabase={() => loadTab('audit')}
              setFeedback={setFeedback}
            />
          )}

          {tab === 'docs' && <DocsTab uiCopy={uiCopy} />}
        </main>
      </div>

      <UserCommandDrawer
        userId={drawerUserId}
        uiCopy={uiCopy}
        onClose={() => setDrawerUserId(null)}
        onStatus={setFeedback}
        onDataChanged={() => void loadTab(tab)}
        onNavigateTab={(t) => selectTab(t as Tab)}
      />
    </div>
  );
}
