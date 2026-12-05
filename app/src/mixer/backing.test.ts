import { describe, expect, it } from "vitest";
import {
  applyPreset,
  EMPTY_SELECTION,
  playAllExcept,
  playOnly,
  PRESETS,
  presetMatches,
  presetsFor,
  pruneSelection,
  rangeBetween,
  select,
  selectAll,
  selectModeFor,
  type Preset,
} from "./backing";
import { effectiveGains, type ChannelState } from "./gains";

const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const channels = (names = SIX): ChannelState[] => names.map((name) => ({ name, volumeDb: 0, muted: false, solo: false }));
const heard = (cs: ChannelState[]) => Object.entries(effectiveGains(cs)).filter(([, g]) => g > 0).map(([n]) => n);
const preset = (id: Preset["id"]) => PRESETS.find((p) => p.id === id)!;

describe("selection", () => {
  it("maps clicks with modifiers to a mode", () => {
    expect(selectModeFor({})).toBe("only");
    expect(selectModeFor({ ctrlKey: true })).toBe("toggle");
    expect(selectModeFor({ metaKey: true })).toBe("toggle"); // Cmd on macOS
    expect(selectModeFor({ shiftKey: true, ctrlKey: true })).toBe("range");
  });

  it("a plain click selects one part, Ctrl adds and removes, Shift takes the range from the anchor", () => {
    let sel = select(SIX, EMPTY_SELECTION, "bass", "only");
    expect(sel).toEqual({ selected: ["bass"], anchor: "bass" });
    sel = select(SIX, sel, "guitar", "toggle");
    expect(sel).toEqual({ selected: ["bass", "guitar"], anchor: "guitar" });
    sel = select(SIX, sel, "other", "range"); // guitar back up to other
    expect(sel.selected).toEqual(["other", "vocals", "guitar"]);
    expect(sel.anchor).toBe("guitar");
    sel = select(SIX, sel, "vocals", "toggle");
    expect(sel.selected).toEqual(["other", "guitar"]);
    sel = select(SIX, sel, "drums", "only");
    expect(sel.selected).toEqual(["drums"]);
  });

  it("keeps row order whatever the click order, ignores unknown parts", () => {
    let sel = select(SIX, EMPTY_SELECTION, "piano", "toggle");
    sel = select(SIX, sel, "drums", "toggle");
    expect(sel.selected).toEqual(["drums", "piano"]);
    expect(select(SIX, sel, "kazoo", "only")).toBe(sel);
  });

  it("a Shift-click without an anchor selects just that part", () => {
    expect(select(SIX, EMPTY_SELECTION, "vocals", "range")).toEqual({ selected: ["vocals"], anchor: "vocals" });
  });

  it("ranges, select all and pruning", () => {
    expect(rangeBetween(SIX, "guitar", "bass")).toEqual(["bass", "other", "vocals", "guitar"]);
    expect(rangeBetween(SIX, "nope", "bass")).toEqual(["bass"]);
    expect(selectAll(SIX).selected).toEqual(SIX);
    const sel = { selected: ["bass", "guitar"], anchor: "guitar" };
    expect(pruneSelection(SIX, sel)).toBe(sel);
    expect(pruneSelection(["drums", "bass", "other", "vocals"], sel)).toEqual({ selected: ["bass"], anchor: null });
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
