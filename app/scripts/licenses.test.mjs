import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classify,
  extraTexts,
  FONTS,
  fontProblems,
  flagsFor,
  isLicenseFileName,
  npmPackages,
  readLicenseFiles,
  render,
  rustPackages,
  unreviewed,
} from "./licenses.mjs";

const here = dirname(fileURLToPath(import.meta.url));

describe("classify", () => {
  it.each([
    ["MIT", "permissive"],
    ["MIT OR Apache-2.0", "permissive"],
    ["MIT/Apache-2.0", "permissive"],
    ["Apache-2.0 / MIT", "permissive"],
    ["(MIT OR Apache-2.0) AND Unicode-3.0", "permissive"],
    ["Apache-2.0 WITH LLVM-exception", "permissive"],
    ["MPL-2.0", "weak copyleft"],
    ["MIT OR MPL-2.0", "permissive"],
    ["MIT AND MPL-2.0", "weak copyleft"],
    ["LGPL-2.1-or-later", "weak copyleft"],
    ["GPL-3.0-only", "copyleft"],
    ["GPL-2.0+", "copyleft"],
    ["AGPL-3.0", "copyleft"],
    ["MIT AND GPL-2.0-only", "copyleft"],
    ["MIT OR GPL-2.0-only", "permissive"],
    ["GPL-2.0-only WITH Classpath-exception-2.0", "copyleft"],
    ["SomethingNew-1.0", "unknown"],
    ["MIT AND SomethingNew-1.0", "unknown"],
    ["", "unknown"],
    [null, "unknown"],
    ["MIT OR", "unknown"],
    ["(MIT", "unknown"],
  ])("%s is %s", (expression, kind) => {
    expect(classify(expression)).toBe(kind);
  });
});

describe("isLicenseFileName", () => {
  it.each(["LICENSE", "LICENSE-MIT", "license-apache-2.0", "LICENSE_APACHE-2.0", "COPYING", "UNLICENSE", "NOTICE", "LICENCE.md", "COPYRIGHT"])(
    "%s is a licence file",
    (name) => expect(isLicenseFileName(name)).toBe(true),
  );
  it.each(["README.md", "Cargo.toml", "license.rs", "license.json", "src", "build.rs"])("%s is not", (name) =>
    expect(isLicenseFileName(name)).toBe(false),
  );
});

// A small `cargo metadata` resolve: app -> a (normal) -> b (normal); app -> builddep (build) ->
// c; app -> devdep (dev); a -> pm (proc macro, normal: kept, it is compiled for the build).
function pkg(name, extra = {}) {
  return {
    id: `registry+https://github.com/rust-lang/crates.io-index#${name}@1.0.0`,
    name,
    version: "1.0.0",
    license: "MIT",
    license_file: null,
    manifest_path: `/reg/${name}-1.0.0/Cargo.toml`,
    repository: `https://example.org/${name}`,
    ...extra,
  };
}
const normal = [{ kind: null, target: null }];
function metadata() {
  const app = { ...pkg("app"), id: "path+file:///src/app#app@0.1.0" };
  const [a, b, c, pm, builddep, devdep, both] = ["a", "b", "c", "pm", "builddep", "devdep", "both"].map((n) => pkg(n));
  return {
    packages: [app, a, b, c, pm, builddep, devdep, both],
    workspace_members: [app.id],
    resolve: {
      root: app.id,
      nodes: [
        {
          id: app.id,
          deps: [
            { name: "a", pkg: a.id, dep_kinds: normal },
            { name: "builddep", pkg: builddep.id, dep_kinds: [{ kind: "build", target: null }] },
            { name: "devdep", pkg: devdep.id, dep_kinds: [{ kind: "dev", target: null }] },
            { name: "both", pkg: both.id, dep_kinds: [{ kind: "build", target: null }, { kind: null, target: "cfg(windows)" }] },
          ],
        },
        { id: a.id, deps: [{ name: "b", pkg: b.id, dep_kinds: normal }, { name: "pm", pkg: pm.id, dep_kinds: normal }] },
        { id: b.id, deps: [{ name: "a", pkg: a.id, dep_kinds: normal }] },
        { id: builddep.id, deps: [{ name: "c", pkg: c.id, dep_kinds: normal }] },
        { id: c.id, deps: [] },
        { id: pm.id, deps: [] },
        { id: devdep.id, deps: [] },
        { id: both.id, deps: [] },
      ],
    },
  };
}

describe("rustPackages", () => {
  it("follows normal dependencies only and leaves the app itself out", () => {
    const names = rustPackages(metadata()).map((p) => p.name);
    expect(names).toEqual(["a", "b", "both", "pm"]);
  });
  it("keeps what the list needs", () => {
    const a = rustPackages(metadata()).find((p) => p.name === "a");
    expect(a).toMatchObject({ ecosystem: "crate", version: "1.0.0", license: "MIT", repository: "https://example.org/a" });
    expect(a.dir.replace(/\\/g, "/")).toBe("/reg/a-1.0.0");
  });
  it("needs a root", () => {
    expect(() => rustPackages({ ...metadata(), resolve: { root: null, nodes: [] } })).toThrow(/root/);
  });
});

