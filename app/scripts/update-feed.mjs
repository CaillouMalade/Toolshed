import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

// upload-artifact preserves bundle subdirectories. Publish only the files
// named here, with exactly the same basenames as the manifest URLs.
const [, , source, tag, repo] = process.argv;
const files = readdirSync(source, { recursive: true });
const feed = { version: tag.slice(1), platforms: {} };
mkdirSync("release");
function collect(suffix) {
  const found = files.filter(path => path.endsWith(suffix));
  if (found.length !== 1) throw Error(`Expected one ${suffix}, got ${found.length}`);
  const input = join(source, found[0]);
  if (!statSync(input).size) throw Error(`Empty ${input}`);
  const name = basename(input);
  copyFileSync(input, join("release", name));
  return name;
}

collect("_aarch64.dmg");
for (const [platform, suffix] of [["windows-x86_64", "_x64-setup.exe"], ["darwin-aarch64", ".app.tar.gz"]]) {
  const name = collect(suffix);
  const sig = collect(name + ".sig");
  const signature = readFileSync(join("release", sig), "utf8").trim();
  if (!Buffer.from(signature, "base64").toString().startsWith("untrusted comment:"))
    throw Error(`Invalid signature file for ${name}`);
  feed.platforms[platform] = {
    signature,
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`,
  };
}
// The Android APK uses Android package signing, not the desktop signing key.
// Accept a version code only from a build which verified the APK with aapt.
if (process.argv[5] || files.some(path => path.endsWith(".apk"))) {
  const versionCode = Number(process.argv[5]);
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0) throw Error("Missing Android version code");
  const name = collect(".apk");
  if (name !== `Toolshed-${feed.version}-android.apk`) throw Error("Unexpected APK name");
  feed.android = {
    versionCode,
    sha256: createHash("sha256").update(readFileSync(join("release", name))).digest("hex"),
  };
}
writeFileSync("release/latest.json", JSON.stringify(feed, null, 2) + "\n");
