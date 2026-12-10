import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The system switching between light and dark while the app is open. The stylesheet follows by
// itself (night.css); these check what code drew: the scheme module, the pencil outlines and the
// rasterised textures, with the browser's pieces replaced by small fakes (the tests run in Node).
// scripts/theme-shots.mjs checks the same in a real browser, with the waveforms and the tab.

/** A media query list for (prefers-color-scheme: dark) that a test can flip. */
class FakeQuery {
  matches = false;
  readonly listeners = new Set<(e: { matches: boolean }) => void>();
  constructor(readonly legacy = false) {}
  addEventListener?(type: string, h: (e: { matches: boolean }) => void) {
    if (type === "change") this.listeners.add(h);
  }
  removeEventListener?(type: string, h: (e: { matches: boolean }) => void) {
    if (type === "change") this.listeners.delete(h);
  }
  addListener(h: (e: { matches: boolean }) => void) {
    this.listeners.add(h);
  }
  removeListener(h: (e: { matches: boolean }) => void) {
    this.listeners.delete(h);
  }
  set(dark: boolean) {
    this.matches = dark;
    for (const h of [...this.listeners]) h({ matches: dark });
  }
}

let query: FakeQuery;
const g = globalThis as unknown as Record<string, unknown>;

function installWindow(legacy = false) {
  query = new FakeQuery(legacy);
  if (legacy) {
    query.addEventListener = undefined;
    query.removeEventListener = undefined;
  }
  g.window = { matchMedia: (q: string) => (q === "(prefers-color-scheme: dark)" ? query : new FakeQuery()), devicePixelRatio: 1 };
}

beforeEach(() => {
  vi.resetModules();
  installWindow();
});

afterEach(() => {
  for (const k of ["window", "document", "Element", "HTMLElement", "ResizeObserver", "MutationObserver", "getComputedStyle", "Image", "URL_", "Blob"]) delete g[k];
  vi.unstubAllGlobals();
});

describe("the system's colour scheme", () => {
  it("reads light or dark from the system setting", async () => {
    const { currentScheme } = await import("./scheme");
    expect(currentScheme()).toBe("light");
    query.matches = true;
    expect(currentScheme()).toBe("dark");
  });

  it("tells its listeners when the system switches, until they unsubscribe", async () => {
    const { onSchemeChange } = await import("./scheme");
    const heard: string[] = [];
    const stop = onSchemeChange((s) => heard.push(s));
    query.set(true);
    query.set(false);
    stop();
    query.set(true);
    expect(heard).toEqual(["dark", "light"]);
    expect(query.listeners.size).toBe(0);
  });

  it("works with the older addListener of WebKit before Safari 14", async () => {
    installWindow(true);
    const { onSchemeChange } = await import("./scheme");
    const heard: string[] = [];
    const stop = onSchemeChange((s) => heard.push(s));
    query.set(true);
    stop();
    expect(heard).toEqual(["dark"]);
    expect(query.listeners.size).toBe(0);
  });

  it("is light, and silent, where there is no window (a server render, a test)", async () => {
    delete g.window;
    const { currentScheme, onSchemeChange } = await import("./scheme");
    expect(currentScheme()).toBe("light");
    expect(() => onSchemeChange(() => {})()).not.toThrow();
  });
});

/** Just enough of an element for the sketcher: a button with a pencil outline on ::before. */
class FakeElement {
  readonly styles = new Map<string, string>();
  readonly attrs = new Set<string>();
  isConnected = true;
  offsetWidth = 120;
  offsetHeight = 40;
  constructor(
    readonly isButton: boolean,
    readonly children: FakeElement[] = [],
  ) {}
  matches() {
    return this.isButton;
  }
  querySelectorAll() {
    return this.children;
  }
  classList = { contains: () => false };
  style = {
    getPropertyValue: (k: string) => this.styles.get(k) ?? "",
    setProperty: (k: string, v: string) => void this.styles.set(k, v),
    removeProperty: (k: string) => void this.styles.delete(k),
  };
  hasAttribute = (k: string) => this.attrs.has(k);
  setAttribute = (k: string) => void this.attrs.add(k);
  removeAttribute = (k: string) => void this.attrs.delete(k);
}

/** The pencil colour the stylesheet gives a button's line, light and night (tokens.css, night.css). */
const LINE = { light: "rgb(74, 67, 88)", dark: "rgb(196, 189, 210)" };

