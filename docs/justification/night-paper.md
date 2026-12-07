# Night paper: the dark theme (2026-12-07, branch `dark-mode`)

Arthur loves the Pastel Hand-Drawn look of v0.2 (cream paper, wobbly pencil outlines, pastel
washes laid a little off the lines) and asked for a dark "night paper" version of exactly that
look, following the system setting. This document is what was built, the numbers behind the
colours, what was measured and what was not. It is a separate file so that it does not collide
with the v0.3 work going on in parallel on `docs/justification/app.md`.

## 1. Where the theme lives

Only in the design layer, so that the v0.3 branch (which reworks the mixer, the left column,
Play along, the top bar and the engine picker) merges without conflicts:

- `app/src/design/night.css` (new) redefines the **colour tokens** of `tokens.css` under
  `@media (prefers-color-scheme: dark)`, and nothing else: no size, type, spacing, wobble or
  motion token, and no component rule. A test (`night.test.ts`) fails if it ever sets anything
  but a `--color-*`, `--tex-*` or `--shadow-*` token of `tokens.css`, and fails if a light token
  that holds a colour has no night value.
- `tokens.css` part C gained two role tokens, each equal to what the components used before, so
  nothing changes in light: `--shadow-bar` (the player bar's shadow, the last colour written in
  `styles.css`) and `--color-pill-label` (the quieter half of a pill; see 3.2).
- The one switching mechanism is the media query. There is no class or attribute to keep in
  step with it, and it is applied by the browser before the first paint.

What is drawn in code once and then reused does not follow a media query by itself. A new
module, `design/scheme.ts`, reads the system setting with `matchMedia` and tells listeners when it
changes; the pieces that listen:

| drawn once | what happens on a switch |
|---|---|
| pencil outlines (`sketcher.ts`, one image per size, style and colour) | every outline on the page is drawn again; the cache is keyed by colour, so switching back reuses the light images |
| paper grain and pencil tooth (rasterised to bitmaps after the first paint) | each scheme is rasterised the first time it is shown, and its bitmaps apply under its own `prefers-color-scheme` only |
| waveforms (two canvases per part) | the drawing effect depends on the scheme and reads its tokens again |
| the tab (one canvas) | the same |

The canvases fell back to light-paper hex values when a token was missing; they now fall back
to `currentcolor`, the canvas's own text colour.

## 2. The colours

Made with a script in OKLCH (perceived lightness, chroma, hue), then written in the project's
hex notation. The paper takes the hue of the pack's ink (h 292), so the night page is the ink of
the day page, deep and a little warm; the text takes the hue of the pack's cream paper.

| role | light (pack) | night | OKLCH of night |
|---|---|---|---|
| page paper | `#FFFBF3` | `#1E1B2C` | 0.234 0.033 292 |
| raised (cards, dialogs) | `#FFFFFF` | `#272437` | 0.273 0.035 291 |
| sunken (inputs, wells) | `#F4EEE2` | `#171524` | 0.206 0.030 290 |
| text | `#2E2A3B` | `#EFE9DC` warm chalk | 0.935 0.018 86 |
| secondary text | `#5B556B` | `#C6C1D2` | 0.820 0.024 299 |
| hints | `#6E6880` | `#ACA6B9` | 0.736 0.028 300 |
| pencil line | `#4A4358` | `#C4BDD2` lilac chalk | 0.811 0.030 301 |
| faint line | `#B4ADC2` | `#5B5469` | 0.460 0.035 300 |
| focus | `#2F5FD0` | `#8DB7FF` | 0.777 0.113 261 |
| peach / rose / sky / mint / lavender / butter | pastels | `#7D5643` `#744052` `#3C5C74` `#1E4D32` `#4C3F69` `#5F521B` | L 0.38-0.49, C 0.055-0.075, the pack's hues |
| hatching pencils | deeper than the wash | brighter than the wash: `#E0A082` `#D884A0` `#7BAED6` `#57A275` `#9C88CC` `#B6A14B` | L +0.27 |
| selection | butter `#FFF0B3` | `#443A10`, a deeper butter | 0.35 0.06 96 |