describe("npmPackages", () => {
  const lock = {
    lockfileVersion: 3,
    packages: {
      "": { name: "app", version: "0.1.0" },
      "node_modules/react": { version: "19.3.1", license: "MIT" },
      "node_modules/@scope/lib": { version: "2.0.0", license: "Apache-2.0 OR MIT" },
      "node_modules/@scope/lib/node_modules/inner": { version: "1.0.0", license: "ISC" },
      "node_modules/vite": { version: "8.0.0", license: "MIT", dev: true },
      "node_modules/odd": { version: "1.0.0", license: { type: "MIT" } },
    },
  };
  it("lists the non-dev packages with their path's name", () => {
    const list = npmPackages(lock, "/app");
    expect(list.map((p) => `${p.name}@${p.version}`)).toEqual(["@scope/lib@2.0.0", "inner@1.0.0", "odd@1.0.0", "react@19.3.1"]);
    expect(list.find((p) => p.name === "odd").license).toBeNull();
    expect(list.find((p) => p.name === "inner").dir.replace(/\\/g, "/")).toBe("/app/node_modules/@scope/lib/node_modules/inner");
  });
  it("needs a v2 or v3 lock", () => {
    expect(() => npmPackages({ lockfileVersion: 1, dependencies: {} }, "/app")).toThrow(/lockfileVersion/);
  });
});

