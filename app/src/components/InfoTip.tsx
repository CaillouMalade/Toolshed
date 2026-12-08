// A small (i) button that shows a note beside it (from PlayAlong.tsx, v0.4.1: also where a
// line of text used to sit under a heading or a control, so the page stays plain).

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

/** A small (i) button that shows a note beside it: open on click, closed on Escape or a click elsewhere. */
export function InfoTip({ label, children, defaultOpen = false, testId }: { label: string; children: string; defaultOpen?: boolean; testId?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  // Placed against the window, not the button's box: a dialog's scroller or a card would cut it.
  // Below the button, or above when there is no room below, and never past the window's edges.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const b = button.current?.getBoundingClientRect();
      const p = pop.current;
      if (!b || !p) return;
      const m = 8;
      const left = Math.max(m, Math.min(b.left, window.innerWidth - p.offsetWidth - m));
      const below = b.bottom + m;
      const above = b.top - m - p.offsetHeight;
      setAt({ top: below + p.offsetHeight > window.innerHeight - m && above >= m ? above : below, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  return (
    <span className="info-tip" ref={box} data-testid={testId}>
      <button ref={button} type="button" className="btn btn-icon btn-ghost btn-sm" aria-label={label} aria-expanded={open} aria-controls={id} title={children} onClick={() => setOpen((o) => !o)}>
        <Icon name="info" size={18} />
      </button>
      <span
        ref={pop}
        id={id}
        className="sketch info-tip-pop"
        role="note"
        hidden={!open}
        style={open && at ? { position: "fixed", insetBlockStart: at.top, insetInlineStart: at.left } : undefined}
      >
        {children}
      </span>
    </span>
  );
}
