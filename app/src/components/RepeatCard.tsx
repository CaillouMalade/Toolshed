// "Play a part on repeat" (v0.4.1): the song's sections, under Utilities (Practice until v0.4.1) in the left column,
// folded behind one button. Open, it shows the same section pills Play along showed above the
// chords until v0.4.0: a click plays from a section, its loop button repeats it (the player
// bar's A-B loop, so [ ] and L keep working on it). Whether it is open is kept for the session.

import { memo, useId } from "react";
import type { LoopState } from "../mixer/practice";
import type { Playhead } from "../playhead";
import type { Section } from "../playalong/types";
import { loopLabel, runningKept, type KeptLoop } from "../practiceMemory";
import { SectionsBar } from "./PlayAlong";
import { Icon } from "./Icon";

const OPEN_KEY = "musicEncoder.repeatOpen";

/** Whether the card was left open in this session (closed by default). */
export function readRepeatOpen(): boolean {
  try {
    return window.sessionStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeRepeatOpen(open: boolean): void {
  try {
    window.sessionStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Not kept: the app's own state still holds it until the window closes.
  }
}

export const RepeatCard = memo(function RepeatCard({
  sections,
  playhead,
  onSeek,
  loop,
  onLoop,
  open,
  onOpen,
  kept,
}: {
  sections: (Section & { name: string })[];
  playhead: Playhead;
  onSeek: (t: number) => void;
  loop: LoopState;
  onLoop: (start: number, end: number) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Practice memory (a prototype behind a flag): the loops kept on this track. */
  kept?: { loops: readonly KeptLoop[]; onLoop: (loop: KeptLoop) => void; onRemove: (index: number) => void };
}) {
  const id = useId();
  const keptLoops = kept?.loops ?? [];
  if (sections.length === 0 && keptLoops.length === 0) return null;
  return (
    <section className={`sketch card repeat-card${open ? " repeat-open" : ""}`} aria-labelledby={`${id}-title`} data-testid="repeat-card">
      <h2 className="repeat-heading" id={`${id}-title`}>
        <button type="button" className="repeat-toggle" aria-expanded={open} aria-controls={`${id}-body`} data-testid="repeat-toggle" onClick={() => onOpen(!open)}>
          <Icon name="loop" size={20} />
          <span>Play a part on repeat</span>
          <Icon name="pointer" size={18} className="repeat-caret" />
        </button>
      </h2>
      <div id={`${id}-body`} hidden={!open}>
        {sections.length > 0 && <SectionsBar sections={sections} playhead={playhead} onSeek={onSeek} loop={loop} onLoop={onLoop} />}
        {kept && keptLoops.length > 0 && <KeptLoops loops={keptLoops} loop={loop} onSeek={onSeek} onLoop={kept.onLoop} onRemove={kept.onRemove} />}
      </div>
    </section>
  );
});

/** The kept loops, as pills after the sections: their times, their speed when not 1.00x, loop and remove. */
function KeptLoops({
  loops,
  loop,
  onSeek,
  onLoop,
  onRemove,
}: {
  loops: readonly KeptLoop[];
  loop: LoopState;
  onSeek: (t: number) => void;
  onLoop: (loop: KeptLoop) => void;
  onRemove: (index: number) => void;
}) {
  const running = runningKept(loops, loop);
  return (
    <ol className="section-list repeat-kept" aria-label="Kept loops" data-testid="kept-loops">
      {loops.map((l, i) => {
        const label = loopLabel(l);
        const on = i === running;
        return (
          <li key={`${l.start}-${l.end}`} className="section-item">
            <button type="button" className="section-go" onClick={() => onSeek(l.start)}>
              <span className="section-name">{label}</span>
              {l.speed !== 1 && <span className="seek-time">{l.speed.toFixed(2)}x</span>}
            </button>
            <button
              type="button"
              className={`btn btn-icon btn-ghost btn-sm section-loop${on ? " on" : ""}`}
              aria-pressed={on}
              aria-label={`Loop ${label}`}
              title={on ? `Stop looping ${label}` : `Loop ${label}`}
              onClick={() => onLoop(l)}
            >
              <Icon name="loop" size={16} />
            </button>
            <button type="button" className="btn btn-icon btn-ghost btn-sm section-loop" aria-label="Remove this loop" title="Remove this loop" onClick={() => onRemove(i)}>
              <Icon name="close" size={16} />
            </button>
          </li>
        );
      })}
    </ol>
  );
}
