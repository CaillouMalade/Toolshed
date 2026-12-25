// The player, docked at the bottom of the window and always in view while a track is open:
// play and pause, back and forward 10 seconds, where you are, the seek line with the loop on it,
// the speed and the A-B loop. In v0.1 there were two players, one in the mixer and one in Play
// along, and each scrolled away with its card. Comparing with the original moved to the Fix
// menu in v0.3 (and the O key).
//
// It re-renders when the mixer's state changes or playback starts and stops, never per frame:
// the time, the seek line and its spoken value follow the playhead themselves (playhead.ts).

import { memo, useEffect, useId, useRef, useState, type CSSProperties, type Dispatch } from "react";
import { formatTime } from "../mixer/clock";
import { MAX_SPEED, MIN_SPEED } from "../mixer/gains";
import { formatLoopTime } from "../mixer/practice";
import { seekKeyTarget, SKIP_SECONDS } from "../mixer/shortcuts";
import { usePlayheadFrame, usePlayheadValue, type Playhead } from "../playhead";
import type { Action, MixerState } from "../state";
import type { Player } from "../usePlayer";
import { canKeep, type KeptLoop } from "../practiceMemory";
import { DrillBar, type DrillBarProps } from "./DrillPanel";
import { Icon } from "./Icon";

interface Props {
  player: Pick<Player, "playing" | "playhead" | "duration" | "toggle" | "seek" | "skip" | "stop">;
  mixer: Pick<MixerState, "speed" | "loop">;
  dispatch: Dispatch<Action>;
  /** Practice memory (a prototype behind a flag): the track's kept loops, and Keep. Absent, the
   * bar is v0.4.1's. */
  keep?: { loops: readonly KeptLoop[]; onKeep: () => void };
  /** Prototype PROTO_COUNTIN: the beats A and B snap to (null or absent: no snapping, as released). */
  snapBeats?: readonly number[] | null;
  /** "Build up speed" on the loop (absent on a phone, and without practice memory). */
  drill?: Omit<DrillBarProps, "ready" | "speed">;
}

/**
 * Says the new speed, however it changed (the steps, the keys - and +, the reset): focus stays
 * where it was, so the value's own label is never read out. Silent when the bar first shows.
 */
function SpeedSaid({ speed }: { speed: number }) {
  const [said, setSaid] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaid(`Speed ${speed.toFixed(2)}x`);
  }, [speed]);
  return (
    <span className="visually-hidden" role="status" data-testid="pb-speed-said">
      {said}
    </span>
  );
}

