// Keyboard shortcuts of the mixer, as a pure function so they can be tested
// without a browser: given a key press and what has the focus, which action?
//
//   Space        play / pause
//   M, S         mute / solo the highlighted row
//   Up, Down     move the highlight to the previous / next row
//
// A shortcut never steals a key from a control that needs it: typing in a text
// field, Space on a button or checkbox, arrows on a slider or a list.

export type Shortcut = "toggle_play" | "mute" | "solo" | "row_up" | "row_down";

export interface KeyPress {
  key: string;
  code?: string;
  ctrlKey?: boolean;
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

export function shortcutFor(press: KeyPress): Shortcut | null {
  if (press.ctrlKey || press.altKey || press.metaKey) return null;
  const focus = focusKind(press.target);
  if (focus === "text") return null;

  if (press.code === "Space" || press.key === " ") {
    // Space activates buttons, checkboxes and opens lists: leave it to them.
    if (press.repeat || focus === "button" || focus === "toggle" || focus === "select") return null;
    return "toggle_play";
  }
  if (focus === "select") return null; // letters and arrows pick an option in a list
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  if (key === "m") return press.repeat ? null : "mute";
  if (key === "s") return press.repeat ? null : "solo";
  if (key === "ArrowUp" || key === "ArrowDown") {
    // Arrows move sliders and radio groups natively.
    if (focus === "slider" || focus === "toggle") return null;
    return key === "ArrowUp" ? "row_up" : "row_down";
  }
  return null;
}