Light theme values are unchanged. Raised paper is lighter than the page and sunken darker, as on
a desk lit at night. The washes keep the pack's six hues; their lightness and chroma were chosen
by a search under the constraints of section 3 (chalk text on each, the line and the focus ring
on each, the six stems apart for colour-blind vision), within windows that keep them soft
(chroma 0.055-0.075: they glow a little and do not shout).

**Textures.** The same noise as the pack's, inverted. Paper grain: chalk dust (`.94 .91 .86`)
instead of graphite, at about a third of the pack's opacity, because light specks on dark read
much stronger than dark specks on light (the first try, at the pack's strength, looked like
static). Tooth (the paper showing through a coloured-pencil wash): the raised night paper instead
of white, so it vanishes on a card as the pack's white tooth does on a white card and shows on a
wash. A trap found on the way: `feColorMatrix` works in linear RGB, so the paper colour has to be
written linear (`.0203 .0176 .0382` for `#272437`); written as sRGB fractions it came out as a
light grey and made every card grainy. The writing line, nav loop, divider stroke, chevron and
tick are the pack's drawings in the night line, focus, danger and text colours. Everything is
still rasterised once (no live filter), as in v0.2.

**Before the first paint.** `index.html` declares `color-scheme: light dark` and sets the page
background to the paper colour of the scheme in a small inline style, so the browser's own canvas
is never white on a dark system. The desktop window is created hidden, given the paper colour of
the system's scheme (window and webview background) and then shown, so WebView2's white default
never shows (`src-tauri/src/paper.rs`); it follows a switch. A Rust test keeps both colours equal
to the stylesheets'. The title bar follows the system by itself: no theme is forced on the
window, so tao draws it light or dark and redraws it on a settings change (Windows), as macOS
does for every window.

## 3. Contrast and colour vision (measured)

### 3.1 Token pairs (`night.test.ts`, WCAG 2.2)

| pair (night) | lowest | highest | needs |
|---|---|---|---|
| text on the three papers and the hover paper | 12.45 (raised) | 14.85 (sunken) | 4.5 |
| text on every wash (six pastels, primary hover, selection) | 5.29 (peach) | 9.34 (selection) | 4.5 |
| secondary text on the papers | 8.58 | 10.23 | 4.5 |
| hints on the papers | 6.39 | 7.62 | 4.5 |
| secondary text / hints on the selection wash (a highlighted row) | 6.44 / 4.79 | | 4.5 |
| pill label on the papers and every wash | 4.59 (peach) | | 4.5 |
| status text on its wash (success, warning, danger, info) | 6.56, 5.38, 4.95, 4.65 | | 4.5 |
| status text on a card | 9.22-10.45 | | 4.5 |
| pencil line on the papers | 8.29 | 9.88 | 3 (1.4.11) |
| pencil line on every wash | 3.52 (peach) | 6.22 | 3 |
| focus ring on the papers | 7.43 | 8.85 | 3 |
| focus ring on every wash | 3.15 (peach) | 5.57 | 3 |
| scrollbar thumb on the page | 7.14 | | 3 |
| hatching on its wash | 2.90 (peach) | 3.16 (mint) | decoration; the test asks 2.8 |

The primary-hover wash (`--color-peach-deep`) was first made lighter than peach, the usual dark
hover; it failed (text 4.49, focus 2.68), so at night it is deeper and richer instead (text 6.66,
line 4.43, focus 3.97). The text is chalk, not white, and at most 15:1 (the test caps it), so the
night page (13.91:1 on its paper) is not harsher than the day page (13.47:1).

### 3.2 Rendered pairs (`scripts/contrast-audit.mjs`)

The tokens are not the whole story: a text can sit on a wash nobody planned for. The audit walks
every visible text element of the onboarding, start, processing, results (mixer, About this
track, Play along with chords, lyrics and tab, the player bar), a part muted, the export,
settings and open-a-track dialogs and the error screen, in light and in dark, and measures its
colour against what is actually behind it (its own background or the wash a `.sketch` or `.btn`
paints on `::after`).

