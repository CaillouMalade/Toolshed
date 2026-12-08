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

describe("the Library dialog", () => {
  it("has no rule or gap above its heading: that rule sets the library apart under New track's link field", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    expect(read("./App.tsx")).toContain('titleId="library-title" closeLabel="Close" className="link-dialog library-dialog"');
    const css = read("./styles.css");
    const rule = /\n\.library-dialog \.library \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/margin-top: 0;/);
    expect(rule).toMatch(/background: none;/);
    // Later in the file than the rule it undoes, with the same specificity.
    expect(css.indexOf(".library-dialog .library {")).toBeGreaterThan(css.indexOf(".link-dialog .library {"));
  });
});

describe("dialogs", () => {
  it("stay fixed to the window: .sketch's position: relative must not reach a modal dialog", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    const dialog = /\n\.dialog \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(dialog).toMatch(/position: fixed;/);
    // Same specificity as .sketch, so it has to come after it.
    expect(css.indexOf("\n.dialog {")).toBeGreaterThan(css.indexOf("\n.sketch {"));
  });
});

describe("radios", () => {
  it("are all drawn as pencil rings, never the browser's control (a grey disc on night paper)", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    for (const sel of [".model-choice input", ".candidate input"]) {
      const rule = new RegExp(`\n${sel.replace(".", "\.")} \{([^}]*)\}`).exec(css)?.[1] ?? "";
      expect(rule, sel).toMatch(/appearance: none;/);
      expect(rule, sel).toMatch(/background: var\(--color-paper-raised\);/);
      expect(css, sel).toContain(`${sel}:checked {`);
    }
    expect(css).not.toMatch(/accent-color/);
  });
});
