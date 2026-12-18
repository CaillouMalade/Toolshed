# Adding a theme

Toolshed's look is a stack of layers. **Pastel Hand-Drawn** is the base (`app/src/design/tokens.css`,
`night.css` for dark, `styles.css` for the components). Every other theme is one stylesheet whose
rules all sit under `<html data-theme="<id>">`, so without that attribute none of it applies.
**Sienna Grit** (`app/src/design/sienna.css`) is the default and the worked example to copy.

## The two things a new theme needs

1. **One stylesheet**, `app/src/design/themes/<id>.css`. `main.tsx` loads every file in that folder
   (`import.meta.glob`), so nothing else is imported by hand. Every selector names
   `[data-theme="<id>"]`, usually as `:root[data-theme="<id>"]` for tokens and
   `[data-theme="<id>"] .btn` for components. `@media`, `@supports` and `@keyframes` are fine
   around or beside them. Colour literals are allowed in this file only: it is the theme's source
   of truth, like `tokens.css` (`colourLiterals.test.ts` lets `design/themes/*.css` through).
2. **One entry** in `THEMES` in `app/src/design/theme.ts`:

   ```ts
   { id: "glass", label: "Super Glass", schemes: ["light", "dark"] },
   ```

   - `id`: lowercase letters, digits and dashes. It is stored in `musicEncoder.theme` and put in
     `data-theme`, so never rename it once shipped.
   - `label`: what Settings > Theme shows. Settings lists `THEMES` in order; Sienna stays first.
   - `schemes`: `["light", "dark"]` when it follows Settings > Appearance; `["dark"]` (or
     `["light"]`) when it has one ground only. A one-ground theme sets its tokens on
     `:root[data-theme="<id>"]` with no `prefers-color-scheme` query and declares
     `color-scheme: dark` (or `light`) there, so Appearance has no effect on it.
   - `sketched`: leave it out. Only Pastel is sketched: the sketcher (`sketcher.ts`) draws its
     pencil outlines on `.sketch` and `.btn` and rasterises its paper textures. Every other theme
     draws its outlines in CSS.
   - `crisp: true`: for a theme with no pencil at all. Its icons and the start page's drawing are
     drawn exact, with no wobble (`isCrisp` in `theme.ts`, read by `Icon.tsx`). Leave it out to
     keep the slight hand-drawn wobble that Pastel and Sienna Grit share. `stemLanes.test.ts`
     checks that a crisp theme's waveform is crisp too, and that a pencil theme's is not.

`theme.test.ts` checks both: a stylesheet exists for every entry but the base, and every selector
in it is scoped to its `data-theme`. Nothing else in the app names a theme: `readTheme`,
`currentTheme`, `applyTheme`, `useTheme` and the canvas listeners work from the list.

Not covered by the registry: the Android shell (`MainActivity.kt`) paints the system bars in the
paper of the themes in its `SHELL_THEMES` set; it ignores any other id and keeps
the last paper it knew. A theme meant for the phone needs a colour in `res/values*/colors.xml`,
a line in `paintPaper` and its id in `SHELL_THEMES`.

## What a theme must cover

Start from a copy of `sienna.css`'s part B (the app's tokens pointed at the pack's) and part C (the
components). Measure contrast the way `sienna.test.ts` does (text 4.5:1, lines and focus 3:1, in
every ground the theme has).

**Tokens** (defined in `tokens.css`, dark values in `night.css`). Set every one of these, in each
ground the theme has:

- Paper and ink: `--color-paper`, `--color-paper-raised`, `--color-paper-sunken`,
  `--color-paper-sunken-hover`, `--color-ink`, `--color-ink-soft`, `--color-ink-muted`,
  `--color-line`, `--color-line-faint`, `--color-rule`, `--color-scrim`, `--color-scrollbar`,
  `--color-selection`, `--color-focus`, `--color-pill-label`.
- Actions: `--color-primary`, `--color-primary-hover`, `--color-secondary`.
- Washes and their hatches: `--color-butter`, `--color-lavender`, `--color-mint`, `--color-peach`,
  `--color-peach-deep`, `--color-rose`, `--color-sky`, and `--color-hatch-*` for each.
- States: `--color-success-bg/-fg`, `--color-warning-bg/-fg`, `--color-danger-bg/-fg`,
  `--color-info-bg/-fg`.
- The six parts: `--stem-vocals`, `--stem-drums`, `--stem-bass`, `--stem-guitar`, `--stem-piano`,
  `--stem-other` (each a fill with its ink and lines legible on it, all six distinct). Optional, per
  part: `--stem-<part>-hatch` (the pencil hatching over what has played; the base points it at the matching `--color-hatch-*`) and
  `--stem-<part>-deep`, the part's strong colour for a crisp theme's waveform, dot and fader
  (it falls back to the hatch). Each row exposes them as `--wash`, `--hatch` and `--deep`
  (`stemStyle` in `describe.ts`). `stemLanes.test.ts` measures them in every theme and ground: a
  crisp theme's strong colours at 3:1 on the card and the well, the six apart, also under
  simulated red-green and blue-yellow colour blindness.
- Type: `--font-hand` (the app's main face, also used by the tab canvas), `--font-mono`,
  `--text-xs` to `--text-3xl`, `--leading-*`, `--tracking-display`, `--vary-*`, `--weight-light`.
  A bundled font goes in `src/design/fonts/` with its licence in `licenses/`, both Tauri configs and
  `THIRD_PARTY_NOTICES.md`; `npm run licenses` checks that. `@font-face` is not scoped by
  `data-theme`: a family one theme bundles is there for every page, so never name another
  theme's family in a stack, not even as a first choice to fall back from (`theme.test.ts`
  checks this).
