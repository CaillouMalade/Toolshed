#!/usr/bin/env node
// The licence list that ships with the app: every Rust crate compiled into the release binary
// and every npm package bundled into the front end, with its version, its declared licence
// (SPDX) and the licence and notice files the package itself carries.
//
//   node scripts/licenses.mjs [--out src-tauri/licenses/THIRD_PARTY_LICENSES.txt]
//        [--target <rust target triple>] [--check]
//
// Rust: `cargo metadata --locked --filter-platform <target>` for src-tauri, then the crates
// reachable from the app through normal dependencies only (build scripts' and tests'
// dependencies are left out: they are not in the binary). Their files come from the crate's
// own folder in Cargo's registry (`~/.cargo/registry/src/...`).
// npm: the entries of package-lock.json not marked `dev` (the production dependencies and what
// they pull in), their files from node_modules/<path>.
//
// Anything that is not plainly permissive is flagged at the top of the list and on the console:
// a copyleft or weak-copyleft licence (GPL, LGPL, MPL...), an unknown or missing licence, or no
// licence file in the package. --check (used by the release build) exits with an error when a
// flag is not recorded in scripts/licenses-reviewed.json, so a new one needs a person to look
// at it; reviewed flags are still printed, with the reviewer's note. A reviewed package that
// carries no licence text of its own can name texts in scripts/licenses-extra/ (copied from its
// upstream repository, with the source recorded) that are added under it.
//
// No dependency beyond Node's own modules.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------------------------
// Licences

/** SPDX ids read as permissive here: no condition beyond keeping the notice (and, for
 * Apache-2.0, the NOTICE file and the patent terms). */
export const PERMISSIVE = new Set([
  "0BSD", "Apache-2.0", "BSD-1-Clause", "BSD-2-Clause", "BSD-3-Clause", "BSL-1.0",
  "BlueOak-1.0.0", "CC0-1.0", "CDLA-Permissive-2.0", "ISC", "MIT", "MIT-0", "NCSA",
  "Unicode-3.0", "Unicode-DFS-2016", "Unlicense", "Zlib", "zlib-acknowledgement", "Python-2.0",
]);
/** Weak copyleft: changes to those files must be shared; using them unmodified is allowed. */
export const WEAK_COPYLEFT = new Set([
  "MPL-1.1", "MPL-2.0", "EPL-1.0", "EPL-2.0", "CDDL-1.0", "CDDL-1.1", "OFL-1.1",
  "LGPL-2.0-only", "LGPL-2.0-or-later", "LGPL-2.1-only", "LGPL-2.1-or-later",
  "LGPL-3.0-only", "LGPL-3.0-or-later", "LGPL-2.0", "LGPL-2.1", "LGPL-3.0",
]);
const RANK = { permissive: 0, "weak copyleft": 1, copyleft: 2, unknown: 3 };
const BY_RANK = Object.keys(RANK);

/** The kind of a single licence id (an exception after WITH keeps the kind of the licence,
 * except the LLVM exception, which is how Apache-2.0 is commonly granted to compiled code). */
export function kindOfId(id) {
  if (PERMISSIVE.has(id)) return "permissive";
  if (WEAK_COPYLEFT.has(id)) return "weak copyleft";
  if (/^(A?GPL|SSPL|OSL|EUPL|CC-BY-SA|CC-BY-NC)/i.test(id)) return "copyleft";
  if (/^LGPL/i.test(id)) return "weak copyleft";
  return "unknown";
}

/**
 * The kind of an SPDX expression: `A OR B` is as free as its freest choice (the user may pick
 * it), `A AND B` as restrictive as its most restrictive part. Old-style `MIT/Apache-2.0` is read
 * as OR. Returns "permissive", "weak copyleft", "copyleft" or "unknown" (also for an empty or
 * unparsable expression).
 */
