import { useEffect, useRef, useState } from 'preact/hooks';
import { adminApi, type AdminUiCopy, type PromoBannersConfig } from '../api/client.js';
import { Field } from './Field.js';

interface BannerMeta {
  id: string;
  label: string;
  description: string;
  available: boolean;
  sizeBytes: number;
  updatedAt: number;
  defaultCaption: string;
  defaultButtonLabel: string;
  effectiveCaption: string;
  effectiveButtonLabel: string;
}

function normalizeBannerConfig(raw: unknown, fallback?: PromoBannersConfig | null): PromoBannersConfig {
  const base: PromoBannersConfig = fallback ?? {
    activeBannerId: 'neon',
    adminPromoCaption: '',
    adminPromoButtonLabel: '',
    referralTwoMessageMode: true,
    referralBannerId: 'same',
    referralStatsTemplate: '',
    referralForwardCaption: '',
    referralForwardButtonLabel: '',
    bannerOverrides: {},
  };
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<PromoBannersConfig>;
  return {
    ...base,
    ...obj,
    bannerOverrides:
      obj.bannerOverrides && typeof obj.bannerOverrides === 'object' ? obj.bannerOverrides : {},
  };
}

function stripTagsPreview(raw: string): string {
  return raw.replace(/<[^>]+>/g, '');
}

