# Releasing Toolshed desktop

Install the first updater-enabled release manually. On launch it checks GitHub's
latest stable release for `latest.json`. On the start screen, **Update available**
downloads the package, verifies its Tauri signature and version, installs it and
restarts Toolshed. Checks time out quietly offline. No audio or library data is
sent. Use one release channel from `main` with plain `vX.Y.Z` tags. Attach Android to the same release as described below.

## Set up once

1. From `app/`, run `npm ci`, then `npx tauri signer generate -w ~/.tauri/toolshed.key`
   in Bash with an existing private directory. Choose a password. Back up the key
   and password securely. Losing the key means users must reinstall manually.
2. Under GitHub Settings → Secrets and variables → Actions, set repository
   variable `TOOLSHED_UPDATE_PUBLIC_KEY` to the contents of `toolshed.key.pub`.
   Set secrets `TAURI_SIGNING_PRIVATE_KEY` to the contents of `toolshed.key`
   and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to its password. Keep the same pair
   for every release. Never commit the private key. Restrict version tags to trusted maintainers.
3. Ensure Actions has Windows and Apple Silicon macOS runner capacity. A manual
   Release run tests and builds installers without publishing. Builds without
   the public key skip update checks.

## Each release

1. Set the same new version in `app/src-tauri/tauri.conf.json` and the app
   package in `app/src-tauri/Cargo.toml`. From `app/`, run
   `npm version 0.5.0 --no-git-tag-version` (example), then
   `cargo check --manifest-path src-tauri/Cargo.toml`. Include both lockfiles
   and the workflow in the reviewed commit.
2. After approval, from that commit run `git tag v0.5.0` and
   `git push origin refs/tags/v0.5.0`, substituting the actual version.
   The workflow tests, builds and publishes the EXE, DMG, Mac app archive,
   both signatures and manifest.
3. Verify both URLs in the published manifest, then launch the previous
   updater-enabled version on each OS, click the button and check the new
   version and saved tracks after restart.

## Operating system signing

[Tauri update signing](https://v2.tauri.app/plugin/updater/) is free and mandatory.
Windows x64 uses NSIS and may show SmartScreen. For Authenticode later, configure
a Windows signing provider and its credentials on the build runner.
On [macOS](https://v2.tauri.app/distribute/sign/macos/) 14+ Apple Silicon,
drag Toolshed into Applications first. Ad-hoc signing can trigger Gatekeeper
or a permission prompt. An unattended update isn't guaranteed. For Developer ID
distribution, replace the ad-hoc identity in `tauri.macos.conf.json`, import
the certificate in CI using `APPLE_CERTIFICATE` and `APPLE_CERTIFICATE_PASSWORD`,
and configure notarization with `APPLE_ID`, `APPLE_PASSWORD` (app-specific)
and `APPLE_TEAM_ID`. These optional steps aren't enabled in this workflow.

## Android on the same release

Build the universal signed APK as described in mobile/ANDROID.md. Increase
bundle.android.versionCode for each release. Verify the package name,
version name, code (aapt dump badging) and signing certificate (apksigner
verify --print-certs). Include Toolshed-X.Y.Z-android.apk alongside the
desktop assets when running the feed script and pass the verified Android
version code as its fourth argument after the repository name. For example:

    node app/scripts/update-feed.mjs dist v0.5.0 CaillouMalade/Toolshed 5000

The desktop workflow alone does not build the APK. For a manual addition,
upload the APK first and replace latest.json last. Preserve both signed
desktop entries. Android reads the android field in the same manifest,
offers higher version codes, and checks the downloaded APK hash, package,
version and signing certificate before handing off to the system installer.
The user must allow installs from Toolshed and confirm the update.
