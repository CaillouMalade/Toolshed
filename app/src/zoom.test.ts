import { describe, expect, it } from "vitest";
import { stepZoom, zoomKey, zoomPercent, ZOOM_STEPS } from "./zoom";

describe("interface size", () => {
  it("steps up and down through the sizes and stays on the ends", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.75, 1)).toBe(1.75);
    expect(stepZoom(0.75, -1)).toBe(0.75);
    // A size between two steps (saved by hand) goes to the next one.
    expect(stepZoom(1.05, 1)).toBe(1.1);
    expect(stepZoom(1.05, -1)).toBe(1);
    expect(ZOOM_STEPS).toContain(1);
  });

  it("names a size as a percentage", () => {
    expect(zoomPercent(1)).toBe("100%");
    expect(zoomPercent(1.25)).toBe("125%");
  });

  it("reads Ctrl with - + 0 on Windows and Cmd on a Mac", () => {
    const press = (key: string, over: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...over });
    expect(zoomKey(press("=", { ctrlKey: true }), false)).toBe("in");
    expect(zoomKey(press("+", { ctrlKey: true }), false)).toBe("in");
    expect(zoomKey(press("-", { ctrlKey: true }), false)).toBe("out");
    expect(zoomKey(press("0", { ctrlKey: true }), false)).toBe("reset");
    expect(zoomKey(press("-", { metaKey: true }), true)).toBe("out");
    // The bare keys are the player's slower and faster; Ctrl on a Mac is not Cmd.
    expect(zoomKey(press("-"), false)).toBe(null);
    expect(zoomKey(press("-", { ctrlKey: true }), true)).toBe(null);
    expect(zoomKey(press("0", { ctrlKey: true, altKey: true }), false)).toBe(null);
  });
});
