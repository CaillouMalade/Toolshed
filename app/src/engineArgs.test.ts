import { describe, expect, it } from "vitest";
import type { ModelList } from "./contract";
import { effectiveDefault, optionValue } from "./engineArgs";

describe("optionValue", () => {
  it("reads an option the ways argparse accepts it", () => {
    expect(optionValue(["--device", "cpu"], "--device")).toBe("cpu");
    expect(optionValue(["--device=cpu"], "--device")).toBe("cpu");
    expect(optionValue(["--dev", "cpu"], "--device")).toBe("cpu");
    expect(optionValue(["--d=cuda"], "--device")).toBe("cuda");
    expect(optionValue(["--model=htdemucs_ft", "--device", "cpu"], "--model")).toBe("htdemucs_ft");
    expect(optionValue(["--mod", "hpss-baseline"], "--model")).toBe("hpss-baseline");
  });

  it("returns null when the option is absent, and lets the last one win", () => {
    expect(optionValue([], "--model")).toBeNull();
    expect(optionValue(["--device", "cpu"], "--model")).toBeNull();
    expect(optionValue(["--device", "cpu", "--device", "cuda"], "--device")).toBe("cuda");
    // A dangling option has no value to report.
    expect(optionValue(["--model"], "--model")).toBeNull();
  });

  it("does not mistake another option's value, or an unknown option, for the one asked", () => {
    expect(optionValue(["--device", "--model"], "--model")).toBeNull();
    expect(optionValue(["--modelx", "a"], "--model")).toBeNull();
    expect(optionValue(["--", "x"], "--model")).toBeNull();
    expect(optionValue(["--json", "--model", "a"], "--model")).toBe("a");
  });
});

describe("effectiveDefault", () => {
  const list: ModelList = { default: "bs_roformer_sw", default_cpu: "htdemucs_6s", models: [] };

  it("is the engine's default, or its processor default when the options force the processor", () => {
    expect(effectiveDefault(list, [])).toBe("bs_roformer_sw");
    expect(effectiveDefault(list, ["--device", "cuda"])).toBe("bs_roformer_sw");
    expect(effectiveDefault(list, ["--device", "cpu"])).toBe("htdemucs_6s");
    expect(effectiveDefault(list, ["--device=cpu"])).toBe("htdemucs_6s");
  });

  it("falls back to the plain default with an engine that does not say", () => {
    expect(effectiveDefault({ default: "a", models: [] }, ["--device", "cpu"])).toBe("a");
    expect(effectiveDefault({ default: null, models: [] }, [])).toBeNull();
  });
});
