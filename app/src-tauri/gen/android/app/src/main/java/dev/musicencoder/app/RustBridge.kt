package dev.musicencoder.app

/** The Rust core's numbers, read without the page (src-tauri/src/mobile/jni.rs). */
object RustBridge {
  init {
    System.loadLibrary("music_encoder_lib")
  }

  /** The separation's percent, or -1 when none runs; `headroom` paces it when the phone is hot. */
  @JvmStatic external fun pollRun(headroom: Float): Int

  /** 1 when the last separation finished, 2 when it failed or was stopped, 0 before any. */
  @JvmStatic external fun lastRunOutcome(): Int

  /** 1 play, 2 pause, 3 play or pause, 4 back to the start. */
  @JvmStatic external fun playerCommand(command: Int)

  @JvmStatic external fun playerSeekMs(ms: Long)

  /** -1 when no track is open; else the position in ms times 2, plus 1 while playing. */
  @JvmStatic external fun playerState(): Long

  @JvmStatic external fun playerDurationMs(): Long
}