It found one night failure: the share on a part's pill ("17%") is the secondary ink on the
stem's wash, 3.64:1 on the peach wash at night (5.1 in light). `--color-pill-label` is now that
secondary ink in light (no change) and a brighter chalk, `#DDD8E8`, at night. After it:

| screen | light: lowest | dark: lowest | below AA |
|---|---|---|---|
| onboarding (17 texts) | 5.31 | 5.29 | 0 |
| start (13) | 5.31 | 5.29 | 0 |
| processing | 5.31 | 6.39 | 0 |
| results, mixer, Play along, player bar (550) | 5.10 | 4.59 | 0 |
| export / settings / open-a-track dialogs (558-571) | 5.10 | 4.59 | 0 |
| error (8) | 5.57 | 4.95 | 0 |

Text in a disabled control is left out (1.4.3 exempts inactive components), as is text in a
closed `<details>`.

### 3.3 The six stems for colour-blind vision

Each part has one wash everywhere (mixer row, waveform, pills, export). The closest pair of the
six, as OKLab distance after simulating each vision (Machado, Oliveira and Fernandes 2009,
severity 1.0, i.e. dichromacy); about 0.02 is a just-noticeable difference:

| vision | light pastels (unchanged) | night washes |
|---|---|---|
| normal | 0.043 (vocals, drums) | 0.076 (drums, other) |
| protan | 0.037 (bass, piano) | 0.053 (vocals, guitar) |
| deutan | 0.022 (bass, piano) | 0.056 (vocals, bass) |
| tritan | 0.009 (vocals, drums) | 0.052 (vocals, other) |

At night the washes are further apart than the day pastels for every vision, because their
lightness is staggered (L 0.38 to 0.49) as well as their hue; the test asks 0.05 and more. The
part's name is always written next to its colour, so colour is never the only cue (1.4.1).

## 4. Performance (measured)

The release desktop app (Tauri, WebView2, Windows 11, this machine), `scripts/perf-check.mjs`
against a 3-minute track from the mock engine, a fresh data and WebView2 folder for every run.
Main is `276e7bb` (v0.2.0 with the logo), the branch is the night paper before the pill-label
colour (one CSS value, no effect on speed). Median of 3 runs (6 for branch dark at 1x), range in
brackets. First paint is the page's own `first-paint` entry; "main" is main-thread time per second
of playback; a gap is the longest time between two frames.

| 1x CPU | main, light | branch, light | main, dark (control) | branch, dark |
|---|---|---|---|---|
| first paint, ms | 48 (44-64) | 52 (40-64) | 252 (160-424) | 280 (52-492) |
| app shell, ms | 133 | 128 | 235 | 258 |
| track open, ms | 4126 | 4419 (4040-4484) | 3972 | 3913 |
| mixer playing: fps / gap / main | 102.9 / 20 / 40 | 102.8 / 20 / 37 | 95.9 / 151 / 45 | 98.9 / 78 / 39 |
| tab playing: fps / gap / main | 102.6 / 19 / 42 | 101.8 / 30 / 44 | 99.4 / 126 / 42 | 96.6 / 147 / 39 |
| click while playing, median / p90 ms | 18 / 27 | 18 / 23 | 18 / 27 | 18 / 30 |
| play/pause, ms | 11 | 10 | 11 | 10 |

| 4x CPU throttle | main, light | branch, light | branch, dark |
|---|---|---|---|
| first paint, ms | 268 (124-304) | 212 (180-292) | 176 (168-228) |
| app shell, ms | 313 | 259 | 265 |
| track open, ms | 4460 | 4597 | 4459 |
| mixer playing: fps / gap / main | 98.3 / 48 / 53 | 99.9 / 66 / 42 | 103 / 12 / 39 |
| tab playing: fps / gap / main | 97.5 / 89 / 34 | 100 / 67 / 33 | 100.3 / 60 / 48 |
| click while playing, median / p90 ms | 101 / 142 | 98 / 120 | 91 / 139 |
| play/pause, ms | 33 | 41 | 30 |