- Shape and motion: `--radius-box`, `--radius-wash`, `--radius-pill`, `--radius-input`,
  `--radius-blob`, `--overshoot`, the `--wash-x/-y/-rotate` offsets (and `-alt`, `-sm`),
  `--shadow-float`, `--shadow-bar`, `--duration-slow`, `--ease-out`, `--ease-bounce`. Under
  `prefers-reduced-motion: reduce`, set `--duration-slow: 0ms`.
- Textures: `--tex-paper`, `--tex-tooth`, `--tex-loop` (`none` for a flat theme), `--tex-tick`,
  `--tex-writeline`, `--tex-writeline-focus`, `--tex-writeline-error`, `--tex-stroke`.
- Artwork (optional): a theme's prints, sprites and patterns go in its own file as data URLs,
  in a block at its end, so nothing is fetched. Caldera Glacier puts its Polar Night print on the
  start card only (`.dropzone .doodle`, its shapes hidden, the print cropped with `cover`, never
  stretched, `image-rendering: pixelated`), with the card's dot-matrix title set over the print's
  dark foot, and draws a 7x7 pixel familiar per stem on each mixer channel's swatch. Hearth puts a
  faint woven textile on the page's ground (`body`, fixed) and, stronger, around the start card's
  hand of three cards; every panel, row and field keeps a plain face over it. Keep artwork
  static (no animation), never as a status, never under a list row's or a field's text, and hide
  it under `forced-colors: active`.

**Read by code**, so they must resolve to something drawable. The waveform (`waveformPaint.ts`)
reads the canvas's computed style: `--wash`, `--hatch`, `--deep`, `--color-line`,
`--color-ink-muted`, `--wash-x-sm`, `--wash-y-sm`, `--waveform-line`, and the `--wave-*` tokens
that a theme sets on `[data-theme="<id>"] .waveform-wrap` to draw its lanes its own way: the mode
(a contour, bars or LED cells), the wobble (0 for crisp), the fill and its edge, the line, a sheen,
a centre line, the bars' and cells' sizes, how what has played is shown (hatching or a solid fill)
and how a silent part is drawn. They are listed at the top of `waveformPaint.ts`; a theme that sets
none keeps the pencil lane. They are set on `.waveform-wrap`, not on `:root`, because a `var()`
inside a custom property is resolved where the property is declared, and `--wash` and `--deep`
are only known on the row. Any CSS colour works there, `color-mix()` included: the page resolves it
before the canvas sees it. The tab and chord canvases read `--color-ink`, `--color-ink-muted`, `--color-line`,
`--color-line-faint`, `--color-rule`, `--color-paper-sunken` and `--font-hand`. They redraw when the
theme, the light or dark setting, or their size changes.

**Components** to restyle (or check they read well as the base draws them): `.btn` and its kinds
(`-primary`, `-secondary`, `-danger`, `-ghost`, `-icon`, disabled, `:active`, hover under
`@media (hover: hover)`), `.btn-toggle-text.on`, `.part-chip`, `.split-pill`, `.sketch` (cards: with no
pencil outline drawn, the base leaves a plain straight box; see `sienna.css`'s `.sketch` rules), `.alert` and its four kinds, `.dialog`,
`.input` and `.select` (and `:focus-visible`, `[aria-invalid]`), `.check` (checkboxes and radios),
sliders (`input[type=range]`), `.divider`, `.link`, `kbd`, `.note`, `::selection`, the Utilities
panel (`.utilities-panel`, its `[data-dock="docked"]` edge, `.utilities-resize` (its drag handle,
the focus colour while hovered, dragged or focused), `.utilities-toggle[aria-expanded="true"]`) and
the tuner (`.tg-arc`, `.tg-centre`, `.tg-needle`, `.tuner-hz`, and the reference notes
`.tuner-ref .tuner-string` with `[aria-pressed="true"]` for the one sounding, `[data-on]` for the
nearest string and `[data-in-tune]`, and `.tuner-signal`, the input dot, with `[data-level]` 0 to
3: an empty ring when nothing comes in, then lit. Its pulse must stop under reduced motion; the
base's `!important` already stops any theme's animation there). The mixer's lanes: `.channel`
(its `::after` is the row's frame, `.channel-focused` the selected row, `.channel-silent` a part
not heard), `.swatch`, `.channel .volume` (the fader; `--thumb` colours its knob),
`.waveform-wrap` (the region, with the `--wave-*` tokens above), `.waveform-played`,
`.waveform-dimmed`, `.playhead` and `.loop-band`.

The page's layout rules are container queries on `.app` (`@container app (max-width: ...)`),
so they follow the app's width when the docked panel takes some of the window. A theme that
changes layout at a width uses `@container app` too, not `@media`; the build adds the media
fallback for old WebKit (`vite.config.ts`). `forced-colors: active`
must still show every control.

## Screenshots

With the dev server on 1420 and a Chromium browser started with `--remote-debugging-port=9222`
(see the README's "Checks" section for the preview run folder):

```sh
cd app
node scripts/theme-shots.mjs --url "http://localhost:1420/?preview=mock-output/preview" --port 9222 --theme <id> --out screenshots/theme-<id>
node scripts/theme-shots.mjs ... --theme <id> --width 640 --out screenshots/theme-<id>-640
```

Each screen is taken in light and dark, switched live, and the script checks that the page is
drawn in that theme, that what code draws followed the switch, and that nothing sticks out past
the window at 640 px. It exits 1 on a failed check. For a one-ground theme the light and dark
shots are the same picture. `scripts/phone-shots.mjs --theme <id>` does the same for the Android
layout. `screenshots/` is git-ignored.
