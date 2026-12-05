import { useEffect, useRef, type CSSProperties, type Dispatch } from "react";
import type { StemInfo } from "../contract";
import { stemLabel, stemStyle } from "../describe";
import { formatTime } from "../mixer/clock";
import { formatDb, isAudible, MAX_DB, MAX_SPEED, MIN_DB, MIN_SPEED } from "../mixer/gains";
import { SHORTCUT_HELP } from "../mixer/shortcuts";
import type { Action, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { Icon } from "./Icon";
import { Waveform } from "./Waveform";

interface Props {
  stems: StemInfo[];
  mixer: MixerState;
  player: Player;
  dispatch: Dispatch<Action>;
  onExport: () => void;
}

/** Where a value sits on its slider, 0..1: places the drawn reference tick (0 dB, 1.00x). */
function sliderMark(value: number, min: number, max: number): CSSProperties {
  return { "--mark": String((value - min) / (max - min)) } as CSSProperties;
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
    <section className="sketch card mixer alt" aria-labelledby="mixer-title">
      <div className="mixer-head">
        <h2 id="mixer-title">Mixer</h2>
        {anySolo && (
          <button type="button" className="btn btn-sm" onClick={() => dispatch({ type: "clear_solo" })}>
            Clear solo
          </button>
        )}
        <button type="button" className="btn btn-sm btn-secondary mixer-export" data-testid="open-export" onClick={onExport}>
          <Icon name="export" size={18} />
          Export…
        </button>
      </div>

      <Transport mixer={mixer} player={player} dispatch={dispatch} />

      <p className="shortcut-help" aria-label="Keyboard shortcuts">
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
          const focused = mixer.focused === c.name;
          const label = stemLabel(c.name);
          return (
            <li
              key={c.name}
              className={`channel${audible ? "" : " channel-silent"}${focused ? " channel-focused" : ""}`}
              data-stem={c.name}
              style={stemStyle(c.name) as CSSProperties}
              tabIndex={0}
              aria-current={focused ? "true" : undefined}
              aria-label={`${label}${c.muted ? ", muted" : ""}${c.solo ? ", solo" : ""}`}
              // Focus from the keyboard (Tab) or a click anywhere in the row makes it the row M and S act on.
              onFocus={() => dispatch({ type: "focus_channel", name: c.name })}
              onMouseDown={() => dispatch({ type: "focus_channel", name: c.name })}
            >
              <Icon name="pointer" className="channel-pointer" size={18} />
              <div className="channel-name">
                <span className="swatch" aria-hidden />
                <span className="channel-label">
                  <span className={c.muted ? "strike" : undefined}>{label}</span>
                  {stem && !stem.present && <span className="channel-note">not detected</span>}
                </span>
              </div>
              <button
                type="button"
                className={`btn btn-toggle mute${c.muted ? " on" : ""}`}
                aria-pressed={c.muted}
                aria-label={`Mute ${label}`}
                title="Mute (M)"
                onClick={() => dispatch({ type: "toggle_mute", name: c.name })}
              >
                M
              </button>
              <button
                type="button"
                className={`btn btn-toggle solo${c.solo ? " on" : ""}`}
                aria-pressed={c.solo}
                aria-label={`Solo ${label}`}
                title="Solo (S)"
                onClick={() => dispatch({ type: "toggle_solo", name: c.name })}
              >
                S
              </button>
              <input
                type="range"
                className="slider volume"
                style={sliderMark(0, MIN_DB, MAX_DB)}
                min={MIN_DB}
                max={MAX_DB}
                step={0.5}
                value={c.volumeDb}
                aria-label={`${label} volume`}
                aria-valuetext={formatDb(c.volumeDb)}
                title="Double-click to reset to 0 dB"
                onChange={(e) => dispatch({ type: "set_volume", name: c.name, db: Number(e.target.value) })}
                onDoubleClick={() => dispatch({ type: "set_volume", name: c.name, db: 0 })}
              />
              <span className="db">{formatDb(c.volumeDb)}</span>
              <Waveform
                peaks={player.peaks[c.name]}
                progress={progress}
                dimmed={!audible}
                label={`${label} waveform`}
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
  const position = Math.min(player.position, player.duration);
  return (
    <div className="transport">
      <button
        type="button"
        className="btn btn-icon btn-primary btn-play"
        onClick={player.toggle}
        aria-label={player.playing ? "Pause" : "Play"}
        title="Play / pause (Space)"
      >
        <Icon name={player.playing ? "pause" : "play"} />
      </button>
      <button type="button" className="btn btn-icon btn-sm" onClick={player.stop} aria-label="Back to start" title="Back to start">
        <Icon name="toStart" size={18} />
      </button>
      <span className="time">
        {formatTime(player.position)} / {formatTime(player.duration)}
      </span>
      <input
        type="range"
        className="slider seek"
        min={0}
        max={player.duration || 0}
        step={0.01}
        value={position}
        aria-label="Seek"
        aria-valuetext={`${formatTime(position)} of ${formatTime(player.duration)}`}
        onChange={(e) => player.seek(Number(e.target.value))}
      />
      <div className="speed">
        <label htmlFor="speed" className="label">
          Speed
        </label>
        <input
          id="speed"
          type="range"
          className="slider"
          style={sliderMark(1, MIN_SPEED, MAX_SPEED)}
          min={MIN_SPEED}
          max={MAX_SPEED}
          step={0.05}
          value={mixer.speed}
          aria-valuetext={`${mixer.speed.toFixed(2)}x`}
          onChange={(e) => dispatch({ type: "set_speed", speed: Number(e.target.value) })}
          onDoubleClick={() => dispatch({ type: "set_speed", speed: 1 })}
          title="Double-click to reset to 1.00x"
        />
        <span className="speed-value">{mixer.speed.toFixed(2)}x</span>
        <label
          className="check keep-pitch"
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
