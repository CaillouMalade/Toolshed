//! What the Kotlin side calls directly (gen/android: RustBridge.kt), with plain numbers only:
//! the separation's notification and the lock screen's controls work while the page sleeps.

use std::ffi::c_void;
use std::sync::atomic::Ordering;

use super::{lock, LAST_OUTCOME, PLAYER, RUN_PERCENT, THERMAL};

/// The run's percent (0..100), or -1 when none runs. `headroom`: the phone's thermal headroom
/// (PowerManager.getThermalHeadroom; 1.0 = throttling), which paces the separation.
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_pollRun(_env: *mut c_void, _class: *mut c_void, headroom: f32) -> i32 {
    let h = if headroom.is_finite() { headroom.max(0.0) } else { 0.0 };
    THERMAL.store(h.to_bits(), Ordering::Relaxed);
    RUN_PERCENT.load(Ordering::Relaxed)
}

/// 1 when the last separation finished, 2 when it failed or was stopped, 0 before any.
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_lastRunOutcome(_env: *mut c_void, _class: *mut c_void) -> i32 {
    LAST_OUTCOME.load(Ordering::Relaxed)
}

/// 1 play, 2 pause, 3 play or pause, 4 back to the start.
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_playerCommand(_env: *mut c_void, _class: *mut c_void, command: i32) {
    if let Some(t) = lock(&PLAYER).as_ref() {
        match command {
            1 => t.player.play(),
            2 => t.player.pause(),
            3 if t.player.status().playing => t.player.pause(),
            3 => t.player.play(),
            4 => t.player.seek(0.0),
            _ => {}
        }
    }
}

/// Seek from the lock screen.
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_playerSeekMs(_env: *mut c_void, _class: *mut c_void, ms: i64) {
    if let Some(t) = lock(&PLAYER).as_ref() {
        t.player.seek(ms.max(0) as f64 / 1000.0);
    }
}

/// -1 when no track is open; else the position in milliseconds times 2, plus 1 while playing
/// (not once the track has played to its end).
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_playerState(_env: *mut c_void, _class: *mut c_void) -> i64 {
    match lock(&PLAYER).as_ref() {
        Some(t) => {
            let s = t.player.status();
            // At the end the output still runs (silence), but the lock screen should show it stopped.
            ((s.position_s.max(0.0) * 1000.0) as i64) * 2 + i64::from(s.playing && !s.ended)
        }
        None => -1,
    }
}

/// The open track's length in milliseconds, 0 when none.
#[no_mangle]
pub extern "system" fn Java_dev_musicencoder_app_RustBridge_playerDurationMs(_env: *mut c_void, _class: *mut c_void) -> i64 {
    lock(&PLAYER).as_ref().map(|t| (t.player.status().duration_s * 1000.0) as i64).unwrap_or(0)
}
