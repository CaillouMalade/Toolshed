import { Fragment, useEffect, useRef, useState, type CSSProperties, type Dispatch, type MouseEvent } from "react";
import type { StemInfo } from "../contract";
import { stemLabel, stemStyle } from "../describe";
import { presetMatches, presetsFor, selectModeFor, type Preset } from "../mixer/backing";
import { formatTime } from "../mixer/clock";
import { formatDb, isAudible, MAX_DB, MAX_SPEED, MIN_DB, MIN_SPEED } from "../mixer/gains";
import { COUNT_IN_BEATS, countInBeatSeconds, displaySemitones, formatLoopTime, MAX_SEMITONES, MIN_SEMITONES, semitoneWords } from "../mixer/practice";
import { SHORTCUT_HELP } from "../mixer/shortcuts";
import type { Action, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { usePlayheadValue } from "../playhead";
import { partWords } from "../fixes";
import { FixPanel, reworkAnnouncement, ReworkStatus, type FixContext } from "./FixPanel";
import { Icon } from "./Icon";
import { Waveform } from "./Waveform";

interface Props {
  stems: StemInfo[];
  mixer: MixerState;
  player: Player;
  dispatch: Dispatch<Action>;
  onExport: () => void;
  /** The track's tempo from the description, for the count-in (null = not found). */
  tempoBpm: number | null;
  /** Fixing parts (`rework`); null where it cannot run (a plain browser). */
  fix: FixContext | null;
  /** Opens the dialog that separates the whole track again with another model. */
  onTryAnotherModel: (() => void) | null;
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

/** "1 part", "3 parts" (English plural rules). */
function partsWords(n: number): string {
  return new Intl.PluralRules("en").select(n) === "one" ? `${n} part` : `${n} parts`;
}

/** A click on a row's own surface selects it; clicks on its controls and its waveform do their own job. */
function onRowSurface(e: MouseEvent): boolean {
  return !(e.target instanceof Element && e.target.closest("button, input, label, .waveform-wrap"));
}

export function Mixer({ stems, mixer, player, dispatch, onExport, tempoBpm, fix, onTryAnotherModel }: Props) {
  const anySolo = mixer.channels.some((c) => c.solo);
  const position = usePlayheadValue(player.playhead, (t) => t);
  const progress = player.duration > 0 ? position / player.duration : 0;
  const info = new Map(stems.map((s) => [s.name, s]));
  const selected = new Set(mixer.selection.selected);
  const loop = loopFractions(mixer, player.duration);

  // The part whose "Fix" panel is open (one at a time, under its row).
  const [fixing, setFixing] = useState<string | null>(null);
  const fixButtons = useRef(new Map<string, HTMLButtonElement>());
  const openFix = fix && fixing !== null && mixer.channels.some((c) => c.name === fixing) ? fixing : null;
  const closeFix = () => {
    const part = openFix;
    setFixing(null);
    if (part) fixButtons.current.get(part)?.focus();
  };

  // A change to the parts ends, is stopped or dismissed, or takes away the part whose Fix panel
  // was open: its Stop, Dismiss or Undo button goes with it. If the focus fell to the page, the
  // mixer's title takes it (only on a change: opening a track places the focus itself).
  const reworkStatus = fix?.rework.status;
  const before = useRef({ reworkStatus, openFix });
  const lastFocused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { reworkStatus, openFix };
    if (was.reworkStatus === reworkStatus && was.openFix === openFix) return;
    const active = document.activeElement;
    const last = lastFocused.current;
    // Only when the control the user was on in the mixer went away: a click on the Play along
    // strips also leaves the focus on the page, and the page must not scroll back to the mixer.
    if ((!active || active === document.body) && last && !last.isConnected) document.getElementById("mixer-title")?.focus();
  }, [reworkStatus, openFix]);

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
        {anySolo && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              // The button goes away with the solo: the focus goes to the mixer's title.
              dispatch({ type: "clear_solo" });
              requestAnimationFrame(() => document.getElementById("mixer-title")?.focus());
            }}
          >
            Clear solo
          </button>
        )}
        {onTryAnotherModel && (
          <button type="button" className="btn btn-sm btn-ghost" data-testid="try-another-model" onClick={onTryAnotherModel}>
            <Icon name="retry" size={18} />
            Try another model…
          </button>
        )}
        <button type="button" className="btn btn-sm btn-secondary mixer-export" data-testid="open-export" onClick={onExport}>
          <Icon name="export" size={18} />
          Export…
        </button>
      </div>

      <Transport mixer={mixer} player={player} loop={loop} dispatch={dispatch} position={position} />
      <Practice mixer={mixer} player={player} dispatch={dispatch} tempoBpm={tempoBpm} />
      <Backing mixer={mixer} dispatch={dispatch} />

      {/* Folded: eight shortcuts take two lines, which the rows need more once a track is loaded. */}
      <details className="shortcuts">
        <summary>Keyboard shortcuts</summary>
        <p className="shortcut-help">
          {SHORTCUT_HELP.map((s) => (
            <span key={s.keys}>
              <kbd>{s.keys}</kbd> {s.action}
            </span>
          ))}
        </p>
      </details>

      {/* Always there, so screen readers hear each change start, end or fail. */}
      <p className="visually-hidden" role="status" data-testid="rework-announcement">
        {fix ? reworkAnnouncement(fix.rework, fix.models.status === "ready" ? fix.models.list : null) : ""}
      </p>
      {fix && openFix === null && fix.rework.status !== "idle" && (
        <ReworkStatus rework={fix.rework} models={fix.models.status === "ready" ? fix.models.list : null} onCancel={fix.onCancel}
          onDismiss={() => {
            fix.onDismiss();
            requestAnimationFrame(() => document.getElementById("mixer-title")?.focus());
          }}
        />
      )}

      <ul className={`channels${mixer.listen === "original" ? " channels-original" : ""}`} ref={listRef}>
        {mixer.channels.map((c) => {
          const stem = info.get(c.name);
          const audible = isAudible(c, anySolo);
          const focused = mixer.focused === c.name;
          const isSelected = selected.has(c.name);
          const label = stemLabel(c.name);
          const panelId = `fix-${c.name}`;
          return (
            <Fragment key={c.name}>
            <li
              className={`channel${audible ? "" : " channel-silent"}${focused ? " channel-focused" : ""}${isSelected ? " channel-selected" : ""}`}
              data-stem={c.name}
              style={stemStyle(c.name) as CSSProperties}
              tabIndex={0}
              aria-current={focused ? "true" : undefined}
              aria-label={`${label}${isSelected ? ", selected" : ""}${c.muted ? ", muted" : ""}${c.solo ? ", solo" : ""}`}
              // Focus from the keyboard (Tab) or a click anywhere in the row makes it the row M and S act on.
              onFocus={() => dispatch({ type: "focus_channel", name: c.name })}
              onMouseDown={(e) => {
                // Shift-click selects a range of parts, not a range of text.
                if (e.shiftKey && onRowSurface(e)) e.preventDefault();
                dispatch({ type: "focus_channel", name: c.name });
              }}
              onClick={(e) => {
                if (onRowSurface(e)) dispatch({ type: "select", name: c.name, mode: selectModeFor(e) });
              }}
            >
              <Icon name="pointer" className="channel-pointer" size={18} />
              <div className="channel-name">
                <label className="check channel-check" title="Select (Ctrl-click or Shift-click the names to select more)">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    aria-label={`Select ${label}`}
                    onChange={(e) => {
                      const shift = (e.nativeEvent as unknown as { shiftKey?: boolean }).shiftKey;
                      dispatch({ type: "select", name: c.name, mode: shift ? "range" : "toggle" });
                    }}
                  />
                </label>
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
              {fix ? (
                <button
                  type="button"
                  ref={(el) => {
                    if (el) fixButtons.current.set(c.name, el);
                    else fixButtons.current.delete(c.name);
                  }}
                  className={`btn btn-sm btn-ghost fix-toggle${openFix === c.name ? " on" : ""}`}
                  aria-expanded={openFix === c.name}
                  aria-controls={openFix === c.name ? panelId : undefined}
                  aria-label={`Fix ${partWords(c.name)}`}
                  title="Compare with the original, change the bleed, or redo this part"
                  onClick={() => {
                    if (openFix === c.name) closeFix();
                    else {
                      fix.onOpen();
                      setFixing(c.name);
                    }
                  }}
                >
                  <Icon name="wrench" size={18} />
                  Fix
                </button>
              ) : (
                <span aria-hidden />
              )}
              <Waveform
                peaks={player.peaks[c.name]}
                progress={progress}
                dimmed={!audible}
                label={`${label} waveform`}
                loop={loop}
                onSeekFraction={(f) => player.seek(f * player.duration)}
              />
            </li>
            {fix && openFix === c.name && (
              <li
                className="fix-row"
                // The part's colour for the panel's edge only: --wash itself would colour its buttons.
                style={{ "--part-wash": stemStyle(c.name)["--wash"] } as CSSProperties}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    closeFix();
                  }
                }}
              >
                <FixPanel part={c.name} id={panelId} mixer={mixer} dispatch={dispatch} fix={fix} onClose={closeFix} />
              </li>
            )}
            </Fragment>
          );
        })}
      </ul>
    </section>
  );
}

