// "Build up speed" on screen: the settings of one kept loop's ladder ("Play a part on repeat"),
// and where the ladder being climbed is (the player bar). What a ladder does is mixer/drill.ts.

import { memo, useEffect, useId, useRef, useState } from "react";
import { MAX_PASSES, restarted, started, withSettings } from "../drills";
import { reached, type CountInMode, type Drill } from "../mixer/drill";
import { MAX_SPEED, MIN_SPEED } from "../mixer/gains";
import { MAX_KEPT_LOOPS } from "../practiceMemory";
import type { ActiveDrill } from "../state";

const x = (speed: number) => `${speed.toFixed(2)}x`;

const SPEEDS = Array.from({ length: Math.round((MAX_SPEED - MIN_SPEED) / 0.05) + 1 }, (_, i) => Math.round((MIN_SPEED + i * 0.05) * 100) / 100);
const STEPS = [0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.25];
const PASSES = Array.from({ length: MAX_PASSES }, (_, i) => i + 1);

/** The usual choices, and the ladder's own value when it is none of them (a loop kept at 0.72x). */
function choices(usual: readonly number[], own: number): number[] {
  return usual.some((v) => Math.abs(v - own) < 1e-9) ? [...usual] : [...usual, own].sort((a, b) => a - b);
}

/** "0.75x · pass 2 of 4", or "Reached 1.00x". */
export function drillWords(d: Drill): string {
  return reached(d) ? `Reached ${x(d.to_speed)}` : `${x(d.current_speed)} · pass ${d.passes_at_speed + 1} of ${d.passes_per_step}`;
}

/** How far up the ladder is, 0 to 1. */
export function drillProgress(d: Drill): number {
  if (reached(d)) return 1;
  const speeds = Math.ceil((d.to_speed - d.from_speed) / d.step - 1e-6) + 1;
  const done = Math.min(speeds - 1, (d.current_speed - d.from_speed) / d.step);
  return Math.min(1, (done + d.passes_at_speed / d.passes_per_step) / speeds);
}

export interface DrillPanelProps {
  /** For assistive technology: which loop this is. */
  label: string;
  id: string;
  drill: Drill;
  /** This ladder is being climbed: its settings wait until it stops. */
  running: boolean;
  /** The track has beats to count in with. */
  hasBeats: boolean;
  /** The metronome's volume is Off. */
  clicksOff: boolean;
  onStart: (drill: Drill) => void;
  onStop: () => void;
  onChange: (drill: Drill) => void;
}

export function DrillPanel({ label, id, drill, running, hasBeats, clicksOff, onStart, onStop, onChange }: DrillPanelProps) {
  const name = useId();
  const pick = (field: "from_speed" | "to_speed" | "step" | "passes_per_step", said: string, options: number[], show: (v: number) => string) => (
    <select className="select select-sm" aria-label={said} value={drill[field]} disabled={running} onChange={(e) => onChange(withSettings(drill, { [field]: Number(e.target.value) }))}>
      {options.map((v) => (
        <option key={v} value={v}>
          {show(v)}
        </option>
      ))}
    </select>
  );
  const countIn = (mode: CountInMode, words: string) => (
    <label className="check">
      <input type="radio" name={name} checked={drill.count_in === mode} disabled={running} onChange={() => onChange(withSettings(drill, { count_in: mode }))} />
      {words}
    </label>
  );
  return (
    <div className="drill-panel" id={id} role="group" aria-label={`Build up speed, ${label}`} data-testid="drill-panel">
      <div className="drill-line">
        <span>{x(drill.from_speed)}</span>
        <progress className="drill-progress" max={1} value={drillProgress(drill)} aria-label="Speed reached" />
        <span>{x(drill.to_speed)}</span>
        <span className="drill-words" data-testid="drill-words">
          {drillWords(drill)}
        </span>
      </div>
      <div className="drill-row">
        <span aria-hidden>From</span>
        {pick("from_speed", "From speed", choices(SPEEDS, drill.from_speed), x)}
        <span aria-hidden>to</span>
        {pick("to_speed", "To speed", choices(SPEEDS, drill.to_speed), x)}
      </div>
      <div className="drill-row">
        {pick("step", "Speed added each time", choices(STEPS, drill.step), (v) => `+${x(v)}`)}
        <span aria-hidden>every</span>
        {pick("passes_per_step", "Passes at each speed", PASSES, String)}
        <span aria-hidden>{drill.passes_per_step === 1 ? "pass" : "passes"}</span>
      </div>
      {hasBeats && (
        <fieldset className="radio-row">
          <legend className="label">Count-in</legend>
          {countIn("every_pass", "Every pass")}
          {countIn("on_step", "Speed change")}
        </fieldset>
      )}
      {hasBeats && clicksOff && <p className="drill-note">Metronome volume is Off. The count-in plays at its usual level.</p>}
      <div className="drill-row">
        {running ? (
          <button type="button" className="btn btn-sm" data-testid="drill-stop" onClick={onStop}>
            Stop building up
          </button>
        ) : (
          !reached(drill) && (
            <button type="button" className="btn btn-sm btn-primary" data-testid="drill-start" onClick={() => onStart(drill)}>
              Start
            </button>
          )
        )}
        {started(drill) && (
          <button type="button" className="btn btn-sm" data-testid="drill-again" onClick={() => onStart(restarted(drill))}>
            Start again from {x(drill.from_speed)}
          </button>
        )}
      </div>
    </div>
  );
}

