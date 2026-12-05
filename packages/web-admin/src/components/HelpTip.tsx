import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

export function HelpTip(props: { text: string }) {
  const [open, setOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const [flipUp, setFlipUp] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !popRef.current) return;
    const popRect = popRef.current.getBoundingClientRect();
    if (popRect.left < 8 || popRect.right > window.innerWidth - 8) {
      setAlignEnd((prev) => !prev);
    }
    if (popRect.bottom > window.innerHeight - 8 && wrapRef.current.getBoundingClientRect().top > popRect.height + 16) {
      setFlipUp(true);
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      setAlignEnd(false);
      setFlipUp(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDocClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDocClick);
    };
  }, [open]);

  return (
    <span class="help-wrap" ref={wrapRef}>
      <button
        type="button"
        class="help-btn"
        aria-expanded={open}
        aria-label="?"
        onClick={() => setOpen((v) => !v)}
      >
        ?
      </button>
      {open && (
        <span
          ref={popRef}
          role="tooltip"
          class={`help-popover ${alignEnd ? 'help-align-end' : ''} ${flipUp ? 'help-flip-up' : ''}`}
        >
          {props.text}
        </span>
      )}
    </span>
  );
}
