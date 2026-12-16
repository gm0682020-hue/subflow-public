import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  type AdminUiCopy,
  type CustomHttpEndpointUiSpec,
  type ProviderCapabilityItem,
  type ProviderExtendedTelemetry,
  type SafeProviderInstanceView,
} from '../api/client.js';
import panelsClusterImg from '../assets/panels-cluster.webp';
import { SvgProgressBar } from './Charts.js';
import { Field, fmtNum, normalizeDigitsInput } from './Field.js';
import { HelpTip } from './HelpTip.js';
import { Icon } from './Icon.js';
import { Modal } from './Modal.js';

type CustomHttpAuthMode =
  | 'bearer'
  | 'header'
  | 'query'
  | 'basic'
  | 'cookie_login'
  | 'token_login'
  | 'none';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

type CustomOpKey =
  | 'health'
  | 'create'
  | 'get'
  | 'renew'
  | 'enable'
  | 'disable'
  | 'resetUsage'
  | 'updateLimits'
  | 'revokeLink'
  | 'listOptions';

const CUSTOM_OP_KEYS: CustomOpKey[] = [
  'health',
  'create',
  'get',
  'renew',
  'enable',
  'disable',
  'resetUsage',
  'updateLimits',
  'revokeLink',
  'listOptions',
];

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const AUTH_MODES: CustomHttpAuthMode[] = [
  'bearer',
  'header',
  'query',
  'basic',
  'cookie_login',
  'token_login',
  'none',
];

type ExtractorKey =
  | 'dataPath'
  | 'idPath'
  | 'usernamePath'
  | 'subscriptionUrlPath'
  | 'statusPath'
  | 'usedBytesPath'
  | 'totalBytesPath'
  | 'expiresAtPath';

const EXTRACTOR_KEYS: ExtractorKey[] = [
  'dataPath',
  'idPath',
  'usernamePath',
  'subscriptionUrlPath',
  'statusPath',
  'usedBytesPath',
  'totalBytesPath',
  'expiresAtPath',
];

const DEFAULT_EXTRACTOR_PATHS: Record<ExtractorKey, string> = {
  dataPath: '',
  idPath: 'id',
  usernamePath: 'username',
  subscriptionUrlPath: 'subscription_url',
  statusPath: 'status',
  usedBytesPath: 'used_traffic',
  totalBytesPath: 'data_limit',
  expiresAtPath: 'expire',
};

interface EndpointDraft {
  enabled: boolean;
  method: HttpMethod;
  path: string;
  bodyText: string;
}

function defaultEndpointDrafts(): Record<CustomOpKey, EndpointDraft> {
  return {
    health: { enabled: true, method: 'GET', path: '/api/health', bodyText: '' },
    create: {
      enabled: true,
      method: 'POST',
      path: '/api/users',
      bodyText: JSON.stringify(
        {
          username: '{{username}}',
          data_limit: '{{trafficBytes}}',
          duration_days: '{{durationDays}}',
          note: '{{note}}',
        },
        null,
        2,
      ),
    },
    get: { enabled: true, method: 'GET', path: '/api/users/{{upstreamId}}', bodyText: '' },
    renew: {
      enabled: false,
      method: 'POST',
      path: '/api/users/{{upstreamId}}/renew',
      bodyText: JSON.stringify({ duration_days: '{{durationDays}}', data_limit: '{{trafficBytes}}' }),
    },
    enable: { enabled: false, method: 'POST', path: '/api/users/{{upstreamId}}/enable', bodyText: '' },
    disable: { enabled: false, method: 'POST', path: '/api/users/{{upstreamId}}/disable', bodyText: '' },
    resetUsage: { enabled: false, method: 'POST', path: '/api/users/{{upstreamId}}/reset', bodyText: '' },
    updateLimits: { enabled: false, method: 'PATCH', path: '/api/users/{{upstreamId}}', bodyText: '' },
    revokeLink: { enabled: false, method: 'POST', path: '/api/users/{{upstreamId}}/revoke', bodyText: '' },
    listOptions: { enabled: false, method: 'GET', path: '/api/groups', bodyText: '' },
  };
}

