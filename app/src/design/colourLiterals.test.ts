import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A colour written out in a component or a stylesheet stays the same at night, where the paper
// under it went dark: the light theme's ink on night paper, a white wash on a dark page. Every
// colour must come from a token (tokens.css, and night.css for the system set to dark).

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The colour sources themselves, and files that never reach the screen. */
// sienna.css is the second pack's mirror (its tokens, and in its masks the opaque black that
// only says "keep"); every theme under design/themes/ is its own pack's mirror (docs/THEMES.md).
const SOURCES_OF_TRUTH = new Set(["design/tokens.css", "design/night.css", "design/sienna.css"]);
const isSourceOfTruth = (file: string) => SOURCES_OF_TRUTH.has(file) || /^design\/themes\/[a-z0-9-]+\.css$/.test(file);
/** Allowed, with the reason. */
const ALLOWED: Record<string, RegExp> = {
  // The app icon files (logoIcon.tsx): an icon on the desktop or the dock has no stylesheet,
  // and is one picture whatever the theme.
  "components/Logo.tsx": /^export const ICON_COLOURS: LogoColours = \{ line: "#4A4358", paper: "#FFFBF3", wrench: "#FFD3BF", note: "#DED5F8" \};$/,
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "dev" ? [] : files(path);
    return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const COLOUR = [
  /(?<![&\w])#[0-9a-f]{3,8}\b(?![-\w])/i, // #fff, #FFFBF3 (not &#8212; or an #id in a selector string)
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i, // rgb(...) and the other functions
  /(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|outline-color|fill|stroke|caret-color|accent-color)\s*:\s*(?:white|black|red|blue|green|gray|grey|yellow|orange|purple|pink)\b/i,
  /["'](?:white|black)["']/, // a colour name in a script ("white")
];

/** Comments say what colours mean; only code is checked. */
function code(source: string, css: boolean): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return stripped.split("\n").map((line) => (css ? line : line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/\s.*$/, "")));
}

describe("no colour written out in a component", () => {
  const all = files(SRC).map((p) => relative(SRC, p).replace(/\\/g, "/"));

  it("finds the stylesheets and components it is meant to check", () => {
    expect(all).toContain("styles.css");
    expect(all).toContain("playalong/playalong.css");
    expect(all).toContain("components/Mixer.tsx");
    expect(all).toContain("components/Waveform.tsx");
  });

  it("takes every colour from a token", () => {
    const found: string[] = [];
    for (const file of all) {
      if (isSourceOfTruth(file)) continue;
      const lines = code(readFileSync(join(SRC, file), "utf8"), file.endsWith(".css"));
      lines.forEach((line, i) => {
        if (!COLOUR.some((re) => re.test(line))) return;
        if (ALLOWED[file]?.test(line.trim())) return;
        found.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  it("would catch one", () => {
    const lines = code("a { color: #2E2A3B; }\n.b { background: rgba(0, 0, 0, 0.3); }\n.c { fill: white; }", true);
    expect(lines.filter((l) => COLOUR.some((re) => re.test(l)))).toHaveLength(3);
    const ts = code('ctx.fillStyle = "#FFF0B3";\n// a comment about #FFF0B3\nconst x = "white";', false);
    expect(ts.filter((l) => COLOUR.some((re) => re.test(l)))).toHaveLength(2);
  });
});
