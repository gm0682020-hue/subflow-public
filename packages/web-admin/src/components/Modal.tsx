import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';

export function Modal(props: {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel: string;
  wide?: boolean;
  children: ComponentChildren;
}) {
  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        props.onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [props.open, props.onClose]);

  if (!props.open) return null;

  return (
    <div
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          props.onClose();
        }
      }}
    >
      <div class={`modal-panel ${props.wide ? 'modal-panel-wide' : ''}`}>
        <div class="modal-header">
          <strong class="min-w-0">{props.title}</strong>
          <button type="button" class="btn btn-sm" onClick={props.onClose}>
            {props.closeLabel}
          </button>
        </div>
        <div class="modal-body">{props.children}</div>
      </div>
    </div>
  );
}