export function classify(expression) {
  if (!expression || !String(expression).trim()) return "unknown";
  const tokens = String(expression)
    .replace(/\//g, " OR ")
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .split(/\s+/)
    .filter(Boolean);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  // or := and ("OR" and)* ; and := atom ("AND" atom)* ; atom := "(" or ")" | id ["WITH" id]
  function parseOr() {
    let rank = parseAnd();
    while (peek() && peek().toUpperCase() === "OR") {
      next();
      rank = Math.min(rank, parseAnd());
    }
    return rank;
  }
  function parseAnd() {
    let rank = parseAtom();
    while (peek() && peek().toUpperCase() === "AND") {
      next();
      rank = Math.max(rank, parseAtom());
    }
    return rank;
  }
  function parseAtom() {
    const t = next();
    if (t === undefined) throw new Error("unexpected end");
    if (t === "(") {
      const rank = parseOr();
      if (next() !== ")") throw new Error("missing )");
      return rank;
    }
    if (t === ")" || /^(AND|OR|WITH)$/i.test(t)) throw new Error(`unexpected ${t}`);
    const id = t.replace(/\+$/, "");
    if (peek() && peek().toUpperCase() === "WITH") {
      next();
      const exception = next();
      if (!exception) throw new Error("missing exception");
      if (id === "Apache-2.0" && exception === "LLVM-exception") return RANK.permissive;
    }
    return RANK[kindOfId(id)];
  }
  try {
    const rank = parseOr();
    if (pos !== tokens.length) return "unknown";
    return BY_RANK[rank];
  } catch {
    return "unknown";
  }
}

/** Licence, copying, notice and copyright files at the top of a package folder. */
export function isLicenseFileName(name) {
  return /^(un)?licen[cs]e|^copying|^notice|^copyright|^authors?\b|^third[-_]party/i.test(name)
    && !/\.(rs|js|mjs|cjs|ts|d\.ts|json|toml|html?)$/i.test(name);
}

// ---------------------------------------------------------------------------------------------
// Rust

/**
 * The crates in the release binary: from the root package of `cargo metadata`'s resolve, the
 * dependencies reached through normal edges only (`dep_kinds[].kind === null`). The root and
 * other workspace members are left out (they are this project's own code).
 */
export function rustPackages(metadata) {
  const byId = new Map(metadata.packages.map((p) => [p.id, p]));
  const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
  const members = new Set(metadata.workspace_members);
  const root = metadata.resolve.root;
  if (!root) throw new Error("cargo metadata has no root package (run it in src-tauri)");
  const seen = new Set([root]);
  const queue = [root];
  while (queue.length) {
    const node = nodes.get(queue.shift());
    for (const dep of node?.deps ?? []) {
      const normal = dep.dep_kinds.some((k) => k.kind === null);
      if (normal && !seen.has(dep.pkg)) {
        seen.add(dep.pkg);
        queue.push(dep.pkg);
      }
    }
  }
  return [...seen]
    .filter((id) => !members.has(id))
    .map((id) => byId.get(id))
    .map((p) => ({
      ecosystem: "crate",
      name: p.name,
      version: p.version,
      license: p.license ?? null,
      licenseFile: p.license_file ?? null,
      dir: dirname(p.manifest_path),
      repository: p.repository ?? null,
    }))
    .sort(byNameVersion);
}

// ---------------------------------------------------------------------------------------------
// npm

/** The packages bundled into the front end: package-lock.json (v2 or v3) entries not marked
 * `dev`, without the root. */
export function npmPackages(lock, appDir) {
  if (!lock.packages) throw new Error("package-lock.json has no `packages` (lockfileVersion 2 or 3 needed)");
  return Object.entries(lock.packages)
    .filter(([path, entry]) => path !== "" && !entry.dev && !entry.link)
    .map(([path, entry]) => ({
      ecosystem: "npm",
      name: entry.name ?? path.replace(/^.*node_modules\//, ""),
      version: entry.version,
      license: typeof entry.license === "string" ? entry.license : null,
      licenseFile: null,
      dir: join(appDir, path),
      repository: null,
    }))
    .sort(byNameVersion);
}

function byNameVersion(a, b) {
  return a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true });
}

// ---------------------------------------------------------------------------------------------
// Files and flags

/** Reads a package's licence files: the declared `license_file` (Cargo) and every licence-like
 * file at the top of its folder. `fsx` is injectable for tests. */
