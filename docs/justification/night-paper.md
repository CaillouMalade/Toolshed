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

**Before the first paint.** The desktop window is created hidden, given the paper colour of the
system's scheme (window and webview background) and then shown, so WebView2's white default
never shows (`src-tauri/src/paper.rs`); it follows a switch. A Rust test keeps both colours equal
to the stylesheets'. `index.html` declares `color-scheme: light dark`, so in a browser the canvas
is dark, not white, on a dark system until the stylesheet arrives. The title bar follows the
system by itself: no theme is forced on the window, so tao draws it light or dark and redraws it
on a settings change (Windows), as macOS does for every window.

**The textures in the desktop app (found while measuring).** A first version also painted the
paper colour from a small inline `<style>` in `index.html`. Tauri answers an inline style by adding
a nonce to the CSP's `style-src`, and a nonce turns `'unsafe-inline'` off: the stylesheet that
`sketcher.ts` adds with the rasterised textures was refused, and the paper stayed a live SVG
filter in the desktop app (the browser preview has no CSP, so it never showed). The inline style
went; a test keeps `index.html` free of inline style and script. Looking at it showed an older
fault, on main since v0.2: the rasterised textures are `blob:` images and the CSP's `img-src`
allowed only `'self' data:`, so in the desktop app the paper was flat (one colour in a
screenshot) from the moment the bitmaps replaced the SVG. `img-src` now has `blob:` too (a test
keeps it). A `blob:` URL is made by the page's own script from its own bytes, so the reason for
the narrow policy (docs/justification/app.md 18.3: the webview loads nothing from the network)
still holds. With both, the desktop app shows the grain and tooth, light and night, as bitmaps.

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

The release desktop app with the development hooks (`VITE_TEST_HOOKS=1 npx tauri build
--no-bundle`; Tauri, WebView2, Windows 11, this machine, display scale 2), the mock engine's
3-minute track, a fresh data and WebView2 folder for every run, one app open at a time. Three
builds: **main** (`276e7bb`, v0.2.0 with the logo), **main + CSP** (main with only the `img-src
blob:` fix of section 2, so that its paper is textured like the branch's) and the **branch**. The
system is light; "dark" is the setting emulated through the DevTools protocol.

**First paint**, from a loop that reloads the page 40 times in one app with the scheme held steady
(first-paint entry of each load, median, then 90th percentile):

| first paint / start screen, ms | main + CSP | branch |
|---|---|---|
| light | 52 / 72 (p90 532 / 548) | 28 / 54 (p90 528 / 548) |
| dark | 32 / 53 (p90 536 / 548) | 36 / 61 (p90 528 / 549) |

No regression. Two traps found on the way, for whoever measures this next: (1) a loop that flips
light and dark before every reload makes the branch look 20-28 ms slower to first paint (60-68
against 40 ms), because each load then paints a different paper from the one before; a user's
system does not flip between loads. (2) Every build, main included, holds about one load in ten
for about half a second before its first frame (the p90 above), so a median of three runs (as
`perf-check.mjs` gives) cannot compare first paints; its startup numbers are not used here.

**Playing** (`scripts/perf-check.mjs`, 5 s with the mixer in view, then with the tab in view;
median of 3 runs at 1x, 2 at 4x CPU throttle; fps / longest frame gap ms / main-thread ms per s):

| 1x | main, light | main + CSP, light | branch, light | main + CSP, dark | branch, dark |
|---|---|---|---|---|---|
| mixer | 94.5 / 133 / 35 | 97.7 / 131 / 38 | 98.6 / 26 / 41 | 100.1 / 30 / 39 | 95.3 / 146 / 37 |
| tab | 95.3 / 152 / 37 | 94.2 / 126 / 36 | 94.8 / 141 / 37 | 96.7 / 77 / 37 | 92.0 / 128 / 33 |
| click while playing, median / p90 ms | 15 / 21 | 14 / 25 | 15 / 26 | 16 / 27 | 16 / 28 |
| play/pause, ms | 10 | 10 | 10 | 10 | 10 |
| track open, ms | 3546 | 3505 | 3402 | 3432 | 3440 |

| 4x | main, light | main + CSP, light | branch, light | main + CSP, dark | branch, dark |
|---|---|---|---|---|---|
| mixer | 98.3 / 20 / 26 | 95.6 / 48 / 24 | 99.7 / 57 / 25 | 98.5 / 58 / 24 | 96.0 / 79 / 23 |
| tab | 96.3 / 95 / 24 | 100.5 / 36 / 21 | 99.9 / 56 / 23 | 97.1 / 87 / 29 | 98.3 / 29 / 26 |
| click while playing, median / p90 ms | 63 / 80 | 53 / 69 | 47 / 87 | 63 / 88 | 56 / 88 |
| play/pause, ms | 14 | 19 | 14 | 15 | 24 |
| track open, ms | 3999 | 3927 | 3794 | 3851 | 4022 |

No regression: frame rate, main-thread time and clicks are inside the spread between runs of the
same build. A single frame gap of 120-150 ms turns up in every build and both schemes; it is
the gap column's noise, not a cost of either scheme. Textures that are actually drawn (main +
CSP against main) cost nothing measurable either.

