// Keyboard shortcuts of the player and the mixer, as a pure function so they can be tested
// without a browser: given a key press and what has the focus, which action?
//
//   Space        play / pause
//   Left, Right  back / forward 10 seconds
//   -  +         slower / faster
//   Up, Down     move the highlight to the previous / next part (focus in the mixer; on the
//                page itself they scroll, as everywhere)
//   M            take the highlighted part out of the mix and back (its chip in "Parts heard")
//   S            hear the highlighted part alone, and everything again (a double-click on the chip)
//   [ ]  L       set the loop's start / end, loop on or off
//   O            hear the original track instead of the parts, and back (the A/B)
//   K            keep the loop (practice memory, a prototype: only with `keep: true`)
//   D            build up speed on the loop, and stop (only with `drill: true`)
//
// A shortcut never steals a key from a control that needs it: typing in a text field, Space on a
// button or checkbox reached with the keyboard, arrows on a slider or a list. A button that was
// clicked keeps the focus but not Space: Space plays, as everywhere else on the page (in v0.1 a
// click on Mute, then Space, muted again). The letter and symbol keys can be turned off in
// Settings (WCAG 2.1.4: speech input types letters), `letters: false`.

export type Shortcut =
  | "toggle_play"
  | "seek_back"
  | "seek_forward"
  | "slower"
  | "faster"
  | "mute"
  | "solo"
  | "row_up"
  | "row_down"
  | "loop_a"
  | "loop_b"
  | "toggle_loop"
  | "toggle_original"
  | "keep_loop"
  | "toggle_drill";

/** Seconds the arrow keys and the player's -10 s and +10 s buttons move. */
export const SKIP_SECONDS = 10;

export interface KeyPress {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  /** The focused element: tag name (any case), input type, contenteditable flag. */
  target?: { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  /** The focused element shows a keyboard focus ring (:focus-visible); false after a click. */
  focusVisible?: boolean;
}

export const SHORTCUT_HELP: { keys: string; action: string }[] = [
  { keys: "Space", action: "play / pause" },
  { keys: "← →", action: "back / forward 10 s" },
  { keys: "− +", action: "slower / faster" },
  { keys: "↑ ↓", action: "choose a part (in the mixer)" },
  { keys: "M", action: "take it out / back" },
  { keys: "S", action: "hear it alone / everything" },
  { keys: "[ ]", action: "loop start / end" },
  { keys: "L", action: "loop on / off" },
  { keys: "O", action: "original / parts" },
];

/** K, listed only when practice memory is on. */
export const KEEP_HELP = { keys: "K", action: "keep the loop" };

/** D, listed where the app can build up speed. */
export const DRILL_HELP = { keys: "D", action: "build up speed on / off" };

/** Input types that do not take typed text (so letter shortcuts still work on them). */
const NON_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

type Focus = "text" | "button" | "toggle" | "slider" | "select" | "other";

function focusKind(target: KeyPress["target"]): Focus {
  if (!target) return "other";
  if (target.isContentEditable) return "text";
  const tag = (target.tagName ?? "").toUpperCase();
  const type = (target.type ?? "").toLowerCase();
  if (tag === "TEXTAREA") return "text";
  if (tag === "SELECT") return "select";
  if (tag === "BUTTON" || tag === "SUMMARY" || tag === "A") return "button";
  if (tag === "INPUT") {
    if (type === "range") return "slider";
    if (type === "checkbox" || type === "radio") return "toggle";
    if (NON_TEXT_INPUTS.has(type)) return "button";
    return "text";
  }
  return "other";
}

const SYMBOLS = ["m", "s", "l", "o", "[", "]", "-", "+", "="];

export function shortcutFor(press: KeyPress, opts: { letters?: boolean; outsideMixer?: boolean; keep?: boolean; drill?: boolean } = {}): Shortcut | null {
  const letters = opts.letters ?? true;
  const focus = focusKind(press.target);
  if (focus === "text") return null;
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  if (press.ctrlKey || press.altKey || press.metaKey) return null;

  if (press.code === "Space" || press.key === " ") {
    if (press.repeat || focus === "select") return null;
    // Space presses a button or ticks a box reached with the keyboard; after a click, it plays.
    if ((focus === "button" || focus === "toggle") && press.focusVisible !== false) return null;
    return "toggle_play";
  }
  if (focus === "select") return null; // letters and arrows pick an option in a list
  if (key === "ArrowLeft" || key === "ArrowRight") {
    // Arrows move sliders and radio groups natively.
    if (focus === "slider" || focus === "toggle") return null;
    return key === "ArrowLeft" ? "seek_back" : "seek_forward";
  }
  // The row keys move the mixer's highlight: with the focus somewhere else on the page (the
  // page itself, the Play along lists, a heading), they are left to it and scroll.
  if (key === "ArrowUp" || key === "ArrowDown") {
    if (opts.outsideMixer || focus === "slider" || focus === "toggle") return null;
    return key === "ArrowUp" ? "row_up" : "row_down";
  }
  if (!letters && (SYMBOLS.includes(key) || key === "k" || key === "d")) return null;
  if (key === "-") return "slower";
  if (key === "+" || key === "=") return "faster";
  if (press.repeat) return null;
  if (key === "m") return "mute";
  if (key === "s") return "solo";
  if (key === "l") return "toggle_loop";
  if (key === "o") return "toggle_original";
  if (key === "[") return "loop_a";
  if (key === "]") return "loop_b";
  if (key === "k" && opts.keep) return "keep_loop";
  if (key === "d" && opts.drill) return "toggle_drill";
  return null;
}

/**
 * Whether a key press lands outside the mixer, for the row keys: anywhere but inside it,
 * including the page itself (focus on the body, where ↑ and ↓ scroll).
 */
export function outsideMixer(target: { closest?: (selector: string) => unknown } | null): boolean {
  return !target || typeof target.closest !== "function" || !target.closest(".mixer");
}

/**
 * Where an arrow key on the focused seek line goes: 10 s back or on, like ← and → anywhere else
 * (a range input's own step is 0.01 s, fine for a pointer, useless for a key). Home, End and
 * the other keys are left to the slider (null).
 */
export function seekKeyTarget(key: string, at: number, duration: number): number | null {
  const back = key === "ArrowLeft" || key === "ArrowDown";
  const on = key === "ArrowRight" || key === "ArrowUp";
  if (!back && !on) return null;
  return Math.min(Math.max(0, at + (back ? -SKIP_SECONDS : SKIP_SECONDS)), Math.max(0, duration));
}
