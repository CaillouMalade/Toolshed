# engine-bundle (generated)

`npm run tauri build` fills this folder through `npm run engine-bundle`
(`engine/scripts/bundle_for_app.py`): the engine's wheel, a copy of `engine/pyproject.toml`
and `engine/uv.lock`, and `manifest.json` with the download sizes. The installed app's
first-launch setup (`src/setup.rs`) installs the engine from them. Only this README is
committed; a development build without the generated files uses the engine of the source
checkout instead.
