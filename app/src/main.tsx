import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { isAndroidApp } from "./mobile/android";
import { afterFirstPaint } from "./design/afterFirstPaint";
import { installSketcher, rasteriseTextures } from "./design/sketcher";
import { TEST_HOOKS } from "./testHooks";
import "./design/fonts.css";
import "./design/tokens.css";
import "./design/night.css";
import "./styles.css";

async function boot() {
  // Dev-only browser preview (see src/dev/browserPreview.ts); tree-shaken from production builds.
  if (TEST_HOOKS && !("__TAURI_INTERNALS__" in window)) {
    const folder = new URLSearchParams(window.location.search).get("preview");
    if (folder) (await import("./dev/browserPreview")).installBrowserPreview(folder);
    (await import("./dev/audioCheck")).installAudioCheck();
  }
  // The pencil outlines, drawn once per size (no live filter), from the first frame on.
  installSketcher();
  // The Android app (its shell offers window.ToolshedAndroid): the phone's screens, loaded only there.
  const Root = isAndroidApp() ? (await import("./mobile/MobileApp")).MobileApp : App;
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
  // After the first paint: the textures as bitmaps (the same pixels, drawn once). A timeout of 0
  // alone could run before the first frame, and the PNG encoding takes ~12 ms of main thread.
  afterFirstPaint(() => void rasteriseTextures());
}

void boot();
