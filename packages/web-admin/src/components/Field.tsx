import type { ComponentChildren } from 'preact';
import { HelpTip } from './HelpTip.js';

export function Field(props: { label: string; tip?: string; children: ComponentChildren }) {
  return (
    <div class="field-group">
      <label class="field-label">
        <span>{props.label}</span>
        {props.tip && <HelpTip text={props.tip} />}
      </label>
      {props.children}
    </div>
  );
}

export function fmtNum(n: number, locale?: string): string {
  const safe = Number.isFinite(n) ? n : 0;
  return new Intl.NumberFormat(locale || undefined).format(safe);
}

export function fmtPercent(pct: number, locale?: string, decimals = 1): string {
  const safe = Number.isFinite(pct) ? pct : 0;
  return new Intl.NumberFormat(locale || undefined, {
    style: 'percent',
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(safe / 100);
}

export function fmtCompactNum(
  n: number,
  locale?: string,
  units?: { k?: string; m?: string },
): string {
  const safe = Number.isFinite(n) ? n : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    const val = Number((abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2));
    const formatted = new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 2 }).format(val);
    return `${sign}${formatted} ${units?.m ?? 'M'}`;
  }
  if (abs >= 1_000) {
    const val = Number((abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1));
    const formatted = new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 1 }).format(val);
    return `${sign}${formatted} ${units?.k ?? 'K'}`;
  }
  return new Intl.NumberFormat(locale || undefined).format(safe);
}

export function fmtGb(bytes: number, locale?: string, unitLabel = 'GB'): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes / 1024 ** 3 : 0;
  const formatted = new Intl.NumberFormat(locale || undefined, {
    maximumFractionDigits: 2,
  }).format(Number(safe.toFixed(2)));
  return `${formatted} ${unitLabel}`;
}

export function fmtTime(ts: number | null | undefined, locale?: string): string {
  if (!ts) return '-';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

export function normalizeDigitsInput(raw: string): string {
  return raw
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function UserLink(props: {
  userId: number;
  username?: string | null;
  firstName?: string | null;
  onOpen?: (userId: number) => void;
}) {
  const label = props.username
    ? `@${props.username}`
    : props.firstName
      ? props.firstName
      : `#${props.userId}`;
  if (!props.onOpen) {
    return <span class="num">{label} (#{props.userId})</span>;
  }
  return (
    <button
      type="button"
      class="user-link-btn"
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen?.(props.userId);
      }}
    >
      <span>{label}</span>
      <span class="num muted">#{props.userId}</span>
    </button>
  );
}