export const PlayerBar = memo(function PlayerBar({ player, mixer, dispatch, keep, snapBeats, drill }: Props) {
  const { a, b, on } = mixer.loop;
  const loopReady = a !== null && b !== null;
  const slowest = mixer.speed <= MIN_SPEED + 1e-9;
  const fastest = mixer.speed >= MAX_SPEED - 1e-9;
  const setPoint = (which: "a" | "b") =>
    dispatch({ type: "set_loop_point", which, time: player.playhead.get(), duration: player.duration, ...(snapBeats ? { beats: snapBeats } : {}) });

  return (
    <div className="player-bar" role="region" aria-label="Player" data-testid="player-bar">
      <div className="player-bar-inner">
        <div className="pb-group pb-transport">
          <button
            type="button"
            className="btn btn-icon btn-sm pb-start"
            onClick={player.stop}
            aria-label={on ? "Back to the loop start" : "Back to the start"}
            title={on ? "Back to the loop start" : "Back to the start"}
          >
            <Icon name="toStart" size={18} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-primary btn-play"
            onClick={player.toggle}
            aria-label={player.playing ? "Pause" : "Play"}
            title="Play / pause (Space)"
            data-testid="play"
          >
            <Icon name={player.playing ? "pause" : "play"} />
          </button>
          <button type="button" className="btn btn-sm pb-skip" onClick={() => player.skip(-SKIP_SECONDS)} aria-label={`−${SKIP_SECONDS} s, back ${SKIP_SECONDS} seconds`} title={`Back ${SKIP_SECONDS} seconds (←)`}>
            −{SKIP_SECONDS} s
          </button>
          <button type="button" className="btn btn-sm pb-skip" onClick={() => player.skip(SKIP_SECONDS)} aria-label={`+${SKIP_SECONDS} s, forward ${SKIP_SECONDS} seconds`} title={`Forward ${SKIP_SECONDS} seconds (→)`}>
            +{SKIP_SECONDS} s
          </button>
        </div>

        <div className="pb-group pb-seek">
          <PlayerTime playhead={player.playhead} duration={player.duration} />
          <SeekLine playhead={player.playhead} duration={player.duration} loop={mixer.loop} onSeek={player.seek} onBack={drill?.active && !drill.active.override ? () => player.skip(-SKIP_SECONDS) : undefined} />
        </div>

        <div className="pb-group pb-speed" role="group" aria-label="Speed">
          <button
            type="button"
            className="btn btn-icon btn-sm btn-step"
            aria-label="Slower"
            title="Slower (−)"
            aria-disabled={slowest || undefined}
            onClick={slowest ? undefined : () => dispatch({ type: "step_speed", delta: -1 })}
          >
            <Icon name="minus" size={18} />
          </button>
          <SpeedMenu speed={mixer.speed} dispatch={dispatch} />
          <button
            type="button"
            className="btn btn-icon btn-sm btn-step"
            aria-label="Faster"
            title="Faster (+)"
            aria-disabled={fastest || undefined}
            onClick={fastest ? undefined : () => dispatch({ type: "step_speed", delta: 1 })}
          >
            <Icon name="plus" size={18} />
          </button>
          {/* Kept in the layout at 1.00x, so the loop's controls never move. */}
          <button
            type="button"
            className="btn btn-sm btn-ghost pb-speed-reset"
            aria-label="Back to 1.00x"
            title="Back to 1.00x"
            style={mixer.speed === 1 ? { visibility: "hidden" } : undefined}
            onClick={() => dispatch({ type: "set_speed", speed: 1 })}
          >
            1x
          </button>
          <SpeedSaid speed={mixer.speed} />
        </div>

        <div className="pb-group pb-loop" role="group" aria-label="Loop">
          <button type="button" className="btn btn-sm loop-point" aria-label="Set A, loop start here" title={`Loop start at the playhead ([)${a === null ? "" : `: now ${formatLoopTime(a)}`}`} onClick={() => setPoint("a")}>
            Set A
          </button>
          <button type="button" className="btn btn-sm loop-point" aria-label="Set B, loop end here" title={`Loop end at the playhead (])${b === null ? "" : `: now ${formatLoopTime(b)}`}`} onClick={() => setPoint("b")}>
            Set B
          </button>
          <button
            type="button"
            className={`btn btn-sm btn-toggle-text${on ? " on" : ""}`}
            aria-pressed={on}
            aria-disabled={!loopReady || undefined}
            aria-describedby="pb-loop-words"
            title="Loop on or off (L)"
            onClick={loopReady ? () => dispatch({ type: "toggle_loop" }) : undefined}
          >
            <Icon name="loop" size={18} />
            Loop
          </button>
          {/* Always there, so setting A or B is seen and heard. */}
          <span id="pb-loop-words" className="soft pb-loop-words" role="status" data-testid="pb-loop">
            <LoopWords a={a} b={b} />
          </span>
          {/* Kept in the layout when there is nothing to clear. */}
          <button
            type="button"
            className="btn btn-icon btn-sm btn-ghost pb-loop-clear"
            aria-label="Clear the loop"
            title="Clear the loop"
            style={a === null && b === null ? { visibility: "hidden" } : undefined}
            onClick={() => dispatch({ type: "clear_loop" })}
          >
            <Icon name="close" size={16} />
          </button>
          {/* Kept in the layout when there is nothing to keep, so the seek line keeps its width. */}
          {keep && (
            <button
              type="button"
              className="btn btn-sm loop-point pb-keep"
              title="Keep this loop (K)"
              data-testid="pb-keep"
              style={canKeep(keep.loops, mixer.loop) ? undefined : { visibility: "hidden" }}
              onClick={keep.onKeep}
            >
              Keep
            </button>
          )}
        </div>

        {drill && <DrillBar {...drill} ready={loopReady} speed={mixer.speed} />}
      </div>
    </div>
  );
});

/** The speeds one click away: the usual practice steps down to half, and one faster. */
export const SPEED_PRESETS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.25] as const;

/**
 * The speed, as a button: it opens the presets (0.70x was six clicks on "−"), a menu of radio
 * items with the current one checked, keyboard as the Fix menu (arrows, Home, End, Escape). The
 * mouse wheel over the speed steps it, a step a notch, without scrolling the page.
 */
