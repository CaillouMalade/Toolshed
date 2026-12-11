import { describe, expect, it } from "vitest";
import { clampWidth, DEFAULT_WIDTH, dockMode, dragWidth, keyWidth, KEY_STEP, MIN_MAIN, MIN_WIDTH, maxWidth } from "./utilitiesDock";

describe("the Utilities panel's dock (utilities-v2)", () => {
  it("docks beside the app on the desktop, from the 640 px window up, and lies over it otherwise", () => {
    expect(dockMode(640)).toBe("docked");
    expect(dockMode(1440)).toBe("docked");
    expect(dockMode(MIN_WIDTH + MIN_MAIN)).toBe("docked");
    expect(dockMode(MIN_WIDTH + MIN_MAIN - 1)).toBe("over");
    expect(dockMode(1440, { phone: true })).toBe("over"); // the phone's sheet or drawer
    expect(dockMode(1440, { containerQueries: false })).toBe("over"); // WebKit before Safari 16
  });

  it("is 336 px at first, from 260 px to half the window, and never leaves the app under 360 px", () => {
    expect(clampWidth(null, 1440)).toBe(DEFAULT_WIDTH);
    expect(DEFAULT_WIDTH).toBe(336);
    expect(maxWidth(1440)).toBe(720);
    expect(clampWidth(5000, 1440)).toBe(720);
    expect(clampWidth(100, 1440)).toBe(MIN_WIDTH);
    // A 640 px window: at most 280 px, leaving the app 360.
    expect(maxWidth(640)).toBe(280);
    expect(clampWidth(null, 640)).toBe(280);
    expect(640 - clampWidth(500, 640)).toBe(MIN_MAIN);
    // 700: half the window would leave 350, so 340.
    expect(maxWidth(700)).toBe(340);
    // Never under the narrowest, even where it cannot fit (then it lies over the page).
    expect(clampWidth(null, 500)).toBe(MIN_WIDTH);
  });

  it("follows a drag of its left edge: leftwards wider, rightwards narrower, within its limits", () => {
    expect(dragWidth(336, 1100, 1000, 1440)).toBe(436);
    expect(dragWidth(336, 1100, 1150, 1440)).toBe(286);
    expect(dragWidth(336, 1100, 200, 1440)).toBe(720);
    expect(dragWidth(336, 1100, 1400, 1440)).toBe(MIN_WIDTH);
  });

  it("takes the arrow keys (Shift for bigger steps), Home and End, and leaves other keys alone", () => {
    expect(keyWidth("ArrowLeft", false, 336, 1440)).toBe(336 + KEY_STEP);
    expect(keyWidth("ArrowRight", false, 336, 1440)).toBe(336 - KEY_STEP);
    expect(keyWidth("ArrowLeft", true, 336, 1440)).toBe(336 + 4 * KEY_STEP);
    expect(keyWidth("ArrowRight", true, 270, 1440)).toBe(MIN_WIDTH);
    expect(keyWidth("ArrowLeft", false, 720, 1440)).toBe(720);
    expect(keyWidth("Home", false, 500, 1440)).toBe(MIN_WIDTH);
    expect(keyWidth("End", false, 300, 1440)).toBe(720);
    expect(keyWidth("Enter", false, 300, 1440)).toBeNull();
    expect(keyWidth("a", false, 300, 1440)).toBeNull();
  });
});
