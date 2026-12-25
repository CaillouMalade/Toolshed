// "Play a part on repeat" (v0.4.1): the song's sections, under Utilities (Practice until v0.4.1) in the left column,
// folded behind one button. Open, it shows the same section pills Play along showed above the
// chords until v0.4.0: a click plays from a section, its loop button repeats it (the player
// bar's A-B loop, so [ ] and L keep working on it). Whether it is open is kept for the session.

import { memo, useId, useState } from "react";
import type { LoopState } from "../mixer/practice";
import type { Playhead } from "../playhead";
import type { Section } from "../playalong/types";
import { loopLabel, runningKept, type KeptLoop } from "../practiceMemory";
import { drillFor, newDrill, sameLoop } from "../drills";
import type { Drill } from "../mixer/drill";
import type { ActiveDrill } from "../state";
import { DrillPanel } from "./DrillPanel";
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

export interface KeptControl {
  loops: readonly KeptLoop[];
  onLoop: (loop: KeptLoop) => void;
  onRemove: (index: number) => void;
  /** The loop just removed, while it can still be brought back. */
  removed?: KeptLoop | null;
  onUndo?: () => void;
  /** "Build up speed" on a kept loop (absent on a phone). */
  drill?: {
    drills: readonly Drill[];
    active: ActiveDrill | null;
    hasBeats: boolean;
    clicksOff: boolean;
    onStart: (drill: Drill) => void;
    onStop: () => void;
    onChange: (drill: Drill) => void;
  };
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
  kept?: KeptControl;
}) {
  const id = useId();
  const keptLoops = kept?.loops ?? [];
  const removed = kept?.removed ?? null;
  if (sections.length === 0 && keptLoops.length === 0 && !removed) return null;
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
        {kept && keptLoops.length > 0 && <KeptLoops {...kept} loop={loop} onSeek={onSeek} />}
        {kept && (
          <div role="status" data-testid="loop-removed">
            {removed && (
              <span className="repeat-removed">
                {loopLabel(removed)} removed
                <button type="button" className="btn btn-sm" data-testid="loop-undo" onClick={kept.onUndo}>
                  Undo
                </button>
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
});

/** The kept loops, as pills after the sections: their times, their speed when not 1.00x, loop,
 * build up speed (its settings open under the list) and remove. */
function KeptLoops({
  loops,
  loop,
  onSeek,
  onLoop,
  onRemove,
  drill,
}: KeptControl & {
  loop: LoopState;
  onSeek: (t: number) => void;
}) {
  const running = runningKept(loops, loop);
  const panelId = useId();
  const [openFor, setOpenFor] = useState<KeptLoop | null>(null);
  const opened = openFor && loops.find((l) => sameLoop(l, openFor.start, openFor.end));
  const climbed = drill?.active?.drill;
  return (
    <>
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
            {drill && (
              <button
                type="button"
                className={`btn btn-icon btn-ghost btn-sm section-loop${l === opened ? " on" : ""}`}
                aria-expanded={l === opened}
                aria-controls={l === opened ? panelId : undefined}
                aria-label={`Build up speed, ${label}`}
                title={`Build up speed, ${label}`}
                onClick={() => setOpenFor(l === opened ? null : l)}
              >
                <Icon name="build" size={16} />
              </button>
            )}
            <button type="button" className="btn btn-icon btn-ghost btn-sm section-loop" aria-label="Remove this loop" title="Remove this loop" onClick={() => onRemove(i)}>
              <Icon name="close" size={16} />
            </button>
          </li>
        );
      })}
    </ol>
      {drill && opened && (
        <DrillPanel
          key={`${opened.start}-${opened.end}`}
          id={panelId}
          label={loopLabel(opened)}
          drill={drillFor(drill.drills, opened.start, opened.end) ?? newDrill(opened.start, opened.end, opened.speed, drill.drills)}
          running={climbed !== undefined && sameLoop(climbed, opened.start, opened.end)}
          hasBeats={drill.hasBeats}
          clicksOff={drill.clicksOff}
          onStart={drill.onStart}
          onStop={drill.onStop}
          onChange={drill.onChange}
        />
      )}
    </>
  );
}