export function readLicenseFiles(pkg, fsx = { readdirSync, readFileSync, statSync }) {
  const names = new Set();
  if (pkg.licenseFile) names.add(pkg.licenseFile);
  let entries = [];
  try {
    entries = fsx.readdirSync(pkg.dir);
  } catch {
    return { files: [], missingDir: true };
  }
  for (const name of entries) if (isLicenseFileName(name)) names.add(name);
  const files = [];
  for (const name of [...names].sort()) {
    const path = join(pkg.dir, name);
    try {
      if (!fsx.statSync(path).isFile()) continue;
      files.push({ name, text: fsx.readFileSync(path, "utf8") });
    } catch {
      // A declared licence_file that is not in the published package: reported as missing below.
    }
  }
  return { files, missingDir: false };
}

/** What is worth a person's attention about a package. */
export function flagsFor(pkg, files) {
  const flags = [];
  const kind = classify(pkg.license);
  if (!pkg.license) flags.push("no licence declared");
  else if (kind !== "permissive") flags.push(`${kind}: ${pkg.license}`);
  if (!files.some((f) => !/^authors?\b/i.test(f.name))) flags.push("no licence text in the package");
  return flags;
}

export function key(pkg) {
  return `${pkg.ecosystem}:${pkg.name}`;
}

/** Unreviewed flags: those whose package is not in the reviewed list, or whose flag text is not
 * one the reviewer recorded (a new version may bring a new problem). */
export function unreviewed(entries, reviewed) {
  const out = [];
  for (const e of entries) {
    const r = reviewed[key(e.pkg)];
    for (const flag of e.flags) if (!r || !(r.flags ?? []).includes(flag)) out.push({ pkg: e.pkg, flag });
  }
  return out;
}

/** The texts a reviewer added for a package (`texts: [{ file, source }]` in the reviewed list). */
export function extraTexts(review, dir, read = (p) => readFileSync(p, "utf8")) {
  return (review?.texts ?? []).map((t) => ({
    name: `${t.file} (added from ${t.source})`,
    text: read(join(dir, t.file)),
  }));
}

const normalise = (text) => text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

// ---------------------------------------------------------------------------------------------
// The text file

/**
 * The licence list as plain text. `entries`: [{ pkg, files, flags }]. Identical texts (after
 * line endings and trailing spaces) are printed once, with every package that carries them.
 */
export function render(entries, { reviewed = {}, target, generatedFrom }) {
  const texts = new Map(); // normalised text -> { id, text, users: [] }
  const refs = new Map(); // entry -> [{ file, id }]
  for (const e of entries) {
    const list = [];
    for (const f of e.files) {
      const text = normalise(f.text);
      if (!text) continue;
      let t = texts.get(text);
      if (!t) {
        t = { id: texts.size + 1, text, users: [] };
        texts.set(text, t);
      }
      t.users.push(`${e.pkg.name} ${e.pkg.version} (${f.name})`);
      list.push({ file: f.name, id: t.id });
    }
    refs.set(e, list);
  }
  const crates = entries.filter((e) => e.pkg.ecosystem === "crate");
  const npm = entries.filter((e) => e.pkg.ecosystem === "npm");
  const flagged = entries.filter((e) => e.flags.length);
  const out = [];
  const rule = "=".repeat(78);
  out.push("Toolshed: licences of the Rust crates and npm packages inside the app");
  out.push(rule);
  out.push("");
  out.push("The app's own code is under the MIT licence. It is built with the open-source");
  out.push("packages below, each under its own licence. This file lists every Rust crate");
  out.push("compiled into the program and every npm package bundled into its interface, with");
  out.push("the licence each declares and the licence and notice files each carries.");
  out.push("The other parts (the fonts, the engine and what its setup downloads) are described");
  out.push("in THIRD_PARTY_NOTICES.md in the project's repository; the fonts' licences are next");
  out.push(`to this file: ${[...new Set(FONTS.map((f) => f.shipped))].join(", ")}.`);
  out.push("");
  out.push(`Generated by app/scripts/licenses.mjs from ${generatedFrom}.`);
  out.push(`Rust target: ${target}. ${crates.length} crates, ${npm.length} npm packages.`);
  out.push("");
  out.push("Flagged (not plainly permissive, or no licence text in the package):");
  if (!flagged.length) out.push("  none");
  for (const e of flagged) {
    out.push(`  ${e.pkg.ecosystem} ${e.pkg.name} ${e.pkg.version}: ${e.flags.join("; ")}`);
    const note = reviewed[key(e.pkg)]?.note;
    if (note) for (const line of wrap(`Reviewed: ${note}`, 72)) out.push(`      ${line}`);
  }
  out.push("");
  for (const [title, list] of [["Rust crates", crates], ["npm packages", npm]]) {
    out.push(rule);
    out.push(title);
    out.push(rule);
    for (const e of list) {
      const r = refs.get(e);
      const where = r.length ? r.map((x) => `${x.file} [text ${x.id}]`).join(", ") : "no licence file";
      out.push(`${e.pkg.name} ${e.pkg.version}`);
      out.push(`    licence: ${e.pkg.license ?? "(none declared)"}`);
      out.push(`    files: ${where}`);
      if (e.pkg.repository) out.push(`    source: ${e.pkg.repository}`);
    }
    out.push("");
  }
  out.push(rule);
  out.push("Licence and notice texts");
  out.push(rule);
  for (const t of texts.values()) {
    out.push("");
    out.push(`--- [text ${t.id}] ${"-".repeat(Math.max(3, 66 - String(t.id).length))}`);
    for (const line of wrap(`Carried by: ${t.users.join(", ")}`, 78)) out.push(line);
    out.push("");
    out.push(t.text);
  }
  out.push("");
  return out.join("\n");
}

