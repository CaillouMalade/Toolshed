import { describe, expect, it } from "vitest";
import { shortcutFor, type KeyPress } from "./shortcuts";

const on = (tagName: string, type?: string) => ({ tagName, type });
const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({ key, code: key === " " ? "Space" : undefined, ...extra });

describe("shortcutFor", () => {
  it("maps the mixer keys when nothing special has the focus", () => {
    expect(shortcutFor(press(" "))).toBe("toggle_play");
    expect(shortcutFor(press("m"))).toBe("mute");
    expect(shortcutFor(press("M"))).toBe("mute"); // caps lock or shift
    expect(shortcutFor(press("s"))).toBe("solo");
    expect(shortcutFor(press("ArrowUp"))).toBe("row_up");
    expect(shortcutFor(press("ArrowDown", { target: on("LI") }))).toBe("row_down");
    expect(shortcutFor(press("x"))).toBeNull();
    expect(shortcutFor(press("Enter"))).toBe("select");
    expect(shortcutFor(press("Enter", { target: on("LI") }))).toBe("select");
  });

  it("selects, loops and leaves Enter and Escape to the controls that need them", () => {
    expect(shortcutFor(press("ArrowDown", { shiftKey: true }))).toBe("extend_down");
    expect(shortcutFor(press("ArrowUp", { shiftKey: true, target: on("LI") }))).toBe("extend_up");
    expect(shortcutFor(press("a", { ctrlKey: true }))).toBe("select_all");
    expect(shortcutFor(press("A", { metaKey: true, target: on("BUTTON") }))).toBe("select_all");
    expect(shortcutFor(press("a", { ctrlKey: true, target: on("INPUT", "text") }))).toBeNull(); // select the text
    expect(shortcutFor(press("Escape"))).toBe("select_none");
    expect(shortcutFor(press("Escape", { target: on("BUTTON") }))).toBeNull();
    expect(shortcutFor(press("Enter", { target: on("BUTTON") }))).toBeNull(); // presses the button
    expect(shortcutFor(press("Enter", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("["))).toBe("loop_a");
    expect(shortcutFor(press("o"))).toBe("toggle_original");
    expect(shortcutFor(press("O", { target: on("BUTTON") }))).toBe("toggle_original");
    expect(shortcutFor(press("o", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("o", { target: on("INPUT", "text") }))).toBeNull();
    // Letter keys off (Settings): the letters do nothing, the other keys still work.
    for (const k of ["m", "s", "l", "o", "[", "]"]) expect(shortcutFor(press(k), { letters: false })).toBeNull();
    expect(shortcutFor(press(" "), { letters: false })).toBe("toggle_play");
    expect(shortcutFor(press("ArrowDown"), { letters: false })).toBe("row_down");
    expect(shortcutFor(press("]", { target: on("INPUT", "range") }))).toBe("loop_b");
    expect(shortcutFor(press("l"))).toBe("toggle_loop");
    expect(shortcutFor(press("L", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("[", { target: on("INPUT", "text") }))).toBeNull();
  });

  it("never fires while typing", () => {
    for (const target of [on("INPUT", "text"), on("INPUT", "search"), on("INPUT"), on("textarea"), { tagName: "DIV", isContentEditable: true }]) {
      for (const key of [" ", "m", "s", "ArrowUp"]) expect(shortcutFor(press(key, { target }))).toBeNull();
    }
  });

  it("leaves Space to buttons, checkboxes and lists, and arrows to sliders", () => {
    expect(shortcutFor(press(" ", { target: on("BUTTON") }))).toBeNull();
    expect(shortcutFor(press(" ", { target: on("INPUT", "checkbox") }))).toBeNull();
    expect(shortcutFor(press(" ", { target: on("SELECT") }))).toBeNull();
    expect(shortcutFor(press("ArrowUp", { target: on("INPUT", "range") }))).toBeNull();
    expect(shortcutFor(press("ArrowDown", { target: on("SELECT") }))).toBeNull();
    expect(shortcutFor(press("m", { target: on("SELECT") }))).toBeNull();
    // ...but letters still work on buttons and sliders, and Space on a slider plays.
    expect(shortcutFor(press("m", { target: on("BUTTON") }))).toBe("mute");
    expect(shortcutFor(press("s", { target: on("INPUT", "range") }))).toBe("solo");
    expect(shortcutFor(press(" ", { target: on("INPUT", "range") }))).toBe("toggle_play");
    expect(shortcutFor(press("ArrowDown", { target: on("BUTTON") }))).toBe("row_down");
  });

  it("ignores modifier combinations and key repeat", () => {
    expect(shortcutFor(press("s", { ctrlKey: true }))).toBeNull(); // Ctrl+S is not solo
    expect(shortcutFor(press("m", { metaKey: true }))).toBeNull();
    expect(shortcutFor(press(" ", { altKey: true }))).toBeNull();
    expect(shortcutFor(press("m", { repeat: true }))).toBeNull();
    expect(shortcutFor(press(" ", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("ArrowDown", { repeat: true }))).toBe("row_down"); // holding the arrow walks the rows
  });
});

describe("the row keys outside the mixer", () => {
  it("leave arrows, Enter and Escape to the rest of the page, but keep play and the letters", () => {
    const press = (key: string) => ({ key, code: key === " " ? "Space" : key, ctrlKey: false, altKey: false, metaKey: false, repeat: false, shiftKey: false, target: null });
    for (const key of ["ArrowUp", "ArrowDown", "Enter", "Escape"]) expect(shortcutFor(press(key), { outsideMixer: true })).toBeNull();
    expect(shortcutFor(press("ArrowDown"))).toBe("row_down");
    expect(shortcutFor(press(" "), { outsideMixer: true })).toBe("toggle_play");
    expect(shortcutFor(press("m"), { outsideMixer: true })).toBe("mute");
  });
});
