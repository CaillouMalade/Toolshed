package dev.musicencoder.app

import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/**
 * The model's weights, downloaded once at the user's request into `dest` (a `.part` file the
 * Rust core checks against its pinned SHA-256 before using it). A download that stopped half
 * way carries on from where it was.
 */
class ModelDownload(
  private val url: String,
  private val dest: File,
  private val size: Long,
  private val send: (JSONObject) -> Unit,
) {
  @Volatile private var cancelled = false

  fun cancel() {
    cancelled = true
  }

  fun start() {
    Thread { run() }.start()
  }

  private fun run() {
    try {
      dest.parentFile?.mkdirs()
      var have = if (dest.isFile && dest.length() < size) dest.length() else 0L
      if (dest.isFile && dest.length() >= size) dest.delete()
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
          var last = 0L
          while (true) {
            if (cancelled) return
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            done += n
            val now = System.currentTimeMillis()
            if (now - last > 250) {
              last = now
              send(JSONObject().put("type", "download").put("done", done).put("total", size))
            }
          }
        }
      }
      if (cancelled) return
      send(JSONObject().put("type", "download").put("done", dest.length()).put("total", size))
      send(JSONObject().put("type", "download_done"))
    } catch (e: Exception) {
      if (!cancelled) send(JSONObject().put("type", "download_failed").put("message", e.message ?: e.toString()))
    }
  }
}
