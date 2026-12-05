; Tauri 2.13's English strings for the NSIS installer (tauri-bundler, MIT OR Apache-2.0,
; crates/tauri-bundler/src/bundle/windows/nsis/languages/English.nsh), reworded in
; plain words (the keys are unchanged; "kill" became "close", "Uninstall" became "Remove"), and
; deleteAppData: what the uninstaller's box deletes is set by hooks.nsh (the engine, the model
; caches and the settings; never the separated tracks). scripts/nsisStrings.test.mjs checks that
; this file still defines every string the installed Tauri CLI uses. Saved without a byte order
; mark: Tauri adds one when it copies the file, and two make makensis fail.
LangString addOrReinstall ${LANG_ENGLISH} "Install it again"
LangString alreadyInstalled ${LANG_ENGLISH} "Already installed"
LangString alreadyInstalledLong ${LANG_ENGLISH} "${PRODUCTNAME} ${VERSION} is already installed. Choose what to do, then click Next."
LangString appRunning ${LANG_ENGLISH} "{{product_name}} is open. Close it, then try again."
LangString noPermissionToCloseApp ${LANG_ENGLISH} "{{product_name}} could not be closed from here. Close it yourself, then try again."
LangString appRunningOkKill ${LANG_ENGLISH} "{{product_name}} is open.$\nClick OK to close it (a separation in progress stops), or Cancel to leave it open."
LangString chooseMaintenanceOption ${LANG_ENGLISH} "Choose what to do."
LangString chooseHowToInstall ${LANG_ENGLISH} "Choose how to install ${PRODUCTNAME}."
LangString createDesktop ${LANG_ENGLISH} "Put a shortcut on the desktop"
LangString dontUninstall ${LANG_ENGLISH} "Keep the installed version"
LangString dontUninstallDowngrade ${LANG_ENGLISH} "Keep the installed version (this installer cannot install an older version over a newer one)"
LangString failedToKillApp ${LANG_ENGLISH} "{{product_name}} could not be closed. Close it yourself, then try again."
LangString installingWebview2 ${LANG_ENGLISH} "Installing WebView2, which the app needs to show its window..."
LangString newerVersionInstalled ${LANG_ENGLISH} "A newer version of ${PRODUCTNAME} is already installed. To install this older one, remove the newer one first. Choose what to do, then click Next."
LangString older ${LANG_ENGLISH} "older"
LangString olderOrUnknownVersionInstalled ${LANG_ENGLISH} "An $ExistingVersionKind version of ${PRODUCTNAME} is installed. Removing it first is safest. Choose what to do, then click Next."
LangString silentDowngrades ${LANG_ENGLISH} "A newer version is already installed, and a silent install cannot replace it with an older one. Run the installer normally instead.$\n"
LangString unableToUninstall ${LANG_ENGLISH} "The installed version could not be removed."
LangString uninstallApp ${LANG_ENGLISH} "Remove ${PRODUCTNAME}"
LangString uninstallBeforeInstalling ${LANG_ENGLISH} "Remove the installed version first"
LangString unknown ${LANG_ENGLISH} "unknown"
LangString webview2AbortError ${LANG_ENGLISH} "WebView2 could not be installed, and the app cannot run without it. Restart the installer to try again."
LangString webview2DownloadError ${LANG_ENGLISH} "WebView2 could not be downloaded ($Webview2DownloadResult). Check the internet connection."
LangString webview2DownloadSuccess ${LANG_ENGLISH} "WebView2 downloaded"
LangString webview2Downloading ${LANG_ENGLISH} "Downloading WebView2..."
LangString webview2InstallError ${LANG_ENGLISH} "WebView2 could not be installed (exit code $Webview2InstallExitCode)"
LangString webview2InstallSuccess ${LANG_ENGLISH} "WebView2 installed"
LangString deleteAppData ${LANG_ENGLISH} "Also delete the engine, the downloaded models (1.4 to 8.5 GB) and the settings"
