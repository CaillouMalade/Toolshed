// The Utilities card (Practice until v0.4.1), under About in the left column: Keep pitch,
// Transpose and the Metronome, the tools for playing along (the Count-in went in v0.3.2), and
// since v0.4.2 the Tuner (TunerControl.tsx), and since v0.5 the steady metronome
// (SteadyMetronome.tsx), which with the tuner is also on the start screen (StartUtilitiesCard),
// with no song loaded. Play, the speed and the A-B loop are in the player
// bar, always in view; the keyboard shortcuts behind the "?" at the top right of the window
// (ShortcutsHelp.tsx).

import { memo, type CSSProperties, type Dispatch } from "react";
import { metronomeWords } from "../mixer/click";
import { displaySemitones, MAX_SEMITONES, MIN_SEMITONES, semitoneWords } from "../mixer/practice";
import { METRONOME_DB_RANGE, type Action, type MixerState } from "../state";
import { Icon } from "./Icon";
import { steadyMetronome } from "../metronome/steady";
import { SteadyMetronomeControl } from "./SteadyMetronome";
import { TunerControl } from "./TunerControl";

interface Props {
  mixer: Pick<MixerState, "keepPitch" | "transpose" | "metronome" | "metronomeDb">;
  dispatch: Dispatch<Action>;
  /** The pitch corrector started (else keep pitch and transpose cannot work). */
  pitchCorrectionAvailable: boolean;
  /** The track has beat times, for the metronome. */
  hasBeats: boolean;
  /** Prototype PROTO_COUNTIN: the Count-in box (absent: no box, as released). Hidden without beats. */
  countIn?: { on: boolean; set: (on: boolean) => void };
  /** Playback is running: pressing play turns the tuner off. */
  playing: boolean;
  /** The tuner is about to listen: pause playback. */
  onListen: () => void;
  /** Show the steady metronome (not on the phone, where it is untried). */
  steady?: boolean;
}

export const UtilitiesCard = memo(function UtilitiesCard({ mixer, dispatch, pitchCorrectionAvailable: shifter, hasBeats, countIn, playing, onListen, steady = true }: Props) {
  return (
    <section className="sketch card utilities-card" aria-labelledby="utilities-title">
      <h2 id="utilities-title">Utilities</h2>
      <div className="practice">
        <div className="practice-group keep">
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
              <span id="keep-pitch-why" className="visually-hidden">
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
            <label className="check">
              <input
                type="checkbox"
                checked={mixer.metronome && hasBeats}
                disabled={!hasBeats}
                aria-describedby="metronome-why"
                onChange={(e) => dispatch({ type: "set_metronome", on: e.target.checked })}
              />
              Metronome
              <span className="badge-beta" title="Beta: it clicks on the beats the engine found, which can wander where the song speeds up or slows down">
                Beta
              </span>
            </label>
            <span id="metronome-why" className={hasBeats ? "visually-hidden" : "check-sub soft"}>
              {hasBeats ? "clicks on the track's beats" : "no beat times for this track: separate it again, or find its chords"}
            </span>
          </span>
          {hasBeats && (
            <span className="metronome-volume">
              <label className="label" htmlFor="metronome-volume">
                Volume
              </label>
              <input
                id="metronome-volume"
                type="range"
                className="slider volume"
                style={{ "--mark": String(-METRONOME_DB_RANGE.min / (METRONOME_DB_RANGE.max - METRONOME_DB_RANGE.min)) } as CSSProperties}
                min={METRONOME_DB_RANGE.min}
                max={METRONOME_DB_RANGE.max}
                step={1}
                value={mixer.metronomeDb}
                aria-label="Metronome volume"
                aria-valuetext={metronomeWords(mixer.metronomeDb)}
                title="Double-click to reset to 0 dB"
                data-testid="metronome-volume"
                onChange={(e) => dispatch({ type: "set_metronome_volume", db: Number(e.target.value) })}
                onDoubleClick={() => dispatch({ type: "set_metronome_volume", db: 0 })}
              />
              <span className="db" aria-hidden>
                {metronomeWords(mixer.metronomeDb)}
              </span>
            </span>
          )}
        </div>

        {countIn && hasBeats && (
          <div className="practice-group count-in">
            <label className="check">
              <input type="checkbox" checked={countIn.on} onChange={(e) => countIn.set(e.target.checked)} />
              Count-in
            </label>
          </div>
        )}
        {steady && <SteadyMetronomeControl />}
        <TunerControl playing={playing} onListen={() => listenAlone(onListen)} />
      </div>
    </section>
  );
});

/** The tuner is about to listen: the steady metronome stops too, or the tuner would hear it. */
function listenAlone(onListen: () => void): void {
  steadyMetronome().stop();
  onListen();
}

/**
 * The Utilities card on the start screen, with no song loaded: the steady metronome and the
 * tuner, the two tools that need no track.
 */
export function StartUtilitiesCard() {
  return (
    <section className="sketch card utilities-card start-utilities" aria-labelledby="utilities-title">
      <h2 id="utilities-title">Utilities</h2>
      <div className="practice">
        <SteadyMetronomeControl />
        <TunerControl playing={false} onListen={() => listenAlone(() => {})} />
      </div>
    </section>
  );
}
