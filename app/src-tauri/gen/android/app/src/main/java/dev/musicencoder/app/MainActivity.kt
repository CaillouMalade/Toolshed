package dev.musicencoder.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * The app's one screen: the Tauri page, plus what only Android can do for it, offered to the
 * page as `window.ToolshedAndroid` (src/mobile/android.ts): pick a file, take a shared one,
 * download the model, and keep the process in the foreground while a separation runs or a
 * track plays. Answers go back through `window.__toolshedAndroid(event)`.
 */
class MainActivity : TauriActivity() {
  private val main = Handler(Looper.getMainLooper())
  private var webView: WebView? = null
  /** Events from before the page was listening (a file shared while the app was closed). */
  private val pending = ArrayList<String>()
  private var pageReady = false
  private var download: ModelDownload? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // The page stays clear of the status bar, the navigation bar and the cover screen's camera.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    if (savedInstanceState == null) receive(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Bridge(), "ToolshedAndroid")
  }

  /** A file shared to the app (Seal, Files...) or opened with it. */
  private fun receive(intent: Intent?) {
    val uri: Uri? = when (intent?.action) {
      Intent.ACTION_SEND ->
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
      Intent.ACTION_VIEW -> intent.data
      else -> null
    }
    if (uri != null) take(uri)
  }

  /** Copy the file into the app (a shared file's permission ends with the share), then tell the page. */
  private fun take(uri: Uri) {
    send(JSONObject().put("type", "file_arriving"))
    Thread {
      val ev = try {
        val f = Incoming.receive(this, uri)
        JSONObject().put("type", "file").put("path", f.path).put("name", f.name)
      } catch (e: Exception) {
        JSONObject().put("type", "file_failed").put("message", e.message ?: e.toString())
      }
      send(ev)
    }.start()
  }

  fun send(ev: JSONObject) {
    val text = ev.toString()
    main.post {
      val ready = synchronized(pending) {
        if (!pageReady) pending.add(text)
        pageReady
      }
      if (ready) webView?.evaluateJavascript("window.__toolshedAndroid&&window.__toolshedAndroid($text)", null)
    }
  }

  private fun startService(cls: Class<*>, title: String) {
    val intent = Intent(this, cls).putExtra("title", title)
    ContextCompat.startForegroundService(this, intent)
  }

  /** The page's way in. Called on a binder thread: everything that touches views is posted. */
  inner class Bridge {
    /** The page listens from now on; returns what arrived before (a JSON array). */
    @JavascriptInterface
    fun ready(): String = synchronized(pending) {
      pageReady = true
      val out = JSONArray()
      for (p in pending) out.put(JSONObject(p))
      pending.clear()
      out.toString()
    }

    @JavascriptInterface
    fun pickFile() {
      main.post {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE)
          .setType("*/*")
          .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/*", "video/*"))
        launchActivityForResult(intent) { result ->
          val uri = result?.data?.data
          if (result?.resultCode == Activity.RESULT_OK && uri != null) take(uri)
          else send(JSONObject().put("type", "pick_cancelled"))
        }
      }
    }

    @JavascriptInterface
    fun downloadModel(url: String, dest: String, size: Long) {
      download?.cancel()
      download = ModelDownload(url, java.io.File(dest), size) { send(it) }.also { it.start() }
    }

    @JavascriptInterface
    fun cancelDownload() {
      download?.cancel()
      download = null
    }

    /** A separation starts: a notification with its progress keeps it going with the screen off. */
    @JavascriptInterface
    fun separationStarted(title: String) {
      main.post {
        askForNotifications()
        startService(SeparationService::class.java, title)
      }
    }

    /** A track is open in the player: lock-screen controls, and playback with the screen off. */
    @JavascriptInterface
    fun playerOpened(title: String) {
      main.post { startService(PlaybackService::class.java, title) }
    }

    @JavascriptInterface
    fun playerClosed() {
      main.post { stopService(Intent(this@MainActivity, PlaybackService::class.java)) }
    }
  }

  private fun askForNotifications() {
    if (Build.VERSION.SDK_INT < 33) return
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { }
  }
}