An earlier round of these runs had to be thrown away: the runner killed the app by the Git Bash
process id, which is not the Windows one, so the apps of earlier runs stayed open (24 at the end)
while later runs were measured. The runner now closes every instance and records how many were
open during each run (one, in every run above).

Also measured: the textures are rasterised once per scheme, as in v0.2; the first switch to a
scheme (drawing its textures and redrawing every outline) settles in about 0.35 s in the browser
preview, later switches in 0.07-0.1 s (the canvases' redraw). Bundle (the same `vite build` of
both): CSS 60.45 to 64.32 kB (12.11 to 12.60 kB gzip), JS 473.85 to 474.51 kB (146.87 to 147.08
kB gzip). The installer stays 2.40 MiB.

## 5. Verification

On the branch after merging v0.3.0 (`origin/main` at `5ea83ff`):

- `npx vitest run`: 594 passed, 1 skipped. Night paper's own tests: `night.test.ts` (every colour
  token has a night value and the night file sets nothing else, the pairs of 3.1, the stems of
  3.3, `index.html` without inline style or script, the CSP letting the rasterised textures
  through), `scheme.test.ts` (a system switch redraws the outlines and rasterises the other
  scheme's textures, the two canvas drawers redraw on it), and `colourLiterals.test.ts` (no hex,
  `rgb()`, `hsl()` or named colour in any component, style or script outside `tokens.css`,
  `night.css`, tests and the dev-only preview; the logo's own colours are the one exception).
  `npx tsc --noEmit` clean.
- `cargo test --workspace`: 103 passed (two keep the window's paper equal to the stylesheets');
  `cargo clippy --workspace --all-targets -- -D warnings` clean.
- `npx tauri build`: `Toolshed_0.3.0_x64-setup.exe`, 2.42 MiB.
- `scripts/theme-shots.mjs`: 16 screens in light and dark, switched with the page open, every
  check passed (outlines, textures, waveforms and tab follow; back to light gives the same paper
  and canvas colours). Pairs in `app/screenshots/dark-mode/` (git-ignored).
- `scripts/contrast-audit.mjs` (browser preview): onboarding, start, processing, results (About,
  Practice, mixer, Play along on Chords with sections, player bar), Play along on Tab, a part
  muted, export, settings with the engine picker, the Fix menu, a Fix dialog, New track, Library,
  error: 0 texts below AA in either scheme; lowest 4.64 light and 4.79 dark (the engine picker's
  timing note on the selected card).
- The same audit inside the desktop app (release build with the test hooks): the start screen
  with a library entry, the results with sections, the Fix menu and dialog, the library dialog
  with a track, settings: 0 below AA in either scheme. Also there: the CSP as served, the
  textures' stylesheet applied and its `blob:` bitmaps loaded, light and night.
- Paired photographs of v0.3's screens in the desktop app (mixer with About and Practice, Play
  along with sections, the Fix menu and the less-bleed dialog, the Library | New track pill, New
  track, Library, settings with the engine picker): `app/screenshots/dark-mode/v0.3-final/`
  (git-ignored).

**The merge of v0.3.** The code merged without a conflict; `PROJECT_LOG.md` conflicted only
because both branches appended to it (both entries kept, v0.3 first). v0.3 added no colour
literal, no SVG colour and no canvas drawing; its rules take their colours from tokens. One rule
changed after the merge, found by the audit: a section's start time (`.section-go .seek-time`,
`playalong.css`) was `--color-ink-soft`, 4.02 on the Verse (sky) and 4.41 on the Chorus (butter)
wash at night; it is `--color-pill-label` now, the same in light and 5.06 and 5.56 at night. The
two theme scripts follow v0.3: Library | New track instead of "Open a track", Play along opened on
Chords with the tab on its Tab view, and the Fix menu and one of its dialogs added.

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
- **Screens not in the audit:** link search results, the other Fix dialogs and a rework in
  progress; they use the same tokens and components.
- **Hover** could not be shown in the headless browser (`hover: hover` does not match); the hover
  washes are in the token tests (`--color-peach-deep`, butter).
