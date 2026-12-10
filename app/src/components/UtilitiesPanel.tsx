// The Utilities panel (v0.5): the tools that need no song, apart from the songs. The top bar's
// Utilities button opens it at any time; it is a narrow drawer docked to the right edge of the
// window, between the top bar and the player bar, over whatever is open (the start screen, a run,
// the mixer), which stays as it is and keeps working: the metronome can click while a song is
// looked at or played. It holds the steady metronome and the tuner, one above the other.
// The button, the X and Esc close it, and the focus goes back to the button. Closing stops both
// (the metronome when its controls go, steady.ts; the tuner lets the microphone go when it
// unmounts, useTuner.ts); starting the tuner stops the metronome, which it would hear.
// Not on the phone.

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
}

/** Where the drawer fits: under the top bar, over the player bar when there is one. */
function useDock(): CSSProperties {
  const [dock, setDock] = useState({ top: 0, bottom: 0 });
  useLayoutEffect(() => {
    const measure = () => {
      const top = Math.round(document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0);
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

export function UtilitiesPanel({ playing, onListen, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const dock = useDock();
  // Opened with the button: the focus moves into the panel, at its heading.
  useEffect(() => heading.current?.focus(), []);
  return (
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
          playing={playing}
          label="Listen"
          onListen={() => {
            steadyMetronome().stop();
            onListen();
          }}
        />
      </section>
    </aside>
  );
}
