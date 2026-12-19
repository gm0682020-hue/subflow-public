import { useEffect, useState } from 'preact/hooks';
import {
  adminApi,
  isEnglishLocale,
  type AdminUiCopy,
  type BankCardEntry,
  type ChannelState,
  type ProviderCapabilityItem,
  type ProviderExtendedTelemetry,
  type SetupChecklistPayload,
  type SystemUpdateStatus,
  type TelegramAdminEntry,
} from '../api/client.js';
import brandEmblemImg from '../assets/brand-emblem.png';
import { BannerStudioCard } from '../components/BannerStudioCard.js';
import { SvgProgressBar } from '../components/Charts.js';
import { Field, fmtNum } from '../components/Field.js';
import { HelpTip } from '../components/HelpTip.js';
import { Icon } from '../components/Icon.js';
import { PanelApiWorkspace } from '../components/PanelApiWorkspace.js';

type OsKey = 'android' | 'ios' | 'windows' | 'macos' | 'linux';
const OS_LIST: OsKey[] = ['android', 'ios', 'windows', 'macos', 'linux'];
export type SettingsSubtab =
  | 'setup'
  | 'apis'
  | 'cards'
  | 'trial'
  | 'referral'
  | 'telegram'
  | 'channels'
  | 'ops'
  | 'texts'
  | 'apps';

const RULES_SUBTABS: SettingsSubtab[] = ['trial', 'referral', 'telegram', 'channels', 'ops'];
const TEXTS_SUBTABS: SettingsSubtab[] = ['texts', 'apps'];

const EMPTY_CHANNEL: ChannelState = {
  enabled: false,
  chatId: '',
  verified: false,
  verifiedAt: null,
  chatTitle: null,
  lastError: null,
};

