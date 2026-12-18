# Bundled fonts

All of them are under the SIL Open Font License 1.1 and none declares a Reserved Font Name. The app
loads them from its own bundle (`../fonts.css`, and a theme's own stylesheet in `../themes/` for
that theme's faces). Nothing is fetched from Google Fonts or any other
server. The installer puts each licence text in the app's `licenses/` folder.

## Shantell Sans (the default theme)

`ShantellSans-Variable.woff2` is Shantell Sans 1.011, the variable web font with the axes
`wght`, `ital`, `INFM` (informal), `BNCE` (bounce) and `SPAC` (spacing).

- Copyright 2022 The Shantell Sans Project Authors (<https://github.com/arrowtype/shantell-sans>)
- Licence: SIL Open Font License 1.1, full text in `OFL.txt` (the copy from the same repository);
  shipped as `licenses/ShantellSans-OFL.txt`
- Taken unmodified from the official repository, commit `e06acf5`, file
  `fonts/Shantell Sans/Web/ShantellSans[BNCE,INFM,SPAC,ital,wght].woff2`. Only the file name was
  changed, because brackets and commas are awkward in URLs.
- SHA-256: `1473f076cf7ab16865ba2337841776cd67db4744f7bac3b4c36508a0a083dfa7`

## Geologica and Spline Sans Mono (the Sienna Grit theme)

Both from the Google Fonts repository (<https://github.com/google/fonts>), commit
`1179807583d55291a13604e30b6affd988d08bb4`, the same files Google Fonts serves. The TrueType files
were compressed to WOFF2 with fontTools 4.55.3 (`fonttools ttLib.woff2 compress`): every glyph,
axis and table is kept, nothing was subset or edited.

`Geologica-Variable.woff2`: Geologica, variable, with the axes `wght` 100..900, `slnt` -12..0,
`CRSV` 0..1 and `SHRP` 0..100 (sharpness).

- Copyright 2020 The Geologica Project Authors (<https://github.com/googlefonts/geologica>);
  designed by Monokrom, Sindre Bremnes and Frode Helland
- Licence: `Geologica-OFL.txt` (the repository's `ofl/geologica/OFL.txt`)
- Source file: `ofl/geologica/Geologica[CRSV,SHRP,slnt,wght].ttf`, SHA-256
  `9124d9e88ac6c11d761f35241713a51d68e2c4ebedce0edaca834717a00959ec`
- WOFF2 SHA-256: `c210244b05383afb718036ea9a4707b1659f0e275c3dbdff65f398ae718cfc56`

`SplineSansMono-Variable.woff2`: Spline Sans Mono, upright, variable, with the axis `wght`
300..700.

- Copyright 2022 The Spline Sans Mono Project Authors (<https://github.com/SorkinType/SplineSansMono>);
  designed by Eben Sorkin and Mirko Velimirović
- Licence: `SplineSansMono-OFL.txt` (the repository's `ofl/splinesansmono/OFL.txt`)
- Source file: `ofl/splinesansmono/SplineSansMono[wght].ttf`, SHA-256
  `e20c1df32aa2f886e828cfcc81ca5c405d3f3b160990f6b892923e2e449bf525`
- WOFF2 SHA-256: `6175043a95919a89c276599235f84832de5450e608d3f781e018bfdfd435e040`

The browser downloads a font file only when a page uses it, so the default theme never reads the
two Sienna Grit files.

## Host Grotesk, Azeret Mono and Bitcount Grid Single (the Analog-Digital theme)

All three from the Google Fonts repository (<https://github.com/google/fonts>), commit
`97b86ff6f36da243cc5de16185f9e82eebec2970`, the same files Google Fonts serves. They are shipped
as the TrueType files, unmodified, only renamed (no WOFF2 compressor was at hand; the three come
to 414 KB). The theme declares them itself (`../themes/analog-digital.css`), so only a page drawn
in that theme reads them.

`HostGrotesk-Variable.ttf`: Host Grotesk, upright, variable, with the axis `wght` 300..800.

- Copyright 2023 The Host Grotesk Project Authors (<https://github.com/Element-Type/HostGrotesk>)
- Licence: `HostGrotesk-OFL.txt` (the repository's `ofl/hostgrotesk/OFL.txt`)
- Source file: `ofl/hostgrotesk/HostGrotesk[wght].ttf`, SHA-256
  `74c77b8e850d58dd3d8b22e39111a73bef3450de9fb57018ef99119f2d484f5d`

`AzeretMono-Variable.ttf`: Azeret Mono, upright, variable, with the axis `wght` 100..900.

- Copyright 2021 The Azeret Project Authors (<https://github.com/displaay/azeret>)
- Licence: `AzeretMono-OFL.txt` (the repository's `ofl/azeretmono/OFL.txt`)
- Source file: `ofl/azeretmono/AzeretMono[wght].ttf`, SHA-256
  `f13962c26c1baa864aff7768364001f9bca6e506f41b9a3037c0d6a31e2ca736`

`BitcountGridSingle-Variable.ttf`: Bitcount Grid Single, a dot-matrix face on a fixed grid,
variable, with the axes `wght` (dot size), `ELSH` (dot shape), `ELXP`, `CRSV` and `slnt`.

- Copyright 1980 The Bitcount Project Authors (<https://github.com/petrvanblokland/TYPETR-Bitcount>)
- Licence: `BitcountGridSingle-OFL.txt` (the repository's `ofl/bitcountgridsingle/OFL.txt`)
- Source file: `ofl/bitcountgridsingle/BitcountGridSingle[CRSV,ELSH,ELXP,slnt,wght].ttf`, SHA-256
  `f28e3429f64e9f27b32c6819a7f7b0d58164cf2716fdb9c3df8a5b35187d41a4`

## Doto, Martian Mono and Atkinson Hyperlegible Next (the Ultramarine theme)

The three faces of the "Digital Pixelated" design pack, which names them and their licence. All
from the Google Fonts repository (<https://github.com/google/fonts>), commit
`97b86ff6f36da243cc5de16185f9e82eebec2970`, the files Google Fonts serves. The TrueType files were
compressed to WOFF2 with wawoff2 2.0.1 (Google's woff2 encoder compiled to WebAssembly; fontTools
was not installed on this machine): every glyph, axis and table is kept, nothing was subset or
edited. Each WOFF2 file was decompressed again and is the same size as its source to within the
format's padding.

`Doto-Variable.woff2`: Doto, a dot-matrix display face, variable, with the axes `wght` 100..900
and `ROND` 0..100 (square pixels to round dots). Used only for headings and the tuner's note, at
24 px or more.

- Copyright 2024 The Doto Project Authors (<https://github.com/oliverlalan/Doto>); designed by
  Óliver Lalan
- Licence: `Doto-OFL.txt` (the repository's `ofl/doto/OFL.txt`)
- Source file: `ofl/doto/Doto[ROND,wght].ttf`, SHA-256
  `6f4fe7d37853b91df3698daa84cde2dbe1c9695d88c986e6510134910337d426`
- WOFF2 SHA-256: `1bf0ddabd71319a342289162d0a48391b02d887c8383a2e0d51582225041edab`

`MartianMono-Variable.woff2`: Martian Mono, variable, with the axes `wdth` 75..112.5 and `wght`
100..800. The theme sets its labels at 87.5 % width.

- Copyright 2021 The Martian Mono Project Authors (<https://github.com/evilmartians/mono>);
  designed by Roman Shamin and Evil Martians
- Licence: `MartianMono-OFL.txt` (the repository's `ofl/martianmono/OFL.txt`)
- Source file: `ofl/martianmono/MartianMono[wdth,wght].ttf`, SHA-256
  `c3467843ec1c2574b05fbcfd7147c7bfbcf63ddca8fc2bcb9d117f1bfb1b22e7`
- WOFF2 SHA-256: `0fec2a58d7617050c9f56d251e98a88b16abbd19f6bdc9470415abb1767b2835`

`AtkinsonHyperlegibleNext-Variable.woff2`: Atkinson Hyperlegible Next, upright, variable, with the
axis `wght` 200..800. The italic file is not bundled: the theme sets no italic.

- Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors
  (<https://github.com/googlefonts/atkinson-hyperlegible-next>); designed for the Braille
  Institute by Applied Design Works, Elliott Scott, Megan Eiswerth and Letters From Sweden
- Licence: `AtkinsonHyperlegibleNext-OFL.txt` (the repository's
  `ofl/atkinsonhyperlegiblenext/OFL.txt`)
- Source file: `ofl/atkinsonhyperlegiblenext/AtkinsonHyperlegibleNext[wght].ttf`, SHA-256
  `5a455d1cfa099b601ab70751bb9673e8fe1854dc4500c80e1a220d0d75e31745`
- WOFF2 SHA-256: `5b2054a9b94b839abec415985a08a5bb12f1a4ff2a0af6c538830cdcee8a98b5`

Only a page in the Ultramarine theme names these three families, so no other theme reads them.

## Fraunces (the Caldera Glacier and Hearth themes)

The headings of both themes, upright and italic: Arthur's design prototypes for the two themes
(December 2026) set their titles in Fraunces and embed it. Both files were taken unmodified from
those embeds; nothing was subset, renamed inside or edited here.

- Fraunces 1.000, build `b76b70a41` (the name table's version string), variable, with the axes
  `opsz` 9..144, `wght` 100..900, `SOFT` 0..100 (softness) and `WONK` 0..1 (the wonky
  letterforms).
- Copyright 2020 The Fraunces Project Authors (<https://github.com/undercasetype/Fraunces>);
  designed by Phaedra Charles and Flavia Zimbardi (Undercase Type)
- Licence: `Fraunces-OFL.txt`, the SIL Open Font License 1.1 with the copyright line from the
  font's own name table. Fraunces declares no Reserved Font Name.
- They are the Latin subset the Google Fonts web service serves (Basic Latin, Latin-1, the
  common punctuation, the euro and the minus sign: 222 and 223 code points, 245 and 248 glyphs),
  not the full family file. Any character outside it (♯, ♭, an arrow) falls back to the next face
  in the theme's stack.

`Fraunces-Latin.woff2` (upright), SHA-256
`7e744849028e2219e2aa1bc467dc4032980dc4487c9c3da3010081cd72d3b103`

`Fraunces-Italic-Latin.woff2` (italic), SHA-256
`04a14ea380db53a35a3ec651934b21061234685bb604d30aac82663b5d9e539b`

Both are declared once in `../fonts.css`, because two themes name the family; only a page drawn in
one of them reads the files.

Caldera Glacier also draws its dot-matrix readouts in the Doto file above, under a family name of
its own ("Glacier Matrix", declared in `../themes/caldera-glacier.css`), so Ultramarine's stacks and
Glacier's never meet. No new file: the same `Doto-Variable.woff2` and its licence.
