import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export function Button(props: {
  children: ComponentChildren;
  onClick?: () => void;
  primary?: boolean;
  small?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit';
}) {
  const cls = [
    'btn',
    props.primary ? 'btn-primary' : '',
    props.small ? 'btn-sm' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      type={props.type ?? 'button'}
      class={cls}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

export function Card(props: { children: ComponentChildren }) {
  return <section class="card">{props.children}</section>;
}

export function CopyField(props: {
  value: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div class="row-between copy-box">
      <bdi dir="ltr" class="ltr-code copy-text">
        {props.value}
      </bdi>
      <Button small onClick={handleCopy}>
        {copied ? props.copiedLabel : props.copyLabel}
      </Button>
    </div>
  );
}

export function QrModal(props: {
  svg: string;
  url: string;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <div class="modal-backdrop" onClick={props.onClose}>
      <div class="modal-box" onClick={(e) => e.stopPropagation()}>
        <div
          class="qr-frame"
          dangerouslySetInnerHTML={{ __html: props.svg }}
        />
        <bdi dir="ltr" class="ltr-code qr-url">
          {props.url}
        </bdi>
        <Button primary onClick={props.onClose}>
          {props.closeLabel}
        </Button>
      </div>
    </div>
  );
}

export function formatFaNumber(n: number, locale?: string): string {
  return new Intl.NumberFormat(locale).format(n);
}

export function formatJalali(ms: number, locale?: string): string {
  const calLocale = locale ? `${locale}-u-ca-persian` : undefined;
  return new Intl.DateTimeFormat(calLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}
