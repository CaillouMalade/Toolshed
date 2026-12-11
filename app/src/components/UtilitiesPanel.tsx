// The Utilities panel (v0.5): the tools that need no song, apart from the songs. The top bar's
// Utilities button opens it at any time. It holds the steady metronome and the tuner, one above
// the other, and whatever is open (the start screen, a run, the mixer) keeps working beside it:
// the metronome can click while a song is looked at or played.
//
// Docked (utilities-v2, 2026-12-11): on the desktop it is a column on the right edge of the
// window, full height, and the app beside it narrows to make room (`--utilities-dock` on the root
// element sets `.app`'s margin; the app's layout rules are container queries on `.app`, so they
// follow its width, not the window's): nothing of the app is hidden. Its inner edge is a
// separator: dragged, or moved with the arrow keys, between 260 px and half the window, never
// leaving the app under 360 px (utilitiesDock.ts); a double-click puts it back to 336 px. The
// width is kept like the other interface preferences (prefs.ts). It slides in and out, unless
// the system asks for reduced motion. Where it cannot dock (utilitiesDock.ts: a window under
// 620 px, a webview without container queries) it is the drawer it was in v0.5: between the
// top bar and the player bar, over the page.
//
// The button, the X and Esc close it, and the focus goes back to the button. Closing stops the
// metronome, the tuner (which lets the microphone go) and a reference note at once, while it
// slides out; starting the tuner stops the metronome, which it would hear.
// On Android (v0.5.0-beta.3, `phone`): the drawer on the Fold's inner screen; on a phone
// held upright, a sheet from the bottom over a dimmed page (mobile/phone.css), which a tap on the
// page closes, and Android's back closes before anything else (App.tsx). The app going to the
// background (the home screen, another app, the screen turned off) stops the metronome and lets
// the microphone go: nothing clicks or listens out of sight.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { steadyMetronome } from "../metronome/steady";
import { readUtilitiesWidth, writeUtilitiesWidth } from "../prefs";
import { referencePlayer } from "../tuner/reference";
import { Icon } from "./Icon";
import { SteadyMetronomeControl } from "./SteadyMetronome";
import { TunerControl } from "./TunerControl";
import { clampWidth, dockMode, dragWidth, keyWidth, maxWidth, MIN_WIDTH } from "./utilitiesDock";

/** How long it takes to slide in or out (styles.css, --utilities-slide). */
export const UTILITIES_SLIDE_MS = 220;

interface Props {
  /** False while it slides out after being closed (App.tsx keeps it a moment longer). */
  open?: boolean;
  /** A track is playing: pressing play stops the tuner. */
  playing: boolean;
  /** The tuner is about to listen: pause the track. */
  onListen: () => void;
  onClose: () => void;
  /** The Android app: the dimmed page behind the phone's sheet, and stop when hidden. */
  phone?: boolean;
}

/** Where the drawer fits when it is over the page: under the top bar, over the player bar. */
function useOverDock(on: boolean): CSSProperties {
  const [dock, setDock] = useState({ top: 0, bottom: 0 });
  useLayoutEffect(() => {
    if (!on) return;
    const measure = () => {
      // The phone's top bar scrolls away with the page: then the drawer starts at the top.
      const top = Math.max(0, Math.round(document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0));
      const bar = document.querySelector(".player-bar");
      const bottom = bar ? Math.round(window.innerHeight - bar.getBoundingClientRect().top) : 0;
      setDock((d) => (d.top === top && d.bottom === bottom ? d : { top, bottom: Math.max(0, bottom) }));
    };
    measure();
    // The top bar wraps on a narrow window; the player bar comes and goes with a track.
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const e of [document.querySelector(".topbar"), document.querySelector(".app")]) if (e && watch) watch.observe(e);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true });
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
    };
  }, [on]);
  return on ? { top: dock.top, bottom: dock.bottom } : {};
}

/** The window's width without its scrollbar: what the app and the panel share. */
function useWindowWidth(): number {
  const read = () => (typeof document === "undefined" ? 1440 : document.documentElement.clientWidth || window.innerWidth);
  const [width, setWidth] = useState(read);
  useEffect(() => {
    const update = () => setWidth(read());
    update();
    window.addEventListener("resize", update);
    // The page's scrollbar coming or going changes it too, with no resize event.
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    watch?.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", update);
      watch?.disconnect();
    };
  }, []);
  return width;
}

const containerQueries = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("container-type: inline-size");

/** The page is out of sight (the app in the background, the screen off), watched while `on`. */
function useHidden(on: boolean): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!on) return;
    const check = () => setHidden(document.visibilityState === "hidden");
    const gone = () => setHidden(true);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pagehide", gone);
    window.addEventListener("pageshow", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pagehide", gone);
      window.removeEventListener("pageshow", check);
    };
  }, [on]);
  return on && hidden;
}

