// The steady metronome in the Utilities panel (metronome/steady.ts): Start, the tempo as a number
// and a slider, Tap, the beats in a bar and the volume. It works with or without a song; the
// Practice card's Metronome box still clicks on a track's own beats. Closing the panel stops it.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { METRONOME_MAX_DB, METRONOME_MIN_DB, metronomeWords } from "../mixer/click";
import { addTap, BEATS_RANGE, BPM_RANGE, steadyMetronome, tapBpm, useSteady, type SteadySettings, type SteadySnapshot } from "../metronome/steady";
import { Icon } from "./Icon";

const BEAT_COUNTS = Array.from({ length: BEATS_RANGE.max - BEATS_RANGE.min + 1 }, (_, i) => BEATS_RANGE.min + i);

interface ViewProps {
  /** The id of the heading that names it (else it names itself, "Steady metronome"). */
  labelledBy?: string;
  state: SteadySnapshot;
  onToggle: () => void;
  onSet: (change: Partial<SteadySettings>) => void;
  onTap: () => void;
}

export function SteadyMetronomeView({ labelledBy, state, onToggle, onSet, onTap }: ViewProps) {
  // What is typed in the tempo field until it is a tempo in range (or the field is left).
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="practice-group steady" role="group" aria-labelledby={labelledBy ?? "steady-label"} data-testid="steady-metronome">
      {!labelledBy && (
        <span id="steady-label" className="label">
          Steady metronome
        </span>
      )}
      <span className="steady-row">
        <button type="button" className={`btn btn-sm steady-toggle${state.running ? "" : " btn-primary"}`} onClick={onToggle} data-testid="steady-toggle">
          <Icon name={state.running ? "pause" : "play"} size={18} />
          {state.running ? "Stop" : "Start"}
        </button>
        <input
          type="number"
          inputMode="numeric"
          className="input steady-bpm"
          min={BPM_RANGE.min}
          max={BPM_RANGE.max}
          step={1}
          value={draft ?? String(state.bpm)}
          aria-label="Tempo in beats per minute"
          data-testid="steady-bpm"
          onChange={(e) => {
            const text = e.target.value;
            setDraft(text);
            const n = Number(text);
            if (text.trim() !== "" && Number.isInteger(n) && n >= BPM_RANGE.min && n <= BPM_RANGE.max) onSet({ bpm: n });
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <span className="soft unit" aria-hidden>
          BPM
        </span>
        <button type="button" className="btn btn-sm" title="Tap twice or more at the tempo you want" onClick={onTap} data-testid="steady-tap">
          Tap
        </button>
      </span>
      <input
        type="range"
        className="slider steady-tempo"
        min={BPM_RANGE.min}
        max={BPM_RANGE.max}
        step={1}
        value={state.bpm}
        aria-label="Tempo"
        aria-valuetext={`${state.bpm} beats per minute`}
        data-testid="steady-tempo"
        onChange={(e) => {
          setDraft(null);
          onSet({ bpm: Number(e.target.value) });
        }}
      />
      <span className="steady-row">
        <label className="label" htmlFor="steady-beats">
          Beats per bar
        </label>
        <select id="steady-beats" className="select select-sm" value={state.beats} onChange={(e) => onSet({ beats: Number(e.target.value) })} data-testid="steady-beats">
          {BEAT_COUNTS.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </span>
      <span className="steady-volume-row">
        <label className="label" htmlFor="steady-volume">
          Volume
        </label>
        <input
          id="steady-volume"
          type="range"
          className="slider volume"
          style={{ "--mark": String(-METRONOME_MIN_DB / (METRONOME_MAX_DB - METRONOME_MIN_DB)) } as CSSProperties}
          min={METRONOME_MIN_DB}
          max={METRONOME_MAX_DB}
          step={1}
          value={state.db}
          aria-label="Steady metronome volume"
          aria-valuetext={metronomeWords(state.db)}
          title="Double-click to reset to 0 dB"
          data-testid="steady-volume"
          onChange={(e) => onSet({ db: Number(e.target.value) })}
          onDoubleClick={() => onSet({ db: 0 })}
        />
        <span className="db" aria-hidden>
          {metronomeWords(state.db)}
        </span>
      </span>
    </div>
  );
}

/** The steady metronome, wired to the window's one instance (which stops when no control is left). */
export function SteadyMetronomeControl({ labelledBy }: { labelledBy?: string }) {
  const state = useSteady();
  const taps = useRef<number[]>([]);
  const m = steadyMetronome();
  useEffect(() => m.attach(), [m]);
  return (
    <SteadyMetronomeView
      labelledBy={labelledBy}
      state={state}
      onToggle={() => m.toggle()}
      onSet={(change) => m.set(change)}
      onTap={() => {
        taps.current = addTap(taps.current, performance.now());
        const bpm = tapBpm(taps.current);
        if (bpm !== null) m.set({ bpm });
      }}
    />
  );
}