Reading it:

- **Light is unchanged.** Every difference between main and branch in light is inside the spread
  of the runs.
- **Dark costs nothing more than light where it can be measured fairly.** At 1x, dark started
  slower and had longer occasional frame gaps, with no more main-thread work. The control (main,
  which has no night paper and draws its light paper either way, in the same emulated dark) shows
  the same: the cost belongs to emulating the setting in WebView2 while Windows is light, not to
  the night paper. At 4x, branch dark is as fast as light. A run with Windows itself set to dark
  was not made (section 6).
- The night textures are rasterised once per scheme, as in v0.2; the first switch to a scheme
  (drawing its textures and redrawing every outline) settles in about 0.35 s in the browser
  preview, later switches in 0.07-0.1 s (the canvases' redraw).
- Bundle (the same `vite build` of both): CSS 60.45 to 64.32 kB (12.11 to 12.60 kB gzip), JS
  473.85 to 474.51 kB (146.87 to 147.08 kB gzip). The installer stays 2.40 MiB.

## 5. Verification

- `npx vitest run`: 557 passed, 1 skipped (531 at v0.2). New: `night.test.ts` (every colour token
  has a night value and the night file sets nothing else, the pairs of 3.1, the stems of 3.3, the
  paper in `index.html` equal to the tokens), `scheme.test.ts` (a system switch redraws the
  outlines, rasterises the other scheme's textures, and the two canvas drawers redraw on it), and
  `colourLiterals.test.ts` (no hex, `rgb()`, `hsl()` or named colour in any component, style or
  script outside `tokens.css`, `night.css`, tests and the dev-only preview; the logo's own colours are the one exception).
  `npx tsc --noEmit` clean.
- `cargo test --workspace`: 102 passed (the two new ones keep the window's paper equal to the
  stylesheets'); `cargo clippy --workspace --all-targets -- -D warnings` clean.
- `npx tauri build`: `Toolshed_0.2.0_x64-setup.exe`, 2.40 MiB.
- `scripts/theme-shots.mjs`: the 13 screens in light and dark, switched with the page open, every
  check passed (outlines, textures, waveforms and tab follow; back to light gives the same paper
  and canvas colours). The pairs are in `app/screenshots/dark-mode/` (git-ignored).
- `scripts/contrast-audit.mjs`: 0 texts below AA in either scheme (3.2).
- A trial merge into `v0.3` (in a scratch worktree, no branch changed) merged without conflicts;
  `tsc` and `vitest` passed there (577 passed, 1 skipped), the colour-literal scan included.

**After merging into v0.3.** v0.3 (to `0354de7`) adds no colour literal and no canvas drawing; its
new rules take their colours from tokens (`--color-line` for the gauge pips, the setup radio dot,
the split line), which work at night as they are. Two things to do then: `theme-shots.mjs` and
`contrast-audit.mjs` click "Open a track", which v0.3 replaces with Library | New track, and open
Play along on the tab, which v0.3 moves behind Chords; and the new surfaces (Fix menu, Practice
card, engine picker) need their night photographs and an audit.

## 6. Not verified

- **macOS.** Nothing was run on a Mac: the window's background in WKWebView (Tauri does not set
  the webview layer's background on macOS, only the window's), the title bar, and how WebKit
  draws the night textures.
- **A real system switch.** The switch was emulated (Chrome DevTools Protocol
  `Emulation.setEmulatedMedia`, which fires the same `change` event). The Windows setting itself
  was not flipped on this machine, so the title bar following it, and the window background on
  `ThemeChanged`, are read from tao's and Tauri's code, not seen.
- **Native tooltips** (`title`) are drawn by WebView2 and the system, not by the app; they were
  not looked at in dark.
- **Screens not in the audit:** a library with entries, link search results, the Fix panel and a
  rework in progress; they use the same tokens and components.
- **Hover** could not be shown in the headless browser (`hover: hover` does not match); the hover
  washes are in the token tests (`--color-peach-deep`, butter).
