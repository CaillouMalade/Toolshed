package dev.musicencoder.app

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

/** The page never supplies a URL or file. Android confirms installation. */
@Suppress("DEPRECATION") // GET_SIGNATURES also works on Android 8.
class AppUpdates(private val app: MainActivity) {
  private val releases = "https://github.com/CaillouMalade/Toolshed/releases"
  private val busy = AtomicBoolean()
  private data class Offer(val version: String, val code: Int, val hash: String)
  @Volatile private var offer: Offer? = null

  private fun status(state: String) {
    app.send(JSONObject().put("type", "update").put("state", state).put("version", offer?.version))
  }

  private fun fetch(path: String, out: OutputStream, limit: Int): String {
    val conn = URL("$releases/$path").openConnection() as HttpsURLConnection
    val digest = MessageDigest.getInstance("SHA-256")
    try {
      conn.connectTimeout = 10000
      conn.readTimeout = 20000
      require(conn.responseCode == 200)
      conn.inputStream.use { input ->
        val bytes = ByteArray(65536)
        var remaining = limit
        while (true) {
          val n = input.read(bytes)
          if (n < 0) break
          remaining -= n
          require(remaining >= 0)
          digest.update(bytes, 0, n)
          out.write(bytes, 0, n)
        }
      }
      return digest.digest().joinToString("") { "%02x".format(it) }
    } finally { conn.disconnect() }
  }

  fun checkLatest() {
    if (!busy.compareAndSet(false, true)) return
    Thread {
      try {
        val buf = ByteArrayOutputStream()
        fetch("latest/download/latest.json", buf, 65536)
        val feed = JSONObject(buf.toString("UTF-8"))
        val apk = feed.getJSONObject("android")
        val item = Offer(feed.getString("version"), apk.getInt("versionCode"), apk.getString("sha256"))
        require(Regex("""\d+\.\d+\.\d+""").matches(item.version))
        require(Regex("[a-f0-9]{64}").matches(item.hash))
        if (item.code > app.packageManager.getPackageInfo(app.packageName, 0).versionCode) {
          offer = item
          status("ready")
        }
      } catch (_: Exception) {
        // Offline or a desktop-only release.
      } finally { busy.set(false) }
    }.start()
  }

  fun install() {
    val item = offer ?: return
    if (!busy.compareAndSet(false, true)) return
    app.runOnUiThread {
      try {
        if (!app.packageManager.canRequestPackageInstalls()) {
          app.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName)))
          busy.set(false)
          status("permission")
        } else {
          status("downloading")
          Thread { download(item) }.start()
        }
      } catch (_: Exception) { busy.set(false); status("failed") }
    }
  }

  private fun download(item: Offer) {
    try {
      val file = File(app.cacheDir, "toolshed-update.apk")
      val path = "download/v${item.version}/Toolshed-${item.version}-android.apk"
      val hash = file.outputStream().use { fetch(path, it, 512 * 1024 * 1024) }
      require(hash == item.hash)
      val pm = app.packageManager
      val installed = pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNATURES)
      val next = requireNotNull(pm.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_SIGNATURES))
      require(next.packageName == installed.packageName && next.versionCode == item.code)
      require(next.versionName == item.version && next.versionCode > installed.versionCode)
      val trusted = requireNotNull(installed.signatures)
      require(trusted.isNotEmpty() && trusted.contentEquals(next.signatures))
      val uri = FileProvider.getUriForFile(app, app.packageName + ".fileprovider", file)
      app.runOnUiThread {
        try {
          if (!app.isFinishing && !app.isDestroyed) {
            app.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
              .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            status("ready")
          }
        } catch (_: Exception) { status("failed") }
        finally { busy.set(false) }
      }
    } catch (_: Exception) { busy.set(false); status("failed") }
  }
}
