// The Practice card, under About in the left column: Keep pitch, Transpose, Count-in and the
// Metronome, the tools for playing along. Play, the speed and the A-B loop are in the player bar,
// always in view. The keyboard shortcuts are behind a small "?" (they took two lines in the mixer).

import { memo, useEffect, useId, useRef, useState, type Dispatch } from "react";
import { COUNT_IN_BEATS, countInBeatSeconds, displaySemitones, MAX_SEMITONES, MIN_SEMITONES, semitoneWords } from "../mixer/practice";
import { SHORTCUT_HELP } from "../mixer/shortcuts";
import type { Action, MixerState } from "../state";
import { Icon } from "./Icon";

interface Props {
  mixer: Pick<MixerState, "keepPitch" | "transpose" | "countIn" | "metronome">;
  dispatch: Dispatch<Action>;
  /** The pitch corrector started (else keep pitch and transpose cannot work). */
  pitchCorrectionAvailable: boolean;
  /** The track's tempo, for the count-in (null = not found). */
  tempoBpm: number | null;
  /** The track has beat times, for the metronome. */
  hasBeats: boolean;
}

export const PracticeCard = memo(function PracticeCard({ mixer, dispatch, pitchCorrectionAvailable: shifter, tempoBpm, hasBeats }: Props) {
  const canCount = countInBeatSeconds(tempoBpm, 1) !== null;
  return (
    <section className="sketch card practice-card" aria-labelledby="practice-title">
      <div className="practice-head">
        <h2 id="practice-title">Practice</h2>
        <ShortcutsHelp />
      </div>
      <div className="practice">
        <div className="practice-group keep">
          {/* The line saying what the box does sits outside its label: inside, it was read twice. */}
          <span className="check-text">
            <label className="check keep-pitch">
              <input
                type="checkbox"
                checked={mixer.keepPitch && shifter}
                disabled={!shifter}
                aria-describedby={shifter ? "keep-pitch-why" : "shifter-why"}
                onChange={(e) => dispatch({ type: "set_keep_pitch", keepPitch: e.target.checked })}
              />
              Keep pitch
            </label>
            {shifter && (
              <span id="keep-pitch-why" className="check-sub soft">
                {mixer.keepPitch ? "same key at any speed" : "pitch follows the speed"}
              </span>
            )}
          </span>
          {!shifter && (
            <span id="shifter-why" className="soft hint-inline">
              pitch correction could not start, so speed changes the pitch and transpose is off
            </span>
          )}
        </div>

        <div className="practice-group transpose" role="group" aria-labelledby="transpose-label">
          <span id="transpose-label" className="label">
            Transpose
          </span>
          <button
            type="button"
            className="btn btn-icon btn-sm btn-step"
            aria-label="Down a semitone"
            title="Down a semitone"
            disabled={!shifter}
            aria-disabled={mixer.transpose <= MIN_SEMITONES || undefined}
            aria-describedby={shifter ? undefined : "shifter-why"}
            onClick={mixer.transpose <= MIN_SEMITONES ? undefined : () => dispatch({ type: "set_transpose", semitones: mixer.transpose - 1 })}
          >
            <Icon name="minus" size={18} />
          </button>
          {/* An <output> announces its own text when it changes: the words are for the screen
              reader, the number for the eye. */}
          <output className="transpose-value" title="Semitones; double-click to go back to the original key" onDoubleClick={() => dispatch({ type: "set_transpose", semitones: 0 })}>
            <span aria-hidden>{displaySemitones(mixer.transpose)}</span>
            <span className="visually-hidden">
              {mixer.transpose === 0 ? "Original key" : `${mixer.transpose > 0 ? "Up" : "Down"} ${semitoneWords(mixer.transpose)}`}
            </span>
          </output>
          <button
            type="button"
            className="btn btn-icon btn-sm btn-step"
            aria-label="Up a semitone"
            title="Up a semitone"
            disabled={!shifter}
            aria-disabled={mixer.transpose >= MAX_SEMITONES || undefined}
            aria-describedby={shifter ? undefined : "shifter-why"}
            onClick={mixer.transpose >= MAX_SEMITONES ? undefined : () => dispatch({ type: "set_transpose", semitones: mixer.transpose + 1 })}
          >
            <Icon name="plus" size={18} />
          </button>
          <span className="soft unit" aria-hidden>
            semitones
          </span>
        </div>

        <div className="practice-group clicks">
          <span className="check-text">
            <label className="check" title={`${COUNT_IN_BEATS} clicks at the track's tempo before the music, each time you press play`}>
              <input
                type="checkbox"
                checked={mixer.countIn && canCount}
                disabled={!canCount}
                aria-describedby={canCount ? undefined : "count-in-why"}
                onChange={(e) => dispatch({ type: "set_count_in", on: e.target.checked })}
              />
              Count-in
            </label>
            {!canCount && (
              <span id="count-in-why" className="check-sub soft">
                no tempo found
              </span>
            )}
          </span>
          <span className="check-text">
            <label className="check">
              <input
                type="checkbox"
                checked={mixer.metronome && hasBeats}
                disabled={!hasBeats}
                aria-describedby="metronome-why"
                onChange={(e) => dispatch({ type: "set_metronome", on: e.target.checked })}
              />
              Metronome
            </label>
            <span id="metronome-why" className="check-sub soft">
              {hasBeats ? "clicks on the track's beats" : "no beat times for this track: separate it again, or find its chords"}
            </span>
          </span>
        </div>
      </div>
    </section>
  );
});

/**
 * A small "?" that shows the keyboard shortcuts under it. A disclosure, not a tooltip: it stays
 * until closed (Escape, the button again, a click elsewhere, or the focus moving on), so it can
 * be read.
 */
function ShortcutsHelp() {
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
      // Tabbing out closes it: open, it covers the Practice controls the focus goes to next.
      onBlur={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="btn btn-icon btn-sm btn-ghost help-toggle"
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
          {SHORTCUT_HELP.map((s) => (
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
