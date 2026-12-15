import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, BASE_THEME, chooseTheme, currentTheme, DEFAULT_THEME, isSketched, isTheme, onThemeChange, readTheme, THEMES, themeInfo } from "./theme";

const DESIGN = fileURLToPath(new URL(".", import.meta.url));

/** The stylesheet of a theme other than the base: sienna.css (the first), or themes/<id>.css. */
function stylesheet(id: string): string {
  return id === "sienna" ? `${DESIGN}sienna.css` : `${DESIGN}themes/${id}.css`;
}

/** A page with a root element and storage, enough for theme.ts. */
function fakePage(saved: string | null | "throws" = null) {
  const store = new Map<string, string>();
  if (saved !== null && saved !== "throws") store.set("musicEncoder.theme", saved);
  const root = { dataset: {} as Record<string, string | undefined> };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => {
        if (saved === "throws") throw new Error("no storage");
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => void store.set(k, v),
    },
  });
  return { root, store };
}

afterEach(() => {
  // Back to the base theme for the next test, then no page.
  if (typeof document !== "undefined") applyTheme(BASE_THEME);
  vi.unstubAllGlobals();
});

describe("the theme registry", () => {
  it("offers Sienna Grit first (the default), then Pastel Hand-Drawn, the base, then the others", () => {
    expect(THEMES.map((t) => [t.id, t.label])).toEqual([
      ["sienna", "Sienna Grit"],
      ["default", "Pastel Hand-Drawn"],
      ["glass", "Super Glass"],
      ["analog-digital", "Analog-Digital"],
      ["ultramarine", "Ultramarine"],
      ["tube-amp", "Tube Amp"],
      ["caldera-glacier", "Caldera Glacier"],
      ["hearth", "Hearth"],
    ]);
    expect(DEFAULT_THEME).toBe("sienna");
    expect(BASE_THEME).toBe("default");
  });

  it("has unique ids fit for an attribute and storage, a label and at least one ground each", () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of THEMES) {
      expect(t.id).toMatch(/^[a-z0-9-]+$/);
      expect(t.label.trim()).not.toBe("");
      expect(t.schemes.length).toBeGreaterThan(0);
      for (const s of t.schemes) expect(["light", "dark"]).toContain(s);
    }
  });

  it("gives every theme but the base a stylesheet whose rules all apply under its data-theme", () => {
    for (const t of THEMES) {
      if (t.id === BASE_THEME) continue;
      const path = stylesheet(t.id);
      expect(existsSync(path), path).toBe(true);
      // Every selector list outside @font-face, @keyframes and the at-rules' own headers names it.
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const loose: string[] = [];
      let depth = 0;
      let inKeyframes = -1;
      let buffer = "";
      for (const ch of css) {
        if (ch === "{") {
          const head = buffer.trim();
          if (/^@keyframes/.test(head)) inKeyframes = depth;
          else if (!head.startsWith("@") && inKeyframes < 0 && head !== "") {
            for (const sel of head.split(",")) if (!sel.includes(`[data-theme="${t.id}"]`)) loose.push(sel.trim());
          }
          depth++;
          buffer = "";
        } else if (ch === "}") {
          depth--;
          if (depth === inKeyframes) inKeyframes = -1;
          buffer = "";
        } else if (ch === ";") buffer = "";
        else buffer += ch;
      }
      expect(loose, `${t.id}: selectors not under [data-theme="${t.id}"]`).toEqual([]);
    }
  });

  it("names no font that only another theme bundles", () => {
    // @font-face is not scoped by data-theme: a family one theme declares is there for every
    // page. A theme naming it (say as the first of a stack it means to fall back from) would
    // be drawn in it once both themes are in the app. fonts.css's faces are for every theme.
    const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const faces = (css: string) => [...css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*"([^"]+)"/g)].map((m) => m[1]);
    const shared = new Set(faces(strip(readFileSync(`${DESIGN}fonts.css`, "utf8"))));
    const own = new Map(THEMES.filter((t) => t.id !== BASE_THEME).map((t) => [t.id, strip(readFileSync(stylesheet(t.id), "utf8"))]));
    const declaredBy = new Map<string, string>();
    for (const [id, css] of own) for (const family of faces(css)) if (!shared.has(family)) declaredBy.set(family, id);
    expect(declaredBy.size).toBeGreaterThan(0);
    const borrowed: string[] = [];
    for (const [id, css] of own) {
      const named = new Set([...css.replace(/@font-face\s*\{[^}]*\}/g, "").matchAll(/["']([^"']+)["']/g)].map((m) => m[1]));
      for (const family of named) {
        const owner = declaredBy.get(family);
        if (owner && owner !== id) borrowed.push(`${id} names "${family}" (bundled by ${owner})`);
      }
    }
    expect(borrowed).toEqual([]);
  });

  it("marks only Pastel Hand-Drawn as sketched", () => {
    expect(THEMES.filter((t) => "sketched" in t && t.sketched).map((t) => t.id)).toEqual(["default"]);
    expect(isSketched("default")).toBe(true);
    expect(isSketched("sienna")).toBe(false);
    expect(themeInfo("sienna").label).toBe("Sienna Grit");
  });

  it("knows its own ids only", () => {
    expect(isTheme("sienna")).toBe(true);
    expect(isTheme("default")).toBe(true);
    expect(isTheme("glass")).toBe(true);
    expect(isTheme("frosted")).toBe(false);
    expect(isTheme(null)).toBe(false);
  });
});

describe("reading, applying and choosing a theme", () => {
  it("reads Sienna Grit with nothing saved, something unknown, or no storage, and keeps a saved Pastel", () => {
    fakePage(null);
    expect(readTheme()).toBe("sienna");
    fakePage("default");
    expect(readTheme()).toBe("default");
    fakePage("sienna");
    expect(readTheme()).toBe("sienna");
    fakePage("a-theme-from-a-later-version");
    expect(readTheme()).toBe("sienna");
    fakePage("throws");
    expect(readTheme()).toBe("sienna");
  });

  it("puts a theme in data-theme, and none for the base, telling listeners once per change", () => {
    const { root } = fakePage();
    const heard: string[] = [];
    const off = onThemeChange((t) => heard.push(t));
    expect(currentTheme()).toBe("default");
    applyTheme("sienna");
    expect(root.dataset.theme).toBe("sienna");
    expect(currentTheme()).toBe("sienna");
    applyTheme("sienna"); // no change, no call
    applyTheme("default");
    expect(root.dataset.theme).toBeUndefined();
    expect(heard).toEqual(["sienna", "default"]);
    off();
    applyTheme("sienna");
    expect(heard).toEqual(["sienna", "default"]);
  });

  it("reads an unknown data-theme as the base", () => {
    const { root } = fakePage();
    root.dataset.theme = "nonsense";
    expect(currentTheme()).toBe("default");
  });

  it("keeps the choice made in Settings", () => {
    const { store, root } = fakePage();
    chooseTheme("default");
    expect(store.get("musicEncoder.theme")).toBe("default");
    chooseTheme("sienna");
    expect(store.get("musicEncoder.theme")).toBe("sienna");
    expect(root.dataset.theme).toBe("sienna");
  });
});
