// The Utilities panel (v0.5): the tools that need no song, apart from the songs. The top bar's
// Utilities button opens it at any time; it is a narrow drawer docked to the right edge of the
// window, between the top bar and the player bar, over whatever is open (the start screen, a run,
// the mixer), which stays as it is and keeps working: the metronome can click while a song is
// looked at or played. It holds the steady metronome and the tuner, one above the other.
// The button, the X and Esc close it, and the focus goes back to the button. Closing stops both
// (the metronome when its controls go, steady.ts; the tuner lets the microphone go when it
// unmounts, useTuner.ts); starting the tuner stops the metronome, which it would hear.
// On Android (v0.5.0-beta.3, `phone`): the same drawer on the Fold's inner screen; on a phone
// held upright, a sheet from the bottom over a dimmed page (mobile/phone.css), which a tap on the
// page closes, and Android's back closes before anything else (App.tsx). The app going to the
// background (the home screen, another app, the screen turned off) stops the metronome and lets
// the microphone go: nothing clicks or listens out of sight.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { steadyMetronome } from "../metronome/steady";
import { Icon } from "./Icon";
import { SteadyMetronomeControl } from "./SteadyMetronome";
import { TunerControl } from "./TunerControl";

interface Props {
  /** A track is playing: pressing play stops the tuner. */
  playing: boolean;
  /** The tuner is about to listen: pause the track. */
  onListen: () => void;
  onClose: () => void;
  /** The Android app: the dimmed page behind the phone's sheet, and stop when hidden. */
  phone?: boolean;
}

/** Where the drawer fits: under the top bar, over the player bar when there is one. */
function useDock(): CSSProperties {
  const [dock, setDock] = useState({ top: 0, bottom: 0 });
  useLayoutEffect(() => {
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
  }, []);
  return { top: dock.top, bottom: dock.bottom };
}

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

export function UtilitiesPanel({ playing, onListen, onClose, phone = false }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const dock = useDock();
  const hidden = useHidden(phone);
  // Out of sight: the metronome stops and its audio output is let go; the tuner stops (below).
  useEffect(() => {
    if (hidden) steadyMetronome().sleep();
  }, [hidden]);
  // Opened with the button: the focus moves into the panel, at its heading.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <>
      {phone && <div className="utilities-scrim" aria-hidden onClick={onClose} data-testid="utilities-scrim" />}
      <aside
        id="utilities-panel"
        className="utilities-panel"
        aria-labelledby="utilities-title"
        data-testid="utilities-panel"
        style={dock}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented) {
            e.preventDefault();
            onClose();
          }
        }}
      >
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
            playing={playing || hidden}
            label="Listen"
            onListen={() => {
              steadyMetronome().stop();
              onListen();
            }}
          />
        </section>
      </aside>
    </>
  );
}
