import type { Dispatch } from "react";
import type { StemInfo } from "../contract";
import { stemColour, stemLabel } from "../describe";
import { formatTime } from "../mixer/clock";
import { formatDb, isAudible, MAX_DB, MAX_SPEED, MIN_DB, MIN_SPEED } from "../mixer/gains";
import type { Action, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { Waveform } from "./Waveform";

interface Props {
  stems: StemInfo[];
  mixer: MixerState;
  player: Player;
  dispatch: Dispatch<Action>;
}

export function Mixer({ stems, mixer, player, dispatch }: Props) {
  const anySolo = mixer.channels.some((c) => c.solo);
  const progress = player.duration > 0 ? player.position / player.duration : 0;
  const info = new Map(stems.map((s) => [s.name, s]));

  return (
    <section className="panel mixer" aria-labelledby="mixer-title">
      <div className="mixer-head">
        <h2 id="mixer-title">Mixer</h2>
        {anySolo && (
          <button className="btn btn-small" onClick={() => dispatch({ type: "clear_solo" })}>
            Clear solo
          </button>
        )}
      </div>

      <Transport mixer={mixer} player={player} dispatch={dispatch} />

      <ul className="channels">
        {mixer.channels.map((c) => {
          const stem = info.get(c.name);
          const audible = isAudible(c, anySolo);
          const colour = stemColour(c.name);
          return (
            <li key={c.name} className={`channel${audible ? "" : " channel-silent"}`} data-stem={c.name}>
              <div className="channel-name">
                <span className="swatch" style={{ background: colour }} aria-hidden />
                <span>{stemLabel(c.name)}</span>
                {stem && !stem.present && <span className="tag">not detected</span>}
              </div>
              <button
                className={`btn btn-toggle${c.muted ? " on mute" : ""}`}
                aria-pressed={c.muted}
                title="Mute"
                onClick={() => dispatch({ type: "toggle_mute", name: c.name })}
              >
                M
              </button>
              <button
                className={`btn btn-toggle${c.solo ? " on solo" : ""}`}
                aria-pressed={c.solo}
                title="Solo"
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

function Transport({ mixer, player, dispatch }: Omit<Props, "stems">) {
  return (
    <div className="transport">
      <button className="btn btn-play" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"}>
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
