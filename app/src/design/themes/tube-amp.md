# Tube Amp

The design note for `tube-amp.css` (id `tube-amp`, label "Tube Amp", light and dark). Arthur asked
for "something a bit more music oriented, warm, tube amp vibe". The first version (2026-12-11) was
a valve amplifier's cream faceplate. On 2026-12-12 it was redrawn on his feedback: "too
hand-drawn" and too close to Sienna Grit; he wanted "a crisp, warm, Apple GarageBand style look".
That was a direction, not a model. The design is original: no Apple (or other maker's) assets,
icons, fonts, names, trademarks or trade dress are copied. There is no design pack for it.

## The idea

A recording desk in a warm room. Ivory control panels with crisp edges and soft depth sit on a
warm aluminium ground (light) or on dark walnut and leather (dark). The top bar and the transport
are brushed aluminium by day and walnut at night. Controls are glossy: lit from above, pressed in
when on. Amber, the glow of a valve, marks what is on and what plays. Nothing is sketched: straight
lines, no wobble, no paper grain.

| Element | Where in the app |
| --- | --- |
| Ivory panels | cards and dialogs: a 1 px edge, a white highlight along the top, a soft two-layer shadow, rounded corners |
| Brushed aluminium / walnut | the top bar and the player bar (CSS gradients only, `--ta-bar`) |
| Glossy plates | buttons: a face lit from above (`--ta-gloss`), pressed in on click; the primary is amber, the secondary walnut |
| Pilot light | toggles that stay on (pressed in, amber tint, an amber line at the foot), ticked boxes and radios, the playhead |
| Turned metal | slider knobs (a conic gradient) and the mixer's fader caps (14 × 24, a line in the part's colour) |
| Amber LCD | the player's time and the tuner's note: amber figures on a dark glass, the same in both grounds |
| Backlit meter | the tuner's gauge: a warm cream face in both grounds, a bezel, dark needle, green when in tune |
| Signal lamp | the tuner's input dot: an amber lamp that glows with the level (steady under reduced motion) |

## The mixer's lanes

Each part is a coloured region: its pale wash in a soft vertical gradient, with an inset edge
tinted in the part's strong colour. The waveform is drawn crisp (no wobble) in a gradient from the
part's strong colour at its edges to a mix of it and the wash at the centre, with no outline and a
faint sheen on top. What has played is filled solid in the strong colour, over a 16 % tint of it.
A silent (muted) part's region turns to the plain well, its playhead muted. The playhead is an amber line with a soft
glow and a small tab at the top. The swatch is a glossy bead; the "Parts heard" chips are edged in
the part's strong colour. The selected row gets an outline and a 3 px amber bar on its left.

## Palette

| Role | Light | Dark |
| --- | --- | --- |
| Page | `#E8E3DB` warm aluminium | `#171310` walnut |
| Raised (cards, dialogs) | `#FBF9F5` ivory | `#25201B` |
| Wells (fields, tab background) | `#EFEBE4` | `#120F0C` |
| Ink / soft / muted | `#231A13` / `#4C4035` / `#62554A` | `#F4ECE0` / `#D5C8B6` / `#B0A391` |
| Control line | `#887A6C` | `#948575` |
| Primary (amber) | `#EE9A32`, text `#2A1705` | `#F5A946`, text `#21160B` |
| Secondary (walnut) | `#5C3A25`, ivory text | `#7E5134`, ivory text |
| Focus | `#2D67D2` | `#7FB4FF` (a cool blue, so it never hides in the amber) |
| Amber tint (on, selected) | `#F7DFB6` | `#4A3519` |
| LCD | glass `#1D1711`, figures `#FFB547`, soft `#D8954A` | the same |
| Meter face | `#F6E9C6`, ink `#2A1B12`, red `#A3311F`, green `#2B6A2C` | the same |

The six parts, as a pale region (the wash) and a strong colour (waveform, dot, fader line, chip
edge):

| Part | Light wash / strong | Dark wash / strong |
| --- | --- | --- |
| Vocals | `#FDD9D9` / `#D0515C` | `#50282A` / `#E5747A` |
| Drums | `#FADEBC` / `#AA6F05` | `#48300D` / `#CE891A` |
| Bass | `#CEE6FC` / `#0882CB` | `#173852` / `#3D9EE7` |
| Guitar | `#CFEDCB` / `#348F2D` | `#223D20` / `#60AC59` |
| Piano | `#EADBFE` / `#9763CC` | `#3D2D4E` / `#B083E0` |
| Other | `#C7EEEB` / `#038E8B` | `#143D3B` / `#07ADA9` |

Contrast is measured by `tube-amp.test.ts` and `../stemLanes.test.ts` in both grounds. Every text
colour is at least 4.5:1 on the page, raised panels and wells (hovered wells too). Text on the
amber, walnut and red plates is at least 4.8:1, hovered too. Lines and the focus ring are at least
3:1 on every surface and on the amber tint. Ink, the pill label and the muted ink are at least
4.5:1 on all six washes. Each strong colour is at least 3:1 on the card, on the well and on its own
wash, and the six stay apart, also under simulated red-green and blue-yellow colour blindness. The
LCD's figures are at least 7:1 (the soft ones 4.5:1); the meter's are at least 4.5:1.

## Type

The system's interface face, so nothing new ships and no licence changes: `-apple-system`,
`BlinkMacSystemFont` (SF Pro on a Mac), then Segoe UI Variable or Segoe UI on Windows, then
`system-ui`. Figures (the LCD, the tuner's cents and Hz, `kbd`) use the system monospace:
`ui-monospace` (SF Mono on a Mac), Menlo, Cascadia Mono, Consolas. The font files are not
referenced by name in any bundle and none is copied. Chord names, tab and notation are never set in
capitals or a novelty face.

## Kept plain on purpose

There are no images, only CSS gradients and two tiny SVG data URIs per ground (the tick and the
chevron). There is no paper texture (`--tex-paper: none`), nothing is rotated, and every `--wash-*`
offset is 0. The theme is `crisp` in the registry, so icons and the start page's drawing are exact,
with no pencil wobble. The tab and chord canvases read the same tokens as every theme. Under reduced
motion `--duration-slow` is 0 and the signal lamp is steady. In Windows high contrast mode, every
plate keeps a real border, and the meter face and the LCD get one.

## Android

The shell paints the system bars in the page colour: `paper_tube_amp` in `res/values` and
`res/values-night` (`#E8E3DB` / `#171310`), with `"tube-amp"` in `MainActivity`'s `SHELL_THEMES`.