export function UtilitiesPanel({ open = true, playing, onListen, onClose, phone = false }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const windowWidth = useWindowWidth();
  const docked = dockMode(windowWidth, { phone, containerQueries: containerQueries() }) === "docked";
  const overDock = useOverDock(!docked);
  const hidden = useHidden(phone);
  // The width wanted (saved, dragged, keyed; null for the default) and the width shown.
  const [wanted, setWanted] = useState<number | null>(readUtilitiesWidth);
  const width = clampWidth(wanted, windowWidth);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ x: number; width: number; frame: number } | null>(null);

  // Out of sight: the metronome and a reference note stop and their audio output is let go; the
  // tuner stops (below).
  useEffect(() => {
    if (!hidden) return;
    steadyMetronome().sleep();
    referencePlayer().sleep();
  }, [hidden]);
  // Closed: the metronome stops at once, not when the panel has slid away (the tuner and a
  // reference note stop through `playing`, below).
  useEffect(() => {
    if (!open) steadyMetronome().stop();
  }, [open]);
  // Opened with the button: the focus moves into the panel, at its heading.
  useEffect(() => {
    if (open) heading.current?.focus({ preventScroll: true });
  }, [open]);

  // Docked and open: the app beside it narrows by its width (styles.css, .app). It slides when
  // the panel opens or closes (data-utilities-sliding); a drag, a key or the window follow at once.
  const wasOpen = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (wasOpen.current !== open) {
      wasOpen.current = open;
      root.dataset.utilitiesSliding = "";
      const id = window.setTimeout(() => delete root.dataset.utilitiesSliding, UTILITIES_SLIDE_MS + 50);
      root.style.setProperty("--utilities-dock", docked && open ? `${width}px` : "0px");
      return () => window.clearTimeout(id);
    }
    root.style.setProperty("--utilities-dock", docked && open ? `${width}px` : "0px");
  }, [docked, open, width]);
  useLayoutEffect(
    () => () => {
      document.documentElement.style.removeProperty("--utilities-dock");
      delete document.documentElement.dataset.utilitiesSliding;
    },
    [],
  );
  // While its edge is dragged nothing slides: the app follows the pointer.
  useLayoutEffect(() => {
    if (!resizing) return;
    document.documentElement.dataset.utilitiesResizing = "";
    return () => {
      delete document.documentElement.dataset.utilitiesResizing;
    };
  }, [resizing]);

  const keep = (w: number | null) => {
    setWanted(w);
    writeUtilitiesWidth(w);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, width, frame: 0 };
    setResizing(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const x = e.clientX;
    // One layout per frame, however fast the pointer reports.
    cancelAnimationFrame(d.frame);
    d.frame = requestAnimationFrame(() => setWanted(dragWidth(d.width, d.x, x, windowWidth)));
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(d.frame);
    drag.current = null;
    setResizing(false);
    keep(dragWidth(d.width, d.x, e.clientX, windowWidth));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = keyWidth(e.key, e.shiftKey, width, windowWidth);
    if (next === null) return;
    e.preventDefault();
    keep(next);
  };

  const style: CSSProperties = phone ? overDock : { ...overDock, width: docked ? width : `min(${width}px, 100vw)` };
  return (
    <>
      {phone && open && <div className="utilities-scrim" aria-hidden onClick={onClose} data-testid="utilities-scrim" />}
      <aside
        id="utilities-panel"
        className="utilities-panel"
        aria-labelledby="utilities-title"
        data-testid="utilities-panel"
        data-dock={docked ? "docked" : "over"}
        data-state={open ? "open" : "closing"}
        inert={!open || undefined}
        style={style}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented) {
            e.preventDefault();
            onClose();
          }
        }}
      >
        {docked && (
          <div
            className="utilities-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Utilities"
            aria-controls="utilities-panel"
            aria-valuenow={width}
            aria-valuemin={MIN_WIDTH}
            aria-valuemax={maxWidth(windowWidth)}
            aria-valuetext={`${width} pixels wide`}
            tabIndex={0}
            data-resizing={resizing || undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={onKeyDown}
            onDoubleClick={() => keep(null)}
            data-testid="utilities-resize"
          />
        )}
        <div className="utilities-scroll">
          <div className="utilities-head">
            <h2 id="utilities-title" tabIndex={-1} ref={heading}>
              Utilities
            </h2>
            <button type="button" className="btn btn-icon btn-sm btn-ghost" aria-label="Close Utilities" title="Close (Esc)" onClick={onClose} data-testid="utilities-close">
              <Icon name="close" size={18} />
            </button>
          </div>
          <section className="utility" aria-labelledby="metronome-title">
            <h3 id="metronome-title">Metronome</h3>
            <SteadyMetronomeControl labelledBy="metronome-title" />
          </section>
          <section className="utility" aria-labelledby="tuner-title">
            <h3 id="tuner-title">Tuner</h3>
            <TunerControl
              playing={playing || hidden || !open}
              label="Listen"
              onListen={() => {
                steadyMetronome().stop();
                onListen();
              }}
            />
          </section>
        </div>
      </aside>
    </>
  );
}