export function SettingsTab(props: {
  uiCopy: AdminUiCopy;
  initialSubtab?: SettingsSubtab;
  setupChecklist?: SetupChecklistPayload | null;
  updateStatus?: SystemUpdateStatus | null;
  settingsObj: Record<string, unknown>;
  cardsList: BankCardEntry[];
  telegramAdmins: TelegramAdminEntry[];
  providers: ProviderCapabilityItem[];
  providerOptions: Record<string, Array<{ id: number | string; name: string }>>;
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
  busyKey: string | null;
  onChangeSettings: (next: Record<string, unknown>) => void;
  onReloadCards: () => Promise<void>;
  onReloadTelegramAdmins: () => Promise<void>;
  onRefreshProviders: () => Promise<void>;
  onRefreshSetup?: () => Promise<void>;
  onRefreshUpdates?: (forceRefresh?: boolean) => Promise<void>;
  onTriggerUpdate?: () => Promise<string | void>;
  onNavigateTab?: (tab: 'catalog' | 'overview') => void;
  onQuickCreateService?: (providerKey: string) => void;
  setFeedback: (msg: string, isErr?: boolean) => void;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
}) {
  const { uiCopy, settingsObj } = props;
  const loc = uiCopy.locale;
  const [subtab, setSubtab] = useState<SettingsSubtab>(props.initialSubtab ?? 'setup');
  useEffect(() => {
    if (props.initialSubtab) {
      setSubtab(props.initialSubtab);
    }
  }, [props.initialSubtab]);
  const [savedSnapshot, setSavedSnapshot] = useState<string>(() => JSON.stringify(settingsObj));
  const [textQuery, setTextQuery] = useState('');
  const [textCategory, setTextCategory] = useState<'all' | 'general' | 'checkout' | 'walletReceipts' | 'renewTrial' | 'menus'>('all');
  const [selectedOs, setSelectedOs] = useState<OsKey>('android');
  const [newFaqQuestion, setNewFaqQuestion] = useState('');
  const [newFaqAnswer, setNewFaqAnswer] = useState('');
  const [tgAdminTarget, setTgAdminTarget] = useState('');
  const [tgAdminRole, setTgAdminRole] = useState<'admin' | 'super_admin'>('admin');
  const [tgStatus, setTgStatus] = useState<{
    botUsername: string | null;
    botId: number | null;
    webhookUrl: string;
    pendingUpdateCount: number;
    lastErrorDate: number | null;
    lastErrorMessage: string | null;
    maxConnections: number | null;
    ipAddress: string | null;
  } | null>(null);

  useEffect(() => {
    if (subtab === 'telegram' && !tgStatus) {
      void adminApi.getTelegramStatus().then(setTgStatus).catch(() => {});
    }
  }, [subtab]);

  useEffect(() => {
    const st = props.updateStatus?.updateState;
    if (st !== 'queued' && st !== 'running') return;
    const timer = window.setInterval(() => {
      void props.onRefreshUpdates?.(false).catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [props.updateStatus?.updateState]);
  const [cardForm, setCardForm] = useState({
    editId: 0,
    label: '',
    cardNumber: '',
    cardHolder: '',
    dailyCapToman: '0',
    isActive: true,
    sortOrder: '0',
  });

  const handleSaveAll = () =>
    props.onRunAction(
      'settings-save',
      async () => {
        const res = await adminApi.updateSettings(settingsObj);
        props.onChangeSettings(res.settings);
        setSavedSnapshot(JSON.stringify(res.settings));
        await props.onRefreshSetup?.();
      },
      uiCopy.statusFeedback.savedOk,
    );

  const isDirty = JSON.stringify(settingsObj) !== savedSnapshot;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty && props.busyKey === null && subtab !== 'apis') {
          void handleSaveAll();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDirty, props.busyKey, subtab, settingsObj]);

  const getChannel = (
    key: 'receipt_archive_channel' | 'admin_alerts_channel' | 'forced_join_channel',
  ): ChannelState => ({
    ...EMPTY_CHANNEL,
    ...((settingsObj[key] as Partial<ChannelState> | undefined) ?? {}),
  });

  const setChannel = (
    key: 'receipt_archive_channel' | 'admin_alerts_channel' | 'forced_join_channel',
    patch: Partial<ChannelState>,
  ) => {
    const nextChannel = { ...getChannel(key), ...patch };
    props.onChangeSettings({
      ...settingsObj,
      [key]: nextChannel,
      ...(key === 'forced_join_channel' && patch.enabled !== undefined
        ? { forced_join_enabled: Boolean(patch.enabled) }
        : {}),
    });
  };

  const toggleInstanceTrialOption = (
    providerKey: string,
    fieldName: 'services' | 'group_ids' | 'inbound_ids',
    optId: number,
  ) => {
    const allInst =
      (settingsObj.trial_instance_configs as Record<string, Record<string, unknown>> | undefined) ??
      {};
    const cur = allInst[providerKey] ?? {};
    const existing = Array.isArray(cur[fieldName])
      ? (cur[fieldName] as unknown[]).map(Number).filter(Number.isInteger)
      : [];
    const nextArr = existing.includes(optId)
      ? existing.filter((x) => x !== optId)
      : [...existing, optId];
    const nextCfg = { ...cur, [fieldName]: nextArr };
    const nextAll = { ...allInst, [providerKey]: nextCfg };
    const extraPatch: Record<string, unknown> = {};
    if (fieldName === 'services') {
      extraPatch.trial_upstream_config = nextCfg;
      extraPatch.trial_provider_config = nextCfg;
    } else if (fieldName === 'group_ids') {
      extraPatch.trial_secondary_plan_config = nextCfg;
    }
    props.onChangeSettings({
      ...settingsObj,
      trial_instance_configs: nextAll,
      ...extraPatch,
    });
  };

  const setInstanceTrialField = (
    providerKey: string,
    patch: Record<string, unknown>,
    mirrorSecondary = false,
  ) => {
    const allInst =
      (settingsObj.trial_instance_configs as Record<string, Record<string, unknown>> | undefined) ??
      {};
    const nextCfg = { ...(allInst[providerKey] ?? {}), ...patch };
    props.onChangeSettings({
      ...settingsObj,
      trial_instance_configs: { ...allInst, [providerKey]: nextCfg },
      ...(mirrorSecondary ? { trial_secondary_plan_config: nextCfg } : {}),
    });
  };

  const setProviderTrialRule = (
    providerKey: string,
    patch: Partial<{
      enabled: boolean;
      maxClaimsPerUser: number;
      volumeGb: number | undefined;
      durationHours: number | undefined;
      displayLabel: string;
    }>,
  ) => {
    const allRules =
      (settingsObj.trial_provider_rules as Record<string, Record<string, unknown>> | undefined) ??
      {};
    const prev = allRules[providerKey] ?? { enabled: true, maxClaimsPerUser: 1 };
    const nextRule: Record<string, unknown> = { ...prev, ...patch };
    if (patch.volumeGb === undefined && 'volumeGb' in patch) delete nextRule.volumeGb;
    if (patch.durationHours === undefined && 'durationHours' in patch) delete nextRule.durationHours;
    props.onChangeSettings({
      ...settingsObj,
      trial_provider_rules: { ...allRules, [providerKey]: nextRule },
    });
  };

  return (
    <div class="stack-md">
      <div class="page-intro">
        <div>
          <h2>{uiCopy.settings.introTitle}</h2>
          <p>{uiCopy.settings.introText}</p>
        </div>
      </div>

      <section class="card stack-md">
        <div class="subtabs">
          <button
            type="button"
            class={`subtab-pill ${subtab === 'setup' ? 'subtab-pill-active' : ''}`}
            onClick={() => setSubtab('setup')}
          >
            {uiCopy.settings.groupTabs.setup}
          </button>
          <button
            type="button"
            class={`subtab-pill ${subtab === 'apis' ? 'subtab-pill-active' : ''}`}
            onClick={() => setSubtab('apis')}
          >
            {uiCopy.settings.subtabs.apis}
          </button>
          <button
            type="button"
            class={`subtab-pill ${subtab === 'cards' ? 'subtab-pill-active' : ''}`}
            onClick={() => setSubtab('cards')}
          >
            {uiCopy.settings.groupTabs.payments}
          </button>
          <button
            type="button"
            class={`subtab-pill ${RULES_SUBTABS.includes(subtab) ? 'subtab-pill-active' : ''}`}
            onClick={() => {
              if (!RULES_SUBTABS.includes(subtab)) setSubtab('trial');
            }}
          >
            {uiCopy.settings.groupTabs.rules}
          </button>
          <button
            type="button"
            class={`subtab-pill ${TEXTS_SUBTABS.includes(subtab) ? 'subtab-pill-active' : ''}`}
            onClick={() => {
              if (!TEXTS_SUBTABS.includes(subtab)) setSubtab('texts');
            }}
          >
            {uiCopy.settings.groupTabs.texts}
          </button>
        </div>

        {RULES_SUBTABS.includes(subtab) && (
          <div class="tabs">
            {RULES_SUBTABS.map((st) => (
              <button
                key={st}
                type="button"
                class={`btn btn-sm ${subtab === st ? 'btn-primary' : ''}`}
                onClick={() => setSubtab(st)}
              >
                {uiCopy.settings.subtabs[st]}
              </button>
            ))}
          </div>
        )}

        {TEXTS_SUBTABS.includes(subtab) && (
          <div class="tabs">
            {TEXTS_SUBTABS.map((st) => (
              <button
                key={st}
                type="button"
                class={`btn btn-sm ${subtab === st ? 'btn-primary' : ''}`}
                onClick={() => setSubtab(st)}
              >
                {uiCopy.settings.subtabs[st]}
              </button>
            ))}
          </div>
        )}

      {subtab === 'setup' && (
        <div class="stack-md">
          <p class="muted">{uiCopy.settings.setupSubtabDesc}</p>

          {props.setupChecklist && (() => {
            const cl = props.setupChecklist;
            const pct = cl.totalCount > 0 ? Math.round((cl.completedCount / cl.totalCount) * 100) : 0;
            return (
              <div class="card stack-sm">
                <div class="row-between">
                  <strong>{uiCopy.settings.checklistTitle}</strong>
                  <span class={`badge ${cl.isReady ? 'badge-ok' : 'badge-warn'}`}>
                    <bdi dir="ltr">{`${fmtNum(cl.completedCount, loc)} / ${fmtNum(cl.totalCount, loc)}`}</bdi>
                  </span>
                </div>
                <SvgProgressBar percent={pct} />
                <div class="grid grid-2">
                  {cl.steps.map((step) => (
                    <div key={step.key} class="card row-between">
                      <div class="stack-xs">
                        <strong>{uiCopy.settings.checklistSteps[step.key]}</strong>
                        <span class={`badge ${step.done ? 'badge-ok' : 'badge-warn'}`}>
                          {step.done ? uiCopy.settings.checklistDoneBadge : uiCopy.settings.checklistTodoBadge}
                        </span>
                      </div>
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() => {
                          if (step.targetSubtab === 'catalog') {
                            props.onNavigateTab?.('catalog');
                          } else {
                            setSubtab(step.targetSubtab as SettingsSubtab);
                          }
                        }}
                      >
                        {uiCopy.settings.checklistGoBtn}
                      </button>
                    </div>
                  ))}
                </div>
                {Array.isArray(cl.advisories) && cl.advisories.some((a) => a.active) && (
                  <div class="stack-xs item-divider">
                    {cl.advisories
                      .filter((a) => a.active)
                      .map((adv) => (
                        <div key={adv.key} class="badge badge-warn banner row-between">
                          <span>
                            {uiCopy.settings.checklistAdvisories[adv.key]}
                            {typeof adv.count === 'number' ? ` (${fmtNum(adv.count, loc)})` : ''}
                          </span>
                          <button
                            type="button"
                            class="btn btn-sm"
                            onClick={() => {
                              if (adv.targetSubtab === 'catalog') {
                                props.onNavigateTab?.('catalog');
                              } else {
                                setSubtab(adv.targetSubtab as SettingsSubtab);
                              }
                            }}
                          >
                            {uiCopy.settings.checklistGoBtn}
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            );
          })()}

          <div class="card stack-sm">
            <div class="brand-title-row">
              <img src={brandEmblemImg} alt="" class="hero-emblem-img" />
              <strong>{uiCopy.settings.brandSectionTitle}</strong>
            </div>
            <div class="metrics-grid">
              <Field label={uiCopy.settings.brandNameLabel}>
                <input
                  type="text"
                  class="input"
                  placeholder={props.setupChecklist?.effectiveBrand.brandName ?? ''}
                  value={String(settingsObj.brand_name ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      brand_name: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.brandTitleLabel}>
                <input
                  type="text"
                  class="input"
                  placeholder={props.setupChecklist?.effectiveBrand.brandTitle ?? ''}
                  value={String(settingsObj.brand_title ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      brand_title: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.telegramMenuButtonLabel} tip={uiCopy.settings.telegramMenuButtonTip}>
                <input
                  type="text"
                  class="input"
                  placeholder={uiCopy.settings.botMenuItems[0]?.example ?? ''}
                  value={String(
                    ((settingsObj.bot_texts as Record<string, string>) ?? {}).menu_button_label ?? '',
                  )}
                  onInput={(e) => {
                    const bt = (settingsObj.bot_texts as Record<string, string>) ?? {};
                    props.onChangeSettings({
                      ...settingsObj,
                      bot_texts: {
                        ...bt,
                        menu_button_label: (e.target as HTMLInputElement).value,
                      },
                    });
                  }}
                />
              </Field>
              <Field label={uiCopy.settings.usernamePrefixLabel} tip={uiCopy.settings.usernamePrefixTip}>
                <input
                  type="text"
                  class="input ltr-code"
                  dir="ltr"
                  placeholder={props.setupChecklist?.effectiveBrand.usernamePrefix ?? ''}
                  value={String(settingsObj.username_prefix ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      username_prefix: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.supportHandle} tip={uiCopy.tooltips.supportHandle}>
                <input
                  class="input"
                  dir="ltr"
                  value={String(settingsObj.support_telegram ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      support_telegram: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.adminLangLabel}>
                <select
                  class="select"
                  value={
                    isEnglishLocale(String(settingsObj.admin_locale ?? uiCopy.locale)) ? 'en' : 'fa'
                  }
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      admin_locale: (e.target as HTMLSelectElement).value,
                    })
                  }
                >
                  <option value="fa">{uiCopy.settings.adminLangFa}</option>
                  <option value="en">{uiCopy.settings.adminLangEn}</option>
                </select>
              </Field>
              <Field label={uiCopy.settings.heroSubtitleLabel}>
                <input
                  type="text"
                  class="input"
                  value={String(settingsObj.miniapp_hero_subtitle ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      miniapp_hero_subtitle: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.brandAccentColorLabel}>
                <input
                  type="text"
                  class="input ltr-code"
                  dir="ltr"
                  placeholder="#0f766e"
                  value={String(settingsObj.brand_accent_color ?? '')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      brand_accent_color: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.currencyLabelText}>
                <input
                  type="text"
                  class="input"
                  value={String(settingsObj.currency_label ?? uiCopy.toman)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      currency_label: (e.target as HTMLInputElement).value,
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.walletMinTopupLabel}>
                <input
                  type="number"
                  class="input num"
                  min={1000}
                  step={1000}
                  value={Number(settingsObj.wallet_min_topup_toman ?? 10000)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      wallet_min_topup_toman: Math.max(
                        1000,
                        Number((e.target as HTMLInputElement).value) || 10000,
                      ),
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.walletTopupPresetsLabel}>
                <input
                  type="text"
                  class="input ltr-code"
                  dir="ltr"
                  placeholder="100000,200000,500000,1000000"
                  value={
                    Array.isArray(settingsObj.wallet_topup_presets)
                      ? (settingsObj.wallet_topup_presets as number[]).join(',')
                      : '100000,200000,500000,1000000'
                  }
                  onInput={(e) => {
                    const parsed = (e.target as HTMLInputElement).value
                      .split(/[\s,]+/)
                      .map((x) => Number(x.trim()))
                      .filter((n) => Number.isInteger(n) && n >= 1000);
                    props.onChangeSettings({
                      ...settingsObj,
                      wallet_topup_presets: parsed.length > 0 ? parsed.slice(0, 8) : [100000],
                    });
                  }}
                />
              </Field>
            </div>
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    'brand-save',
                    async () => {
                      const res = await adminApi.updateSettings({
                        brand_name: String(settingsObj.brand_name ?? ''),
                        brand_title: String(settingsObj.brand_title ?? ''),
                        miniapp_hero_subtitle: String(settingsObj.miniapp_hero_subtitle ?? ''),
                        brand_accent_color: String(settingsObj.brand_accent_color ?? ''),
                        currency_label: String(settingsObj.currency_label ?? uiCopy.toman) || uiCopy.toman,
                        wallet_min_topup_toman: Math.max(
                          1000,
                          Number(settingsObj.wallet_min_topup_toman ?? 10000) || 10000,
                        ),
                        wallet_topup_presets: Array.isArray(settingsObj.wallet_topup_presets)
                          ? settingsObj.wallet_topup_presets
                          : [100000, 200000, 500000, 1000000],
                        admin_locale: isEnglishLocale(String(settingsObj.admin_locale ?? uiCopy.locale))
                          ? 'en'
                          : 'fa',
                        bot_texts: {
                          ...((settingsObj.bot_texts as Record<string, unknown>) ?? {}),
                          menu_button_label: String(
                            ((settingsObj.bot_texts as Record<string, unknown>) ?? {}).menu_button_label ?? '',
                          ),
                        },
                        username_prefix: String(settingsObj.username_prefix ?? ''),
                        support_telegram: String(settingsObj.support_telegram ?? ''),
                      });
                      props.onChangeSettings(res.settings);
                      await props.onRefreshSetup?.();
                    },
                    uiCopy.statusFeedback.savedOk,
                  )
                }
              >
                {uiCopy.settings.saveBrandBtn}
              </button>
              <button type="button" class="btn" onClick={() => setSubtab('apis')}>
                {uiCopy.settings.subtabs.apis}
              </button>
            </div>
          </div>

          {props.updateStatus && (
            <div class="card stack-sm">
              <div class="row-between">
                <div class="stack-xs">
                  <strong>{uiCopy.settings.systemUpdateTitle}</strong>
                  <span class="muted">{uiCopy.settings.systemUpdateDesc}</span>
                </div>
                <span class={`badge ${props.updateStatus.updateAvailable ? 'badge-warn' : 'badge-ok'}`}>
                  {props.updateStatus.updateAvailable
                    ? uiCopy.settings.updateAvailableBadge
                    : uiCopy.settings.upToDateBadge}
                </span>
              </div>
              <div class="metrics-grid">
                <div class="card stack-xs">
                  <span class="muted">{uiCopy.settings.currentVersionLabel}</span>
                  <strong class="ltr-code" dir="ltr">{`v${props.updateStatus.currentVersion}`}</strong>
                </div>
                <div class="card stack-xs">
                  <span class="muted">{uiCopy.settings.latestVersionLabel}</span>
                  <strong class="ltr-code" dir="ltr">
                    {props.updateStatus.latestVersion
                      ? `v${props.updateStatus.latestVersion}`
                      : props.updateStatus.checkError || '-'}
                  </strong>
                </div>
                <div class="card stack-xs">
                  <span class="muted">{uiCopy.settings.commitLabel}</span>
                  <strong class="ltr-code" dir="ltr">
                    {`${props.updateStatus.gitCommit} (${props.updateStatus.gitBranch})`}
                  </strong>
                </div>
                <div class="card stack-xs">
                  <span class="muted">{uiCopy.settings.updaterModeLabel}</span>
                  <strong>
                    {props.updateStatus.updaterMode === 'systemd_path'
                      ? uiCopy.settings.updaterModeSystemd
                      : uiCopy.settings.updaterModeCli}
                  </strong>
                </div>
                <div class="card stack-xs">
                  <span class="muted">{uiCopy.settings.trackedInstallsLabel}</span>
                  <strong class="num">
                    {props.updateStatus.totalInstalls !== null &&
                    props.updateStatus.totalInstalls !== undefined
                      ? fmtNum(props.updateStatus.totalInstalls, loc)
                      : '-'}
                  </strong>
                </div>
              </div>
              {props.updateStatus.updateMessage && (
                <div
                  class={`badge ${
                    props.updateStatus.updateState === 'failed'
                      ? 'badge-err'
                      : props.updateStatus.updateState === 'completed'
                        ? 'badge-ok'
                        : 'badge-warn'
                  }`}
                >
                  {props.updateStatus.updateMessage}
                </div>
              )}
              <div class="stack-xs">
                <span class="muted">{uiCopy.settings.manualCommandLabel}</span>
                <input
                  type="text"
                  readOnly
                  dir="ltr"
                  class="input ltr-code"
                  value={props.updateStatus.manualCommand}
                  onFocus={(e) => (e.target as HTMLInputElement).select()}
                />
              </div>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction('check-updates', async () => {
                      await props.onRefreshUpdates?.(true);
                    })
                  }
                >
                  {uiCopy.settings.checkUpdatesBtn}
                </button>
                {props.updateStatus.updaterMode === 'systemd_path' && (
                  <button
                    type="button"
                    class="btn btn-primary"
                    disabled={
                      props.busyKey !== null ||
                      props.updateStatus.updateState === 'running' ||
                      props.updateStatus.updateState === 'queued'
                    }
                    onClick={() =>
                      void props.onRunAction('apply-update', async () => {
                        return props.onTriggerUpdate ? await props.onTriggerUpdate() : undefined;
                      })
                    }
                  >
                    {uiCopy.settings.applyUpdateBtn}
                  </button>
                )}
                {props.updateStatus.releaseUrl && (
                  <a
                    class="btn"
                    href={props.updateStatus.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {uiCopy.settings.viewReleaseBtn}
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {subtab === 'apis' && (
        <div class="stack-md">
          <p class="muted">{uiCopy.settings.apisSubtabDesc}</p>
          <PanelApiWorkspace
            hideIntro
            uiCopy={uiCopy}
            providers={props.providers}
            health={props.health}
            resellerStats={props.resellerStats}
            extendedTelemetry={props.extendedTelemetry}
            controls={props.controls}
            onRefreshProviders={async () => {
              await props.onRefreshProviders();
              await props.onRefreshSetup?.();
            }}
            onQuickCreateService={props.onQuickCreateService}
            setFeedback={props.setFeedback}
          />
        </div>
      )}

      {subtab === 'cards' && (
        <>
          <p class="muted">{uiCopy.settings.cardsSubtabDesc}</p>

          <div class="card stack-sm">
            <strong>{uiCopy.settings.paymentMethodsTitle}</strong>
            <div class="row-wrap">
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.payment_card_to_card_enabled !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      payment_card_to_card_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.paymentCardEnabledLabel}</span>
              </label>
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.payment_wallet_enabled !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      payment_wallet_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.paymentWalletEnabledLabel}</span>
              </label>
            </div>
          </div>

          <div class="card stack-sm card-accent-top">
            <strong>{uiCopy.settings.instantTitle}</strong>
            <div class="checkbox-grid">
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.instant_delivery_enabled !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.instantEnabledLabel}</span>
              </label>
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.instant_delivery_renew_enabled !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_renew_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.instantRenewLabel}</span>
              </label>
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={Boolean(settingsObj.instant_delivery_wallet_topup_enabled)}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_wallet_topup_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.instantTopupLabel}</span>
              </label>
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.instant_delivery_block_duplicates !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_block_duplicates: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.instantBlockDupLabel}</span>
              </label>
              <label class="checkbox-pill">
                <input
                  type="checkbox"
                  checked={settingsObj.instant_delivery_auto_restrict_on_reject !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_auto_restrict_on_reject: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.instantAutoRestrictLabel}</span>
              </label>
            </div>
            <div class="metrics-grid">
              <Field label={uiCopy.settings.instantMaxPendingLabel}>
                <input
                  type="number"
                  class="input num"
                  min={0}
                  max={50}
                  value={Number(settingsObj.instant_delivery_max_pending_per_user ?? 2)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_max_pending_per_user: Math.max(
                        0,
                        Number((e.target as HTMLInputElement).value) || 0,
                      ),
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.instantMaxAmountLabel}>
                <input
                  type="number"
                  class="input num"
                  min={0}
                  step={50000}
                  value={Number(settingsObj.instant_delivery_max_amount_toman ?? 0)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      instant_delivery_max_amount_toman: Math.max(
                        0,
                        Number((e.target as HTMLInputElement).value) || 0,
                      ),
                    })
                  }
                />
              </Field>
            </div>
          </div>

          <div class="card">
            <strong>{uiCopy.cards.title}</strong>
            <div class="metrics-grid">
              <Field label={uiCopy.cards.rotationModeLabel} tip={uiCopy.tooltips.cardRotationMode}>
                <select
                  class="select"
                  value={String(settingsObj.card_rotation_mode ?? 'single_manual')}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      card_rotation_mode: (e.target as HTMLSelectElement).value,
                    })
                  }
                >
                  <option value="single_manual">{uiCopy.cards.modeSingleManual}</option>
                  <option value="round_robin">{uiCopy.cards.modeRoundRobin}</option>
                  <option value="least_daily_volume">{uiCopy.cards.modeLeastDailyVolume}</option>
                  <option value="random">{uiCopy.cards.modeRandom}</option>
                </select>
              </Field>
              <Field label={uiCopy.cards.activeCardLabel} tip={uiCopy.tooltips.activeCardId}>
                <select
                  class="select"
                  value={settingsObj.active_card_id ? String(settingsObj.active_card_id) : ''}
                  onChange={(e) => {
                    const raw = (e.target as HTMLSelectElement).value;
                    props.onChangeSettings({
                      ...settingsObj,
                      active_card_id: raw ? Number(raw) : null,
                    });
                  }}
                >
                  <option value="">{uiCopy.cards.firstActiveFallback}</option>
                  {props.cardsList.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      #{c.id} {c.label || c.cardHolder} ({c.cardNumber})
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <details class="stack-xs">
              <summary class="btn btn-sm">{uiCopy.settings.advancedLegacyToggle}</summary>
              <div class="metrics-grid">
                <Field
                  label={`${uiCopy.settings.cardNumber} ${uiCopy.settings.legacyFallbackSuffix}`}
                  tip={uiCopy.tooltips.paymentCardLegacy}
                >
                  <input
                    class="input ltr-code"
                    dir="ltr"
                    value={String(settingsObj.payment_card_number ?? '')}
                    onInput={(e) =>
                      props.onChangeSettings({
                        ...settingsObj,
                        payment_card_number: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </Field>
                <Field
                  label={`${uiCopy.settings.cardHolder} ${uiCopy.settings.legacyFallbackSuffix}`}
                  tip={uiCopy.tooltips.paymentCardLegacy}
                >
                  <input
                    class="input"
                    value={String(settingsObj.payment_card_holder ?? '')}
                    onInput={(e) =>
                      props.onChangeSettings({
                        ...settingsObj,
                        payment_card_holder: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </Field>
              </div>
            </details>

            {props.cardsList.length > 0 && (
              <div class="table-wrap">
                <table class="table">
                  <thead>
                    <tr>
                      <th>{uiCopy.cards.colLabel}</th>
                      <th>{uiCopy.cards.colCardNumber}</th>
                      <th>{uiCopy.cards.colCardHolder}</th>
                      <th>{uiCopy.cards.colUsageCap}</th>
                      <th>{uiCopy.cards.colStatus}</th>
                      <th>{uiCopy.cards.colActions}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {props.cardsList.map((card) => (
                      <tr key={card.id}>
                        <td>{card.label || `#${card.id}`}</td>
                        <td class="ltr-code" dir="ltr">
                          {card.cardNumber}
                        </td>
                        <td>{card.cardHolder}</td>
                        <td class="num">
                          {fmtNum(card.usedTodayToman, loc)} /{' '}
                          {card.dailyCapToman > 0
                            ? fmtNum(card.dailyCapToman, loc)
                            : uiCopy.cards.unlimited}
                        </td>
                        <td>
                          <span class={`badge ${card.isActive ? 'badge-ok' : 'badge-warn'}`}>
                            {card.isActive ? uiCopy.cards.active : uiCopy.cards.inactive}
                          </span>
                        </td>
                        <td>
                          <div class="tabs">
                            <button
                              type="button"
                              class="btn btn-sm"
                              disabled={props.busyKey !== null}
                              onClick={() =>
                                void props.onRunAction(`card-tog-${card.id}`, async () => {
                                  await adminApi.updateCard(card.id, { isActive: !card.isActive });
                                  await props.onReloadCards();
                                }, uiCopy.cards.savedMsg)
                              }
                            >
                              {card.isActive ? uiCopy.cards.deactivate : uiCopy.cards.activate}
                            </button>
                            <button
                              type="button"
                              class="btn btn-sm"
                              onClick={() =>
                                setCardForm({
                                  editId: card.id,
                                  label: card.label,
                                  cardNumber: card.cardNumber,
                                  cardHolder: card.cardHolder,
                                  dailyCapToman: String(card.dailyCapToman),
                                  isActive: card.isActive,
                                  sortOrder: String(card.sortOrder),
                                })
                              }
                            >
                              {uiCopy.catalog.edit}
                            </button>
                            <button
                              type="button"
                              class="btn btn-danger btn-sm"
                              disabled={props.busyKey !== null}
                              onClick={() =>
                                void props.onRunAction(`card-del-${card.id}`, async () => {
                                  await adminApi.deleteCard(card.id);
                                  await props.onReloadCards();
                                }, uiCopy.statusFeedback.actionOk)
                              }
                            >
                              {uiCopy.catalog.delete}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div class="metrics-grid">
              <Field label={uiCopy.cards.labelInput} tip={uiCopy.tooltips.newCardNumber}>
                <input
                  class="input"
                  value={cardForm.label}
                  onInput={(e) => setCardForm({ ...cardForm, label: (e.target as HTMLInputElement).value })}
                />
              </Field>
              <Field label={uiCopy.settings.cardNumber} tip={uiCopy.tooltips.newCardNumber}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={cardForm.cardNumber}
                  onInput={(e) =>
                    setCardForm({ ...cardForm, cardNumber: (e.target as HTMLInputElement).value })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.cardHolder} tip={uiCopy.tooltips.newCardHolder}>
                <input
                  class="input"
                  value={cardForm.cardHolder}
                  onInput={(e) =>
                    setCardForm({ ...cardForm, cardHolder: (e.target as HTMLInputElement).value })
                  }
                />
              </Field>
              <Field label={uiCopy.cards.dailyCapInput} tip={uiCopy.tooltips.newCardDailyLimit}>
                <input
                  class="input num"
                  type="number"
                  value={cardForm.dailyCapToman}
                  onInput={(e) =>
                    setCardForm({ ...cardForm, dailyCapToman: (e.target as HTMLInputElement).value })
                  }
                />
              </Field>
              <div class="check-inline">
                <label class="row-inline">
                  <input
                    type="checkbox"
                    checked={cardForm.isActive}
                    onChange={(e) =>
                      setCardForm({ ...cardForm, isActive: (e.target as HTMLInputElement).checked })
                    }
                  />
                  <span>{uiCopy.cards.isActiveCheckbox}</span>
                </label>
                <HelpTip text={uiCopy.tooltips.newCardDailyLimit} />
              </div>
            </div>

            <div class="tabs">
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null}
                onClick={() =>
                  void props.onRunAction(
                    'card-save',
                    async () => {
                      const payload = {
                        label: cardForm.label,
                        cardNumber: cardForm.cardNumber,
                        cardHolder: cardForm.cardHolder,
                        dailyCapToman: Number(cardForm.dailyCapToman) || 0,
                        isActive: cardForm.isActive,
                        sortOrder: Number(cardForm.sortOrder) || 0,
                      };
                      if (cardForm.editId > 0) {
                        await adminApi.updateCard(cardForm.editId, payload);
                      } else {
                        await adminApi.createCard(payload);
                      }
                      setCardForm({
                        editId: 0,
                        label: '',
                        cardNumber: '',
                        cardHolder: '',
                        dailyCapToman: '0',
                        isActive: true,
                        sortOrder: '0',
                      });
                      await props.onReloadCards();
                    },
                    uiCopy.cards.savedMsg,
                  )
                }
              >
                {props.busyKey === 'card-save'
                  ? uiCopy.statusFeedback.saving
                  : cardForm.editId > 0
                    ? uiCopy.cards.updateBtn
                    : uiCopy.cards.addBtn}
              </button>
              {cardForm.editId > 0 && (
                <button
                  type="button"
                  class="btn"
                  onClick={() =>
                    setCardForm({
                      editId: 0,
                      label: '',
                      cardNumber: '',
                      cardHolder: '',
                      dailyCapToman: '0',
                      isActive: true,
                      sortOrder: '0',
                    })
                  }
                >
                  {uiCopy.catalog.cancel}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {subtab === 'trial' && (
        <>
          <p class="muted">{uiCopy.settings.trialSubtabDesc}</p>
          <div class="metrics-grid">
            <Field label={uiCopy.settings.trialPolicyLabel} tip={uiCopy.tooltips.trialPolicyMode}>
              <select
                class="select"
                value={String(settingsObj.trial_policy_mode ?? 'fixed_provider')}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_policy_mode: (e.target as HTMLSelectElement).value,
                  })
                }
              >
                <option value="fixed_provider">{uiCopy.settings.trialFixedProvider}</option>
                <option value="choose_product">{uiCopy.settings.trialChooseProduct}</option>
                <option value="global_one">{uiCopy.settings.trialGlobalOne}</option>
              </select>
            </Field>
            <Field label={uiCopy.settings.trialProvider} tip={uiCopy.tooltips.trialProvider}>
              <select
                class="select ltr-code"
                value={String(
                  settingsObj.trial_provider_key || props.providers[0]?.providerKey || '',
                )}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_provider_key: (e.target as HTMLSelectElement).value,
                  })
                }
              >
                {props.providers.map((p) => (
                  <option key={p.providerKey} value={p.providerKey}>
                    {p.providerKey}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={uiCopy.settings.trialVolumeGb} tip={uiCopy.tooltips.trialVolumeGb}>
              <input
                class="input num"
                type="number"
                value={Number(settingsObj.trial_volume_gb ?? 1)}
                onInput={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_volume_gb: Number((e.target as HTMLInputElement).value),
                  })
                }
              />
            </Field>
            <Field label={uiCopy.settings.trialDurationHours} tip={uiCopy.tooltips.trialDurationHours}>
              <input
                class="input num"
                type="number"
                value={Number(settingsObj.trial_duration_hours ?? 24)}
                onInput={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_duration_hours: Number((e.target as HTMLInputElement).value),
                  })
                }
              />
            </Field>
            <Field label={uiCopy.settings.trialMaxTotalPerUser} tip={uiCopy.tooltips.trialMaxTotalPerUser}>
              <input
                class="input num"
                type="number"
                min={0}
                max={100}
                value={Number(settingsObj.trial_max_total_per_user ?? 0)}
                onInput={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_max_total_per_user: Math.max(0, Number((e.target as HTMLInputElement).value) || 0),
                  })
                }
              />
            </Field>
          </div>

          <div class="check-inline">
            <label class="row-inline">
              <input
                type="checkbox"
                checked={Boolean(settingsObj.trial_enabled)}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    trial_enabled: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              <span>{uiCopy.settings.trialEnabled}</span>
            </label>
            <HelpTip text={uiCopy.tooltips.trialEnabled} />
          </div>

          {props.providers.length === 0 ? (
            <div class="alert-banner row-between">
              <span>{uiCopy.settings.noPanelsHint}</span>
              <button type="button" class="btn btn-sm btn-primary" onClick={() => setSubtab('apis')}>
                {uiCopy.settings.subtabs.apis}
              </button>
            </div>
          ) : (
            <div class="metrics-grid">
            {props.providers.map((prov) => {
              const allInst =
                (settingsObj.trial_instance_configs as Record<string, Record<string, unknown>> | undefined) ??
                {};
              const legacyKey =
                prov.planOptionField === 'group_ids'
                  ? 'trial_secondary_plan_config'
                  : 'trial_upstream_config';
              const legacyCfg =
                (settingsObj[legacyKey] as Record<string, unknown> | undefined) ?? {};
              const curCfg = allInst[prov.providerKey] ?? legacyCfg;
              const fieldName = prov.planOptionField ?? 'services';
              const opts = props.providerOptions[prov.providerKey] ?? [];
              const selectedArr = Array.isArray(curCfg[fieldName])
                ? (curCfg[fieldName] as unknown[]).map(Number)
                : [];
              const allRules =
                (settingsObj.trial_provider_rules as Record<string, Record<string, unknown>> | undefined) ??
                {};
              const pRule = allRules[prov.providerKey] ?? {};
              const ruleEnabled = pRule.enabled !== false;
              const ruleMaxClaims =
                typeof pRule.maxClaimsPerUser === 'number' ? pRule.maxClaimsPerUser : 1;
              const ruleVolGb = typeof pRule.volumeGb === 'number' ? String(pRule.volumeGb) : '';
              const ruleDurHours =
                typeof pRule.durationHours === 'number' ? String(pRule.durationHours) : '';
              const ruleLabel = typeof pRule.displayLabel === 'string' ? pRule.displayLabel : '';

              return (
                <div key={prov.providerKey} class="card stack-sm">
                  <div class="row-between">
                    <span class="field-label">
                      <strong>{`${prov.displayName} (${prov.providerKey})`}</strong>
                      <HelpTip text={uiCopy.tooltips.trialServices} />
                    </span>
                    <label class="row-inline">
                      <input
                        type="checkbox"
                        checked={ruleEnabled}
                        onChange={(e) =>
                          setProviderTrialRule(prov.providerKey, {
                            enabled: (e.target as HTMLInputElement).checked,
                          })
                        }
                      />
                      <span>{uiCopy.settings.trialProviderEnabled}</span>
                    </label>
                  </div>

                  <div class="metrics-grid">
                    <Field label={uiCopy.settings.trialProviderMaxClaims}>
                      <input
                        class="input num"
                        type="number"
                        min={0}
                        max={20}
                        value={ruleMaxClaims}
                        onInput={(e) =>
                          setProviderTrialRule(prov.providerKey, {
                            maxClaimsPerUser: Math.max(
                              0,
                              Math.min(20, Number((e.target as HTMLInputElement).value) || 0),
                            ),
                          })
                        }
                      />
                    </Field>
                    <Field label={uiCopy.settings.trialProviderVolumeGb}>
                      <input
                        class="input num"
                        type="number"
                        min={1}
                        max={100}
                        placeholder={String(settingsObj.trial_volume_gb ?? 1)}
                        value={ruleVolGb}
                        onInput={(e) => {
                          const raw = (e.target as HTMLInputElement).value.trim();
                          setProviderTrialRule(prov.providerKey, {
                            volumeGb: raw ? Math.max(1, Number(raw)) : undefined,
                          });
                        }}
                      />
                    </Field>
                    <Field label={uiCopy.settings.trialProviderDurationHours}>
                      <input
                        class="input num"
                        type="number"
                        min={1}
                        max={720}
                        placeholder={String(settingsObj.trial_duration_hours ?? 24)}
                        value={ruleDurHours}
                        onInput={(e) => {
                          const raw = (e.target as HTMLInputElement).value.trim();
                          setProviderTrialRule(prov.providerKey, {
                            durationHours: raw ? Math.max(1, Number(raw)) : undefined,
                          });
                        }}
                      />
                    </Field>
                    <Field label={uiCopy.settings.trialProviderLabel}>
                      <input
                        class="input"
                        value={ruleLabel}
                        onInput={(e) =>
                          setProviderTrialRule(prov.providerKey, {
                            displayLabel: (e.target as HTMLInputElement).value,
                          })
                        }
                      />
                    </Field>
                  </div>

                  {opts.length > 0 && (
                    <div class="stack-xs">
                      <span class="muted">{uiCopy.settings.trialTunnelsSection}</span>
                      <div class="checkbox-grid">
                        {opts.map((opt) => {
                          const numId = Number(opt.id);
                          return (
                            <label key={opt.id} class="checkbox-pill">
                              <input
                                type="checkbox"
                                checked={selectedArr.includes(numId)}
                                onChange={() =>
                                  toggleInstanceTrialOption(prov.providerKey, fieldName, numId)
                                }
                              />
                              <bdi dir="ltr" class="ltr-code">
                                #{opt.id}: {opt.name}
                              </bdi>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {prov.supportsAccountLifecycleFields && (
                    <div class="metrics-grid">
                      <Field label={uiCopy.catalog.initialStatusLabel} tip={uiCopy.tooltips.initialStatus}>
                        <select
                          class="select ltr-code"
                          value={String(curCfg.initial_status ?? 'on_hold')}
                          onChange={(e) =>
                            setInstanceTrialField(
                              prov.providerKey,
                              { initial_status: (e.target as HTMLSelectElement).value },
                              prov.planOptionField === 'group_ids',
                            )
                          }
                        >
                          <option value="on_hold">on_hold</option>
                          <option value="active">active</option>
                        </select>
                      </Field>
                      <Field
                        label={uiCopy.catalog.dataLimitResetLabel}
                        tip={uiCopy.tooltips.dataLimitResetStrategy}
                      >
                        <select
                          class="select ltr-code"
                          value={String(curCfg.data_limit_reset_strategy ?? 'no_reset')}
                          onChange={(e) =>
                            setInstanceTrialField(
                              prov.providerKey,
                              { data_limit_reset_strategy: (e.target as HTMLSelectElement).value },
                              prov.planOptionField === 'group_ids',
                            )
                          }
                        >
                          <option value="no_reset">no_reset</option>
                          <option value="day">day</option>
                          <option value="week">week</option>
                        </select>
                      </Field>
                    </div>
                  )}

                  {fieldName === 'inbound_ids' && (
                    <Field label={uiCopy.catalog.flowLabel}>
                      <input
                        class="input ltr-code"
                        dir="ltr"
                        value={String(curCfg.flow ?? '')}
                        onInput={(e) =>
                          setInstanceTrialField(prov.providerKey, {
                            flow: (e.target as HTMLInputElement).value,
                          })
                        }
                      />
                    </Field>
                  )}

                  <details class="stack-xs">
                    <summary class="btn btn-sm">{uiCopy.settings.rawJsonToggle}</summary>
                    <Field label={uiCopy.settings.trialServices} tip={uiCopy.tooltips.trialServices}>
                      <input
                        class="input ltr-code"
                        dir="ltr"
                        value={JSON.stringify(curCfg)}
                        onInput={(e) => {
                          try {
                            const parsed = JSON.parse((e.target as HTMLInputElement).value) as Record<
                              string,
                              unknown
                            >;
                            setInstanceTrialField(
                              prov.providerKey,
                              parsed,
                              prov.planOptionField === 'group_ids',
                            );
                          } catch {
                            // Allow incremental JSON edit
                          }
                        }}
                      />
                    </Field>
                  </details>
                </div>
              );
            })}
            </div>
          )}
        </>
      )}

      {subtab === 'telegram' && (
        <>
          <p class="muted">{uiCopy.settings.telegramSubtabDesc}</p>
          <div class="card stack-sm">
            <div class="row-between">
              <strong>{uiCopy.settings.tgWebhookTitle}</strong>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction('tg-status-refresh', async () => {
                      const st = await adminApi.getTelegramStatus();
                      setTgStatus(st);
                    }, uiCopy.statusFeedback.actionOk)
                  }
                >
                  {uiCopy.settings.tgRefreshStatusBtn}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction('tg-reg-webhook', async () => {
                      const res = await adminApi.registerTelegramWebhook();
                      const st = await adminApi.getTelegramStatus().catch(() => null);
                      if (st) setTgStatus(st);
                      return res.detail;
                    })
                  }
                >
                  {uiCopy.settings.registerWebhookBtn}
                </button>
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  disabled={props.busyKey !== null}
                  onClick={() =>
                    void props.onRunAction('tg-test-alert', async () => {
                      await adminApi.sendTestTelegramAlert();
                    }, uiCopy.settings.tgTestAlertOk)
                  }
                >
                  {uiCopy.settings.tgSendTestAlertBtn}
                </button>
              </div>
            </div>
            {tgStatus && (
              <div class="kpi-strip">
                <div class="kpi">
                  <span class="muted">{uiCopy.settings.tgBotUsernameLabel}</span>
                  <strong class="ltr-code">{tgStatus.botUsername ? `@${tgStatus.botUsername}` : '—'}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.settings.tgWebhookUrlLabel}</span>
                  <bdi dir="ltr" class="mono">{tgStatus.webhookUrl || 'polling / unset'}</bdi>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.settings.tgPendingUpdatesLabel}</span>
                  <strong>{fmtNum(tgStatus.pendingUpdateCount, loc)}</strong>
                </div>
                <div class="kpi">
                  <span class="muted">{uiCopy.settings.tgLastErrorLabel}</span>
                  <bdi dir="ltr" class="mono">{tgStatus.lastErrorMessage ?? '—'}</bdi>
                </div>
              </div>
            )}
          </div>

          <div class="card">
            <strong>{uiCopy.settings.tgAdminsTitle}</strong>
            <div class="metrics-grid">
              <Field label={uiCopy.settings.tgAdminTargetPlaceholder} tip={uiCopy.tooltips.tgAdminTarget}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  placeholder={uiCopy.settings.tgAdminTargetPlaceholder}
                  value={tgAdminTarget}
                  onInput={(e) => setTgAdminTarget((e.target as HTMLInputElement).value)}
                />
              </Field>
              <Field label={uiCopy.settings.tgAdminRoleLabel} tip={uiCopy.tooltips.tgAdminRole}>
                <select
                  class="select"
                  value={tgAdminRole}
                  onChange={(e) =>
                    setTgAdminRole((e.target as HTMLSelectElement).value as 'admin' | 'super_admin')
                  }
                >
                  <option value="admin">{uiCopy.settings.roleAdmin}</option>
                  <option value="super_admin">{uiCopy.settings.roleSuperAdmin}</option>
                </select>
              </Field>
            </div>
            <div>
              <button
                type="button"
                class="btn btn-primary"
                disabled={props.busyKey !== null || !tgAdminTarget.trim()}
                onClick={() =>
                  void props.onRunAction(
                    'tgadmin-add',
                    async () => {
                      await adminApi.addTelegramAdmin(tgAdminTarget.trim(), tgAdminRole);
                      setTgAdminTarget('');
                      await props.onReloadTelegramAdmins();
                    },
                    uiCopy.statusFeedback.savedOk,
                  )
                }
              >
                {props.busyKey === 'tgadmin-add'
                  ? uiCopy.statusFeedback.saving
                  : uiCopy.settings.addTgAdminBtn}
              </button>
            </div>

            {props.telegramAdmins.length > 0 && (
              <div class="table-wrap">
                <table class="table">
                  <tbody>
                    {props.telegramAdmins.map((ta) => (
                      <tr key={ta.id}>
                        <td class="ltr-code">{ta.username ? `@${ta.username}` : '—'}</td>
                        <td class="ltr-code">
                          {ta.telegramUserId ?? uiCopy.settings.tgAdminPendingBind}
                        </td>
                        <td>
                          <span class={`badge ${ta.role === 'super_admin' ? 'badge-ok' : ''}`}>
                            {ta.role === 'super_admin'
                              ? uiCopy.settings.roleSuperAdmin
                              : uiCopy.settings.roleAdmin}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            class="btn btn-danger btn-sm"
                            disabled={props.busyKey !== null}
                            onClick={() =>
                              void props.onRunAction(`tgadmin-rm-${ta.id}`, async () => {
                                await adminApi.removeTelegramAdmin(ta.id);
                                await props.onReloadTelegramAdmins();
                              }, uiCopy.statusFeedback.actionOk)
                            }
                          >
                            {uiCopy.settings.removeTgAdminBtn}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <details class="stack-xs">
              <summary class="btn btn-sm">{uiCopy.settings.advancedLegacyToggle}</summary>
              <Field label={uiCopy.settings.adminChatIds} tip={uiCopy.tooltips.adminChatIds}>
                <input
                  class="input ltr-code"
                  dir="ltr"
                  value={((settingsObj.admin_notify_chat_ids as number[]) ?? []).join(',')}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      admin_notify_chat_ids: (e.target as HTMLInputElement).value
                        .split(',')
                        .map((x) => Number(x.trim()))
                        .filter((n) => Number.isInteger(n) && n !== 0),
                    })
                  }
                />
              </Field>
            </details>
          </div>
        </>
      )}

      {subtab === 'channels' && (
        <div class="stack-md">
          <p class="muted">{uiCopy.settings.channelsSubtabDesc}</p>
          <div class="row-between card">
            <strong>{uiCopy.settings.channelsTitle}</strong>
            <button
              type="button"
              class="btn btn-sm"
              disabled={props.busyKey !== null}
              onClick={() =>
                void props.onRunAction('settings-upstream-health', async () => {
                  const res = await adminApi.checkUpstreamHealth();
                  if (!res.ok) throw new Error(res.error || uiCopy.metrics.unhealthy);
                  return uiCopy.metrics.healthy;
                })
              }
            >
              {uiCopy.settings.testConnection}
            </button>
          </div>
          <div class="metrics-grid">
            {(
              [
                {
                  kind: 'archive' as const,
                  key: 'receipt_archive_channel' as const,
                  title: uiCopy.settings.archiveChannelTitle,
                  tip: uiCopy.tooltips.archiveChannel,
                },
                {
                  kind: 'alerts' as const,
                  key: 'admin_alerts_channel' as const,
                  title: uiCopy.settings.alertsChannelTitle,
                  tip: uiCopy.tooltips.alertsChannel,
                },
                {
                  kind: 'forced_join' as const,
                  key: 'forced_join_channel' as const,
                  title: uiCopy.settings.forcedJoinTitle,
                  tip: uiCopy.settings.forcedJoinEnabledLabel,
                },
              ]
            ).map((item) => {
              const ch = getChannel(item.key);
              return (
                <div key={item.key} class="card">
                  <div class="row-between">
                    <span class="row-inline">
                      <strong>{item.title}</strong>
                      <HelpTip text={item.tip} />
                    </span>
                    <span class={`badge ${ch.verified ? 'badge-ok' : 'badge-warn'}`}>
                      {ch.verified
                        ? uiCopy.settings.channelVerified
                        : uiCopy.settings.channelUnverified}
                    </span>
                  </div>
                  <div class="check-inline">
                    <label class="row-inline">
                      <input
                        type="checkbox"
                        checked={ch.enabled}
                        onChange={(e) =>
                          setChannel(item.key, {
                            enabled: (e.target as HTMLInputElement).checked,
                          })
                        }
                      />
                      <span>{uiCopy.settings.channelEnabledLabel}</span>
                    </label>
                    <HelpTip text={item.tip} />
                  </div>
                  <Field label={uiCopy.settings.channelIdLabel} tip={item.tip}>
                    <input
                      class="input ltr-code"
                      dir="ltr"
                      placeholder={uiCopy.settings.channelIdPlaceholder}
                      value={ch.chatId}
                      onInput={(e) =>
                        setChannel(item.key, {
                          chatId: (e.target as HTMLInputElement).value,
                          verified: false,
                          lastError: null,
                        })
                      }
                    />
                  </Field>
                  {ch.chatTitle && (
                    <span class="muted">
                      {uiCopy.settings.channelTitleLabel}: {ch.chatTitle}
                    </span>
                  )}
                  {ch.lastError && <span class="badge badge-err">{ch.lastError}</span>}
                  <button
                    type="button"
                    class="btn btn-primary"
                    disabled={props.busyKey !== null || !ch.chatId.trim()}
                    onClick={() =>
                      void props.onRunAction(`verify-ch-${item.kind}`, async () => {
                        const res = await adminApi.verifyChannel(item.kind, ch.chatId);
                        setChannel(item.key, res.channel);
                        return res.message;
                      })
                    }
                  >
                    {props.busyKey === `verify-ch-${item.kind}`
                      ? uiCopy.statusFeedback.processing
                      : uiCopy.settings.verifyChannelBtn}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subtab === 'ops' && (
        <div class="stack-md">
          <p class="muted">{uiCopy.settings.opsSubtabDesc}</p>
          <div class="card check-inline">
            <label class="row-inline">
              <input
                type="checkbox"
                checked={Boolean(settingsObj.allow_zero_price)}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    allow_zero_price: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              <span>{uiCopy.settings.allowZeroPrice}</span>
            </label>
            <HelpTip text={uiCopy.tooltips.allowZeroPrice} />
          </div>
          <div class="card stack-sm">
            <div class="row-between">
              <strong>{uiCopy.settings.maintenanceTitle}</strong>
              <HelpTip text={uiCopy.settings.maintenanceTip} />
            </div>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(settingsObj.maintenance_mode_enabled)}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    maintenance_mode_enabled: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              <span>{uiCopy.settings.maintenanceEnabledLabel}</span>
            </label>
            <Field label={uiCopy.settings.maintenanceMsgLabel} tip={uiCopy.settings.maintenanceTip}>
              <textarea
                class="textarea"
                rows={3}
                value={String(settingsObj.maintenance_message_fa ?? '')}
                onInput={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    maintenance_message_fa: (e.target as HTMLTextAreaElement).value,
                  })
                }
              />
            </Field>
          </div>

          <div class="card stack-sm">
            <div class="row-between">
              <strong>{uiCopy.settings.remindersTitle}</strong>
              <HelpTip text={uiCopy.settings.remindersTip} />
            </div>
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={settingsObj.reminders_enabled !== false}
                onChange={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    reminders_enabled: (e.target as HTMLInputElement).checked,
                  })
                }
              />
              <span>{uiCopy.settings.remindersEnabledLabel}</span>
            </label>
            <div class="metrics-grid">
              <Field label={uiCopy.settings.remindersPercentLabel} tip={uiCopy.settings.remindersTip}>
                <input
                  class="input num"
                  type="number"
                  min={1}
                  max={50}
                  value={Number(settingsObj.reminders_low_traffic_percent ?? 15)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      reminders_low_traffic_percent: Math.max(
                        1,
                        Math.min(50, Math.round(Number((e.target as HTMLInputElement).value) || 15)),
                      ),
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.remindersGbLabel} tip={uiCopy.settings.remindersTip}>
                <input
                  class="input num"
                  type="number"
                  min={0.1}
                  max={10}
                  step="0.1"
                  value={Number(settingsObj.reminders_low_traffic_gb ?? 1)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      reminders_low_traffic_gb: Math.max(
                        0.1,
                        Math.min(10, Number((e.target as HTMLInputElement).value) || 1),
                      ),
                    })
                  }
                />
              </Field>
              <Field label={uiCopy.settings.remindersHoursLabel}>
                <input
                  class="input num"
                  type="number"
                  min={1}
                  max={168}
                  value={Number(settingsObj.reminders_low_hours ?? 24)}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      reminders_low_hours: Math.max(
                        1,
                        Math.min(168, Number((e.target as HTMLInputElement).value) || 24),
                      ),
                    })
                  }
                />
              </Field>
            </div>
          </div>
        </div>
      )}

      {subtab === 'referral' && (() => {
        const bt = (settingsObj.bot_texts as Record<string, string>) ?? {};
        const refPct = Number(settingsObj.referral_commission_percent ?? 20);
        const refMsg = bt.referral_message ?? '';
        const previewMsg = /\{percent\}|%percent%/i.test(refMsg)
          ? refMsg.replace(/\{percent\}|%percent%/gi, String(refPct))
          : refMsg;
        return (
          <div class="stack-md">
            <div class="card stack-sm">
              <strong>{uiCopy.settings.referralSectionTitle ?? uiCopy.settings.referralText}</strong>
              <p class="muted">{uiCopy.settings.referralSubtabDesc}</p>
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={settingsObj.referral_enabled !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      referral_enabled: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.referralEnabled}</span>
              </label>
              <div class="metrics-grid">
                <Field label={uiCopy.settings.referralPercent} tip={uiCopy.tooltips.referralPercent}>
                  <input
                    class="input num"
                    type="number"
                    min={0}
                    max={100}
                    value={refPct}
                    onInput={(e) => {
                      const raw = Number((e.target as HTMLInputElement).value);
                      const clean = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 0;
                      props.onChangeSettings({
                        ...settingsObj,
                        referral_commission_percent: clean,
                      });
                    }}
                  />
                </Field>
                <Field label={uiCopy.settings.referralModeLabel} tip={uiCopy.tooltips.referralMode}>
                  <select
                    class="select"
                    value={String(settingsObj.referral_commission_mode ?? 'all_receipts')}
                    onChange={(e) =>
                      props.onChangeSettings({
                        ...settingsObj,
                        referral_commission_mode: (e.target as HTMLSelectElement).value,
                      })
                    }
                  >
                    <option value="all_receipts">{uiCopy.settings.referralModeAll}</option>
                    <option value="first_receipt_only">{uiCopy.settings.referralModeFirst}</option>
                  </select>
                </Field>
                <Field label={uiCopy.settings.referralMinReceiptLabel} tip={uiCopy.tooltips.referralMinReceipt}>
                  <input
                    class="input num"
                    type="number"
                    min={0}
                    step={1000}
                    value={Number(settingsObj.referral_min_receipt_toman ?? 0)}
                    onInput={(e) =>
                      props.onChangeSettings({
                        ...settingsObj,
                        referral_min_receipt_toman: Math.max(
                          0,
                          Number((e.target as HTMLInputElement).value) || 0,
                        ),
                      })
                    }
                  />
                </Field>
              </div>
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={settingsObj.referral_show_pending_notice !== false}
                  onChange={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      referral_show_pending_notice: (e.target as HTMLInputElement).checked,
                    })
                  }
                />
                <span>{uiCopy.settings.referralPendingNoticeLabel}</span>
              </label>
            </div>

            <div class="card stack-sm">
              <Field label={uiCopy.settings.referralText} tip={uiCopy.tooltips.botTextsField}>
                <textarea
                  class="textarea"
                  rows={3}
                  value={refMsg}
                  onInput={(e) =>
                    props.onChangeSettings({
                      ...settingsObj,
                      bot_texts: {
                        ...bt,
                        referral_message: (e.target as HTMLTextAreaElement).value,
                      },
                    })
                  }
                />
              </Field>
              <span class="muted">{uiCopy.settings.referralTextPlaceholderHint}</span>
              <div class="stack-xs">
                <strong class="muted">{uiCopy.settings.referralPreviewLabel}</strong>
                <div class="html-preview-bubble">{previewMsg || '—'}</div>
              </div>
            </div>

            <BannerStudioCard
              uiCopy={uiCopy}
              settingsObj={settingsObj}
              referralPercent={refPct}
              busyKey={props.busyKey}
              onChangeConfig={(next) =>
                props.onChangeSettings({
                  ...settingsObj,
                  promo_banners_config: next,
                })
              }
              onRunAction={props.onRunAction}
            />
          </div>
        );
      })()}

      {subtab === 'texts' && (
        <>
          <p class="muted">{uiCopy.settings.textsSubtabDesc}</p>
          <div class="metrics-grid">
            <Field label={uiCopy.settings.supportHandle} tip={uiCopy.tooltips.supportHandle}>
              <input
                class="input ltr-code"
                dir="ltr"
                value={String(settingsObj.support_telegram ?? '')}
                onInput={(e) =>
                  props.onChangeSettings({
                    ...settingsObj,
                    support_telegram: (e.target as HTMLInputElement).value,
                  })
                }
              />
            </Field>
          </div>

          <div class="card stack-sm">
            <div class="row-between">
              <div class="stack-xs">
                <strong>
                  {uiCopy.settings.faqManagerTitle} (
                  {fmtNum(Array.isArray(settingsObj.faq_items) ? settingsObj.faq_items.length : 0, loc)}/
                  {fmtNum(20, loc)})
                </strong>
                <span class="muted">{uiCopy.settings.faqManagerDesc}</span>
              </div>
              <HelpTip text={uiCopy.tooltips.faqManager} />
            </div>
            {(() => {
              const faqList = Array.isArray(settingsObj.faq_items)
                ? (settingsObj.faq_items as Array<{ id: string; question: string; answer: string }>)
                : [];
              const updateFaqs = (next: Array<{ id: string; question: string; answer: string }>) =>
                props.onChangeSettings({ ...settingsObj, faq_items: next });

              return (
                <>
                  {faqList.length === 0 ? (
                    <span class="muted">{uiCopy.settings.faqEmptyText}</span>
                  ) : (
                    <div class="stack-xs">
                      {faqList.map((item, idx) => (
                        <div key={item.id} class="card stack-xs">
                          <div class="row-between">
                            <strong>
                              {fmtNum(idx + 1, loc)}.
                            </strong>
                            <div class="row-wrap">
                              {idx > 0 && (
                                <button
                                  type="button"
                                  class="btn btn-sm"
                                  onClick={() => {
                                    const copy = [...faqList];
                                    const tmp = copy[idx - 1]!;
                                    copy[idx - 1] = copy[idx]!;
                                    copy[idx] = tmp;
                                    updateFaqs(copy);
                                  }}
                                >
                                  ↑
                                </button>
                              )}
                              {idx < faqList.length - 1 && (
                                <button
                                  type="button"
                                  class="btn btn-sm"
                                  onClick={() => {
                                    const copy = [...faqList];
                                    const tmp = copy[idx + 1]!;
                                    copy[idx + 1] = copy[idx]!;
                                    copy[idx] = tmp;
                                    updateFaqs(copy);
                                  }}
                                >
                                  ↓
                                </button>
                              )}
                              <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                onClick={() => updateFaqs(faqList.filter((_, i) => i !== idx))}
                              >
                                ×
                              </button>
                            </div>
                          </div>
                          <input
                            class="input"
                            maxLength={200}
                            value={item.question}
                            onInput={(e) => {
                              const next = [...faqList];
                              next[idx] = { ...item, question: (e.target as HTMLInputElement).value };
                              updateFaqs(next);
                            }}
                          />
                          <textarea
                            class="textarea"
                            rows={2}
                            maxLength={2000}
                            value={item.answer}
                            onInput={(e) => {
                              const next = [...faqList];
                              next[idx] = { ...item, answer: (e.target as HTMLTextAreaElement).value };
                              updateFaqs(next);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {faqList.length >= 20 ? (
                    <span class="badge badge-warn">{uiCopy.settings.faqLimitReached}</span>
                  ) : (
                    <div class="card stack-xs">
                      <input
                        class="input"
                        maxLength={200}
                        placeholder={uiCopy.settings.faqQuestionPlaceholder}
                        value={newFaqQuestion}
                        onInput={(e) => setNewFaqQuestion((e.target as HTMLInputElement).value)}
                      />
                      <textarea
                        class="textarea"
                        rows={2}
                        maxLength={2000}
                        placeholder={uiCopy.settings.faqAnswerPlaceholder}
                        value={newFaqAnswer}
                        onInput={(e) => setNewFaqAnswer((e.target as HTMLTextAreaElement).value)}
                      />
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        disabled={!newFaqQuestion.trim() || !newFaqAnswer.trim()}
                        onClick={() => {
                          const q = newFaqQuestion.trim();
                          const a = newFaqAnswer.trim();
                          if (!q || !a || faqList.length >= 20) return;
                          updateFaqs([
                            ...faqList,
                            {
                              id: Math.random().toString(36).slice(2, 12),
                              question: q,
                              answer: a,
                            },
                          ]);
                          setNewFaqQuestion('');
                          setNewFaqAnswer('');
                        }}
                      >
                        {uiCopy.settings.faqAddBtn}
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          <div class="row-between">
            <div>
              <strong>{uiCopy.settings.botTextsTitle}</strong>
              <p class="muted">{uiCopy.settings.botTextsDefaultHint}</p>
            </div>
            <input
              class="input search-input"
              placeholder={uiCopy.settings.textsSearchPlaceholder}
              value={textQuery}
              onInput={(e) => setTextQuery((e.target as HTMLInputElement).value)}
            />
          </div>
          {uiCopy.settings.botTextsCategories && (
            <div class="subtabs">
              {(['all', 'general', 'checkout', 'walletReceipts', 'renewTrial', 'menus'] as const).map((catKey) => (
                <button
                  key={catKey}
                  type="button"
                  class={`subtab-pill ${textCategory === catKey ? 'subtab-pill-active' : ''}`}
                  onClick={() => setTextCategory(catKey)}
                >
                  {uiCopy.settings.botTextsCategories?.[catKey] ?? catKey}
                </button>
              ))}
            </div>
          )}
          {(() => {
            const bt = (settingsObj.bot_texts as Record<string, string>) ?? {};
            const updateBt = (k: string, v: string) =>
              props.onChangeSettings({ ...settingsObj, bot_texts: { ...bt, [k]: v } });
            const matchText = (
              label: string,
              val?: string,
              cat: 'general' | 'checkout' | 'walletReceipts' | 'renewTrial' | 'menus' = 'general',
            ) => {
              if (textCategory !== 'all' && textCategory !== cat) return false;
              const q = textQuery.trim().toLowerCase();
              if (!q) return true;
              return label.toLowerCase().includes(q) || (val ?? '').toLowerCase().includes(q);
            };
            return (
              <>
                <div class="texts-grid">
                  {matchText(uiCopy.settings.welcomeText, bt.welcome, 'general') && (
                  <Field label={uiCopy.settings.welcomeText} tip={uiCopy.settings.botTextExamples.welcome}>
                    <textarea
                      class="textarea"
                      rows={3}
                      placeholder={uiCopy.settings.botTextExamples.welcome}
                      value={bt.welcome ?? ''}
                      onInput={(e) => updateBt('welcome', (e.target as HTMLTextAreaElement).value)}
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.welcome}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.cardText, bt.card_instructions, 'walletReceipts') && (
                  <Field label={uiCopy.settings.cardText} tip={uiCopy.settings.botTextExamples.card}>
                    <textarea
                      class="textarea"
                      rows={3}
                      placeholder={uiCopy.settings.botTextExamples.card}
                      value={bt.card_instructions ?? ''}
                      onInput={(e) =>
                        updateBt('card_instructions', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.card}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.cardReceiptHintText, bt.card_submit_receipt_hint, 'walletReceipts') && (
                  <Field
                    label={uiCopy.settings.cardReceiptHintText}
                    tip={uiCopy.settings.botTextExamples.cardReceiptHint}
                  >
                    <input
                      class="input"
                      placeholder={uiCopy.settings.botTextExamples.cardReceiptHint}
                      value={bt.card_submit_receipt_hint ?? ''}
                      onInput={(e) =>
                        updateBt('card_submit_receipt_hint', (e.target as HTMLInputElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.cardReceiptHint}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.buyServiceTitleText, bt.buy_choose_service_title, 'checkout') && (
                  <Field
                    label={uiCopy.settings.buyServiceTitleText}
                    tip={uiCopy.settings.botTextExamples.buyServiceTitle}
                  >
                    <input
                      class="input"
                      placeholder={uiCopy.settings.botTextExamples.buyServiceTitle}
                      value={bt.buy_choose_service_title ?? ''}
                      onInput={(e) =>
                        updateBt('buy_choose_service_title', (e.target as HTMLInputElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.buyServiceTitle}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.buyServiceIntroText, bt.buy_choose_service_intro, 'checkout') && (
                  <Field
                    label={uiCopy.settings.buyServiceIntroText}
                    tip={uiCopy.settings.botTextExamples.buyServiceIntro}
                  >
                    <textarea
                      class="textarea"
                      rows={4}
                      placeholder={uiCopy.settings.botTextExamples.buyServiceIntro}
                      value={bt.buy_choose_service_intro ?? ''}
                      onInput={(e) =>
                        updateBt('buy_choose_service_intro', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.buyServiceIntro}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.checkoutFooterText, bt.checkout_summary_footer, 'checkout') && (
                  <Field
                    label={uiCopy.settings.checkoutFooterText}
                    tip={uiCopy.settings.botTextExamples.checkoutFooter}
                  >
                    <textarea
                      class="textarea"
                      rows={2}
                      placeholder={uiCopy.settings.botTextExamples.checkoutFooter}
                      value={bt.checkout_summary_footer ?? ''}
                      onInput={(e) =>
                        updateBt('checkout_summary_footer', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.checkoutFooter}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.walletConfirmPromptText, bt.wallet_confirm_prompt, 'checkout') && (
                  <Field
                    label={uiCopy.settings.walletConfirmPromptText}
                    tip={uiCopy.settings.botTextExamples.walletConfirmPrompt}
                  >
                    <textarea
                      class="textarea"
                      rows={4}
                      placeholder={uiCopy.settings.botTextExamples.walletConfirmPrompt}
                      value={bt.wallet_confirm_prompt ?? ''}
                      onInput={(e) =>
                        updateBt('wallet_confirm_prompt', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.walletConfirmPrompt}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.walletConfirmButtonText, bt.wallet_confirm_button, 'checkout') && (
                  <Field
                    label={uiCopy.settings.walletConfirmButtonText}
                    tip={uiCopy.settings.botTextExamples.walletConfirmButton}
                  >
                    <input
                      class="input"
                      placeholder={uiCopy.settings.botTextExamples.walletConfirmButton}
                      value={bt.wallet_confirm_button ?? ''}
                      onInput={(e) =>
                        updateBt('wallet_confirm_button', (e.target as HTMLInputElement).value)
                      }
                    />
                  </Field>
                  )}
                  {matchText(uiCopy.settings.walletCancelButtonText, bt.wallet_cancel_button, 'checkout') && (
                  <Field
                    label={uiCopy.settings.walletCancelButtonText}
                    tip={uiCopy.settings.botTextExamples.walletCancelButton}
                  >
                    <input
                      class="input"
                      placeholder={uiCopy.settings.botTextExamples.walletCancelButton}
                      value={bt.wallet_cancel_button ?? ''}
                      onInput={(e) =>
                        updateBt('wallet_cancel_button', (e.target as HTMLInputElement).value)
                      }
                    />
                  </Field>
                  )}
                  {matchText(uiCopy.settings.orderProcessingText, bt.order_processing_message, 'checkout') && (
                  <Field
                    label={uiCopy.settings.orderProcessingText}
                    tip={uiCopy.settings.botTextExamples.orderProcessing}
                  >
                    <input
                      class="input"
                      placeholder={uiCopy.settings.botTextExamples.orderProcessing}
                      value={bt.order_processing_message ?? ''}
                      onInput={(e) =>
                        updateBt('order_processing_message', (e.target as HTMLInputElement).value)
                      }
                    />
                  </Field>
                  )}
                  {matchText(uiCopy.settings.deliveryMultiplierNoteText, bt.delivery_multiplier_note, 'checkout') && (
                  <Field
                    label={uiCopy.settings.deliveryMultiplierNoteText}
                    tip={uiCopy.settings.botTextExamples.deliveryMultiplierNote}
                  >
                    <textarea
                      class="textarea"
                      rows={2}
                      placeholder={uiCopy.settings.botTextExamples.deliveryMultiplierNote}
                      value={bt.delivery_multiplier_note ?? ''}
                      onInput={(e) =>
                        updateBt('delivery_multiplier_note', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.deliveryMultiplierNote}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.supportText, bt.support_message, 'general') && (
                  <Field label={uiCopy.settings.supportText} tip={uiCopy.settings.botTextExamples.support}>
                    <textarea
                      class="textarea"
                      rows={3}
                      placeholder={uiCopy.settings.botTextExamples.support}
                      value={bt.support_message ?? ''}
                      onInput={(e) =>
                        updateBt('support_message', (e.target as HTMLTextAreaElement).value)
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.support}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.faqIntroText, bt.faq_intro, 'general') && (
                  <Field label={uiCopy.settings.faqIntroText} tip={uiCopy.settings.botTextExamples.faqIntro}>
                    <textarea
                      class="textarea"
                      rows={3}
                      placeholder={uiCopy.settings.botTextExamples.faqIntro}
                      value={bt.faq_intro ?? ''}
                      onInput={(e) => updateBt('faq_intro', (e.target as HTMLTextAreaElement).value)}
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.faqIntro}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.replacementWarningText, bt.replacement_renewal_warning, 'renewTrial') && (
                  <Field
                    label={uiCopy.settings.replacementWarningText}
                    tip={uiCopy.settings.botTextExamples.replacement}
                  >
                    <textarea
                      class="textarea"
                      rows={3}
                      placeholder={uiCopy.settings.botTextExamples.replacement}
                      value={bt.replacement_renewal_warning ?? ''}
                      onInput={(e) =>
                        updateBt(
                          'replacement_renewal_warning',
                          (e.target as HTMLTextAreaElement).value,
                        )
                      }
                    />
                    <span class="muted">{uiCopy.settings.botTextExamples.replacement}</span>
                  </Field>
                  )}
                  {matchText(uiCopy.settings.instantDeliveryNoticeLabel, bt.instant_delivery_notice, 'walletReceipts') && (
                    <Field label={uiCopy.settings.instantDeliveryNoticeLabel}>
                      <textarea
                        class="textarea"
                        rows={3}
                        value={bt.instant_delivery_notice ?? ''}
                        onInput={(e) =>
                          updateBt('instant_delivery_notice', (e.target as HTMLTextAreaElement).value)
                        }
                      />
                    </Field>
                  )}
                  {matchText(uiCopy.settings.receiptSoftRejectedNoticeLabel, bt.receipt_soft_rejected_notice, 'walletReceipts') && (
                    <Field label={uiCopy.settings.receiptSoftRejectedNoticeLabel}>
                      <textarea
                        class="textarea"
                        rows={3}
                        value={bt.receipt_soft_rejected_notice ?? ''}
                        onInput={(e) =>
                          updateBt('receipt_soft_rejected_notice', (e.target as HTMLTextAreaElement).value)
                        }
                      />
                    </Field>
                  )}
                  {(uiCopy.settings.extraBotTexts ?? [])
                    .filter((item) => matchText(item.label, bt[item.key], item.category))
                    .map((item) => (
                      <div key={item.key} class="text-card-item">
                        <div class="field-label-row">
                          <span class="field-label">{item.label}</span>
                          <button
                            type="button"
                            class="btn btn-sm"
                            title={uiCopy.settings.textsResetDefaultBtn}
                            onClick={() => updateBt(item.key, item.example)}
                          >
                            <Icon name="rotate-ccw" size="xs" />
                          </button>
                        </div>
                        {(item.rows ?? 1) > 1 ? (
                          <textarea
                            class="textarea"
                            rows={item.rows}
                            placeholder={item.example}
                            value={bt[item.key] ?? ''}
                            onInput={(e) =>
                              updateBt(item.key, (e.target as HTMLTextAreaElement).value)
                            }
                          />
                        ) : (
                          <input
                            class="input"
                            placeholder={item.example}
                            value={bt[item.key] ?? ''}
                            onInput={(e) =>
                              updateBt(item.key, (e.target as HTMLInputElement).value)
                            }
                          />
                        )}
                      </div>
                    ))}
                </div>
                <div class="card stack-sm">
                  <Field label={uiCopy.settings.walletConfirmModeLabel}>
                    <select
                      class="select"
                      value={(settingsObj.wallet_confirm_mode as string) ?? 'always'}
                      onChange={(e) =>
                        props.onChangeSettings({
                          ...settingsObj,
                          wallet_confirm_mode: (e.target as HTMLSelectElement).value,
                        })
                      }
                    >
                      <option value="always">{uiCopy.settings.walletConfirmModeAlways}</option>
                      <option value="when_notice_present">{uiCopy.settings.walletConfirmModeNotice}</option>
                      <option value="off">{uiCopy.settings.walletConfirmModeOff}</option>
                    </select>
                  </Field>
                </div>
                {props.providers.length > 0 && (
                  <div class="card stack-sm">
                    <span class="field-label">
                      <strong>{uiCopy.settings.providerPrePurchaseNoticesTitle}</strong>
                      <HelpTip text={uiCopy.tooltips.providerPrePurchaseNotices} />
                    </span>
                    <span class="muted">{uiCopy.settings.providerPrePurchaseNoticesHint}</span>
                    <div class="grid">
                      {props.providers.map((prov) => {
                        const preNotices =
                          (settingsObj.provider_pre_purchase_notices as Record<string, string> | undefined) ??
                          {};
                        return (
                          <Field
                            key={prov.providerKey}
                            label={`${prov.displayName} (${prov.providerKey})`}
                          >
                            <textarea
                              class="textarea"
                              rows={3}
                              value={preNotices[prov.providerKey] ?? ''}
                              onInput={(e) => {
                                const val = (e.target as HTMLTextAreaElement).value;
                                const next = { ...preNotices, [prov.providerKey]: val };
                                if (!val.trim()) delete next[prov.providerKey];
                                props.onChangeSettings({
                                  ...settingsObj,
                                  provider_pre_purchase_notices: next,
                                });
                              }}
                            />
                          </Field>
                        );
                      })}
                    </div>
                  </div>
                )}
                {props.providers.length > 0 && (
                  <div class="card stack-sm">
                    <span class="field-label">
                      <strong>{uiCopy.settings.providerDeliveryNoticesTitle}</strong>
                      <HelpTip text={uiCopy.tooltips.providerDeliveryNotices} />
                    </span>
                    <span class="muted">{uiCopy.settings.providerDeliveryNoticesHint}</span>
                    <div class="grid">
                      {props.providers.map((prov) => {
                        const notices =
                          (settingsObj.provider_delivery_notices as Record<string, string> | undefined) ??
                          {};
                        return (
                          <Field
                            key={prov.providerKey}
                            label={`${prov.displayName} (${prov.providerKey})`}
                          >
                            <textarea
                              class="textarea"
                              rows={2}
                              value={notices[prov.providerKey] ?? ''}
                              onInput={(e) => {
                                const val = (e.target as HTMLTextAreaElement).value;
                                const next = { ...notices, [prov.providerKey]: val };
                                if (!val.trim()) delete next[prov.providerKey];
                                props.onChangeSettings({
                                  ...settingsObj,
                                  provider_delivery_notices: next,
                                });
                              }}
                            />
                          </Field>
                        );
                      })}
                    </div>
                  </div>
                )}
                {(textCategory === 'all' || textCategory === 'menus') && (
                  <>
                    <strong>{uiCopy.settings.botMenuLabelsTitle}</strong>
                    <div class="grid">
                      {uiCopy.settings.botMenuItems
                        .filter((item) => matchText(item.label, bt[item.key], 'menus'))
                        .map((item) => (
                          <Field key={item.key} label={item.label} tip={item.example}>
                            <input
                              class="input"
                              placeholder={item.example}
                              value={bt[item.key] ?? ''}
                              onInput={(e) => updateBt(item.key, (e.target as HTMLInputElement).value)}
                            />
                          </Field>
                        ))}
                    </div>
                  </>
                )}
                <strong>{uiCopy.settings.botButtonEmojisTitle}</strong>
                <span class="muted">{uiCopy.settings.botButtonEmojisHint}</span>
                {(() => {
                  const emojiIds =
                    (settingsObj.bot_button_emoji_ids as Record<string, string>) ?? {};
                  const emojiKeys = [
                    'buy',
                    'renew',
                    'wallet',
                    'subscriptions',
                    'trial',
                    'guides',
                    'apps',
                    'support',
                    'faq',
                    'referral',
                  ] as const;
                  return (
                    <div class="grid">
                      {emojiKeys.map((ek) => (
                        <Field key={ek} label={ek}>
                          <input
                            class="input ltr-code"
                            dir="ltr"
                            placeholder="5368324170671202286"
                            value={emojiIds[ek] ?? ''}
                            onInput={(e) =>
                              props.onChangeSettings({
                                ...settingsObj,
                                bot_button_emoji_ids: {
                                  ...emojiIds,
                                  [ek]: (e.target as HTMLInputElement).value.trim(),
                                },
                              })
                            }
                          />
                        </Field>
                      ))}
                    </div>
                  );
                })()}
              </>
            );
          })()}
        </>
      )}

      {subtab === 'apps' && (
        <>
          <p class="muted">{uiCopy.settings.appsSubtabDesc}</p>
          <div class="tabs">
            {OS_LIST.map((os) => (
              <button
                key={os}
                type="button"
                class={`btn ltr-code ${selectedOs === os ? 'btn-primary' : ''}`}
                onClick={() => setSelectedOs(os)}
              >
                {os.toUpperCase()}
              </button>
            ))}
          </div>

          {(() => {
            const guides =
              (settingsObj.connection_guides as Record<string, { title: string; steps: string[] }>) ??
              {};
            const g = guides[selectedOs] ?? { title: selectedOs, steps: [] };
            const apps =
              (settingsObj.client_apps as Record<
                string,
                { label: string; deliveryType: string; url?: string; fileId?: string }
              >) ?? {};
            const entry = apps[selectedOs] ?? {
              label: selectedOs,
              deliveryType: 'url',
              url: '',
              fileId: '',
            };

            return (
              <div class="metrics-grid">
                <div class="card">
                  <strong>{uiCopy.settings.guidesTitle}</strong>
                  <Field label={uiCopy.settings.guideTitleLabel} tip={uiCopy.tooltips.guidesField}>
                    <input
                      class="input"
                      value={g.title}
                      onInput={(e) =>
                        props.onChangeSettings({
                          ...settingsObj,
                          connection_guides: {
                            ...guides,
                            [selectedOs]: { ...g, title: (e.target as HTMLInputElement).value },
                          },
                        })
                      }
                    />
                  </Field>
                  <Field label={uiCopy.settings.guideStepsLabel} tip={uiCopy.tooltips.guidesField}>
                    <textarea
                      class="textarea"
                      rows={4}
                      value={g.steps.join('\n')}
                      onInput={(e) =>
                        props.onChangeSettings({
                          ...settingsObj,
                          connection_guides: {
                            ...guides,
                            [selectedOs]: {
                              ...g,
                              steps: (e.target as HTMLTextAreaElement).value
                                .split('\n')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            },
                          },
                        })
                      }
                    />
                  </Field>
                </div>

                <div class="card">
                  <strong>{uiCopy.settings.clientAppsTitle}</strong>
                  <Field
                    label={uiCopy.settings.deliveryTypeLabel}
                    tip={uiCopy.tooltips.clientAppsField}
                  >
                    <select
                      class="select ltr-code"
                      value={entry.deliveryType}
                      onChange={(e) =>
                        props.onChangeSettings({
                          ...settingsObj,
                          client_apps: {
                            ...apps,
                            [selectedOs]: {
                              ...entry,
                              deliveryType: (e.target as HTMLSelectElement).value,
                            },
                          },
                        })
                      }
                    >
                      <option value="url">URL</option>
                      <option value="telegram_file_id">telegram_file_id</option>
                    </select>
                  </Field>
                  <Field
                    label={
                      entry.deliveryType === 'url'
                        ? uiCopy.settings.deliveryUrlLabel
                        : uiCopy.settings.deliveryFileIdLabel
                    }
                    tip={uiCopy.tooltips.clientAppsField}
                  >
                    <input
                      class="input ltr-code"
                      dir="ltr"
                      value={entry.deliveryType === 'url' ? (entry.url ?? '') : (entry.fileId ?? '')}
                      onInput={(e) => {
                        const val = (e.target as HTMLInputElement).value;
                        const nextEntry =
                          entry.deliveryType === 'url'
                            ? { ...entry, url: val }
                            : { ...entry, fileId: val };
                        props.onChangeSettings({
                          ...settingsObj,
                          client_apps: { ...apps, [selectedOs]: nextEntry },
                        });
                      }}
                    />
                  </Field>
                </div>
              </div>
            );
          })()}
        </>
      )}

      {subtab !== 'apis' && (
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-primary"
            disabled={props.busyKey !== null}
            onClick={() => void handleSaveAll()}
          >
            {props.busyKey === 'settings-save'
              ? uiCopy.statusFeedback.saving
              : uiCopy.settings.saveSettings}
          </button>
        </div>
      )}

      {isDirty && subtab !== 'apis' && (
        <div class="dirty-save-bar">
          <strong>{uiCopy.settings.unsavedBanner}</strong>
          <div class="row-wrap">
            <button
              type="button"
              class="btn btn-sm"
              disabled={props.busyKey !== null}
              onClick={() => {
                try {
                  props.onChangeSettings(JSON.parse(savedSnapshot) as Record<string, unknown>);
                } catch {
                  // Ignore parse issue
                }
              }}
            >
              {uiCopy.settings.discardBtn}
            </button>
            <button
              type="button"
              class="btn btn-sm btn-primary"
              disabled={props.busyKey !== null}
              onClick={() => void handleSaveAll()}
            >
              {props.busyKey === 'settings-save'
                ? uiCopy.statusFeedback.saving
                : uiCopy.settings.saveAllBtn}
            </button>
          </div>
        </div>
      )}
      </section>
    </div>
  );
}
