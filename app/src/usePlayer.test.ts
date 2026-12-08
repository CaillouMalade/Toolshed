import { describe, expect, it } from "vitest";
import { SILENT_PART_SHARE, silentPart } from "./usePlayer";

describe("parts not read for playback", () => {
  it("skips only a part the engine did not find that holds next to no energy", () => {
    expect(silentPart({ present: false, energy_share: 0 })).toBe(true);
    expect(silentPart({ present: false, energy_share: SILENT_PART_SHARE / 2 })).toBe(true);
    // Not found but audible (quiet bleed of 1 % of the energy): still played.
    expect(silentPart({ present: false, energy_share: 0.01 })).toBe(false);
    expect(silentPart({ present: true, energy_share: 0 })).toBe(false);
    // An older result without the share: read.
    expect(silentPart({ present: false } as never)).toBe(false);
  });
});