function wrap(text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Fonts

/**
 * The fonts bundled in app/src/design/fonts: each file, its licence text beside it, and the name
 * the installer gives that text in the app's licenses/ folder (tauri.conf.json resources).
 */
export const FONTS = [
  { file: "ShantellSans-Variable.woff2", licence: "OFL.txt", shipped: "ShantellSans-OFL.txt" },
  { file: "Geologica-Variable.woff2", licence: "Geologica-OFL.txt", shipped: "Geologica-OFL.txt" },
  { file: "SplineSansMono-Variable.woff2", licence: "SplineSansMono-OFL.txt", shipped: "SplineSansMono-OFL.txt" },
  { file: "HostGrotesk-Variable.ttf", licence: "HostGrotesk-OFL.txt", shipped: "HostGrotesk-OFL.txt" },
  { file: "AzeretMono-Variable.ttf", licence: "AzeretMono-OFL.txt", shipped: "AzeretMono-OFL.txt" },
  { file: "BitcountGridSingle-Variable.ttf", licence: "BitcountGridSingle-OFL.txt", shipped: "BitcountGridSingle-OFL.txt" },
  { file: "Doto-Variable.woff2", licence: "Doto-OFL.txt", shipped: "Doto-OFL.txt" },
  { file: "MartianMono-Variable.woff2", licence: "MartianMono-OFL.txt", shipped: "MartianMono-OFL.txt" },
  { file: "AtkinsonHyperlegibleNext-Variable.woff2", licence: "AtkinsonHyperlegibleNext-OFL.txt", shipped: "AtkinsonHyperlegibleNext-OFL.txt" },
  { file: "Fraunces-Latin.woff2", licence: "Fraunces-OFL.txt", shipped: "Fraunces-OFL.txt" },
  { file: "Fraunces-Italic-Latin.woff2", licence: "Fraunces-OFL.txt", shipped: "Fraunces-OFL.txt" },
];

/**
 * What is wrong with the fonts' licences, as plain sentences (empty: nothing). `fontFiles`: the
 * names in the fonts folder; `readText(name)`: a file of that folder, or null; `configs`: the
 * Tauri configurations that bundle resources ({ name, json }); `notices`: THIRD_PARTY_NOTICES.md.
 * Every font file must be listed in FONTS, its licence must be the SIL Open Font License 1.1 text,
 * every configuration must ship that text under its name, and the notices must name the file.
 */
export function fontProblems({ fontFiles, readText, configs, notices }) {
  const problems = [];
  const fonts = fontFiles.filter((n) => /\.(woff2?|ttf|otf)$/i.test(n));
  for (const name of fonts) if (!FONTS.some((f) => f.file === name)) problems.push(`${name}: a font file not listed in FONTS (scripts/licenses.mjs)`);
  for (const f of FONTS) {
    if (!fonts.includes(f.file)) problems.push(`${f.file}: listed in FONTS but not in the fonts folder`);
    const text = readText(f.licence);
    if (text === null) problems.push(`${f.file}: its licence ${f.licence} is missing`);
    else if (!text.includes("SIL OPEN FONT LICENSE Version 1.1")) problems.push(`${f.file}: ${f.licence} is not the SIL Open Font License 1.1`);
    for (const c of configs) {
      const resources = c.json?.bundle?.resources ?? {};
      if (resources[`../src/design/fonts/${f.licence}`] !== `licenses/${f.shipped}`) problems.push(`${c.name}: does not ship ${f.licence} as licenses/${f.shipped}`);
    }
    if (!notices.includes(`app/src/design/fonts/${f.file}`)) problems.push(`THIRD_PARTY_NOTICES.md: no row for app/src/design/fonts/${f.file}`);
  }
  return problems;
}

function checkFonts(appDir) {
  const dir = join(appDir, "src", "design", "fonts");
  const read = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  const configs = ["tauri.conf.json", "tauri.macos.conf.json"].map((name) => ({ name, json: JSON.parse(read(join(appDir, "src-tauri", name)) ?? "{}") }));
  return fontProblems({
    fontFiles: readdirSync(dir),
    readText: (name) => read(join(dir, name)),
    configs,
    notices: read(join(appDir, "..", "THIRD_PARTY_NOTICES.md")) ?? "",
  });
}

// ---------------------------------------------------------------------------------------------
// Command line

function hostTarget() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  return /^host: (.+)$/m.exec(out)[1].trim();
}

