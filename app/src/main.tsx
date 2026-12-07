import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { onSchemeChange } from "./design/scheme";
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
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // After the first paint: the textures as bitmaps (the same pixels, drawn once), and for the
  // other scheme the first time the system switches to it.
  setTimeout(() => void rasteriseTextures(), 0);
  onSchemeChange(() => void rasteriseTextures());
}

void boot();