function Transport({ mixer, player, loop, dispatch, position: at }: Pick<Props, "mixer" | "player" | "dispatch"> & { loop: ReturnType<typeof loopFractions>; position: number }) {
  const original = mixer.listen === "original";
  const position = Math.min(at, player.duration);
  const band =
    loop && loop.b !== null
      ? ({ "--loop-a": String(loop.a), "--loop-b": String(loop.b) } as CSSProperties)
      : undefined;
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
      <button
        type="button"
        className="btn btn-icon btn-sm"
        onClick={player.stop}
        aria-label={mixer.loop.on ? "Back to the loop start" : "Back to start"}
        title={mixer.loop.on ? "Back to the loop start" : "Back to start"}
      >
        <Icon name="toStart" size={18} />
      </button>
      <span className="time">
        {formatTime(position)} / {formatTime(player.duration)}
      </span>
      <input
        type="range"
        className={`slider seek${band ? (loop?.on ? " seek-looped" : " seek-looped seek-loop-off") : ""}`}
        style={band}
        min={0}
        max={player.duration || 0}
        step={0.01}
        value={position}
        aria-label="Seek"
        aria-valuetext={`${formatTime(position)} of ${formatTime(player.duration)}`}
        onChange={(e) => player.seek(Number(e.target.value))}
      />
      <button
        type="button"
        className={`btn btn-sm btn-toggle-text listen-original${original ? " on" : ""}`}
        aria-pressed={original}
        aria-describedby="listen-why"
        title="Hear the original track instead of the parts (O)"
        data-testid="listen-original"
        onClick={() => dispatch({ type: "set_listen", listen: original ? "parts" : "original" })}
      >
        <Icon name="compare" size={18} />
        Original
      </button>
      <span id="listen-why" className="soft hint-inline listen-note">
        {original ? (player.hasOriginal ? "You hear the original track" : "You hear every part at full volume") : "You hear the parts"}
      </span>
    </div>
  );
}

