import { describe, expect, it } from "vitest";
import { MODELS_AFTER_LAUNCH_MS, whenToListModels } from "./App";

describe("listing the engine's models", () => {
  it("waits a few seconds on the start screen instead of starting Python at launch", () => {
    expect(whenToListModels({ phase: "idle", engineFound: true, panelOpen: false })).toBe("later");
    expect(MODELS_AFTER_LAUNCH_MS).toBeGreaterThanOrEqual(3000);
  });

  it("asks at once when Settings or Another model is open, or the results show", () => {
    expect(whenToListModels({ phase: "idle", engineFound: true, panelOpen: true })).toBe("now");
    expect(whenToListModels({ phase: "ready", engineFound: true, panelOpen: false })).toBe("now");
  });

  it("does not ask while a track is being separated, or before the engine is found", () => {
    expect(whenToListModels({ phase: "running", engineFound: true, panelOpen: false })).toBe("no");
    expect(whenToListModels({ phase: "idle", engineFound: false, panelOpen: false })).toBe("no");
  });
});