function draftsFromCustomEndpoints(
  eps?: Record<string, CustomHttpEndpointUiSpec | undefined>,
): Record<CustomOpKey, EndpointDraft> {
  const base = defaultEndpointDrafts();
  if (!eps) return base;
  for (const op of CUSTOM_OP_KEYS) {
    const spec = eps[op];
    if (spec) {
      base[op] = {
        enabled: true,
        method: spec.method,
        path: spec.path,
        bodyText:
          spec.bodyTemplate !== undefined
            ? typeof spec.bodyTemplate === 'string'
              ? spec.bodyTemplate
              : JSON.stringify(spec.bodyTemplate, null, 2)
            : '',
      };
    } else if (eps.health || eps.create) {
      base[op] = { ...base[op], enabled: false };
    }
  }
  return base;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function PanelApiWorkspace(props: {
  uiCopy: AdminUiCopy;
  providers: ProviderCapabilityItem[];
  health: Record<string, { ok: boolean; latencyMs: number; detail?: string; recentErrors?: Array<{ ts: number; code: string; message: string }> }>;
  resellerStats: Record<
    string,
    {
      username: string;
      role?: string | null;
      status?: string | null;
      activeCount?: number | null;
      limitCount?: number | null;
      usedBytes?: number | null;
      limitBytes?: number | null;
    } | null
  >;
  extendedTelemetry: Record<string, ProviderExtendedTelemetry | null>;
  controls: Record<string, { killSwitch: boolean; timeoutMs: number; maxRetries: number }>;
  onRefreshProviders: () => Promise<void>;
  onPanelsChanged?: (panels: SafeProviderInstanceView[]) => void;
  onQuickCreateService?: (providerKey: string) => void;
  setFeedback: (msg: string, isErr?: boolean) => void;
  hideIntro?: boolean;
}) {
  const { uiCopy } = props;
  const loc = uiCopy.locale;
  const adapterKeys = Object.keys(uiCopy.panels.adapterTypes);
  const defaultAdapter = adapterKeys[0] ?? 'sanaei';

  const [panels, setPanels] = useState<SafeProviderInstanceView[]>([]);
  const [busy, setBusy] = useState(false);

  // Create / Edit / Clone modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPanel, setEditingPanel] = useState<SafeProviderInstanceView | null>(null);
  const [cloneSourcePanel, setCloneSourcePanel] = useState<SafeProviderInstanceView | null>(null);
  const [instanceKey, setInstanceKey] = useState('');
  const [adapterType, setAdapterType] = useState(defaultAdapter);
  const [displayName, setDisplayName] = useState('');
  const [panelGroup, setPanelGroup] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [subBaseUrl, setSubBaseUrl] = useState('');
  const [subUrlTemplate, setSubUrlTemplate] = useState('');
  const [defaultInboundId, setDefaultInboundId] = useState('');
  const [defaultFlow, setDefaultFlow] = useState('');
  const [notes, setNotes] = useState('');
  const [defaultPricePerGbToman, setDefaultPricePerGbToman] = useState('0');
  const [defaultCostPerGbToman, setDefaultCostPerGbToman] = useState('0');
  const [sortOrder, setSortOrder] = useState('0');
  const [isEnabled, setIsEnabled] = useState(true);
  const [extraHeadersText, setExtraHeadersText] = useState('{}');
  const [customEndpointsText, setCustomEndpointsText] = useState('{}');

  // Quick Panel Pricing modal state
  const [pricingPanel, setPricingPanel] = useState<SafeProviderInstanceView | null>(null);
  const [pricingSellPerGb, setPricingSellPerGb] = useState('0');
  const [pricingCostPerGb, setPricingCostPerGb] = useState('0');
  const [pricingApplySell, setPricingApplySell] = useState(true);
  const [pricingApplyCost, setPricingApplyCost] = useState(true);

  // Custom HTTP builder state
  const [sanaeiAuthPref, setSanaeiAuthPref] = useState<'token' | 'session'>('token');
  const [customAuthMode, setCustomAuthMode] = useState<CustomHttpAuthMode>('bearer');
  const [authHeaderName, setAuthHeaderName] = useState('X-API-Key');
  const [authQueryParam, setAuthQueryParam] = useState('api_key');
  const [loginPath, setLoginPath] = useState('/login');
  const [loginUsernameField, setLoginUsernameField] = useState('username');
  const [loginPasswordField, setLoginPasswordField] = useState('password');
  const [loginTokenPath, setLoginTokenPath] = useState('token');
  const [customOps, setCustomOps] = useState<Record<CustomOpKey, EndpointDraft>>(defaultEndpointDrafts);
  const [extractors, setExtractors] = useState<Record<ExtractorKey, string>>(DEFAULT_EXTRACTOR_PATHS);

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    latencyMs: number;
    detail: string;
    options: Array<{ id: number | string; name: string }>;
    discoveredSubscriptionBaseUrl?: string;
  } | null>(null);

  // Live Endpoint Tester modal state
  const [testerPanel, setTesterPanel] = useState<SafeProviderInstanceView | null>(null);
  const [testerMethod, setTesterMethod] = useState<HttpMethod>('GET');
  const [testerPath, setTesterPath] = useState('/');
  const [testerBody, setTesterBody] = useState('');
  const [testerBusy, setTesterBusy] = useState(false);
  const [testerResult, setTesterResult] = useState<{
    ok: boolean;
    status: number;
    latencyMs: number;
    rawText: string;
    body: unknown;
  } | null>(null);

  const [controlDrafts, setControlDrafts] = useState<
    Record<string, { timeoutMs: string; maxRetries: string }>
  >({});

  const loadPanels = async () => {
    try {
      const pRes = await adminApi.getPanels();
      setPanels(pRes.panels);
      props.onPanelsChanged?.(pRes.panels);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    }
  };

  useEffect(() => {
    void loadPanels();
  }, []);

  useEffect(() => {
    const next: Record<string, { timeoutMs: string; maxRetries: string }> = {};
    for (const [k, v] of Object.entries(props.controls)) {
      next[k] = {
        timeoutMs: String(v.timeoutMs),
        maxRetries: String(v.maxRetries),
      };
    }
    setControlDrafts(next);
  }, [props.controls]);

  const openCreateModal = (presetAdapter?: string) => {
    setEditingPanel(null);
    setCloneSourcePanel(null);
    setInstanceKey('');
    setAdapterType(presetAdapter || defaultAdapter);
    setSanaeiAuthPref('token');
    setDisplayName('');
    setPanelGroup('');
    setBaseUrl('');
    setApiKey('');
    setUsername('');
    setPassword('');
    setSubBaseUrl('');
    setSubUrlTemplate('');
    setDefaultInboundId('');
    setDefaultFlow('');
    setNotes('');
    setDefaultPricePerGbToman('0');
    setDefaultCostPerGbToman('0');
    setSortOrder(String(panels.length));
    setIsEnabled(true);
    setExtraHeadersText('{}');
    setCustomEndpointsText('{}');
    setCustomAuthMode('bearer');
    setAuthHeaderName('X-API-Key');
    setAuthQueryParam('api_key');
    setLoginPath('/login');
    setLoginUsernameField('username');
    setLoginPasswordField('password');
    setLoginTokenPath('token');
    setCustomOps(defaultEndpointDrafts());
    setExtractors({ ...DEFAULT_EXTRACTOR_PATHS });
    setProbeResult(null);
    setModalOpen(true);
  };

  const openCloneModal = (source: SafeProviderInstanceView) => {
    setEditingPanel(null);
    setCloneSourcePanel(source);
    setInstanceKey(`${source.instanceKey}_api${panels.length + 1}`.slice(0, 40));
    setAdapterType(source.adapterType);
    setSanaeiAuthPref(
      source.credentialStatus.hasUsernamePassword && !source.credentialStatus.hasApiKey
        ? 'session'
        : 'token',
    );
    setDisplayName(`${source.displayName} #${panels.length + 1}`);
    setPanelGroup(source.config.panelGroup ?? source.instanceKey);
    setBaseUrl(source.baseUrl);
    setApiKey('');
    setUsername('');
    setPassword('');
    setSubBaseUrl(source.config.subscriptionBaseUrl ?? '');
    setSubUrlTemplate(source.config.subscriptionUrlTemplate ?? '');
    setDefaultInboundId(
      source.config.defaultInboundId !== undefined ? String(source.config.defaultInboundId) : '',
    );
    setDefaultFlow(source.config.defaultFlow ?? '');
    setNotes(source.config.notes ?? '');
    setDefaultPricePerGbToman(String(source.config.defaultPricePerGbToman ?? 0));
    setDefaultCostPerGbToman(String(source.config.defaultCostPerGbToman ?? 0));
    setSortOrder(String(panels.length));
    setIsEnabled(true);
    setExtraHeadersText(JSON.stringify(source.config.extraHeaders ?? {}, null, 2));
    setCustomEndpointsText(JSON.stringify(source.config.customEndpoints ?? {}, null, 2));
    setCustomAuthMode(source.config.customHttp?.authMode ?? 'bearer');
    setAuthHeaderName(source.config.customHttp?.authHeaderName ?? 'X-API-Key');
    setAuthQueryParam(source.config.customHttp?.authQueryParam ?? 'api_key');
    setLoginPath(source.config.customHttp?.login?.path ?? '/login');
    setLoginUsernameField(source.config.customHttp?.login?.usernameField ?? 'username');
    setLoginPasswordField(source.config.customHttp?.login?.passwordField ?? 'password');
    setLoginTokenPath(source.config.customHttp?.login?.tokenPath ?? 'token');
    setCustomOps(draftsFromCustomEndpoints(source.config.customHttp?.endpoints));
    setExtractors({ ...DEFAULT_EXTRACTOR_PATHS, ...(source.config.customHttp?.extractors ?? {}) });
    setProbeResult(null);
    setModalOpen(true);
  };

  const openEditModal = (p: SafeProviderInstanceView) => {
    setEditingPanel(p);
    setCloneSourcePanel(null);
    setInstanceKey(p.instanceKey);
    setAdapterType(p.adapterType);
    setSanaeiAuthPref(
      p.credentialStatus.hasUsernamePassword && !p.credentialStatus.hasApiKey
        ? 'session'
        : 'token',
    );
    setDisplayName(p.displayName);
    setPanelGroup(p.config.panelGroup ?? '');
    setBaseUrl(p.baseUrl);
    setApiKey('');
    setUsername('');
    setPassword('');
    setSubBaseUrl(p.config.subscriptionBaseUrl ?? '');
    setSubUrlTemplate(p.config.subscriptionUrlTemplate ?? '');
    setDefaultInboundId(
      p.config.defaultInboundId !== undefined ? String(p.config.defaultInboundId) : '',
    );
    setDefaultFlow(p.config.defaultFlow ?? '');
    setNotes(p.config.notes ?? '');
    setDefaultPricePerGbToman(String(p.config.defaultPricePerGbToman ?? 0));
    setDefaultCostPerGbToman(String(p.config.defaultCostPerGbToman ?? 0));
    setSortOrder(String(p.sortOrder));
    setIsEnabled(p.isEnabled);
    setExtraHeadersText(JSON.stringify(p.config.extraHeaders ?? {}, null, 2));
    setCustomEndpointsText(JSON.stringify(p.config.customEndpoints ?? {}, null, 2));
    setCustomAuthMode(p.config.customHttp?.authMode ?? 'bearer');
    setAuthHeaderName(p.config.customHttp?.authHeaderName ?? 'X-API-Key');
    setAuthQueryParam(p.config.customHttp?.authQueryParam ?? 'api_key');
    setLoginPath(p.config.customHttp?.login?.path ?? '/login');
    setLoginUsernameField(p.config.customHttp?.login?.usernameField ?? 'username');
    setLoginPasswordField(p.config.customHttp?.login?.passwordField ?? 'password');
    setLoginTokenPath(p.config.customHttp?.login?.tokenPath ?? 'token');
    setCustomOps(draftsFromCustomEndpoints(p.config.customHttp?.endpoints));
    setExtractors({ ...DEFAULT_EXTRACTOR_PATHS, ...(p.config.customHttp?.extractors ?? {}) });
    setProbeResult(null);
    setModalOpen(true);
  };

  const parseJsonRecord = (raw: string, fieldName: string): Record<string, string> => {
    const clean = raw.trim();
    if (!clean || clean === '{}') return {};
    const parsed = JSON.parse(clean) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fieldName}: invalid JSON object`);
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k.trim() && v !== undefined && v !== null) {
        out[k.trim()] = String(v);
      }
    }
    return out;
  };

  const buildCredentialsPayload = (): Record<string, string> => {
    const isSanaei = adapterType === 'sanaei';
    const isCustom = adapterType === 'custom_http';
    const wantApiKey = isCustom
      ? customAuthMode === 'bearer' || customAuthMode === 'header' || customAuthMode === 'query'
      : isSanaei
        ? sanaeiAuthPref === 'token'
        : true;
    const wantUserPass = isCustom
      ? customAuthMode === 'basic' || customAuthMode === 'cookie_login' || customAuthMode === 'token_login'
      : isSanaei
        ? sanaeiAuthPref === 'session'
        : false;
    return {
      ...(wantApiKey && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(wantUserPass && username.trim() ? { username: username.trim() } : {}),
      ...(wantUserPass && password.trim() ? { password: password.trim() } : {}),
    };
  };

  const buildConfigPayload = (): Record<string, unknown> => {
    const parsedInbound = Number(normalizeDigitsInput(defaultInboundId));
    const extraHeaders = parseJsonRecord(extraHeadersText, 'extraHeaders');
    const customEndpoints = parseJsonRecord(customEndpointsText, 'customEndpoints');

    const configPayload: Record<string, unknown> = {
      subscriptionBaseUrl: subBaseUrl.trim(),
      subscriptionUrlTemplate: subUrlTemplate.trim(),
      panelGroup: panelGroup.trim(),
      defaultFlow: defaultFlow.trim(),
      notes: notes.trim(),
      defaultPricePerGbToman: Math.max(0, Math.trunc(Number(normalizeDigitsInput(defaultPricePerGbToman)) || 0)),
      defaultCostPerGbToman: Math.max(0, Math.trunc(Number(normalizeDigitsInput(defaultCostPerGbToman)) || 0)),
      extraHeaders,
      customEndpoints,
    };
    if (Number.isInteger(parsedInbound) && parsedInbound > 0) {
      configPayload.defaultInboundId = parsedInbound;
    } else if (editingPanel) {
      configPayload.defaultInboundId = null;
    }

    if (adapterType === 'custom_http') {
      const builtEndpoints: Record<string, unknown> = {};
      for (const op of CUSTOM_OP_KEYS) {
        const d = customOps[op];
        if (!d.enabled || !d.path.trim()) continue;
        let parsedBody: unknown = undefined;
        if (d.bodyText.trim() && d.method !== 'GET') {
          try {
            parsedBody = JSON.parse(d.bodyText.trim());
          } catch {
            parsedBody = d.bodyText.trim();
          }
        }
        builtEndpoints[op] = {
          method: d.method,
          path: d.path.trim(),
          ...(parsedBody !== undefined ? { bodyTemplate: parsedBody } : {}),
        };
      }
      configPayload.customHttp = {
        authMode: customAuthMode,
        authHeaderName: authHeaderName.trim() || 'X-API-Key',
        authQueryParam: authQueryParam.trim() || 'api_key',
        login: {
          path: loginPath.trim() || '/login',
          usernameField: loginUsernameField.trim() || 'username',
          passwordField: loginPasswordField.trim() || 'password',
          tokenPath: loginTokenPath.trim() || 'token',
        },
        endpoints: builtEndpoints,
        extractors,
        subscriptionUrlTemplate: subUrlTemplate.trim(),
      };
    }

    return configPayload;
  };

  const handleProbeModal = async () => {
    if (!baseUrl.trim()) return;
    setProbing(true);
    try {
      const configPayload = buildConfigPayload();
      const res = await adminApi.probePanel({
        ...(editingPanel ? { existingId: editingPanel.id } : {}),
        ...(cloneSourcePanel ? { cloneCredentialsFromPanelId: cloneSourcePanel.id } : {}),
        adapterType,
        baseUrl: baseUrl.trim(),
        credentials: buildCredentialsPayload(),
        config: configPayload,
      });
      setProbeResult({
        ok: res.result.ok,
        latencyMs: res.result.latencyMs,
        detail: res.result.detail,
        options: res.result.options,
        discoveredSubscriptionBaseUrl: res.result.discoveredSubscriptionBaseUrl,
      });
      const autoSubUrl = res.result.discoveredSubscriptionBaseUrl?.trim();
      if (autoSubUrl && !subBaseUrl.trim()) {
        setSubBaseUrl(autoSubUrl);
      }
      props.setFeedback(
        autoSubUrl && !subBaseUrl.trim()
          ? `${res.result.detail} (${fmtNum(res.result.latencyMs, loc)} ms) — ${uiCopy.panels.probeDiscoveredSubHint}`
          : `${res.result.detail} (${fmtNum(res.result.latencyMs, loc)} ms, ${fmtNum(res.result.optionsCount, loc)})`,
        !res.result.ok,
      );
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setProbing(false);
    }
  };

  const handleSavePanel = async () => {
    setBusy(true);
    try {
      const parsedSort = Number(normalizeDigitsInput(sortOrder));
      const credsPayload = buildCredentialsPayload();
      const configPayload = buildConfigPayload();

      const payload: Record<string, unknown> = {
        displayName: displayName.trim(),
        baseUrl: baseUrl.trim(),
        isEnabled,
        sortOrder: Number.isFinite(parsedSort) ? parsedSort : 0,
        config: configPayload,
      };
      if (Object.keys(credsPayload).length > 0) {
        payload.credentials = credsPayload;
      }

      if (editingPanel) {
        await adminApi.updatePanel(editingPanel.id, payload);
      } else {
        payload.instanceKey = instanceKey.trim();
        payload.adapterType = adapterType;
        if (cloneSourcePanel) {
          payload.cloneCredentialsFromPanelId = cloneSourcePanel.id;
        }
        await adminApi.createPanel(payload);
      }
      props.setFeedback(uiCopy.statusFeedback.savedOk);
      setModalOpen(false);
      await Promise.all([loadPanels(), props.onRefreshProviders()]);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const openPricingModal = (p: SafeProviderInstanceView) => {
    setPricingPanel(p);
    setPricingSellPerGb(String(p.config.defaultPricePerGbToman ?? 0));
    setPricingCostPerGb(String(p.config.defaultCostPerGbToman ?? 0));
    setPricingApplySell((p.config.defaultPricePerGbToman ?? 0) > 0);
    setPricingApplyCost(true);
  };

  const handleSaveQuickPricing = async (syncCatalog: boolean) => {
    if (!pricingPanel) return;
    setBusy(true);
    try {
      const sellVal = Math.max(0, Math.trunc(Number(normalizeDigitsInput(pricingSellPerGb)) || 0));
      const costVal = Math.max(0, Math.trunc(Number(normalizeDigitsInput(pricingCostPerGb)) || 0));
      await adminApi.updatePanel(pricingPanel.id, {
        config: {
          ...pricingPanel.config,
          defaultPricePerGbToman: sellVal,
          defaultCostPerGbToman: costVal,
        },
      });
      if (syncCatalog && (pricingApplySell || pricingApplyCost)) {
        await adminApi.applyPanelPricing(pricingPanel.id, {
          applyPrice: pricingApplySell && sellVal > 0,
          applyCost: pricingApplyCost,
        });
      }
      props.setFeedback(uiCopy.statusFeedback.savedOk);
      setPricingPanel(null);
      await Promise.all([loadPanels(), props.onRefreshProviders()]);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleTestPanel = async (id: number) => {
    setBusy(true);
    try {
      const res = await adminApi.testPanel(id);
      props.setFeedback(
        `${res.result.detail} (${fmtNum(res.result.latencyMs, loc)} ms, ${fmtNum(res.result.optionsCount, loc)})`,
        !res.result.ok,
      );
      await Promise.all([loadPanels(), props.onRefreshProviders()]);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePanel = async (p: SafeProviderInstanceView) => {
    setBusy(true);
    try {
      await adminApi.updatePanel(p.id, { isEnabled: !p.isEnabled });
      props.setFeedback(uiCopy.statusFeedback.savedOk);
      await Promise.all([loadPanels(), props.onRefreshProviders()]);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePanel = async (p: SafeProviderInstanceView) => {
    if (!window.confirm(uiCopy.panels.deleteConfirm)) return;
    setBusy(true);
    try {
      await adminApi.deletePanel(p.id);
      props.setFeedback(uiCopy.statusFeedback.actionOk);
      await Promise.all([loadPanels(), props.onRefreshProviders()]);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleRestartCore = async (p: SafeProviderInstanceView) => {
    if (!window.confirm(uiCopy.panels.restartCoreConfirm)) return;
    setBusy(true);
    try {
      await adminApi.restartPanelCore(p.id);
      props.setFeedback(uiCopy.panels.restartCoreOk);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleBackupTg = async (p: SafeProviderInstanceView) => {
    setBusy(true);
    try {
      await adminApi.backupPanelTelegram(p.id);
      props.setFeedback(uiCopy.panels.backupTgOk);
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleKillSwitch = async (providerKey: string, current: boolean) => {
    setBusy(true);
    try {
      await adminApi.controlProvider(providerKey, { killSwitch: !current });
      props.setFeedback(uiCopy.providers.killSwitchSaved);
      await props.onRefreshProviders();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveControlNumbers = async (providerKey: string) => {
    const draft = controlDrafts[providerKey];
    if (!draft) return;
    setBusy(true);
    try {
      await adminApi.controlProvider(providerKey, {
        timeoutMs: Number(normalizeDigitsInput(draft.timeoutMs)),
        maxRetries: Number(normalizeDigitsInput(draft.maxRetries)),
      });
      props.setFeedback(uiCopy.providers.controlsSaved);
      await props.onRefreshProviders();
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setBusy(false);
    }
  };

  const openEndpointTester = (p: SafeProviderInstanceView) => {
    setTesterPanel(p);
    setTesterMethod('GET');
    setTesterPath(
      p.adapterType === 'sanaei'
        ? '/panel/api/server/status'
        : p.config.customHttp?.endpoints?.health?.path ?? '/',
    );
    setTesterBody('');
    setTesterResult(null);
  };

  const handleRunTester = async () => {
    if (!testerPanel || !testerPath.trim()) return;
    setTesterBusy(true);
    try {
      let bodyPayload: unknown = undefined;
      if (testerBody.trim() && testerMethod !== 'GET') {
        try {
          bodyPayload = JSON.parse(testerBody.trim());
        } catch {
          bodyPayload = testerBody.trim();
        }
      }
      const res = await adminApi.executePanelEndpoint(testerPanel.id, {
        method: testerMethod,
        path: testerPath.trim(),
        ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
      });
      setTesterResult({
        ok: res.result.ok,
        status: res.result.status,
        latencyMs: res.result.latencyMs,
        rawText: res.result.rawText,
        body: res.result.body,
      });
    } catch (err) {
      props.setFeedback(err instanceof Error ? err.message : 'Error', true);
    } finally {
      setTesterBusy(false);
    }
  };

  return (
    <div class="stack-md">
      <div class={props.hideIntro ? 'row-between' : 'infra-intro'}>
        {!props.hideIntro && (
          <div class="infra-intro-visual">
            <img src={panelsClusterImg} alt="" class="infra-thumb-img" />
            <div class="stack-xs">
              <strong>{uiCopy.panels.introTitle}</strong>
              <p class="muted">{uiCopy.panels.introText}</p>
            </div>
          </div>
        )}
        <div class="row-wrap">
          {Object.entries(uiCopy.panels.adapterTypes).map(([k, label]) => (
            <button
              key={k}
              type="button"
              class={`btn ${k === defaultAdapter ? 'btn-primary' : ''}`}
              onClick={() => openCreateModal(k)}
            >
              <Icon name="plus" size="xs" />
              <span>{label}</span>
            </button>
          ))}
          <button
            type="button"
            class="btn"
            disabled={busy}
            onClick={() => void Promise.all([loadPanels(), props.onRefreshProviders()])}
          >
            <Icon name="refresh" size="xs" />
            <span>{uiCopy.common.refresh}</span>
          </button>
        </div>
      </div>

      {panels.length === 0 && (
        <div class="card stack-xs">
          <img src={panelsClusterImg} alt="" class="empty-art-img" />
          <strong>{uiCopy.panels.emptyPanelsTitle}</strong>
          <p class="muted">{uiCopy.panels.emptyPanelsDesc}</p>
        </div>
      )}

      <div class="grid grid-2">
        {panels.map((p) => {
          const cap = props.providers.find((x) => x.providerKey === p.instanceKey);
          const hl = props.health[p.instanceKey];
          const tel = props.extendedTelemetry[p.instanceKey];
          const resStat = props.resellerStats[p.instanceKey];
          const ctrl = props.controls[p.instanceKey];
          const draft = controlDrafts[p.instanceKey] ?? { timeoutMs: '15000', maxRetries: '2' };
          const memPct =
            tel?.memTotalBytes && tel.memUsedBytes !== null && tel.memUsedBytes !== undefined
              ? (tel.memUsedBytes / tel.memTotalBytes) * 100
              : null;
          const diskPct =
            tel?.diskTotalBytes && tel.diskUsedBytes !== null && tel.diskUsedBytes !== undefined
              ? (tel.diskUsedBytes / tel.diskTotalBytes) * 100
              : null;

          return (
            <div key={p.id} class="card stack-sm">
              <div class="row-between">
                <div class="stack-xs">
                  <div class="row-wrap">
                    <strong>{p.displayName}</strong>
                    <span class="badge">
                      {uiCopy.panels.adapterTypes[p.adapterType] ?? p.adapterType}
                    </span>
                    {p.config.panelGroup && (
                      <span class="badge mono">{p.config.panelGroup}</span>
                    )}
                    <span class={`badge ${p.isEnabled ? 'badge-ok' : 'badge-warn'}`}>
                      {p.isEnabled ? uiCopy.common.active : uiCopy.common.inactive}
                    </span>
                    {hl && (
                      <span class={`badge ${hl.ok ? 'badge-ok' : 'badge-err'}`}>
                        {`${hl.ok ? uiCopy.metrics.healthy : uiCopy.metrics.unhealthy} (${fmtNum(hl.latencyMs, loc)} ms)`}
                      </span>
                    )}
                    {ctrl?.killSwitch && (
                      <span class="badge badge-err">{uiCopy.providers.killSwitchActive}</span>
                    )}
                    {(p.config.defaultPricePerGbToman ?? 0) > 0 && (
                      <span class="badge badge-info num">
                        {`${uiCopy.panels.sellPerGbBadgePrefix ?? ''} ${fmtNum(p.config.defaultPricePerGbToman ?? 0, loc)} ${uiCopy.toman}`}
                      </span>
                    )}
                    {(p.config.defaultCostPerGbToman ?? 0) > 0 && (
                      <span class="badge badge-ok num">
                        {`${uiCopy.panels.costPerGbBadgePrefix ?? ''} ${fmtNum(p.config.defaultCostPerGbToman ?? 0, loc)} ${uiCopy.toman}`}
                      </span>
                    )}
                  </div>
                  <div class="row-wrap muted">
                    <span class="badge mono">{p.instanceKey}</span>
                    <bdi dir="ltr" class="mono">{p.baseUrl}</bdi>
                  </div>
                </div>
              </div>

              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleTestPanel(p.id)}
                >
                  {uiCopy.panels.testBtn}
                </button>
                <button type="button" class="btn btn-sm" onClick={() => openEditModal(p)}>
                  {uiCopy.common.edit}
                </button>
                <button type="button" class="btn btn-sm" onClick={() => openPricingModal(p)}>
                  {uiCopy.panels.pricingBtn ?? uiCopy.catalog.priceToman}
                </button>
                <button type="button" class="btn btn-sm" onClick={() => openCloneModal(p)}>
                  {uiCopy.panels.cloneApiBtn}
                </button>
                <button type="button" class="btn btn-sm" onClick={() => openEndpointTester(p)}>
                  {uiCopy.panels.endpointTesterBtn}
                </button>
                {props.onQuickCreateService && (
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={() => props.onQuickCreateService?.(p.instanceKey)}
                  >
                    {uiCopy.panels.quickCreateServiceBtn}
                  </button>
                )}
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleTogglePanel(p)}
                >
                  {p.isEnabled ? uiCopy.common.disable : uiCopy.common.enable}
                </button>
                {p.adapterType === 'sanaei' && (
                  <>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={busy}
                      onClick={() => void handleRestartCore(p)}
                    >
                      {uiCopy.panels.restartCoreBtn}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={busy}
                      onClick={() => void handleBackupTg(p)}
                    >
                      {uiCopy.panels.backupTgBtn}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  class="btn btn-sm btn-danger"
                  disabled={busy}
                  onClick={() => void handleDeletePanel(p)}
                >
                  {uiCopy.catalog.delete}
                </button>
              </div>

              {cap && (
                <div class="stack-xs">
                  <div class="row-wrap">
                    <span class="badge">{`${uiCopy.metrics.circuitLabel}: ${cap.circuit.state}`}</span>
                    <HelpTip text={uiCopy.tooltips.providerKillSwitch} />
                  </div>
                  <bdi dir="ltr" class="ltr-code muted">{cap.fallbackNotes}</bdi>
                </div>
              )}

              {resStat && (
                <div class="row-wrap">
                  <span class="badge">{`${uiCopy.providers.resellerLabel}: ${resStat.username}`}</span>
                  {resStat.activeCount !== null && resStat.activeCount !== undefined && (
                    <span class="badge">{`${uiCopy.providers.usersCountLabel}: ${fmtNum(resStat.activeCount, loc)}`}</span>
                  )}
                  {resStat.usedBytes !== null && resStat.usedBytes !== undefined && (
                    <span class="badge">{`${uiCopy.providers.usageLabel}: ${formatBytes(resStat.usedBytes)}`}</span>
                  )}
                </div>
              )}

              {tel && (
                <div class="stack-xs">
                  <strong class="muted">{uiCopy.panels.telemetryTitle}</strong>
                  <div class="kpi-strip">
                    {tel.cpuPercent !== null && tel.cpuPercent !== undefined && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.cpuLabel}</span>
                        <strong>{`${tel.cpuPercent.toFixed(1)}%`}</strong>
                        <SvgProgressBar percent={tel.cpuPercent} />
                      </div>
                    )}
                    {memPct !== null && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.ramLabel}</span>
                        <strong>
                          <bdi dir="ltr">{`${formatBytes(tel.memUsedBytes)} / ${formatBytes(tel.memTotalBytes)}`}</bdi>
                        </strong>
                        <SvgProgressBar percent={memPct} />
                      </div>
                    )}
                    {diskPct !== null && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.diskLabel}</span>
                        <strong>
                          <bdi dir="ltr">{`${formatBytes(tel.diskUsedBytes)} / ${formatBytes(tel.diskTotalBytes)}`}</bdi>
                        </strong>
                        <SvgProgressBar percent={diskPct} />
                      </div>
                    )}
                    {tel.onlineCount !== null && tel.onlineCount !== undefined && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.onlineLabel}</span>
                        <strong>{fmtNum(tel.onlineCount, loc)}</strong>
                      </div>
                    )}
                    {tel.totalClients !== null && tel.totalClients !== undefined && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.clientsSummaryLabel}</span>
                        <strong>
                          <bdi dir="ltr">{`${fmtNum(tel.activeClients ?? 0, loc)} / ${fmtNum(tel.totalClients, loc)}`}</bdi>
                        </strong>
                      </div>
                    )}
                    {tel.inboundsCount !== null && tel.inboundsCount !== undefined && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.inboundsCountLabel}</span>
                        <strong>{fmtNum(tel.inboundsCount, loc)}</strong>
                      </div>
                    )}
                    {(tel.engineVersion || tel.panelVersion) && (
                      <div class="kpi">
                        <span class="muted">{uiCopy.panels.engineLabel}</span>
                        <strong class="mono">{`${tel.engineState ?? ''} ${tel.engineVersion ?? tel.panelVersion ?? ''}`}</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div class="card stack-sm">
                <div class="metrics-grid">
                  <Field label={uiCopy.providers.timeoutLabel} tip={uiCopy.providers.timeoutTip}>
                    <input
                      type="text"
                      class="input"
                      dir="ltr"
                      value={draft.timeoutMs}
                      onInput={(e) =>
                        setControlDrafts((prev) => ({
                          ...prev,
                          [p.instanceKey]: { ...draft, timeoutMs: (e.target as HTMLInputElement).value },
                        }))
                      }
                    />
                  </Field>
                  <Field label={uiCopy.providers.maxRetriesLabel} tip={uiCopy.providers.maxRetriesTip}>
                    <input
                      type="text"
                      class="input"
                      dir="ltr"
                      value={draft.maxRetries}
                      onInput={(e) =>
                        setControlDrafts((prev) => ({
                          ...prev,
                          [p.instanceKey]: { ...draft, maxRetries: (e.target as HTMLInputElement).value },
                        }))
                      }
                    />
                  </Field>
                </div>
                <div class="row-wrap">
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={busy}
                    onClick={() => void handleSaveControlNumbers(p.instanceKey)}
                  >
                    {uiCopy.providers.applyControlsBtn}
                  </button>
                  <button
                    type="button"
                    class={`btn btn-sm ${ctrl?.killSwitch ? 'btn-danger' : ''}`}
                    disabled={busy}
                    onClick={() => void handleToggleKillSwitch(p.instanceKey, Boolean(ctrl?.killSwitch))}
                  >
                    {uiCopy.providers.killSwitchToggle}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add / Edit / Clone API Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingPanel ? uiCopy.panels.editPanelTitle : uiCopy.panels.addPanelTitle}
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {(() => {
          const isSanaeiModal = adapterType === 'sanaei';
          const isCustomHttpModal = adapterType === 'custom_http';
          const credHintPanel = editingPanel ?? cloneSourcePanel;
          const showApiKeyField = isCustomHttpModal
            ? customAuthMode === 'bearer' || customAuthMode === 'header' || customAuthMode === 'query'
            : isSanaeiModal
              ? sanaeiAuthPref === 'token'
              : true;
          const showUserPassFields = isCustomHttpModal
            ? customAuthMode === 'basic' || customAuthMode === 'cookie_login' || customAuthMode === 'token_login'
            : isSanaeiModal
              ? sanaeiAuthPref === 'session'
              : false;
          const summaryNote = uiCopy.panels.adapterSummaries?.[adapterType];

          return (
            <div class="stack-md">
              {cloneSourcePanel && (
                <div class="banner banner-ok">
                  <span>{`${uiCopy.panels.cloneBannerHint} (${cloneSourcePanel.displayName} / ${cloneSourcePanel.instanceKey})`}</span>
                </div>
              )}

              {summaryNote && (
                <div class="card">
                  <span class="muted">{summaryNote}</span>
                </div>
              )}

              <div class="step-card">
                <div class="step-card-header">
                  <Icon name="panels" size="sm" />
                  <strong>{uiCopy.panels.stepConnTitle ?? uiCopy.panels.adapterTypeLabel}</strong>
                </div>
                <div class="grid grid-2">
                {!editingPanel && (
                  <>
                    <Field label={uiCopy.panels.instanceKeyLabel} tip={uiCopy.panels.instanceKeyTip}>
                      <input
                        type="text"
                        class="input"
                        dir="ltr"
                        value={instanceKey}
                        onInput={(e) => setInstanceKey((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                    <Field label={uiCopy.panels.adapterTypeLabel} tip={uiCopy.panels.adapterTypeTip}>
                      <select
                        class="select"
                        value={adapterType}
                        onChange={(e) => {
                          setAdapterType((e.target as HTMLSelectElement).value);
                          setProbeResult(null);
                        }}
                      >
                        {Object.entries(uiCopy.panels.adapterTypes).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </>
                )}

                <Field label={uiCopy.panels.displayNameLabel}>
                  <input
                    type="text"
                    name="panel_display_name"
                    autoComplete="off"
                    class="input"
                    value={displayName}
                    onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
                  />
                </Field>
                <Field label={uiCopy.panels.baseUrlLabel} tip={uiCopy.panels.baseUrlTip}>
                  <input
                    type="url"
                    name="panel_endpoint_url"
                    autoComplete="off"
                    class="input"
                    dir="ltr"
                    value={baseUrl}
                    onInput={(e) => setBaseUrl((e.target as HTMLInputElement).value)}
                  />
                  {isSanaeiModal && <span class="muted">{uiCopy.panels.baseUrlNoteSanaei}</span>}
                </Field>

                {isSanaeiModal && (
                  <Field label={uiCopy.panels.sanaeiAuthModeLabel}>
                    <select
                      class="select"
                      value={sanaeiAuthPref}
                      onChange={(e) => setSanaeiAuthPref((e.target as HTMLSelectElement).value as 'token' | 'session')}
                    >
                      <option value="token">{uiCopy.panels.sanaeiAuthTokenMode}</option>
                      <option value="session">{uiCopy.panels.sanaeiAuthSessionMode}</option>
                    </select>
                  </Field>
                )}

                {isCustomHttpModal && (
                  <>
                    <Field label={uiCopy.panels.authModeLabel}>
                      <select
                        class="select"
                        value={customAuthMode}
                        onChange={(e) => setCustomAuthMode((e.target as HTMLSelectElement).value as CustomHttpAuthMode)}
                      >
                        {AUTH_MODES.map((m) => (
                          <option key={m} value={m}>
                            {uiCopy.panels.authModes[m]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {customAuthMode === 'header' && (
                      <Field label={uiCopy.panels.authHeaderNameLabel}>
                        <input
                          type="text"
                          class="input ltr-code"
                          dir="ltr"
                          value={authHeaderName}
                          onInput={(e) => setAuthHeaderName((e.target as HTMLInputElement).value)}
                        />
                      </Field>
                    )}
                    {customAuthMode === 'query' && (
                      <Field label={uiCopy.panels.authQueryParamLabel}>
                        <input
                          type="text"
                          class="input ltr-code"
                          dir="ltr"
                          value={authQueryParam}
                          onInput={(e) => setAuthQueryParam((e.target as HTMLInputElement).value)}
                        />
                      </Field>
                    )}
                    {(customAuthMode === 'cookie_login' || customAuthMode === 'token_login') && (
                      <>
                        <Field label={uiCopy.panels.loginPathLabel}>
                          <input
                            type="text"
                            class="input ltr-code"
                            dir="ltr"
                            value={loginPath}
                            onInput={(e) => setLoginPath((e.target as HTMLInputElement).value)}
                          />
                        </Field>
                        <Field label={uiCopy.panels.loginUsernameFieldLabel}>
                          <input
                            type="text"
                            class="input ltr-code"
                            dir="ltr"
                            value={loginUsernameField}
                            onInput={(e) => setLoginUsernameField((e.target as HTMLInputElement).value)}
                          />
                        </Field>
                        <Field label={uiCopy.panels.loginPasswordFieldLabel}>
                          <input
                            type="text"
                            class="input ltr-code"
                            dir="ltr"
                            value={loginPasswordField}
                            onInput={(e) => setLoginPasswordField((e.target as HTMLInputElement).value)}
                          />
                        </Field>
                        {customAuthMode === 'token_login' && (
                          <Field label={uiCopy.panels.loginTokenPathLabel}>
                            <input
                              type="text"
                              class="input ltr-code"
                              dir="ltr"
                              value={loginTokenPath}
                              onInput={(e) => setLoginTokenPath((e.target as HTMLInputElement).value)}
                            />
                          </Field>
                        )}
                      </>
                    )}
                  </>
                )}

                {showApiKeyField && (
                  <Field label={uiCopy.panels.apiKeyLabel} tip={uiCopy.panels.apiKeyTip}>
                    <input
                      type="password"
                      name="panel_api_token"
                      autoComplete="new-password"
                      class="input"
                      dir="ltr"
                      value={apiKey}
                      onInput={(e) => setApiKey((e.target as HTMLInputElement).value)}
                    />
                    {credHintPanel?.credentialStatus.apiKeyHint && (
                      <span class="muted">
                        {`${uiCopy.panels.credSavedHintPrefix} `}
                        <bdi dir="ltr" class="mono">{credHintPanel.credentialStatus.apiKeyHint}</bdi>
                        {` ${uiCopy.panels.credLeaveBlankHint}`}
                      </span>
                    )}
                  </Field>
                )}

                {showUserPassFields && (
                  <>
                    <Field label={uiCopy.panels.usernameLabel}>
                      <input
                        type="text"
                        name="panel_svc_user"
                        autoComplete="off"
                        class="input"
                        dir="ltr"
                        value={username}
                        onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
                      />
                      {credHintPanel?.credentialStatus.usernameHint && (
                        <span class="muted">
                          {`${uiCopy.panels.credSavedHintPrefix} `}
                          <bdi dir="ltr" class="mono">{credHintPanel.credentialStatus.usernameHint}</bdi>
                        </span>
                      )}
                    </Field>
                    <Field label={uiCopy.panels.passwordLabel}>
                      <input
                        type="password"
                        name="panel_svc_secret"
                        autoComplete="new-password"
                        class="input"
                        dir="ltr"
                        value={password}
                        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                      />
                      {isSanaeiModal && <span class="muted">{uiCopy.panels.authMethodHintSanaei}</span>}
                    </Field>
                  </>
                )}
                </div>
              </div>

              {isSanaeiModal && (
                <details class="step-card" open>
                  <summary class="row-inline">
                    <Icon name="sliders" size="sm" />
                    <strong>{uiCopy.panels.stepAdapterTitle ?? uiCopy.panels.sanaeiOptionalTitle}</strong>
                  </summary>
                  <div class="grid grid-2">
                    <Field label={uiCopy.panels.subBaseUrlLabel} tip={uiCopy.panels.subBaseUrlTip}>
                      <input
                        type="text"
                        class="input"
                        dir="ltr"
                        value={subBaseUrl}
                        onInput={(e) => setSubBaseUrl((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                    <Field label={uiCopy.panels.defaultInboundLabel} tip={uiCopy.panels.defaultInboundTip}>
                      {probeResult && probeResult.options.length > 0 ? (
                        <select
                          class="select ltr-code"
                          value={defaultInboundId}
                          onChange={(e) => setDefaultInboundId((e.target as HTMLSelectElement).value)}
                        >
                          <option value="">--</option>
                          {probeResult.options.map((opt) => (
                            <option key={String(opt.id)} value={String(opt.id)}>
                              {opt.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <>
                          <input
                            type="text"
                            class="input num"
                            dir="ltr"
                            inputMode="numeric"
                            value={defaultInboundId}
                            onInput={(e) => setDefaultInboundId((e.target as HTMLInputElement).value)}
                          />
                          <span class="muted">{uiCopy.panels.probeNoInboundsHint}</span>
                        </>
                      )}
                    </Field>
                    <Field label={uiCopy.panels.defaultFlowLabel} tip={uiCopy.panels.defaultFlowTip}>
                      <input
                        type="text"
                        class="input"
                        dir="ltr"
                        value={defaultFlow}
                        onInput={(e) => setDefaultFlow((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                  </div>
                </details>
              )}

              {isCustomHttpModal && (
                <div class="card stack-md">
                  <strong>{uiCopy.panels.customHttpBuilderTitle}</strong>
                  <Field label={uiCopy.panels.subTemplateLabel} tip={uiCopy.panels.subTemplateTip}>
                    <input
                      type="text"
                      class="input"
                      dir="ltr"
                      value={subUrlTemplate}
                      onInput={(e) => setSubUrlTemplate((e.target as HTMLInputElement).value)}
                    />
                  </Field>

                  <div class="stack-sm">
                    <strong>{uiCopy.panels.customHttpEndpointsTitle}</strong>
                    {CUSTOM_OP_KEYS.map((op) => {
                      const spec = customOps[op];
                      return (
                        <div key={op} class="card stack-xs">
                          <div class="row-between">
                            <label class="checkbox-row">
                              <input
                                type="checkbox"
                                checked={spec.enabled}
                                onChange={(e) =>
                                  setCustomOps((prev) => ({
                                    ...prev,
                                    [op]: { ...prev[op], enabled: (e.target as HTMLInputElement).checked },
                                  }))
                                }
                              />
                              <strong>{uiCopy.panels.customHttpOps[op]}</strong>
                            </label>
                            {spec.enabled && (
                              <select
                                class="select ltr-code"
                                value={spec.method}
                                onChange={(e) =>
                                  setCustomOps((prev) => ({
                                    ...prev,
                                    [op]: {
                                      ...prev[op],
                                      method: (e.target as HTMLSelectElement).value as HttpMethod,
                                    },
                                  }))
                                }
                              >
                                {HTTP_METHODS.map((hm) => (
                                  <option key={hm} value={hm}>
                                    {hm}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          {spec.enabled && (
                            <div class="grid grid-2">
                              <input
                                type="text"
                                class="input ltr-code"
                                dir="ltr"
                                value={spec.path}
                                onInput={(e) =>
                                  setCustomOps((prev) => ({
                                    ...prev,
                                    [op]: { ...prev[op], path: (e.target as HTMLInputElement).value },
                                  }))
                                }
                              />
                              {spec.method !== 'GET' && (
                                <textarea
                                  class="textarea ltr-code"
                                  dir="ltr"
                                  rows={2}
                                  value={spec.bodyText}
                                  onInput={(e) =>
                                    setCustomOps((prev) => ({
                                      ...prev,
                                      [op]: { ...prev[op], bodyText: (e.target as HTMLTextAreaElement).value },
                                    }))
                                  }
                                />
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <details class="stack-xs">
                    <summary class="btn btn-sm">{uiCopy.panels.extractorsTitle}</summary>
                    <div class="grid grid-2">
                      {EXTRACTOR_KEYS.map((exKey) => (
                        <Field key={exKey} label={uiCopy.panels.extractorLabels[exKey]}>
                          <input
                            type="text"
                            class="input ltr-code"
                            dir="ltr"
                            value={extractors[exKey]}
                            onInput={(e) =>
                              setExtractors((prev) => ({
                                ...prev,
                                [exKey]: (e.target as HTMLInputElement).value,
                              }))
                            }
                          />
                        </Field>
                      ))}
                    </div>
                  </details>
                </div>
              )}

              <div class="step-card">
                <div class="step-card-header">
                  <Icon name="reports" size="sm" />
                  <strong>{uiCopy.panels.pricingStepTitle ?? uiCopy.catalog.priceToman}</strong>
                </div>
                <div class="grid grid-2">
                  <Field
                    label={uiCopy.panels.defaultPricePerGbLabel ?? uiCopy.catalog.gbPrice}
                    tip={uiCopy.panels.defaultPricePerGbTip}
                  >
                    <input
                      type="text"
                      class="input num"
                      dir="ltr"
                      inputMode="numeric"
                      value={defaultPricePerGbToman}
                      onInput={(e) => setDefaultPricePerGbToman((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <Field
                    label={uiCopy.panels.defaultCostPerGbLabel ?? uiCopy.catalog.costPriceLabel}
                    tip={uiCopy.panels.defaultCostPerGbTip}
                  >
                    <input
                      type="text"
                      class="input num"
                      dir="ltr"
                      inputMode="numeric"
                      value={defaultCostPerGbToman}
                      onInput={(e) => setDefaultCostPerGbToman((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                </div>
                {(() => {
                  const sGb = Math.max(0, Math.trunc(Number(normalizeDigitsInput(defaultPricePerGbToman)) || 0));
                  const cGb = Math.max(0, Math.trunc(Number(normalizeDigitsInput(defaultCostPerGbToman)) || 0));
                  if (sGb <= 0 && cGb <= 0) return null;
                  const sell20 = sGb * 20;
                  const cost20 = cGb * 20;
                  const net20 = sell20 - cost20;
                  return (
                    <div class="calc-preview-bar row-wrap">
                      <span>{uiCopy.panels.pricingPreviewLabel ?? ''}</span>
                      {sGb > 0 && (
                        <span class="badge badge-info num">{`${fmtNum(sell20, loc)} ${uiCopy.toman}`}</span>
                      )}
                      {cGb > 0 && (
                        <span class="badge num">{`${uiCopy.catalog.effectiveCostBadgePrefix ?? ''} ${fmtNum(cost20, loc)} ${uiCopy.toman}`}</span>
                      )}
                      {sGb > 0 && cGb > 0 && (
                        <span class={`badge num ${net20 > 0 ? 'badge-ok' : 'badge-warn'}`}>
                          {`${uiCopy.catalog.profitCol ?? ''}: ${fmtNum(net20, loc)} ${uiCopy.toman}`}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>

              <details class="step-card">
                <summary class="row-inline">
                  <Icon name="sliders" size="sm" />
                  <strong>{uiCopy.panels.stepAdvancedTitle ?? uiCopy.panels.optionalSectionTitle}</strong>
                  <HelpTip text={uiCopy.panels.endpointsOverrideTip} />
                </summary>
                <div class="grid grid-2">
                  <Field label={uiCopy.panels.panelGroupLabel}>
                    <input
                      type="text"
                      class="input"
                      dir="ltr"
                      placeholder={uiCopy.panels.panelGroupPlaceholder}
                      value={panelGroup}
                      onInput={(e) => setPanelGroup((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <Field label={uiCopy.panels.sortOrderLabel} tip={uiCopy.panels.sortOrderTip}>
                    <input
                      type="text"
                      class="input num"
                      dir="ltr"
                      inputMode="numeric"
                      value={sortOrder}
                      onInput={(e) => setSortOrder((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  {!isCustomHttpModal && (
                    <Field label={uiCopy.panels.subTemplateLabel} tip={uiCopy.panels.subTemplateTip}>
                      <input
                        type="text"
                        class="input"
                        dir="ltr"
                        value={subUrlTemplate}
                        onInput={(e) => setSubUrlTemplate((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                  )}
                  <Field label={uiCopy.panels.notesLabel}>
                    <input
                      type="text"
                      class="input"
                      value={notes}
                      onInput={(e) => setNotes((e.target as HTMLInputElement).value)}
                    />
                  </Field>
                  <label class="checkbox-row">
                    <input
                      type="checkbox"
                      checked={isEnabled}
                      onChange={(e) => setIsEnabled((e.target as HTMLInputElement).checked)}
                    />
                    <span>{uiCopy.common.active}</span>
                  </label>
                </div>
                <div class="grid grid-2">
                  <Field label={uiCopy.panels.extraHeadersLabel}>
                    <textarea
                      class="textarea ltr-code"
                      dir="ltr"
                      rows={3}
                      value={extraHeadersText}
                      onInput={(e) => setExtraHeadersText((e.target as HTMLTextAreaElement).value)}
                    />
                  </Field>
                  {!isCustomHttpModal && (
                    <Field label={uiCopy.panels.customEndpointsLabel}>
                      <textarea
                        class="textarea ltr-code"
                        dir="ltr"
                        rows={3}
                        value={customEndpointsText}
                        onInput={(e) => setCustomEndpointsText((e.target as HTMLTextAreaElement).value)}
                      />
                    </Field>
                  )}
                </div>
              </details>

              {probeResult && (
                <div class={`banner ${probeResult.ok ? 'banner-ok' : 'banner-err'}`}>
                  <span>{`${probeResult.detail} (${fmtNum(probeResult.latencyMs, loc)} ms, ${fmtNum(probeResult.options.length, loc)})`}</span>
                </div>
              )}

              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-primary"
                  disabled={busy || probing}
                  onClick={() => void handleSavePanel()}
                >
                  {uiCopy.common.save}
                </button>
                <button
                  type="button"
                  class="btn"
                  disabled={busy || probing || !baseUrl.trim()}
                  onClick={() => void handleProbeModal()}
                >
                  {uiCopy.panels.probeBtn}
                </button>
                <button type="button" class="btn" onClick={() => setModalOpen(false)}>
                  {uiCopy.common.cancel}
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Live Endpoint Tester Modal */}
      <Modal
        open={Boolean(testerPanel)}
        onClose={() => setTesterPanel(null)}
        title={
          testerPanel
            ? `${uiCopy.panels.endpointTesterTitle} — ${testerPanel.displayName}`
            : uiCopy.panels.endpointTesterTitle
        }
        closeLabel={uiCopy.common.closeModal}
        wide
      >
        {testerPanel && (
          <div class="stack-md">
            <div class="grid grid-2">
              <Field label={uiCopy.panels.endpointTesterMethodLabel}>
                <select
                  class="select ltr-code"
                  value={testerMethod}
                  onChange={(e) => setTesterMethod((e.target as HTMLSelectElement).value as HttpMethod)}
                >
                  {HTTP_METHODS.map((hm) => (
                    <option key={hm} value={hm}>
                      {hm}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={uiCopy.panels.endpointTesterPathLabel}>
                <input
                  type="text"
                  class="input ltr-code"
                  dir="ltr"
                  value={testerPath}
                  onInput={(e) => setTesterPath((e.target as HTMLInputElement).value)}
                />
              </Field>
            </div>

            {testerMethod !== 'GET' && (
              <Field label={uiCopy.panels.endpointTesterBodyLabel}>
                <textarea
                  class="textarea ltr-code"
                  dir="ltr"
                  rows={4}
                  value={testerBody}
                  onInput={(e) => setTesterBody((e.target as HTMLTextAreaElement).value)}
                />
              </Field>
            )}

            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-primary"
                disabled={testerBusy || !testerPath.trim()}
                onClick={() => void handleRunTester()}
              >
                {uiCopy.panels.endpointTesterRunBtn}
              </button>
              <button type="button" class="btn" onClick={() => setTesterPanel(null)}>
                {uiCopy.common.closeModal}
              </button>
            </div>

            {testerResult && (
              <div class="stack-xs">
                <div class="row-wrap">
                  <span class={`badge ${testerResult.ok ? 'badge-ok' : 'badge-err'}`}>
                    {`HTTP ${testerResult.status} (${fmtNum(testerResult.latencyMs, loc)} ms)`}
                  </span>
                  <strong>{uiCopy.panels.endpointTesterResponseLabel}</strong>
                </div>
                <pre class="ltr-code card">
                  {testerResult.body !== null && typeof testerResult.body === 'object'
                    ? JSON.stringify(testerResult.body, null, 2)
                    : testerResult.rawText}
                </pre>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Quick Panel Per-GB Pricing Modal */}
      <Modal
        open={Boolean(pricingPanel)}
        onClose={() => setPricingPanel(null)}
        title={
          pricingPanel
            ? `${uiCopy.panels.pricingModalTitle ?? uiCopy.panels.pricingBtn ?? ''} — ${pricingPanel.displayName}`
            : (uiCopy.panels.pricingModalTitle ?? '')
        }
        closeLabel={uiCopy.common.closeModal}
      >
        {pricingPanel && (
          <div class="stack-md">
            <div class="grid grid-2">
              <Field
                label={uiCopy.panels.defaultPricePerGbLabel ?? uiCopy.catalog.gbPrice}
                tip={uiCopy.panels.defaultPricePerGbTip}
              >
                <input
                  type="text"
                  class="input num"
                  dir="ltr"
                  inputMode="numeric"
                  value={pricingSellPerGb}
                  onInput={(e) => setPricingSellPerGb((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field
                label={uiCopy.panels.defaultCostPerGbLabel ?? uiCopy.catalog.costPriceLabel}
                tip={uiCopy.panels.defaultCostPerGbTip}
              >
                <input
                  type="text"
                  class="input num"
                  dir="ltr"
                  inputMode="numeric"
                  value={pricingCostPerGb}
                  onInput={(e) => setPricingCostPerGb((e.target as HTMLInputElement).value)}
                />
              </Field>
            </div>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={pricingApplySell}
                onChange={(e) => setPricingApplySell((e.target as HTMLInputElement).checked)}
              />
              <span>{uiCopy.panels.applyPricingCheckPrice ?? ''}</span>
            </label>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={pricingApplyCost}
                onChange={(e) => setPricingApplyCost((e.target as HTMLInputElement).checked)}
              />
              <span>{uiCopy.panels.applyPricingCheckCost ?? ''}</span>
            </label>
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-primary"
                disabled={busy}
                onClick={() => void handleSaveQuickPricing(true)}
              >
                {uiCopy.panels.applyPricingNowBtn ?? uiCopy.common.save}
              </button>
              <button
                type="button"
                class="btn"
                disabled={busy}
                onClick={() => void handleSaveQuickPricing(false)}
              >
                {uiCopy.common.save}
              </button>
              <button type="button" class="btn" onClick={() => setPricingPanel(null)}>
                {uiCopy.common.cancel}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
