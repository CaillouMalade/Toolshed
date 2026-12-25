// The keyboard shortcuts of the player and the mixer, behind a small round "?" at the top right
// of the window (v0.3.2; in v0.3 it sat in the Practice card's corner).

import { useEffect, useId, useRef, useState } from "react";
import { DRILL_HELP, KEEP_HELP, SHORTCUT_HELP } from "../mixer/shortcuts";
import { readPracticeMemory } from "../prefs";
import { isMac } from "../zoom";

/**
 * A small "?" that shows the keyboard shortcuts under it. A disclosure, not a tooltip: it stays
 * until closed (Escape, the button again, a click elsewhere, or the focus moving on), so it can
 * be read.
 */
export function ShortcutsHelp() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape from anywhere: a click on "?" does not focus it in every web view (WebKit), so
    // the focus may not be inside to hear the key.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      if (wrap.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div
      className="shortcuts-help"
      ref={wrap}
      // Tabbing out closes it: open, it covers what the focus goes to next.
      onBlur={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="btn btn-icon btn-sm help-toggle"
        aria-expanded={open}
        aria-controls={id}
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts"
        onClick={() => setOpen((o) => !o)}
      >
        ?
      </button>
      <div id={id} className="sketch shortcuts-pop" hidden={!open}>
        <p className="label">Keyboard shortcuts</p>
        <dl className="shortcut-help">
          {[...SHORTCUT_HELP, ...(readPracticeMemory() ? [KEEP_HELP, DRILL_HELP] : []), { keys: `${isMac() ? "Cmd" : "Ctrl"} − + 0`, action: "interface smaller / larger / 100%" }].map((s) => (
            <div key={s.keys}>
              <dt>
                <kbd>{s.keys}</kbd>
              </dt>
              <dd>{s.action}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
