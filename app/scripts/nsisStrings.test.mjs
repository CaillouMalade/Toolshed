// The Windows uninstaller's custom parts (src-tauri/windows/) lean on Tauri's NSIS template:
// English.nsh replaces Tauri's English strings, hooks.nsh uses some of the template's variables
// and defines. Tauri keeps that template inside its CLI binary, so this reads the binary that is
// installed in node_modules and checks that an upgrade of Tauri has not added a string our copy
// lacks, nor renamed something the hooks use. Skipped where the Windows CLI is not installed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const windowsDir = join(app, "src-tauri", "windows");
const cliDir = join(app, "node_modules", "@tauri-apps", "cli-win32-x64-msvc");
const cli = existsSync(cliDir) ? readdirSync(cliDir).find((f) => f.endsWith(".node")) : undefined;
const template = cli ? readFileSync(join(cliDir, cli)).toString("latin1") : "";

const ours = readFileSync(join(windowsDir, "English.nsh"), "utf8");
const hooks = readFileSync(join(windowsDir, "hooks.nsh"), "utf8");
const langStrings = (text) => new Set([...text.matchAll(/^\s*LangString\s+(\w+)\s+\$\{LANG_ENGLISH\}/gm)].map((m) => m[1]));

describe("the uninstaller's custom files", () => {
  it("English.nsh has no byte order mark (Tauri adds one; two break makensis)", () => {
    expect(ours.charCodeAt(0)).not.toBe(0xfeff);
  });

  it("the label of the box says what it deletes", () => {
    expect(ours).toMatch(/LangString deleteAppData \$\{LANG_ENGLISH\} "Also delete the engine, the downloaded models \(1\.4 to 8\.5 GB\) and the settings"/);
  });

  it("every line is a comment or one whole LangString (a real line break would cut a string)", () => {
    for (const line of ours.split(/\r?\n/).filter((l) => l.trim() !== "")) {
      expect(line, line).toMatch(/^(;.*|LangString \w+ \$\{LANG_ENGLISH\} ".*")$/);
    }
  });

  it("the strings are in plain words: nothing is killed, nothing asks for an 'operation'", () => {
    const strings = ours.split(/\r?\n/).filter((l) => l.startsWith("LangString")).join("\n");
    expect(strings).not.toMatch(/\bkill\b|operation|Insufficient|bootstrapper|!"/i);
    expect(strings).toMatch(/LangString appRunningOkKill \$\{LANG_ENGLISH\} "\{\{product_name\}\} is open\.\$\\nClick OK to close it/);
  });

  it("the hooks never delete the runs without the question, and keep them when silent", () => {
    // The deletion of the runs is guarded by $MeDeleteRuns, set only after the question's Yes.
    const deletions = [...hooks.matchAll(/RMDir \/r[^\n]*runs/g)];
    expect(deletions).toHaveLength(1);
    expect(hooks).toMatch(/\$\{If\} \$MeDeleteRuns = 1\s+DetailPrint[^\n]*\n\s+RMDir \/r "\$MeRoaming\\runs"/);
    expect(hooks).toMatch(/\$\{AndIfNot\} \$\{Silent\}/);
    expect(hooks).toMatch(/MB_DEFBUTTON2[\s\S]*\/SD IDNO IDNO me_keep_runs/);
    // The template's own recursive deletion of %APPDATA%\<bundle id> is switched off.
    expect(hooks).toMatch(/StrCpy \$DeleteAppDataCheckboxState 0/);
  });

  it.skipIf(!cli)("English.nsh defines every string of Tauri's English file", () => {
    const tauriEnglish = langStrings(template);
    expect(tauriEnglish.size).toBeGreaterThan(20);
    const mine = langStrings(ours);
    expect([...tauriEnglish].filter((name) => !mine.has(name))).toEqual([]);
  });

  it.skipIf(!cli)("the template still has what the hooks use", () => {
    for (const name of [
      "Var DeleteAppDataCheckboxState",
      "Var UpdateMode",
      "Var PassiveMode",
      "!define MANUPRODUCTKEY",
      "!define MANUKEY",
      "!define BUNDLEID",
      "NSIS_HOOK_PREUNINSTALL",
      "NSIS_HOOK_POSTUNINSTALL",
      "${If} $DeleteAppDataCheckboxState = 1",
    ]) {
      expect(template.includes(name), name).toBe(true);
    }
  });
});
