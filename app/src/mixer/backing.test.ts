import { describe, expect, it } from "vitest";
import { applyPreset, playAllExcept, playOnly, PRESETS, presetMatches, presetsFor, toggleHeard, type Preset } from "./backing";
import { effectiveGains, type ChannelState } from "./gains";

const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const channels = (names = SIX): ChannelState[] => names.map((name) => ({ name, volumeDb: 0, muted: false, solo: false }));
const heard = (cs: ChannelState[]) => Object.entries(effectiveGains(cs)).filter(([, g]) => g > 0).map(([n]) => n);
const preset = (id: Preset["id"]) => PRESETS.find((p) => p.id === id)!;

describe("part chips", () => {
  it("a press takes a part out of what is heard, a second press brings it back, at once", () => {
    const once = toggleHeard(channels(), "vocals");
    expect(heard(once)).toEqual(["drums", "bass", "other", "guitar", "piano"]);
    expect(heard(toggleHeard(once, "vocals"))).toEqual(SIX);
  });

  it("turns a solo into the mutes it amounts to, then changes the one part", () => {
    const soloed = channels().map((c) => (c.name === "bass" ? { ...c, solo: true } : c));
    const next = toggleHeard(soloed, "drums");
    expect(heard(next)).toEqual(["drums", "bass"]);
    expect(next.some((c) => c.solo)).toBe(false);
  });

  it("keeps every volume and ignores unknown parts", () => {
    const set = channels().map((c, i) => ({ ...c, volumeDb: -i }));
    expect(toggleHeard(set, "bass").map((c) => c.volumeDb)).toEqual(set.map((c) => c.volumeDb));
    expect(heard(toggleHeard(set, "kazoo"))).toEqual(SIX);
  });
});

describe("play only / play everything except", () => {
  it("hears exactly the chosen parts, through the mixer's own gain rules", () => {
    expect(heard(playOnly(channels(), ["vocals", "piano"]))).toEqual(["vocals", "piano"]);
    expect(heard(playAllExcept(channels(), ["vocals", "piano"]))).toEqual(["drums", "bass", "other", "guitar"]);
  });

  it("clears solo, which would otherwise override the result", () => {
    const soloed = channels().map((c) => (c.name === "drums" ? { ...c, solo: true } : c));
    expect(heard(playOnly(soloed, ["bass"]))).toEqual(["bass"]);
  });

  it("keeps every volume", () => {
    const set = channels().map((c, i) => ({ ...c, volumeDb: -i }));
    expect(playOnly(set, ["bass"]).map((c) => c.volumeDb)).toEqual(set.map((c) => c.volumeDb));
  });
});

describe("presets", () => {
  it("offers only the presets whose parts exist", () => {
    expect(presetsFor(SIX).map((p) => p.id)).toEqual(["all", "no_vocals", "no_guitar", "no_drums", "no_bass", "rhythm"]);
    expect(presetsFor(["drums", "bass", "other", "vocals"]).map((p) => p.id)).toEqual(["all", "no_vocals", "no_drums", "no_bass", "rhythm"]);
    expect(presetsFor(["guitar", "other"]).map((p) => p.id)).toEqual(["all", "no_guitar"]);
  });

  it("mute what they say", () => {
    expect(heard(applyPreset(channels(), preset("no_vocals")))).toEqual(["drums", "bass", "other", "guitar", "piano"]);
    expect(heard(applyPreset(channels(), preset("no_guitar")))).toEqual(["drums", "bass", "other", "vocals", "piano"]);
    expect(heard(applyPreset(channels(), preset("rhythm")))).toEqual(["drums", "bass"]);
    expect(heard(applyPreset(applyPreset(channels(), preset("rhythm")), preset("all")))).toEqual(SIX);
  });

  it("knows which preset the mixer is in, whatever the volumes", () => {
    const cs = applyPreset(channels(), preset("no_bass")).map((c) => ({ ...c, volumeDb: -3 }));
    expect(PRESETS.filter((p) => presetMatches(cs, p)).map((p) => p.id)).toEqual(["no_bass"]);
    expect(presetMatches(channels(), preset("all"))).toBe(true);
    const soloed = channels().map((c) => (c.name === "bass" ? { ...c, solo: true } : c));
    expect(PRESETS.some((p) => presetMatches(soloed, p))).toBe(false);
    expect(presetMatches([], preset("all"))).toBe(false);
  });
});