function main(argv) {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const appDir = resolve(scriptsDir, "..");
  const args = { out: join(appDir, "src-tauri", "licenses", "THIRD_PARTY_LICENSES.txt"), target: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = resolve(argv[++i]);
    else if (a === "--target") args.target = argv[++i];
    else if (a === "--check") args.check = true;
    else throw new Error(`unknown argument ${a}`);
  }
  // `tauri build` tells its beforeBuildCommand which target it builds for.
  const target = args.target ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTarget();
  const tauriDir = join(appDir, "src-tauri");
  // `tauri build` adds this feature; it brings no crate today, but the list follows the build.
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      ["metadata", "--format-version", "1", "--locked", "--filter-platform", target, "--features", "tauri/custom-protocol"],
      { cwd: tauriDir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  const lock = JSON.parse(readFileSync(join(appDir, "package-lock.json"), "utf8"));
  const reviewed = JSON.parse(readFileSync(join(scriptsDir, "licenses-reviewed.json"), "utf8")).packages ?? {};
  const pkgs = [...rustPackages(metadata), ...npmPackages(lock, appDir)];
  const entries = pkgs.map((pkg) => {
    const { files, missingDir } = readLicenseFiles(pkg);
    if (missingDir) throw new Error(`${pkg.name} ${pkg.version}: folder not found (${pkg.dir}); run npm ci / cargo fetch`);
    const flags = flagsFor(pkg, files);
    return { pkg, files: [...files, ...extraTexts(reviewed[key(pkg)], join(scriptsDir, "licenses-extra"))], flags };
  });
  const text = render(entries, {
    reviewed,
    target,
    generatedFrom: "app/src-tauri/Cargo.lock (cargo metadata) and app/package-lock.json",
  });
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, text);
  const flagged = entries.filter((e) => e.flags.length);
  console.log(
    `licences: ${entries.filter((e) => e.pkg.ecosystem === "crate").length} crates, ` +
      `${entries.filter((e) => e.pkg.ecosystem === "npm").length} npm packages, ` +
      `${flagged.length} flagged, ${Math.round(text.length / 1024)} KiB -> ${args.out}`,
  );
  for (const e of flagged) console.log(`  flagged: ${e.pkg.ecosystem} ${e.pkg.name} ${e.pkg.version}: ${e.flags.join("; ")}`);
  const fontIssues = checkFonts(appDir);
  if (fontIssues.length) {
    console.error(`licences: ${fontIssues.length} problem(s) with the bundled fonts:`);
    for (const p of fontIssues) console.error(`  ${p}`);
    if (args.check) process.exit(1);
  } else console.log(`licences: ${FONTS.length} fonts, each with its OFL text shipped`);
  const open = unreviewed(entries, reviewed);
  if (open.length) {
    console.error(`licences: ${open.length} flag(s) not in scripts/licenses-reviewed.json:`);
    for (const o of open) console.error(`  ${key(o.pkg)} ${o.pkg.version}: ${o.flag}`);
    if (args.check) process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
