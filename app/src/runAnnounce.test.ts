import { describe, expect, it } from "vitest";
import { phaseChange } from "./runAnnounce";

const ctx = { name: "song.wav", parts: 6, fromLibrary: false, error: null };

describe("what is said and focused as a separation goes", () => {
  it("names the track when it starts, and counts the parts when they are in the mixer", () => {
    expect(phaseChange("idle", "running", ctx)).toEqual({ say: "Separating song.wav.", focus: "progress-title", sayWithFocus: "" });
    expect(phaseChange("running", "loading_audio", ctx)).toBeNull();
    expect(phaseChange("loading_audio", "ready", ctx)).toEqual({ say: "Ready: 6 parts in the mixer.", focus: "mixer-title" });
    expect(phaseChange("loading_audio", "ready", { ...ctx, parts: 1 })?.say).toBe("Ready: 1 part in the mixer.");
  });

  it("leaves a library open to its own notice, says Stopped after a cancel, and reads a failure", () => {
    expect(phaseChange("loading_audio", "ready", { ...ctx, fromLibrary: true })).toBeNull();
    expect(phaseChange("running", "idle", ctx)).toEqual({ say: "Stopped.", focus: "drop-title" });
    expect(phaseChange("ready", "idle", ctx)).toBeNull();
    expect(phaseChange("running", "error", { ...ctx, error: { title: "The engine stopped unexpectedly", message: "exit code 1" } })).toEqual({
      say: "The engine stopped unexpectedly. exit code 1",
      focus: "error-title",
      // When the error's heading takes the focus it reads the title: the region says the rest.
      sayWithFocus: "exit code 1",
    });
  });
});
