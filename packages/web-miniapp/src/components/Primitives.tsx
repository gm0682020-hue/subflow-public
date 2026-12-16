import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export function triggerHaptic(kind: 'light' | 'success' | 'warning' | 'error' = 'light'): void {
  try {
    const tg = (window as unknown as {
      Telegram?: {
        WebApp?: {
          HapticFeedback?: {
            impactOccurred?: (style: 'light' | 'medium' | 'heavy') => void;
            notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
          };
        };
      };
    }).Telegram?.WebApp?.HapticFeedback;
    if (!tg) return;
    if (kind === 'light') tg.impactOccurred?.('light');
    else tg.notificationOccurred?.(kind);
  } catch {
    // Ignore haptic unavailability on non-mobile clients
  }
}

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
      triggerHaptic('light');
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

export function NativeDialog(props: {
  open: boolean;
  onClose: () => void;
  center?: boolean;
  children: ComponentChildren;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (props.open && !el.open) {
      el.showModal?.();
    } else if (!props.open && el.open) {
      el.close?.();
    }
  }, [props.open]);

  if (!props.open) return null;

  return (
    <dialog
      ref={dialogRef}
      class="native-dialog"
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      onClick={(e) => {
        const el = dialogRef.current;
        if (!el || e.target !== el) return;
        const rect = el.getBoundingClientRect();
        const outside =
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom;
        if (outside) {
          props.onClose();
        }
      }}
    >
      <div class={`dialog-inner${props.center ? ' dialog-inner-center' : ''}`}>
        {props.children}
      </div>
    </dialog>
  );
}

export function QrModal(props: {
  svg: string;
  url: string;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <NativeDialog open center onClose={props.onClose}>
      <div class="qr-frame" dangerouslySetInnerHTML={{ __html: props.svg }} />
      <bdi dir="ltr" class="ltr-code qr-url">
        {props.url}
      </bdi>
      <Button primary onClick={props.onClose}>
        {props.closeLabel}
      </Button>
    </NativeDialog>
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
