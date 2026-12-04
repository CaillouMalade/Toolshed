import { useEffect, useRef, type Dispatch } from "react";
import type { StemInfo } from "../contract";
import { stemColour, stemLabel } from "../describe";
import { formatTime } from "../mixer/clock";
import { formatDb, isAudible, MAX_DB, MAX_SPEED, MIN_DB, MIN_SPEED } from "../mixer/gains";
import { SHORTCUT_HELP } from "../mixer/shortcuts";
import type { Action, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { Waveform } from "./Waveform";

interface Props {
  stems: StemInfo[];
  mixer: MixerState;
  player: Player;
  dispatch: Dispatch<Action>;
  onExport: () => void;
}

export function Mixer({ stems, mixer, player, dispatch, onExport }: Props) {
  const anySolo = mixer.channels.some((c) => c.solo);
  const progress = player.duration > 0 ? player.position / player.duration : 0;
  const info = new Map(stems.map((s) => [s.name, s]));

  // When the arrow keys move the highlight while a row itself has the keyboard
  // focus, move the focus with it, so Tab continues from the highlighted row.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.classList.contains("channel")) return;
    const row = Array.from(listRef.current?.children ?? []).find((el) => (el as HTMLElement).dataset.stem === mixer.focused);
    if (row && row !== active) (row as HTMLElement).focus();
  }, [mixer.focused]);

  return (
    <section className="panel mixer" aria-labelledby="mixer-title">
      <div className="mixer-head">
        <h2 id="mixer-title">Mixer</h2>
        {anySolo && (
          <button className="btn btn-small" onClick={() => dispatch({ type: "clear_solo" })}>
            Clear solo
          </button>
        )}
        <button className="btn btn-small mixer-export" data-testid="open-export" onClick={onExport}>
          Export...
        </button>
      </div>

      <Transport mixer={mixer} player={player} dispatch={dispatch} />

      <p className="shortcut-help small muted" aria-label="Keyboard shortcuts">
        {SHORTCUT_HELP.map((s) => (
          <span key={s.keys}>
            <kbd>{s.keys}</kbd> {s.action}
          </span>
        ))}
      </p>

      <ul className="channels" ref={listRef}>
        {mixer.channels.map((c) => {
          const stem = info.get(c.name);
          const audible = isAudible(c, anySolo);
          const colour = stemColour(c.name);
          const focused = mixer.focused === c.name;
          return (
            <li
              key={c.name}
              className={`channel${audible ? "" : " channel-silent"}${focused ? " channel-focused" : ""}`}
              data-stem={c.name}
              tabIndex={0}
              aria-current={focused ? "true" : undefined}
              aria-label={`${stemLabel(c.name)}${c.muted ? ", muted" : ""}${c.solo ? ", solo" : ""}`}
              // Focus from the keyboard (Tab) or a click anywhere in the row makes it the row M and S act on.
              onFocus={() => dispatch({ type: "focus_channel", name: c.name })}
              onMouseDown={() => dispatch({ type: "focus_channel", name: c.name })}
            >
              <div className="channel-name">
                <span className="swatch" style={{ background: colour }} aria-hidden />
                <span>{stemLabel(c.name)}</span>
                {stem && !stem.present && <span className="tag">not detected</span>}
              </div>
              <button
                className={`btn btn-toggle${c.muted ? " on mute" : ""}`}
                aria-pressed={c.muted}
                title="Mute (M)"
                onClick={() => dispatch({ type: "toggle_mute", name: c.name })}
              >
                M
              </button>
              <button
                className={`btn btn-toggle${c.solo ? " on solo" : ""}`}
                aria-pressed={c.solo}
                title="Solo (S)"
                onClick={() => dispatch({ type: "toggle_solo", name: c.name })}
              >
                S
              </button>
              <input
                type="range"
                className="volume"
                min={MIN_DB}
                max={MAX_DB}
                step={0.5}
                value={c.volumeDb}
                aria-label={`${stemLabel(c.name)} volume`}
                title="Double-click to reset to 0 dB"
                onChange={(e) => dispatch({ type: "set_volume", name: c.name, db: Number(e.target.value) })}
                onDoubleClick={() => dispatch({ type: "set_volume", name: c.name, db: 0 })}
              />
              <span className="db">{formatDb(c.volumeDb)}</span>
              <Waveform
                peaks={player.peaks[c.name]}
                colour={colour}
                progress={progress}
                dimmed={!audible}
                label={`${stemLabel(c.name)} waveform`}
                onSeekFraction={(f) => player.seek(f * player.duration)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Transport({ mixer, player, dispatch }: Pick<Props, "mixer" | "player" | "dispatch">) {
  return (
    <div className="transport">
      <button className="btn btn-play" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"} title="Play / pause (Space)">
        {player.playing ? "❚❚" : "▶"}
      </button>
      <button className="btn btn-small" onClick={player.stop} aria-label="Back to start">
        ⏮
      </button>
      <span className="time">
        {formatTime(player.position)} / {formatTime(player.duration)}
      </span>
      <input
        type="range"
        className="seek"
        min={0}
        max={player.duration || 0}
        step={0.01}
        value={Math.min(player.position, player.duration)}
        aria-label="Seek"
        onChange={(e) => player.seek(Number(e.target.value))}
      />
      <div className="speed">
        <label htmlFor="speed">Speed</label>
        <input
          id="speed"
          type="range"
          min={MIN_SPEED}
          max={MAX_SPEED}
          step={0.05}
          value={mixer.speed}
          onChange={(e) => dispatch({ type: "set_speed", speed: Number(e.target.value) })}
          onDoubleClick={() => dispatch({ type: "set_speed", speed: 1 })}
          title="Double-click to reset to 1.00x"
        />
        <span className="speed-value">{mixer.speed.toFixed(2)}x</span>
        <label
          className="keep-pitch"
          title={
            player.pitchCorrectionAvailable
              ? "Correct the pitch so slower/faster playback stays in tune (some smearing)"
              : "Pitch correction could not start; speed changes the pitch"
          }
        >
          <input
            type="checkbox"
            checked={mixer.keepPitch && player.pitchCorrectionAvailable}
            disabled={!player.pitchCorrectionAvailable}
            onChange={(e) => dispatch({ type: "set_keep_pitch", keepPitch: e.target.checked })}
          />
          Keep pitch
        </label>
      </div>
    </div>
  );
}