function installPage() {
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  const resizes: ((entries: { target: FakeElement }[]) => void)[] = [];
  g.ResizeObserver = class {
    constructor(readonly cb: (entries: { target: FakeElement }[]) => void) {
      resizes.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  g.getComputedStyle = (_el: FakeElement, pseudo?: string) => {
    const colour = query.matches ? LINE.dark : LINE.light;
    if (pseudo !== "::before") return { getPropertyValue: () => "" };
    const r = "999px";
    return { display: "block", content: '""', left: "0px", right: "0px", top: "0px", bottom: "0px", borderTopWidth: "2px", borderTopStyle: "solid", borderTopColor: colour, borderTopLeftRadius: r, borderTopRightRadius: r, borderBottomRightRadius: r, borderBottomLeftRadius: r };
  };
  const button = new FakeElement(true);
  const root = new FakeElement(false, [button]);
  const resize = () => resizes.forEach((cb) => cb([{ target: button }]));
  return { button, root, resize };
}

describe("the pencil outlines when the system switches", () => {
  it("draws every outline again in the night pencil, and back in the light one", async () => {
    const { installSketcher } = await import("./sketcher");
    const { button, root, resize } = installPage();
    const stop = installSketcher(root as unknown as HTMLElement);
    resize(); // the first callback of the resize observer draws it
    const lightImg = button.styles.get("--sk-img") ?? "";
    expect(decodeURIComponent(lightImg)).toContain(LINE.light);

    query.set(true);
    const darkImg = button.styles.get("--sk-img") ?? "";
    expect(decodeURIComponent(darkImg)).toContain(LINE.dark);
    expect(decodeURIComponent(darkImg)).not.toContain(LINE.light);

    query.set(false);
    expect(button.styles.get("--sk-img")).toBe(lightImg);

    stop();
    expect(query.listeners.size).toBe(0);
  });

  it("leaves alone an element that left the page", async () => {
    const { installSketcher } = await import("./sketcher");
    const { button, root, resize } = installPage();
    installSketcher(root as unknown as HTMLElement);
    resize();
    const before = button.styles.get("--sk-img");
    button.isConnected = false;
    query.set(true);
    expect(button.styles.get("--sk-img")).toBe(before);
  });
});

describe("the rasterised textures when the system switches", () => {
  function installDocument(values: Record<string, Record<string, string>>) {
    const head: { dataset: Record<string, string>; textContent: string }[] = [];
    g.document = {
      documentElement: {},
      head: { append: (s: { dataset: Record<string, string>; textContent: string }) => head.push(s) },
      createElement: (tag: string) =>
        tag === "canvas"
          ? { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toBlob: (cb: (b: unknown) => void) => cb({}) }
          : { dataset: {}, textContent: "" },
    };
    g.getComputedStyle = () => ({ getPropertyValue: (name: string) => values[query.matches ? "dark" : "light"][name] ?? "" });
    g.Image = class {
      src = "";
      naturalWidth = 10;
      naturalHeight = 10;
      decode() {
        return Promise.resolve();
      }
    };
    vi.stubGlobal("URL", { createObjectURL: () => `blob:${query.matches ? "dark" : "light"}` });
    return head;
  }

  it("draws each scheme's textures once, and applies them under that scheme only", async () => {
    const { rasteriseTextures } = await import("./sketcher");
    const head = installDocument({ light: { "--tex-paper": 'url("data:light")' }, dark: { "--tex-paper": 'url("data:dark")' } });
    await rasteriseTextures(["--tex-paper"]);
    query.matches = true;
    await rasteriseTextures(["--tex-paper"]);
    await rasteriseTextures(["--tex-paper"]); // already drawn for dark: nothing more
    expect(head.map((s) => s.dataset.textures)).toEqual(["light", "dark"]);
    expect(head[0].textContent).toMatch(/^@media \(prefers-color-scheme: light\) \{ @media not \(forced-colors: active\) \{ :root \{ --tex-paper: -webkit-image-set\(url\("blob:light"\) 2x\); \} \} \}$/);
    expect(head[1].textContent).toContain("@media (prefers-color-scheme: dark)");
    expect(head[1].textContent).toContain('url("blob:dark")');
  });

  it("draws the other scheme's textures when the system switches to it (the sketcher listens)", async () => {
    const { installSketcher, rasteriseTextures } = await import("./sketcher");
    const { root } = installPage();
    const head = installDocument({ light: { "--tex-paper": 'url("data:light")' }, dark: { "--tex-paper": 'url("data:dark")' } });
    installSketcher(root as unknown as HTMLElement);
    await rasteriseTextures(["--tex-paper"]); // after the first paint (main.tsx)
    query.set(true);
    await vi.waitFor(() => expect(head.map((s) => s.dataset.textures)).toEqual(["light", "dark"]));
  });
});

describe("drawings made in code", () => {
  // A canvas or an image drawn from the tokens keeps the colours it was drawn with: each one
  // must draw again when the scheme changes (scripts/theme-shots.mjs watches them do it).
  const SRC = fileURLToPath(new URL("..", import.meta.url));
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) return n === "test" || n === "dev" ? [] : sources(p);
      return /\.tsx$/.test(n) && !/\.test\.tsx$/.test(n) ? [p] : [];
    });

  it("depends on the scheme wherever a component reads tokens to draw a canvas", () => {
    const drawers = sources(SRC).filter((p) => {
      const s = readFileSync(p, "utf8");
      return s.includes("getComputedStyle(") && s.includes('getContext("2d")');
    });
    expect(drawers.map((p) => relative(SRC, p).replace(/\\/g, "/")).sort()).toEqual(["components/Waveform.tsx", "playalong/views.tsx"]);
    for (const p of drawers) {
      const s = readFileSync(p, "utf8");
      expect(s, p).toMatch(/const scheme = useScheme\(\);/);
      expect(s, p).toMatch(/\}, \[[^\]]*\bscheme, theme\]\);/);
      // Sienna Grit and back (design/theme.ts): the same tokens change under the canvas.
      expect(s, p).toMatch(/const theme = useTheme\(\);/);
    }
  });
});
