// Runs the installer's NSIS_HOOK_PREINSTALL (src-tauri/windows/hooks.nsh) for real, against a
// fake install of the app under its old name, on Windows:
//   node scripts/migrate-check.mjs
//
// A fake "old app" folder gets an uninstall.exe that only writes down how it was called and
// removes its uninstall entry; the entry is written under a test name (never "Music Encoder",
// so a real install on this machine is never touched) in HKCU. A small installer made of the
// hook alone then runs silently. Checked: the old uninstaller ran silently (/S) and in place
// (_?=), so it deleted no app data; its uninstall.exe and folder are gone; the entry is gone.
// Everything is made in a temporary folder and removed at the end.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const makensis = process.env.MAKENSIS ?? join(process.env.LOCALAPPDATA ?? "", "tauri", "NSIS-3.13", "Bin", "makensis.exe");
if (!existsSync(makensis)) {
  console.error(`makensis not found at ${makensis} (a Tauri build downloads it; or set MAKENSIS)`);
  process.exit(2);
}
const hooks = fileURLToPath(new URL("../src-tauri/windows/hooks.nsh", import.meta.url));
const OLD = `Toolshed migrate check ${process.pid}`;
const KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${OLD}`;
const work = mkdtempSync(join(tmpdir(), "toolshed-migrate-"));
const oldDir = join(work, "Old App");
mkdirSync(oldDir);

const fail = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) fail.push(what);
};

try {
  // The fake old uninstaller.
  writeFileSync(
    join(work, "old-uninstaller.nsi"),
    `Unicode true
OutFile "${join(oldDir, "uninstall.exe")}"
RequestExecutionLevel user
SilentInstall silent
Section
  FileOpen $0 "${join(work, "ran.txt")}" w
  FileWrite $0 "$CMDLINE|"
  FileClose $0
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${OLD}"
SectionEnd
`,
  );
  execFileSync(makensis, ["/V1", join(work, "old-uninstaller.nsi")], { stdio: "inherit" });

  // The hook alone, as Tauri's template inserts it into Section Install.
  writeFileSync(
    join(work, "hook.nsi"),
    `Unicode true
!define PRODUCTNAME "Toolshed"
!define ME_OLD_PRODUCTNAME "${OLD}"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "${hooks}"
OutFile "${join(work, "hook.exe")}"
RequestExecutionLevel user
SilentInstall silent
Section
  !insertmacro NSIS_HOOK_PREINSTALL
SectionEnd
`,
  );
  execFileSync(makensis, ["/V1", join(work, "hook.nsi")], { stdio: "inherit" });

  // The old install's uninstall entry, quoted as Tauri writes it.
  execFileSync("reg", ["add", KEY, "/v", "InstallLocation", "/t", "REG_SZ", "/d", `"${oldDir}"`, "/f"], { stdio: "ignore" });
  execFileSync("reg", ["add", KEY, "/v", "UninstallString", "/t", "REG_SZ", "/d", `"${join(oldDir, "uninstall.exe")}"`, "/f"], { stdio: "ignore" });

  const run = spawnSync(join(work, "hook.exe"), ["/S"], { stdio: "inherit" });
  check(run.status === 0, `the hook ran (exit ${run.status})`);
  const ran = existsSync(join(work, "ran.txt")) ? readFileSync(join(work, "ran.txt"), "latin1") : "";
  check(ran !== "", "the old uninstaller ran");
  check(/(^|\s)\/S(\s|$)/.test(ran.split("|")[0]), `silently, so it deletes no app data: ${JSON.stringify(ran)}`);
  check(ran.split("|")[0].endsWith(`_?=${oldDir}`), "in place (_?= its folder), so the hook waits for it");
  check(!existsSync(join(oldDir, "uninstall.exe")), "its uninstall.exe was deleted");
  check(!existsSync(oldDir), "its empty folder was removed");
  const entry = spawnSync("reg", ["query", KEY], { stdio: "ignore" });
  check(entry.status !== 0, "its uninstall entry is gone");

  // Nothing to migrate: the hook does nothing and succeeds.
  const again = spawnSync(join(work, "hook.exe"), ["/S"], { stdio: "inherit" });
  check(again.status === 0, "with no old install, the hook does nothing");
} finally {
  spawnSync("reg", ["delete", KEY, "/f"], { stdio: "ignore" });
  rmSync(work, { recursive: true, force: true });
}
if (fail.length > 0) {
  console.error(`${fail.length} check(s) failed`);
  process.exit(1);
}
console.log("all checks passed");