export function SpeedMenu({ speed, dispatch, defaultOpen = false }: { speed: number; dispatch: Dispatch<Action>; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
  const focusItem = (i: number) => {
    const all = items();
    if (all.length) all[(i + all.length) % all.length].focus();
  };
  const current = SPEED_PRESETS.findIndex((p) => Math.abs(p - speed) < 1e-9);
  const show = () => {
    setOpen(true);
    requestAnimationFrame(() => focusItem(current >= 0 ? current : SPEED_PRESETS.indexOf(1)));
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  // A wheel notch over the speed is one step; the page must not scroll under the player bar,
  // which needs a listener that is not passive (React's wheel handler is).
  useEffect(() => {
    const el = button.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      dispatch({ type: "step_speed", delta: e.deltaY < 0 ? 1 : -1 });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [dispatch]);

  return (
    <span className="pb-speed-menu">
      <button
        ref={button}
        type="button"
        className={`btn btn-sm btn-ghost pb-speed-value${open ? " on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Speed ${speed.toFixed(2)}x, choose a speed`}
        title="Choose a speed (the wheel steps it)"
        data-testid="pb-speed"
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show();
          }
        }}
      >
        {speed.toFixed(2)}x
      </button>
      {open && (
        <ul
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Speed"
          className="sketch menu pb-speed-presets"
          data-testid="pb-speed-presets"
          onKeyDown={(e) => {
            const at = items().indexOf(document.activeElement as HTMLElement);
            if (e.key === "ArrowDown") focusItem(at + 1);
            else if (e.key === "ArrowUp") focusItem(at - 1);
            else if (e.key === "Home") focusItem(0);
            else if (e.key === "End") focusItem(-1);
            else if (e.key === "Escape") close();
            else if (e.key === "Tab") setOpen(false);
            else return;
            if (e.key !== "Tab") e.preventDefault();
            e.stopPropagation();
          }}
        >
          {SPEED_PRESETS.map((p, i) => (
            <li key={p} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={i === current}
                tabIndex={-1}
                className="menu-item"
                onClick={() => {
                  close();
                  dispatch({ type: "set_speed", speed: p });
                }}
              >
                {p.toFixed(2)}x
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

/** Where the loop points are, short: "A 0:12.3 · B 0:20.0", or what to do first. A point not set
 * shows a dash and is read as "not set". */
export function LoopWords({ a, b }: { a: number | null; b: number | null }) {
  if (a === null && b === null) return <>Set A, then B</>;
  return (
    <>
      A {a === null ? <Unset /> : formatLoopTime(a)} · B {b === null ? <Unset /> : formatLoopTime(b)}
    </>
  );
}

function Unset() {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="visually-hidden">not set</span>
    </>
  );
}

/** "1:23 / 3:00": re-renders once a second, not once a frame. */
function PlayerTime({ playhead, duration }: { playhead: Playhead; duration: number }) {
  const second = usePlayheadValue(playhead, (t) => Math.floor(Math.min(t, duration)));
  return (
    <span className="time" aria-hidden="true" data-testid="pb-time">
      {formatTime(second)} / {formatTime(duration)}
    </span>
  );
}

/**
 * The seek line. A native slider (keyboard, screen readers and touch for free) whose value is set
 * from the playhead straight on the element, only when the thumb would move by a pixel, and not
 * while it is being dragged. Its spoken value changes once a second.
 */
function SeekLine({
  playhead,
  duration,
  loop,
  onSeek,
  onBack,
}: {
  playhead: Playhead;
  duration: number;
  loop: MixerState["loop"];
  onSeek: (seconds: number) => void;
  /** What ← does instead of 10 s back: this pass over again, while a ladder is climbed. */
  onBack?: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  const last = useRef({ value: -1, second: -1 });
  // Its width, kept by a ResizeObserver: read on every frame, clientWidth forced a layout each
  // time anything on the page had changed (a click), before the frame's own.
  const width = useRef(600);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    const watch = new ResizeObserver(([e]) => {
      width.current = e.contentRect.width || 600;
    });
    watch.observe(input);
    return () => watch.disconnect();
  }, []);
  usePlayheadFrame(playhead, (t) => {
    const input = ref.current;
    if (!input || dragging.current || duration <= 0) return;
    const at = Math.min(Math.max(0, t), duration);
    const step = duration / Math.max(1, width.current);
    if (Math.abs(at - last.current.value) >= step) {
      input.value = String(at);
      last.current.value = at;
    }
    const second = Math.floor(at);
    if (second !== last.current.second) {
      last.current.second = second;
      input.setAttribute("aria-valuetext", `${formatTime(second)} of ${formatTime(duration)}`);
    }
  });
  useEffect(() => {
    last.current = { value: -1, second: -1 };
  }, [duration]);

  const band =
    loop.a !== null && loop.b !== null && duration > 0
      ? ({ "--loop-a": String(loop.a / duration), "--loop-b": String(loop.b / duration) } as CSSProperties)
      : undefined;
  return (
    <input
      ref={ref}
      type="range"
      className={`slider seek${band ? (loop.on ? " seek-looped" : " seek-looped seek-loop-off") : ""}`}
      style={band}
      min={0}
      max={duration || 0}
      step={0.01}
      defaultValue={0}
      aria-label="Seek"
      data-testid="seek"
      onPointerDown={() => {
        dragging.current = true;
      }}
      onPointerUp={() => {
        dragging.current = false;
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
      onChange={(e) => onSeek(Number(e.target.value))}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === "ArrowLeft" && onBack) {
          e.preventDefault();
          return onBack();
        }
        const to = seekKeyTarget(e.key, Number(e.currentTarget.value), duration);
        if (to === null) return;
        e.preventDefault();
        e.currentTarget.value = String(to);
        onSeek(to);
      }}
    />
  );
}
