// Keyboard shortcuts of the mixer, as a pure function so they can be tested
// without a browser: given a key press and what has the focus, which action?
//
//   Space        play / pause
//   M, S         mute / solo the highlighted row
//   Up, Down     move the highlight to the previous / next row
//   Shift+Up/Down  select from the anchor to the previous / next row
//   Enter        add the highlighted row to the selection, or take it out
//   Ctrl+A, Esc  select every part / select none
//   [ ]  L       set the loop's start / end, loop on or off
//   O            hear the original track instead of the parts, and back (the A/B)
//
// A shortcut never steals a key from a control that needs it: typing in a text
// field, Space on a button or checkbox, arrows on a slider or a list. The letter and symbol
// keys can be turned off in Settings (WCAG 2.1.4: speech input types letters), `letters: false`.

export type Shortcut =
  | "toggle_play"
  | "mute"
  | "solo"
  | "row_up"
  | "row_down"
  | "extend_up"
  | "extend_down"
  | "select"
  | "select_all"
  | "select_none"
  | "loop_a"
  | "loop_b"
  | "toggle_loop"
  | "toggle_original";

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
}

export const SHORTCUT_HELP: { keys: string; action: string }[] = [
  { keys: "Space", action: "play / pause" },
  { keys: "↑ ↓", action: "choose a part" },
  { keys: "M", action: "mute it" },
  { keys: "S", action: "solo it" },
  { keys: "Enter", action: "select it" },
  { keys: "Shift ↑ ↓", action: "select more" },
  { keys: "[ ]", action: "loop start / end" },
  { keys: "L", action: "loop on / off" },
  { keys: "O", action: "original / parts" },
];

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

export function shortcutFor(press: KeyPress, opts: { letters?: boolean; outsideMixer?: boolean } = {}): Shortcut | null {
  const letters = opts.letters ?? true;
  const focus = focusKind(press.target);
  if (focus === "text") return null;
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  // The row keys (arrows, Enter, Escape) move and pick the mixer's rows: with the focus somewhere
  // else on the page (the Play along list, a heading), they are left to it.
  if (opts.outsideMixer && ["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(key)) return null;
  if ((press.ctrlKey || press.metaKey) && !press.altKey && key === "a" && focus !== "select") return "select_all";
  if (press.ctrlKey || press.altKey || press.metaKey) return null;

  if (press.code === "Space" || press.key === " ") {
    // Space activates buttons, checkboxes and opens lists: leave it to them.
    if (press.repeat || focus === "button" || focus === "toggle" || focus === "select") return null;
    return "toggle_play";
  }
  if (focus === "select") return null; // letters and arrows pick an option in a list
  if (!letters && ["m", "s", "l", "o", "[", "]"].includes(key)) return null;
  if (key === "m") return press.repeat ? null : "mute";
  if (key === "s") return press.repeat ? null : "solo";
  if (key === "l") return press.repeat ? null : "toggle_loop";
  if (key === "o") return press.repeat ? null : "toggle_original";
  if (key === "[") return press.repeat ? null : "loop_a";
  if (key === "]") return press.repeat ? null : "loop_b";
  if (key === "ArrowUp" || key === "ArrowDown") {
    // Arrows move sliders and radio groups natively.
    if (focus === "slider" || focus === "toggle") return null;
    if (press.shiftKey) return key === "ArrowUp" ? "extend_up" : "extend_down";
    return key === "ArrowUp" ? "row_up" : "row_down";
  }
  // Enter presses a focused button or link; on a row (or nothing) it selects.
  if (key === "Enter") return press.repeat || focus !== "other" ? null : "select";
  if (key === "Escape") return focus === "other" ? "select_none" : null;
  return null;
}
