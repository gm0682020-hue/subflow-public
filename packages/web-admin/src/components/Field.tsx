import type { ComponentChildren } from 'preact';
import { HelpTip } from './HelpTip.js';

export function Field(props: { label: string; tip?: string; children: ComponentChildren }) {
  return (
    <div class="field-group">
      <label class="field-label muted">
        <span>{props.label}</span>
        {props.tip && <HelpTip text={props.tip} />}
      </label>
      {props.children}
    </div>
  );
}

export function fmtNum(n: number, locale?: string): string {
  return new Intl.NumberFormat(locale).format(n);
}

export function fmtTime(ts: number | null | undefined, locale?: string): string {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return String(ts);
  }
}

export function normalizeDigitsInput(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x06f0 && code <= 0x06f9) {
      out += String(code - 0x06f0);
    } else if (code >= 0x0660 && code <= 0x0669) {
      out += String(code - 0x0660);
    } else if (code === 0x066c || raw[i] === ',' || raw[i] === '_' || /\s/.test(raw[i]!)) {
      continue;
    } else {
      out += raw[i];
    }
  }
  return out;
}
