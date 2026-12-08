package dev.musicencoder.app

import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * The model's weights, downloaded on the first separation into `dest` (a `.part` file the Rust
 * core checks against its pinned SHA-256 before using it), as the desktop engine downloads them
 * in its "Loading the model" stage. A download that stopped half way carries on from where it
 * was. The Rust core reads `received`, `finished` and `error` (ToolshedPlugin.modelDownloadStatus).
 */
class ModelDownload(private val url: String, private val dest: File, private val size: Long) {
  @Volatile var received = 0L
    private set
  @Volatile var finished = false
    private set
  @Volatile var error: String? = null
    private set
  @Volatile private var cancelled = false

  val total: Long get() = size

  fun cancel() {
    cancelled = true
  }

  fun start(): ModelDownload {
    Thread { run() }.start()
    return this
  }

  private fun run() {
    try {
      dest.parentFile?.mkdirs()
      var have = if (dest.isFile && dest.length() < size) dest.length() else 0L
      if (dest.isFile && dest.length() >= size) dest.delete()
      received = have
      val conn = URL(url).openConnection() as HttpURLConnection
      conn.connectTimeout = 20_000
      conn.readTimeout = 30_000
      conn.instanceFollowRedirects = true
      conn.setRequestProperty("User-Agent", "Toolshed")
      if (have > 0) conn.setRequestProperty("Range", "bytes=$have-")
      val code = conn.responseCode
      if (code == 200) have = 0L
      else if (code != 206) throw IllegalStateException("The server answered $code.")
      FileOutputStream(dest, have > 0).use { out ->
        conn.inputStream.use { input ->
          val buf = ByteArray(1 shl 16)
          var done = have
          while (true) {
            if (cancelled) throw InterruptedException("Stopped.")
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            done += n
            received = done
          }
        }
      }
      received = dest.length()
    } catch (e: Exception) {
      error = if (cancelled) "Stopped." else (e.message ?: e.toString())
    } finally {
      finished = true
    }
  }
}
