# Bundled fonts

All three are under the SIL Open Font License 1.1 and none declares a Reserved Font Name. The app
loads them from its own bundle (`../fonts.css`). Nothing is fetched from Google Fonts or any other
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