/** Speed, transpose, the A-B loop and the count-in: the tools for practising along. */
function Practice({ mixer, player, dispatch, tempoBpm }: Pick<Props, "mixer" | "player" | "dispatch" | "tempoBpm">) {
  const shifter = player.pitchCorrectionAvailable;
  const { a, b, on } = mixer.loop;
  const canCount = countInBeatSeconds(tempoBpm, 1) !== null;
  const at = () => Math.min(player.playhead.get(), player.duration);
  return (
    <div className="practice" role="group" aria-label="Practice">
      <div className="practice-group speed">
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
        {/* The line saying what the box does sits outside its label: inside, it was read twice,
            once in the box's name and once as its description. */}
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
          {/* What the box does, in view: it was only in a tooltip, which a keyboard or touch user never sees. */}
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
        <output
          className="transpose-value"
          title="Semitones; double-click to go back to the original key"
          onDoubleClick={() => dispatch({ type: "set_transpose", semitones: 0 })}
        >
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

      <div className="practice-group loop" role="group" aria-labelledby="loop-label">
        <span id="loop-label" className="label">
          Loop
        </span>
        <button
          type="button"
          className="btn btn-sm loop-point"
          title="Loop start at the playhead ([)"
          aria-describedby="loop-a-time"
          onClick={() => dispatch({ type: "set_loop_point", which: "a", time: at(), duration: player.duration })}
        >
          Set A
        </button>
        <span className="loop-time" id="loop-a-time" data-testid="loop-a">
          {a === null ? <LoopTimeUnset /> : formatLoopTime(a)}
        </span>
        <button
          type="button"
          className="btn btn-sm loop-point"
          title="Loop end at the playhead (]): the loop starts"
          aria-describedby="loop-b-time"
          onClick={() => dispatch({ type: "set_loop_point", which: "b", time: at(), duration: player.duration })}
        >
          Set B
        </button>
        <span className="loop-time" id="loop-b-time" data-testid="loop-b">
          {b === null ? <LoopTimeUnset /> : formatLoopTime(b)}
        </span>
        <button
          type="button"
          className={`btn btn-sm btn-toggle-text${on ? " on" : ""}`}
          aria-pressed={on}
          aria-disabled={a === null || b === null || undefined}
          aria-describedby={a === null || b === null ? "loop-a-time loop-b-time" : undefined}
          title="Loop on or off (L)"
          onClick={a === null || b === null ? undefined : () => dispatch({ type: "toggle_loop" })}
        >
          <Icon name="loop" size={18} />
          Loop
        </button>
        <button type="button" className="btn btn-sm btn-ghost" aria-disabled={a === null || undefined} onClick={a === null ? undefined : () => dispatch({ type: "clear_loop" })}>
          Clear loop
        </button>
      </div>

      <div className="practice-group count-in">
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
          <span id="count-in-why" className="soft hint-inline">
            no tempo found
          </span>
        )}
      </div>
    </div>
  );
}

