// "Play a part on repeat" (v0.4.1): the song's sections, under Practice in the left column,
// folded behind one button. Open, it shows the same section pills Play along showed above the
// chords until v0.4.0: a click plays from a section, its loop button repeats it (the player
// bar's A-B loop, so [ ] and L keep working on it). Whether it is open is kept for the session.

import { memo, useId } from "react";
import type { LoopState } from "../mixer/practice";
import type { Playhead } from "../playhead";
import type { Section } from "../playalong/types";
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
}: {
  sections: (Section & { name: string })[];
  playhead: Playhead;
  onSeek: (t: number) => void;
  loop: LoopState;
  onLoop: (start: number, end: number) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const id = useId();
  if (sections.length === 0) return null;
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
        <p className="hint">Click a part to play from it. Its loop button repeats it until you press it again.</p>
        <SectionsBar sections={sections} playhead={playhead} onSeek={onSeek} loop={loop} onLoop={onLoop} />
      </div>
    </section>
  );
});
