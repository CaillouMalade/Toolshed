use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Builder, State, Wry};
use tauri_plugin_updater::{Update, UpdaterExt};

// Keep the checked URL and signature in native code. The webview can only
// request the version it was offered.
type Pending = Mutex<Option<Update>>;
const KEY: Option<&str> = option_env!("TOOLSHED_UPDATE_PUBLIC_KEY");
const FEED: &str = "https://github.com/CaillouMalade/Toolshed/releases/latest/download/latest.json";

pub fn register(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .manage(Pending::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    pending: State<'_, Pending>,
) -> Result<Option<String>, String> {
    let Some(key) = KEY.filter(|key| !key.trim().is_empty()) else {
        return Ok(None);
    };
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .pubkey(key.trim())
        .endpoints(vec![FEED.parse().expect("fixed GitHub URL")])
        .map_err(|e| e.to_string())?
        .on_before_exit(move || super::kill_running_engine(&handle))
        .build()
        .map_err(|e| e.to_string())?;
    // Limit discovery separately so slow downloads can still finish.
    let update = tokio::time::timeout(Duration::from_secs(12), updater.check())
        .await
        .map_err(|_| "Update check timed out")?
        .map_err(|e| e.to_string())?;
    let version = update.as_ref().map(|u| u.version.clone());
    *pending.lock().unwrap() = update;
    Ok(version)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, Pending>,
    version: String,
) -> Result<(), String> {
    let update = pending
        .lock()
        .unwrap()
        .take()
        .filter(|u| u.version == version)
        .ok_or("Check for updates again")?;
    if let Err(error) = update.download_and_install(|_, _| {}, || {}).await {
        *pending.lock().unwrap() = Some(update);
        return Err(error.to_string());
    }
    // NSIS exits and relaunches on Windows. macOS returns after replacement.
    app.restart()
}
