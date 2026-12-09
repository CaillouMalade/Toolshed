import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and must not clear its terminal output.
// https://v2.tauri.app/start/frontend/vite/
const host = process.env.TAURI_DEV_HOST;

// v0.5.0-beta.1: two prototypes are on in this branch's builds and dev server, so the beta shows
// them with no setup. Each keeps its off switch: build with VITE_PRACTICE_MEMORY=0 (practice
// memory, prefs.ts) or VITE_PROTO_COUNTIN=0 (count-in and beat-snapped loops, flags.ts). The
// tests are left alone: they see the release's default (off) unless a test turns one on.
// (Vite reads VITE_ variables from the environment, and .env files are not kept in git.)
export const BETA_FLAGS = ["VITE_PRACTICE_MEMORY", "VITE_PROTO_COUNTIN"] as const;
if (!process.env.VITEST) {
  for (const flag of BETA_FLAGS) process.env[flag] ??= "1";
}

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    watch: { ignored: ["**/src-tauri/**", "**/mock-output/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    // WebView2 on Windows is evergreen Chromium; Safari 13+ on macOS.
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "mock-engine/**/*.test.ts", "scripts/**/*.test.mjs"],
  },
});