export function BannerStudioCard(props: {
  uiCopy: AdminUiCopy;
  settingsObj: Record<string, unknown>;
  referralPercent: number;
  busyKey: string | null;
  onChangeConfig: (next: PromoBannersConfig) => void;
  onRunAction: (key: string, fn: () => Promise<string | void>, okText?: string) => Promise<void>;
}) {
  const t = props.uiCopy.settings.bannerStudio;
  const [banners, setBanners] = useState<BannerMeta[]>([]);
  const [serverCfg, setServerCfg] = useState<PromoBannersConfig | null>(null);
  const [recipientCount, setRecipientCount] = useState<number>(0);
  const [hasCustom, setHasCustom] = useState<boolean>(false);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [cacheBust, setCacheBust] = useState<number>(() => Date.now());
  const [editingBannerId, setEditingBannerId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const cfg = normalizeBannerConfig(props.settingsObj.promo_banners_config, serverCfg);

  const refresh = async () => {
    try {
      setLoadError(null);
      const data = await adminApi.getBanners();
      setBanners(data.banners);
      setServerCfg(data.config);
      setHasCustom(data.hasCustom);
      setRecipientCount(data.recipientCount);
      setBotUsername(data.botUsername);
      setCacheBust(Date.now());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : t.loadErrorFallback);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const update = (patch: Partial<PromoBannersConfig>) => {
    props.onChangeConfig({ ...cfg, ...patch });
  };

  const updateOverride = (id: string, patch: { caption?: string; buttonLabel?: string }) => {
    const cur = cfg.bannerOverrides?.[id] ?? {};
    props.onChangeConfig({
      ...cfg,
      bannerOverrides: {
        ...cfg.bannerOverrides,
        [id]: { ...cur, ...patch },
      },
    });
  };

  const sampleLink = botUsername
    ? `https://t.me/${botUsername}?start=ref_123456`
    : 'https://t.me/your_bot?start=ref_123456';

  const previewStats = stripTagsPreview(
    cfg.referralStatsTemplate
      .replace(/\{percent\}/gi, String(props.referralPercent))
      .replace(/\{invitedCount\}/gi, '4')
      .replace(/\{totalCommission\}/gi, '120,000')
      .replace(/\{currency\}/gi, String(props.settingsObj.currency_label ?? t.currencyFallback))
      .replace(/\{link\}/gi, sampleLink),
  );

  const previewForward = stripTagsPreview(
    cfg.referralForwardCaption.replace(/\{link\}/gi, sampleLink),
  );

  const activeReferralImgId =
    cfg.referralBannerId === 'same' ? cfg.activeBannerId : cfg.referralBannerId;

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    await props.onRunAction(
      'banner-upload',
      async () => {
        await adminApi.uploadCustomBanner(file);
        await refresh();
        update({ activeBannerId: 'custom' });
      },
      t.uploadSuccess,
    );
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleDeleteCustom = async () => {
    await props.onRunAction(
      'banner-delete',
      async () => {
        await adminApi.deleteCustomBanner();
        await refresh();
        update({
          activeBannerId: cfg.activeBannerId === 'custom' ? 'neon' : cfg.activeBannerId,
          referralBannerId: cfg.referralBannerId === 'custom' ? 'same' : cfg.referralBannerId,
        });
      },
      t.deleteSuccess,
    );
  };

  const handleSendOne = async (id: string) => {
    const meta = banners.find((b) => b.id === id);
    const override = cfg.bannerOverrides?.[id];
    const caption =
      override?.caption?.trim() ||
      (id === cfg.activeBannerId ? cfg.adminPromoCaption.trim() : '') ||
      meta?.defaultCaption;
    const buttonLabel =
      override?.buttonLabel?.trim() ||
      (id === cfg.activeBannerId ? cfg.adminPromoButtonLabel.trim() : '') ||
      meta?.defaultButtonLabel;

    await props.onRunAction(
      `banner-send-${id}`,
      async () => {
        const res = await adminApi.sendBanners({
          bannerId: id,
          caption,
          buttonLabel,
        });
        if (res.sentCount === 0) {
          throw new Error(
            res.recipients.length === 0
              ? t.noAdminError
              : res.results[0]?.error || t.sendErrorFallback,
          );
        }
      },
      t.sendOneSuccess,
    );
  };

  const handleSendAll = async () => {
    await props.onRunAction(
      'banner-send-all',
      async () => {
        const res = await adminApi.sendBanners({ sendAll: true });
        if (res.sentCount === 0) {
          throw new Error(
            res.recipients.length === 0
              ? t.noAdminError
              : res.results.find((r) => !r.ok)?.error || t.sendErrorFallback,
          );
        }
      },
      `${t.sendAllSuccessPrefix} (${banners.length})`,
    );
  };

  return (
    <div class="stack-md">
      <div class="card stack-sm">
        <div class="row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div class="stack-xs">
            <strong>{t.galleryTitle}</strong>
            <span class="muted">{t.galleryDesc}</span>
          </div>
          <div class="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              class="btn btn-sm"
              disabled={props.busyKey !== null}
              onClick={() => fileRef.current?.click()}
            >
              {t.uploadCustomBtn}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => void handleUpload((e.target as HTMLInputElement).files?.[0])}
            />
            {hasCustom && (
              <button
                type="button"
                class="btn btn-sm btn-danger"
                disabled={props.busyKey !== null}
                onClick={() => void handleDeleteCustom()}
              >
                {t.deleteCustomBtn}
              </button>
            )}
            <button
              type="button"
              class="btn btn-sm btn-primary"
              disabled={props.busyKey !== null || banners.length === 0}
              onClick={() => void handleSendAll()}
            >
              {props.busyKey === 'banner-send-all'
                ? t.sendingLabel
                : `${t.sendAllBtnPrefix} (${recipientCount})`}
            </button>
          </div>
        </div>

        {loadError && <div class="muted" style={{ color: 'var(--danger, #dc2626)' }}>{loadError}</div>}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: '12px',
          }}
        >
          {banners.map((b) => {
            const isActive = cfg.activeBannerId === b.id;
            const isEditing = editingBannerId === b.id;
            const override = cfg.bannerOverrides?.[b.id];
            return (
              <div
                key={b.id}
                class="card stack-xs"
                style={{
                  padding: '10px',
                  border: isActive
                    ? '2px solid var(--accent, #2563eb)'
                    : '1px solid var(--border, rgba(148,163,184,0.28))',
                }}
              >
                <img
                  src={`/api/admin/banners/${encodeURIComponent(b.id)}/image?t=${b.updatedAt || cacheBust}`}
                  alt={b.label}
                  loading="lazy"
                  style={{
                    width: '100%',
                    aspectRatio: '4 / 3',
                    objectFit: 'cover',
                    borderRadius: '8px',
                    display: 'block',
                  }}
                />
                <div class="row-between" style={{ gap: '6px' }}>
                  <strong style={{ fontSize: '13px' }}>{b.label}</strong>
                  {isActive && <span class="badge badge-ok">{t.activeBadge}</span>}
                </div>
                <span class="muted" style={{ fontSize: '12px' }}>{b.description}</span>
                <div class="row" style={{ gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                  {!isActive && (
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      onClick={() => update({ activeBannerId: b.id as PromoBannersConfig['activeBannerId'] })}
                    >
                      {t.selectBtn}
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn btn-sm"
                    disabled={props.busyKey !== null}
                    onClick={() => void handleSendOne(b.id)}
                  >
                    {props.busyKey === `banner-send-${b.id}` ? '...' : t.sendOneBtn}
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={() => setEditingBannerId(isEditing ? null : b.id)}
                  >
                    {isEditing ? t.closeOverrideBtn : t.editOverrideBtn}
                  </button>
                </div>

                {isEditing && (
                  <div class="stack-xs" style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid var(--border, rgba(148,163,184,0.22))' }}>
                    <Field label={t.overrideCaptionLabel}>
                      <textarea
                        class="textarea"
                        rows={3}
                        placeholder={b.defaultCaption}
                        value={override?.caption ?? ''}
                        onInput={(e) =>
                          updateOverride(b.id, { caption: (e.target as HTMLTextAreaElement).value })
                        }
                      />
                    </Field>
                    <Field label={t.overrideButtonLabel}>
                      <input
                        class="input"
                        placeholder={b.defaultButtonLabel}
                        value={override?.buttonLabel ?? ''}
                        onInput={(e) =>
                          updateOverride(b.id, { buttonLabel: (e.target as HTMLInputElement).value })
                        }
                      />
                    </Field>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div class="card stack-sm">
        <strong>{t.adminSectionTitle}</strong>
        <p class="muted">{t.adminSectionDesc}</p>
        <div class="metrics-grid">
          <Field label={t.adminButtonLabel}>
            <input
              class="input"
              value={cfg.adminPromoButtonLabel}
              onInput={(e) => update({ adminPromoButtonLabel: (e.target as HTMLInputElement).value })}
            />
          </Field>
          <Field label={t.activeBannerLabel}>
            <select
              class="select"
              value={cfg.activeBannerId}
              onChange={(e) =>
                update({ activeBannerId: (e.target as HTMLSelectElement).value as PromoBannersConfig['activeBannerId'] })
              }
            >
              {banners.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={t.adminCaptionLabel}>
          <textarea
            class="textarea"
            rows={4}
            value={cfg.adminPromoCaption}
            onInput={(e) => update({ adminPromoCaption: (e.target as HTMLTextAreaElement).value })}
          />
        </Field>
      </div>

      <div class="card stack-sm">
        <strong>{t.referralSectionTitle}</strong>
        <p class="muted">{t.referralSectionDesc}</p>

        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={cfg.referralTwoMessageMode}
            onChange={(e) => update({ referralTwoMessageMode: (e.target as HTMLInputElement).checked })}
          />
          <span>{t.twoMsgToggleLabel}</span>
        </label>

        <div class="metrics-grid">
          <Field label={t.referralBannerLabel}>
            <select
              class="select"
              value={cfg.referralBannerId}
              onChange={(e) =>
                update({
                  referralBannerId: (e.target as HTMLSelectElement).value as PromoBannersConfig['referralBannerId'],
                })
              }
            >
              <option value="same">{t.sameAsActiveOption}</option>
              {banners.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t.forwardBtnLabel}>
            <input
              class="input"
              value={cfg.referralForwardButtonLabel}
              onInput={(e) => update({ referralForwardButtonLabel: (e.target as HTMLInputElement).value })}
            />
          </Field>
        </div>

        <Field label={t.statsTemplateLabel}>
          <textarea
            class="textarea"
            rows={5}
            value={cfg.referralStatsTemplate}
            onInput={(e) => update({ referralStatsTemplate: (e.target as HTMLTextAreaElement).value })}
          />
        </Field>
        <span class="muted">
          {t.statsVarsHint} <code>{'{percent}'}</code>, <code>{'{invitedCount}'}</code>, <code>{'{totalCommission}'}</code>, <code>{'{currency}'}</code>, <code>{'{link}'}</code>
        </span>

        <Field label={t.forwardCaptionLabel}>
          <textarea
            class="textarea"
            rows={4}
            value={cfg.referralForwardCaption}
            onInput={(e) => update({ referralForwardCaption: (e.target as HTMLTextAreaElement).value })}
          />
        </Field>
        <span class="muted">{t.forwardVarsHint}</span>

        <div class="metrics-grid" style={{ alignItems: 'start' }}>
          <div class="stack-xs">
            <strong class="muted">{t.previewTopLabel}</strong>
            <div class="html-preview-bubble" style={{ whiteSpace: 'pre-wrap' }}>{previewStats}</div>
          </div>
          <div class="stack-xs">
            <strong class="muted">{t.previewBottomLabel}</strong>
            <div
              class="card stack-xs"
              style={{ padding: '10px', border: '1px solid var(--border, rgba(148,163,184,0.28))' }}
            >
              <img
                src={`/api/admin/banners/${encodeURIComponent(activeReferralImgId)}/image?t=${cacheBust}`}
                alt={t.previewBottomLabel}
                style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: '8px' }}
              />
              <div style={{ whiteSpace: 'pre-wrap', fontSize: '13px', lineHeight: '1.6' }}>
                {previewForward}
              </div>
              {cfg.referralForwardButtonLabel.trim() && (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    background: 'rgba(37,99,235,0.12)',
                    color: 'var(--accent, #2563eb)',
                    fontWeight: 600,
                    fontSize: '13px',
                  }}
                >
                  {cfg.referralForwardButtonLabel.trim()}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