describe("readLicenseFiles and flagsFor", () => {
  const fake = (files) => ({
    readdirSync: (dir) => {
      if (!(dir in files)) throw new Error("ENOENT");
      return Object.keys(files[dir]);
    },
    statSync: (path) => ({ isFile: () => !path.endsWith("src") }),
    readFileSync: (path) => {
      const [dir, name] = [dirname(path), path.slice(dirname(path).length + 1)];
      const text = files[dir]?.[name];
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
  });
  const dir = join("/reg", "x-1.0.0");
  it("reads licence files and the declared license_file, sorted", () => {
    const fsx = fake({ [dir]: { "LICENSE-MIT": "mit", NOTICE: "notice", "README.md": "no", src: "", "LICENSES.txt": "custom" } });
    const out = readLicenseFiles({ dir, licenseFile: "LICENSES.txt" }, fsx);
    expect(out.files.map((f) => f.name)).toEqual(["LICENSE-MIT", "LICENSES.txt", "NOTICE"]);
  });
  it("reports a missing folder", () => {
    expect(readLicenseFiles({ dir: "/nowhere", licenseFile: null }, fake({})).missingDir).toBe(true);
  });
  it("flags what is not plainly permissive, and a package without a text", () => {
    expect(flagsFor({ license: "MIT" }, [{ name: "LICENSE", text: "x" }])).toEqual([]);
    expect(flagsFor({ license: "MPL-2.0" }, [{ name: "LICENSE", text: "x" }])).toEqual(["weak copyleft: MPL-2.0"]);
    expect(flagsFor({ license: "GPL-3.0-only" }, [])).toEqual(["copyleft: GPL-3.0-only", "no licence text in the package"]);
    expect(flagsFor({ license: null }, [{ name: "AUTHORS", text: "x" }])).toEqual(["no licence declared", "no licence text in the package"]);
    expect(flagsFor({ license: "Foo-1.0" }, [{ name: "LICENSE", text: "x" }])).toEqual(["unknown: Foo-1.0"]);
  });
});

describe("unreviewed", () => {
  const pkgA = { ecosystem: "crate", name: "a", version: "1.0.0" };
  it("passes reviewed flags and catches new ones", () => {
    const reviewed = { "crate:a": { flags: ["weak copyleft: MPL-2.0"] } };
    expect(unreviewed([{ pkg: pkgA, flags: ["weak copyleft: MPL-2.0"] }], reviewed)).toEqual([]);
    expect(unreviewed([{ pkg: pkgA, flags: ["weak copyleft: MPL-2.0", "no licence text in the package"] }], reviewed)).toEqual([
      { pkg: pkgA, flag: "no licence text in the package" },
    ]);
    expect(unreviewed([{ pkg: { ...pkgA, ecosystem: "npm" }, flags: ["copyleft: GPL-3.0-only"] }], reviewed)).toHaveLength(1);
  });
});

describe("render", () => {
  const mk = (ecosystem, name, license, files, flags = []) => ({
    pkg: { ecosystem, name, version: "1.0.0", license, repository: null },
    files,
    flags,
  });
  const entries = [
    mk("crate", "a", "MIT", [{ name: "LICENSE", text: "MIT text\r\n" }]),
    mk("crate", "b", "MIT", [{ name: "LICENSE-MIT", text: "MIT text  \n" }]),
    mk("crate", "c", "MPL-2.0", [{ name: "LICENSE", text: "MPL text" }], ["weak copyleft: MPL-2.0"]),
    mk("npm", "react", "MIT", [{ name: "LICENSE", text: "React MIT" }]),
    mk("npm", "bare", "MIT", [], ["no licence text in the package"]),
  ];
  const text = render(entries, {
    reviewed: { "crate:c": { note: "used unmodified" } },
    target: "x86_64-pc-windows-msvc",
    generatedFrom: "tests",
  });
  it("prints identical texts once, with every package that carries them", () => {
    expect(text.match(/^MIT text$/gm)).toHaveLength(1);
    expect(text).toContain("Carried by: a 1.0.0 (LICENSE), b 1.0.0 (LICENSE-MIT)");
  });
  it("lists the flags first, with the reviewer's note, and both ecosystems", () => {
    const flagged = text.indexOf("Flagged");
    expect(flagged).toBeGreaterThan(0);
    expect(text.indexOf("crate c 1.0.0: weak copyleft: MPL-2.0")).toBeGreaterThan(flagged);
    expect(text).toContain("Reviewed: used unmodified");
    expect(text).toContain("npm bare 1.0.0: no licence text in the package");
    expect(text).toContain("3 crates, 2 npm packages");
    expect(text).toMatch(/bare 1\.0\.0\n {4}licence: MIT\n {4}files: no licence file/);
  });
});

describe("the reviewed list", () => {
  const reviewed = JSON.parse(readFileSync(join(here, "licenses-reviewed.json"), "utf8")).packages;
  it("names texts that exist, each with its source", () => {
    for (const [name, review] of Object.entries(reviewed)) {
      expect(name).toMatch(/^(crate|npm):/);
      expect(review.flags?.length, name).toBeGreaterThan(0);
      expect(review.note, name).toBeTruthy();
      for (const t of review.texts ?? []) {
        expect(t.source, `${name} ${t.file}`).toBeTruthy();
        expect(existsSync(join(here, "licenses-extra", t.file)), `${name} ${t.file}`).toBe(true);
      }
    }
  });
  it("adds those texts under the package", () => {
    const added = extraTexts({ texts: [{ file: "x.txt", source: "https://example.org/x" }] }, "/d", (p) => `read ${p.replace(/\\/g, "/")}`);
    expect(added).toEqual([{ name: "x.txt (added from https://example.org/x)", text: "read /d/x.txt" }]);
    expect(extraTexts(undefined, "/d")).toEqual([]);
  });
});

describe("the bundled fonts", () => {
  const fontsDir = join(here, "..", "src", "design", "fonts");
  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const real = () => ({
    fontFiles: readdirSync(fontsDir),
    readText: (name) => read(join(fontsDir, name)),
    configs: ["tauri.conf.json", "tauri.macos.conf.json"].map((name) => ({ name, json: JSON.parse(readFileSync(join(here, "..", "src-tauri", name), "utf8")) })),
    notices: readFileSync(join(here, "..", "..", "THIRD_PARTY_NOTICES.md"), "utf8"),
  });

  it("ship every font's OFL text in both installers and list each font in the notices", () => {
    expect(FONTS.map((f) => f.file)).toEqual(["ShantellSans-Variable.woff2", "Geologica-Variable.woff2", "SplineSansMono-Variable.woff2", "HostGrotesk-Variable.ttf", "AzeretMono-Variable.ttf", "BitcountGridSingle-Variable.ttf", "Doto-Variable.woff2", "MartianMono-Variable.woff2", "AtkinsonHyperlegibleNext-Variable.woff2", "Fraunces-Latin.woff2", "Fraunces-Italic-Latin.woff2"]);
    expect(fontProblems(real())).toEqual([]);
  });

  it("catch a font without a licence, a licence not shipped and a font left out of the notices", () => {
    const r = real();
    const problems = fontProblems({
      ...r,
      fontFiles: [...r.fontFiles, "Other.woff2"],
      readText: (name) => (name === "Geologica-OFL.txt" ? null : r.readText(name)),
      configs: [{ name: "x.json", json: { bundle: { resources: {} } } }],
      notices: r.notices.replace("app/src/design/fonts/SplineSansMono-Variable.woff2", ""),
    });
    expect(problems).toContain("Other.woff2: a font file not listed in FONTS (scripts/licenses.mjs)");
    expect(problems).toContain("Geologica-Variable.woff2: its licence Geologica-OFL.txt is missing");
    expect(problems).toContain("x.json: does not ship SplineSansMono-OFL.txt as licenses/SplineSansMono-OFL.txt");
    expect(problems).toContain("THIRD_PARTY_NOTICES.md: no row for app/src/design/fonts/SplineSansMono-Variable.woff2");
  });
});