export interface DrillBarProps {
  active: ActiveDrill | null;
  /** A and B are set: there is a loop to build up. */
  ready: boolean;
  /** The speed heard now (the ladder's, or one set by hand). */
  speed: number;
  /** The metronome's volume is Off, and there is a count-in to hear. */
  clicksOff: boolean;
  onStart: () => void;
  onStop: () => void;
  /** Climb again: from the speed set by hand, or from the ladder's own. */
  onContinue: () => void;
  onBack: () => void;
}

/** In the player bar: the way in, then where the ladder is and the way out. */
export const DrillBar = memo(function DrillBar({ active, ready, speed, clicksOff, onStart, onStop, onContinue, onBack }: DrillBarProps) {
  if (!active) {
    return (
      <div className="pb-group pb-drill">
        {/* Kept in the layout without a loop, so the bar keeps its rows. */}
        <button type="button" className="btn btn-sm" title="Build up speed on this loop (D)" data-testid="pb-drill-start" style={ready ? undefined : { visibility: "hidden" }} onClick={onStart}>
          Build up speed
        </button>
        <DrillSaid done={null} />
      </div>
    );
  }
  const { drill, override, saved } = active;
  const done = reached(drill) && !override;
  return (
    <div className="pb-group pb-drill" role="group" aria-label="Build up speed" data-testid="pb-drill">
      {override ? (
        <>
          <button type="button" className="btn btn-sm" data-testid="pb-drill-continue" onClick={onContinue}>
            Continue from {x(speed)}
          </button>
          {Math.abs(speed - drill.current_speed) > 1e-9 && (
            <button type="button" className="btn btn-sm" data-testid="pb-drill-back" onClick={onBack}>
              Back to {x(drill.current_speed)}
            </button>
          )}
        </>
      ) : (
        <span className="drill-words" data-testid="pb-drill-words">
          {drillWords(drill)}
        </span>
      )}
      <button type="button" className="btn btn-sm" title="Stop building up (D)" data-testid="pb-drill-stop" onClick={onStop}>
        Stop building up
      </button>
      {!saved && <span className="drill-note">Not saved: {MAX_KEPT_LOOPS} loops are kept already.</span>}
      {clicksOff && !override && <span className="drill-note">Metronome volume is Off. The count-in plays at its usual level.</span>}
      <DrillSaid done={done ? x(drill.to_speed) : null} />
    </div>
  );
});

/** The end of the ladder, said once. The speeds are said by the bar; a pass is not said at all. */
function DrillSaid({ done }: { done: string | null }) {
  const [said, setSaid] = useState("");
  const before = useRef(done);
  useEffect(() => {
    if (done === before.current) return;
    before.current = done;
    setSaid(done ? `Reached ${done}` : "");
  }, [done]);
  return (
    <span className="visually-hidden" role="status" data-testid="pb-drill-said">
      {said}
    </span>
  );
}
