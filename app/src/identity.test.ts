import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The app's name changed in 0.2 (Music Encoder -> Toolshed); its identifier did not, because the
// data folders (tracks, settings, the engine) are named after it and must carry over.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const conf = JSON.parse(read("../src-tauri/tauri.conf.json"));

describe("the app's name and version", () => {
  it("is called Toolshed, with the identifier its data folders are named after", () => {
    expect(conf.productName).toBe("Toolshed");
    expect(conf.app.windows[0].title).toBe("Toolshed");
    expect(conf.identifier).toBe("dev.musicencoder.app");
    expect(read("../index.html")).toContain("<title>Toolshed</title>");
  });

  it("has one version in every file the release checks or builds from", () => {
    const v = conf.version;
    expect(v).toMatch(/^\d+\.\d+\.\d+$/);
    expect(JSON.parse(read("../package.json")).version).toBe(v);
    const lock = JSON.parse(read("../package-lock.json"));
    expect(lock.version).toBe(v);
    expect(lock.packages[""].version).toBe(v);
    expect(read("../src-tauri/Cargo.toml")).toMatch(new RegExp(`^version = "${v}"$`, "m"));
    expect(read("../src-tauri/Cargo.lock")).toMatch(new RegExp(`name = "music-encoder"\\r?\\nversion = "${v}"`));
  });
});
