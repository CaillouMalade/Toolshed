import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./design/fonts.css";
import "./design/tokens.css";
import "./styles.css";

async function boot() {
  // Dev-only browser preview (see src/dev/browserPreview.ts); tree-shaken from production builds.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const folder = new URLSearchParams(window.location.search).get("preview");
    if (folder) (await import("./dev/browserPreview")).installBrowserPreview(folder);
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