/** The backing track: one-click presets, and what to do with the selected parts. */
function Backing({ mixer, dispatch }: Pick<Props, "mixer" | "dispatch">) {
  const names = mixer.channels.map((c) => c.name);
  const presets = presetsFor(names);
  const count = mixer.selection.selected.length;
  const pressPreset = (p: Preset, active: boolean) =>
    // Pressing the active preset again goes back to hearing everything, like a toggle.
    dispatch({ type: "apply_preset", id: active && p.id !== "all" ? "all" : p.id });
  return (
    <div className="backing">
      <div className="backing-row" role="group" aria-labelledby="presets-label">
        <span id="presets-label" className="label">
          Presets
        </span>
        {presets.map((p) => {
          const active = presetMatches(mixer.channels, p);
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
      <div className="backing-row" role="group" aria-labelledby="selection-label">
        <span id="selection-label" className="label">
          Play
        </span>
        <button type="button" className="btn btn-sm" disabled={count === 0} onClick={() => dispatch({ type: "play_selection", mode: "only" })}>
          Only these
        </button>
        <button type="button" className="btn btn-sm" disabled={count === 0} onClick={() => dispatch({ type: "play_selection", mode: "except" })}>
          All except these
        </button>
        <span className="selection-status" role="status">
          {count === 0
            ? "Select parts below: click, Ctrl-click or Shift-click their names."
            : `${partsWords(count)} selected.`}
        </span>
        {count > 0 && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              // The button goes away with the selection: the focus goes to the mixer's title.
              dispatch({ type: "select_none" });
              requestAnimationFrame(() => document.getElementById("mixer-title")?.focus());
            }}
          >
            Select none
          </button>
        )}
      </div>
    </div>
  );
}

/** A loop point not set yet: a dash on screen, words for a screen reader. */
function LoopTimeUnset() {
  return (
    <>
      <span aria-hidden>–</span>
      <span className="visually-hidden">not set</span>
    </>
  );
}
