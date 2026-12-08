import { memo, useEffect, useRef, type CSSProperties, type Dispatch } from "react";
import type { StemInfo } from "../contract";
import { stemLabel, stemStyle } from "../describe";
import { presetMatches, presetsFor, type Preset } from "../mixer/backing";
import { formatDb, isAudible, MAX_DB, MIN_DB } from "../mixer/gains";
import { modelName } from "../fixes";
import type { Action, CompareState, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { reworkAnnouncement, ReworkStatus, type FixContext } from "./FixPanel";
import { Icon } from "./Icon";
import { Waveform } from "./Waveform";

interface Props {
  stems: StemInfo[];
  mixer: MixerState;
  /** What the mixer needs of the player: not `playing`, so play and pause do not re-render it. */
  player: Pick<Player, "peaks" | "playhead" | "duration" | "seek" | "hasOriginal">;
  dispatch: Dispatch<Action>;
  onExport: () => void;
  /** Changes to the parts (`rework`), for their progress and outcome; null where they cannot run. */
  fix: FixContext | null;
  /** Open the Fix menu's "A part is missing" dialog (from the line listing them). */
  onMissing?: () => void;
  /** A/B with the other model's version of the track (mixer/compare.ts), or null. */
  compare?: { state: CompareState; own: string } | null;
}

/**
 * A/B: which model's parts are heard. Both versions play in step, so a press switches at once,
 * at the same place, with the same settings; the version heard is brought to the other's
 * loudness. The letters say which is which; the names say which model made each.
 */
export function CompareSwitch({ compare, own, dispatch }: { compare: CompareState; own: string; dispatch: Dispatch<Action> }) {
  const ready = compare.status === "ready";
  const side = (which: "a" | "b", model: string) => {
    const on = compare.heard === which;
    return (
      <button
        type="button"
        className={`btn btn-sm btn-toggle-text ab-side${on ? " on" : ""}`}
        aria-pressed={on}
        aria-disabled={(!ready && which === "b") || undefined}
        data-testid={`ab-${which}`}
        onClick={!ready || on ? undefined : () => dispatch({ type: "compare_hear", heard: which })}
      >
        <span className="ab-letter" aria-hidden>
          {which.toUpperCase()}
        </span>
        {modelName(null, model)}
      </button>
    );
  };
  return (
    <div className="ab-switch" role="group" aria-labelledby="ab-label" data-testid="ab-switch">
      <span id="ab-label" className="label">
        Compare models
      </span>
      {side("a", own)}
      {side("b", compare.model)}
      {compare.status === "loading" && <span className="soft hint-inline">Loading the other version…</span>}
      {compare.status === "failed" && <span className="soft hint-inline">The other version could not be loaded: {compare.message}</span>}
    </div>
  );
}

/** Where a value sits on its slider, 0..1: places the drawn reference tick (0 dB, 1.00x). */
function sliderMark(value: number, min: number, max: number): CSSProperties {
  return { "--mark": String((value - min) / (max - min)) } as CSSProperties;
}

/** The loop's points as fractions of the track, for the drawn band on the seek line and the waveforms. */
function loopFractions(mixer: MixerState, duration: number): { a: number; b: number | null; on: boolean } | null {
  const { a, b, on } = mixer.loop;
  if (a === null || duration <= 0) return null;
  return { a: a / duration, b: b === null ? null : b / duration, on };
}

/**
 * The parts: the backing presets and a chip per part (click: in or out of the mix; double-click:
 * that part alone), then a row per part with its volume and a big waveform. A part not heard is
 * greyed. Mute and solo buttons and the per-row Fix are gone (v0.3): the chips do what they did,
 * and the Fix menu in the top bar holds the repairs.
 */
export const Mixer = memo(function Mixer({ stems, mixer, player, dispatch, onExport, fix, onMissing, compare = null }: Props) {
  const anySolo = mixer.channels.some((c) => c.solo);
  const loop = loopFractions(mixer, player.duration);
  // Parts the engine did not find: no chip and no row, only one quiet line under the rows
  // (v0.4.1; v0.3 scribbled them out among the others).
  const missing = new Set(stems.filter((s) => s.present === false).map((s) => s.name));
  const rows = mixer.channels.filter((c) => !missing.has(c.name));
  const missingNames = mixer.channels.filter((c) => missing.has(c.name)).map((c) => stemLabel(c.name));

  // A change to the parts ends, is stopped or dismissed: its Stop or Dismiss button goes with
  // it. If the focus fell to the page, the mixer's title takes it.
  const reworkStatus = fix?.rework.status;
  const before = useRef(reworkStatus);
  const lastFocused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = reworkStatus;
    if (was === reworkStatus) return;
    const active = document.activeElement;
    const last = lastFocused.current;
    // Only when the control the user was on in the mixer went away: a click on the Play along
    // strips also leaves the focus on the page, and the page must not scroll back to the mixer.
    if ((!active || active === document.body) && last && !last.isConnected) document.getElementById("mixer-title")?.focus();
  }, [reworkStatus]);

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
    <section
      className="sketch card mixer alt"
      aria-labelledby="mixer-title"
      onFocus={(e) => {
        lastFocused.current = e.target as HTMLElement;
      }}
    >
      <div className="mixer-head">
        <h2 id="mixer-title" tabIndex={-1}>Mixer</h2>
        <button type="button" className="btn btn-sm btn-secondary mixer-export" data-testid="open-export" onClick={onExport}>
          <Icon name="export" size={18} />
          Export…
        </button>
      </div>

      {/* Above the chips and the rows, which it says are not what plays. */}
      {mixer.listen === "original" && (
        <p className="hint" data-testid="original-note">
          {player.hasOriginal
            ? "You hear the original track: the parts below are silent until you go back to them (O). "
            : "You hear every part at full volume (this track's original was not kept): the settings below come back with the parts (O). "}
          <button type="button" className="link" onClick={() => dispatch({ type: "set_listen", listen: "parts" })}>
            Back to the parts
          </button>
        </p>
      )}
      {compare && <CompareSwitch compare={compare.state} own={compare.own} dispatch={dispatch} />}
      <Backing mixer={mixer} dispatch={dispatch} missing={missing} />

      {/* Always there, so screen readers hear each change start, end or fail. */}
      <p className="visually-hidden" role="status" data-testid="rework-announcement">
        {fix ? reworkAnnouncement(fix.rework, fix.models.status === "ready" ? fix.models.list : null) : ""}
      </p>
      {fix && fix.rework.status !== "idle" && (
        <ReworkStatus
          rework={fix.rework}
          models={fix.models.status === "ready" ? fix.models.list : null}
          onCancel={fix.onCancel}
          onDismiss={() => {
            fix.onDismiss();
            requestAnimationFrame(() => document.getElementById("mixer-title")?.focus());
          }}
        />
      )}

      <ul className={`channels${mixer.listen === "original" ? " channels-original" : ""}`} ref={listRef}>
        {rows.map((c) => {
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
              aria-label={`${label}${audible ? "" : ", not heard"}`}
              // Focus from the keyboard (Tab) or a click anywhere in the row makes it the row M and S act on.
              onFocus={() => dispatch({ type: "focus_channel", name: c.name })}
              onMouseDown={() => dispatch({ type: "focus_channel", name: c.name })}
            >
              <Icon name="pointer" className="channel-pointer" size={18} />
              <div className="channel-name">
                <span className="swatch" aria-hidden />
                <span className="channel-label">
                  <span className={audible ? undefined : "strike"}>{label}</span>
                </span>
              </div>
              <div className="channel-volume">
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
              </div>
              <Waveform
                peaks={player.peaks[c.name]}
                playhead={player.playhead}
                duration={player.duration}
                dimmed={!audible}
                label={`${label} waveform`}
                loop={loop}
                onSeekFraction={(f) => player.seek(f * player.duration)}
              />
            </li>
          );
        })}
      </ul>
      {missingNames.length > 0 && (
        <p className="missing-line" data-testid="missing-parts">
          Not detected: {missingNames.join(", ")}.
          {onMissing && (
            <>
              {" "}
              <button type="button" className="link" data-testid="missing-help" onClick={onMissing}>
                Get {missingNames.length === 1 ? "it" : "one"} back…
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
});

/**
 * The backing track: one-click presets, and a chip per part that takes it out of the mix or
 * brings it back at once (v0.1 had parts selected first, then "Only these" pressed). A
 * double-click on a chip hears that part alone, and again, everything.
 */
function Backing({ mixer, dispatch, missing }: Pick<Props, "mixer" | "dispatch"> & { missing: Set<string> }) {
  // A preset about a part that is not there ("No piano" with no piano) would do nothing.
  // The parts there are: the chips, the presets and their state count only these.
  const found = mixer.channels.filter((c) => !missing.has(c.name));
  const presets = presetsFor(found.map((c) => c.name));
  const anySolo = mixer.channels.some((c) => c.solo);
  // The one part heard, when only one is (a double-click on its chip brings everything back).
  const heardNow = found.filter((c) => isAudible(c, anySolo));
  const alone = heardNow.length === 1 && found.length > 1 ? heardNow[0].name : null;
  const pressPreset = (p: Preset, active: boolean) =>
    // Pressing the active preset again goes back to hearing everything, like a toggle.
    dispatch({ type: "apply_preset", id: active && p.id !== "all" ? "all" : p.id });
  return (
    <div className="backing">
      <div className="backing-row" role="group" aria-labelledby="presets-label">
        <span id="presets-label" className="label">
          Backing track
        </span>
        {presets.map((p) => {
          const active = presetMatches(found, p);
          return (
            <button
              key={p.id}
              type="button"
              className={`btn btn-sm btn-toggle-text preset${active ? " on" : ""}`}
              aria-pressed={active}
              title={p.description}
              onClick={() => pressPreset(p, active)}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <div className="backing-row" role="group" aria-labelledby="heard-label">
        <span id="heard-label" className="label">
          Parts heard
        </span>
        {found.map((c) => {
          const heard = isAudible(c, anySolo);
          return (
            <button
              key={c.name}
              type="button"
              className={`btn btn-sm part-chip${heard ? " on" : ""}`}
              style={stemStyle(c.name) as CSSProperties}
              aria-pressed={heard}
              title={`${heard ? `Take the ${stemLabel(c.name).toLowerCase()} out of the mix` : `Bring the ${stemLabel(c.name).toLowerCase()} back`}; double-click: ${alone === c.name ? "hear every part" : "hear it alone"}`}
              data-testid={`chip-${c.name}`}
              onClick={() => dispatch({ type: "toggle_heard", name: c.name })}
              onDoubleClick={() => dispatch(alone === c.name ? { type: "apply_preset", id: "all" } : { type: "hear_alone", name: c.name })}
            >
              {heard ? <Icon name="tick" size={16} /> : <span className="swatch" aria-hidden />}
              <span className={heard ? undefined : "strike"}>{stemLabel(c.name)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
