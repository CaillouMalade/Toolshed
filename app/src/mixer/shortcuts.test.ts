import { describe, expect, it } from "vitest";
import { DRILL_HELP, KEEP_HELP, outsideMixer, seekKeyTarget, SHORTCUT_HELP, shortcutFor, SKIP_SECONDS, type KeyPress } from "./shortcuts";

const on = (tagName: string, type?: string) => ({ tagName, type });
const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({ key, code: key === " " ? "Space" : undefined, ...extra });

describe("shortcutFor", () => {
  it("maps the player and mixer keys when nothing special has the focus", () => {
    expect(shortcutFor(press(" "))).toBe("toggle_play");
    expect(shortcutFor(press("ArrowLeft"))).toBe("seek_back");
    expect(shortcutFor(press("ArrowRight", { target: on("BUTTON") }))).toBe("seek_forward");
    expect(shortcutFor(press("-"))).toBe("slower");
    expect(shortcutFor(press("+"))).toBe("faster");
    expect(shortcutFor(press("="))).toBe("faster"); // + without Shift on most layouts
    expect(shortcutFor(press("m"))).toBe("mute");
    expect(shortcutFor(press("M"))).toBe("mute"); // caps lock or shift
    expect(shortcutFor(press("s"))).toBe("solo");
    expect(shortcutFor(press("ArrowUp"))).toBe("row_up");
    expect(shortcutFor(press("ArrowDown", { target: on("LI") }))).toBe("row_down");
    expect(shortcutFor(press("x"))).toBeNull();
    expect(shortcutFor(press("Enter"))).toBeNull();
    expect(shortcutFor(press("Escape"))).toBeNull();
    expect(shortcutFor(press("a", { ctrlKey: true }))).toBeNull();
  });

  it("loops, compares with the original, and lets the letters be turned off", () => {
    expect(shortcutFor(press("["))).toBe("loop_a");
    expect(shortcutFor(press("]", { target: on("INPUT", "range") }))).toBe("loop_b");
    expect(shortcutFor(press("l"))).toBe("toggle_loop");
    expect(shortcutFor(press("L", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("o"))).toBe("toggle_original");
    expect(shortcutFor(press("O", { target: on("BUTTON") }))).toBe("toggle_original");
    expect(shortcutFor(press("o", { repeat: true }))).toBeNull();
    // Letter keys off (Settings): the letters and symbols do nothing, the other keys still work.
    for (const k of ["m", "s", "l", "o", "[", "]", "-", "+"]) expect(shortcutFor(press(k), { letters: false })).toBeNull();
    expect(shortcutFor(press(" "), { letters: false })).toBe("toggle_play");
    expect(shortcutFor(press("ArrowDown"), { letters: false })).toBe("row_down");
    expect(shortcutFor(press("ArrowRight"), { letters: false })).toBe("seek_forward");
  });

  it("holding - or + keeps changing the speed; holding a letter does not repeat it", () => {
    expect(shortcutFor(press("-", { repeat: true }))).toBe("slower");
    expect(shortcutFor(press("m", { repeat: true }))).toBeNull();
    expect(shortcutFor(press(" ", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("ArrowDown", { repeat: true }))).toBe("row_down"); // holding the arrow walks the rows
  });

  it("never fires while typing", () => {
    for (const target of [on("INPUT", "text"), on("INPUT", "search"), on("INPUT"), on("textarea"), { tagName: "DIV", isContentEditable: true }]) {
      for (const key of [" ", "m", "s", "ArrowUp", "ArrowLeft", "-"]) expect(shortcutFor(press(key, { target }))).toBeNull();
    }
  });

  it("leaves Space to a button or a box reached with the keyboard, and arrows to sliders", () => {
    expect(shortcutFor(press(" ", { target: on("BUTTON") }))).toBeNull();
    expect(shortcutFor(press(" ", { target: on("BUTTON"), focusVisible: true }))).toBeNull();
    expect(shortcutFor(press(" ", { target: on("INPUT", "checkbox"), focusVisible: true }))).toBeNull();
    expect(shortcutFor(press(" ", { target: on("SELECT") }))).toBeNull();
    expect(shortcutFor(press("ArrowUp", { target: on("INPUT", "range") }))).toBeNull();
    expect(shortcutFor(press("ArrowLeft", { target: on("INPUT", "range") }))).toBeNull();
    expect(shortcutFor(press("ArrowRight", { target: on("INPUT", "radio") }))).toBeNull();
    expect(shortcutFor(press("ArrowDown", { target: on("SELECT") }))).toBeNull();
    expect(shortcutFor(press("m", { target: on("SELECT") }))).toBeNull();
    // ...but letters still work on buttons and sliders, and Space on a slider plays.
    expect(shortcutFor(press("m", { target: on("BUTTON") }))).toBe("mute");
    expect(shortcutFor(press("s", { target: on("INPUT", "range") }))).toBe("solo");
    expect(shortcutFor(press(" ", { target: on("INPUT", "range") }))).toBe("toggle_play");
    expect(shortcutFor(press("ArrowDown", { target: on("BUTTON") }))).toBe("row_down");
  });

  it("after a click on a button or a box, Space plays instead of pressing it again", () => {
    expect(shortcutFor(press(" ", { target: on("BUTTON"), focusVisible: false }))).toBe("toggle_play");
    expect(shortcutFor(press(" ", { target: on("INPUT", "checkbox"), focusVisible: false }))).toBe("toggle_play");
    expect(shortcutFor(press(" ", { target: on("SELECT"), focusVisible: false }))).toBeNull();
  });

  it("ignores modifier combinations", () => {
    expect(shortcutFor(press("s", { ctrlKey: true }))).toBeNull(); // Ctrl+S is not solo
    expect(shortcutFor(press("m", { metaKey: true }))).toBeNull();
    expect(shortcutFor(press(" ", { altKey: true }))).toBeNull();
    expect(shortcutFor(press("ArrowLeft", { altKey: true }))).toBeNull(); // browser back
  });
});

describe("the row keys outside the mixer", () => {
  it("leave Up and Down to the rest of the page, but keep play, seeking and the letters", () => {
    const press = (key: string) => ({ key, code: key === " " ? "Space" : key, ctrlKey: false, altKey: false, metaKey: false, repeat: false, shiftKey: false, target: null });
    for (const key of ["ArrowUp", "ArrowDown"]) expect(shortcutFor(press(key), { outsideMixer: true })).toBeNull();
    expect(shortcutFor(press("ArrowDown"))).toBe("row_down");
    expect(shortcutFor(press(" "), { outsideMixer: true })).toBe("toggle_play");
    expect(shortcutFor(press("ArrowLeft"), { outsideMixer: true })).toBe("seek_back");
    expect(shortcutFor(press("m"), { outsideMixer: true })).toBe("mute");
    // The page itself is outside: ↑ and ↓ scroll it (v0.2 moved the mixer's row).
    const inMixer = { closest: (sel: string) => (sel === ".mixer" ? {} : null) };
    const body = { closest: () => null };
    expect(outsideMixer(body)).toBe(true);
    expect(outsideMixer(null)).toBe(true);
    expect(outsideMixer(inMixer)).toBe(false);
  });
});

describe("arrow keys on the focused seek line", () => {
  it("move 10 s, like the arrows anywhere else, and stay inside the track", () => {
    expect(SKIP_SECONDS).toBe(10);
    expect(seekKeyTarget("ArrowRight", 30, 180)).toBe(40);
    expect(seekKeyTarget("ArrowUp", 30, 180)).toBe(40);
    expect(seekKeyTarget("ArrowLeft", 30, 180)).toBe(20);
    expect(seekKeyTarget("ArrowDown", 30, 180)).toBe(20);
    expect(seekKeyTarget("ArrowLeft", 4, 180)).toBe(0);
    expect(seekKeyTarget("ArrowRight", 175, 180)).toBe(180);
  });

  it("leave Home, End and the other keys to the slider", () => {
    for (const key of ["Home", "End", "PageUp", " ", "a"]) expect(seekKeyTarget(key, 30, 180)).toBeNull();
  });
});

describe("K keeps the loop (practice memory, a prototype)", () => {
  it("does nothing unless practice memory is on", () => {
    expect(shortcutFor(press("k"))).toBeNull();
    expect(shortcutFor(press("k"), { keep: false })).toBeNull();
    expect(SHORTCUT_HELP).not.toContainEqual(KEEP_HELP);
  });

  it("keeps the loop when it is on, as the other letters: not when typing, repeated or turned off", () => {
    expect(shortcutFor(press("k"), { keep: true })).toBe("keep_loop");
    expect(shortcutFor(press("K"), { keep: true })).toBe("keep_loop");
    expect(shortcutFor(press("k", { target: on("INPUT", "text") }), { keep: true })).toBeNull();
    expect(shortcutFor(press("k", { repeat: true }), { keep: true })).toBeNull();
    expect(shortcutFor(press("k", { metaKey: true }), { keep: true })).toBeNull();
    expect(shortcutFor(press("k"), { keep: true, letters: false })).toBeNull();
  });
});

describe("D, build up speed", () => {
  it("only where the app offers it, and as the other letters", () => {
    expect(shortcutFor(press("d"))).toBeNull();
    expect(shortcutFor(press("d"), { drill: true })).toBe("toggle_drill");
    expect(shortcutFor(press("D"), { drill: true })).toBe("toggle_drill");
    expect(shortcutFor(press("d", { repeat: true }), { drill: true })).toBeNull();
    expect(shortcutFor(press("d", { ctrlKey: true }), { drill: true })).toBeNull();
    expect(shortcutFor(press("d", { target: on("INPUT", "text") }), { drill: true })).toBeNull();
    expect(shortcutFor(press("d", { target: on("SELECT") }), { drill: true })).toBeNull();
    expect(shortcutFor(press("d"), { drill: true, letters: false })).toBeNull();
    expect(SHORTCUT_HELP).not.toContainEqual(DRILL_HELP);
  });
});
