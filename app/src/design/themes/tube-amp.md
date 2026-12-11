# Tube Amp

The design note for `tube-amp.css` (id `tube-amp`, label "Tube Amp", light and dark). Arthur asked
for "something a bit more music oriented, warm, tube amp vibe". There is no design pack for it:
it was designed for Toolshed on 2026-12-11. It follows no maker's trade dress: no logo, name,
badge or copied faceplate. It uses only general ideas of a valve amplifier.

## The idea

The front of a valve amplifier. Light is its cream control panel with dark brown printing. Dark
is the brown covering of the cabinet at night, with cream lettering. In both, amber (the glow of
the valves and the pilot light) marks what is on.

| Element | Where in the app |
| --- | --- |
| Cream panel / brown cabinet covering | page, cards (raised panel, thin straight edge, a highlight along the top) |
| Grille cloth | a faint diagonal weave on the page and the player bar (a CSS data-URI, 8 px tile, 3 to 12 % alpha) |
| Piping | the divider (a 2 px cord with its shadow), the dialog's top edge, the Utilities panel's inner edge |
| Bakelite plates | buttons: lit from above, pressed in on click; round knobs for icon buttons |
| Pilot light | the primary button (glows a little at night), pressed toggles (amber tint, a glowing amber bar at the foot), ticked boxes and radios (an amber jewel) |
| Knobs with a pointer | slider handles (they turn 30° on hover and while dragged) |
| Backlit meter | the tuner's gauge: a warm cream face in both grounds, dark needle, brass pivot, green when in tune, the flat or sharp sign red |

## Palette

| Role | Light | Dark |
| --- | --- | --- |
| Page | `#EFE4CC` cream panel | `#211813` cabinet brown |
| Raised (cards, dialogs) | `#FAF4E6` | `#2D211A` |
| Wells (fields, tab background) | `#E3D5B8` | `#17100C` |
| Ink / soft / muted | `#2A1B12` / `#553F30` / `#68513F` | `#F3E7D0` / `#D9C8A9` / `#BBA88A` |
| Control line | `#7A604B` | `#A48D70` |
| Primary (amber) | `#E6962F`, dark text | `#F5A740`, dark text |
| Secondary (oxblood) | `#7A2C27`, cream text | `#8E3C33`, cream text |
| Focus | `#2D5FB3` | `#8EC9F0` (a cool blue, so it never hides in the amber) |
| Parts | oxblood, amber, teal valve glass, olive cloth, plum, ash as pale fills | the same hues, deep |
| Meter face | `#F5E6BC` / glow `#FBEFC9`, ink `#2A1B12`, red `#A3311F`, green `#2B6A2C` | the same |

Contrast is measured by `tube-amp.test.ts` in both grounds. Every text colour is at least 4.5:1 on
the page, raised panels and wells (hovered wells too). Text on the amber, oxblood and red plates is
at least 4.8:1, hovered too. Lines and the focus ring are at least 3:1 on every surface and on the
amber tint. Ink, the pill label and the muted ink are at least 4.5:1 on all six part fills. The
meter's figures are at least 4.5:1 on its face.

## Type

Toolshed's bundled fonts (`../fonts.css`), so nothing new ships and no licence changes:

- Geologica with sharpness at 0 (round and calm, like a panel's printing) for everything.
- Spline Sans Mono for figures: the tuner's cents and Hz, the meter's scale, `kbd`, and the Beta
  label, set as an engraved plate in capitals.

Both are under the SIL Open Font License 1.1, recorded in `../fonts/README.md` and
`THIRD_PARTY_NOTICES.md`. Chord names, tab and notation are never set in capitals or a novelty
face.

## Kept plain on purpose

There are no images, only CSS gradients and two tiny SVG data URIs per ground (the tick, the
chevron, the weave). Nothing is rotated or offset (all `--wash-*` offsets are 0). The tab and chord
canvases read the same tokens as every theme. Under reduced motion `--duration-slow` is 0. In
Windows high contrast mode, every plate keeps a real border, and the meter face gets one.

## Android

The shell paints the system bars in the page colour: `paper_tube_amp` in `res/values` and
`res/values-night` (`#EFE4CC` / `#211813`), with `"tube-amp"` added to `MainActivity`'s
`SHELL_THEMES`.
