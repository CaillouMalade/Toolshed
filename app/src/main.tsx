import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { isAndroidApp, tellShellTheme } from "./mobile/android";
import { afterFirstPaint } from "./design/afterFirstPaint";
import { installSketcher, rasteriseTextures } from "./design/sketcher";
import { TEST_HOOKS } from "./testHooks";
import "./design/fonts.css";
import "./design/tokens.css";
import "./design/night.css";
import "./styles.css";
import "./design/sienna.css";
// Every other theme's stylesheet (docs/THEMES.md): each applies only under its data-theme.
import.meta.glob("./design/themes/*.css", { eager: true });
import { applyTheme, currentTheme, onThemeChange, readTheme } from "./design/theme";

async function boot() {
  // Dev-only browser preview (see src/dev/browserPreview.ts); tree-shaken from production builds.
  if (TEST_HOOKS && !("__TAURI_INTERNALS__" in window)) {
    const folder = new URLSearchParams(window.location.search).get("preview");
    if (folder) (await import("./dev/browserPreview")).installBrowserPreview(folder);
    (await import("./dev/audioCheck")).installAudioCheck();
  }
  // The theme chosen in Settings, before anything is drawn (only Pastel has pencil outlines).
  applyTheme(readTheme());
  // The pencil outlines, drawn once per size (no live filter), from the first frame on.
  installSketcher();
  // The Android app (its shell offers window.ToolshedAndroid): the same page, laid out for a phone.
  if (isAndroidApp()) {
    document.documentElement.classList.add("android");
    await import("./mobile/phone.css");
    // The system bars and the window behind the page take the theme's paper (MainActivity.kt).
    tellShellTheme(currentTheme());
    onThemeChange(tellShellTheme);
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // After the first paint: the textures as bitmaps (the same pixels, drawn once). A timeout of 0
  // alone could run before the first frame, and the PNG encoding takes ~12 ms of main thread.
  afterFirstPaint(() => void rasteriseTextures());
}

void boot();
