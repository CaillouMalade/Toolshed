package dev.musicencoder.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * The app's one screen: the Tauri page, plus what only Android can do for it. The page reaches
 * it as `window.ToolshedAndroid` (src/mobile/android.ts) to pick a file; files and links shared
 * to the app go to the page through `window.__toolshedAndroid(event)`. The Rust core reaches it
 * through ToolshedPlugin (links, the model's download, the foreground services).
 */
class MainActivity : TauriActivity() {
  private val main = Handler(Looper.getMainLooper())
  private var webView: WebView? = null
  /** Events from before the page was listening (a file shared while the app was closed). */
  private val pending = ArrayList<String>()
  private var pageReady = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // Settings, Appearance (saved by Rust in settings.json, as on the desktop), before the WebView
    // exists: it reads the theme for the page's prefers-color-scheme when it is made.
    val saved = try {
      JSONObject(File(dataDir, "settings.json").readText()).optString("appearance")
    } catch (_: Exception) {
      ""
    }
    AppCompatDelegate.setDefaultNightMode(nightModeFor(saved))
    edgeToEdge()
    // Back with nothing on the page to go back from puts the app away rather than closing it:
    // closed, the app's process ends, and with it a separation or the music. Added first, so the
    // page's own back (Tauri's back-button event, src/mobile/back.ts) comes before it.
    onBackPressedDispatcher.addCallback(object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        moveTaskToBack(true)
      }
    })
    super.onCreate(savedInstanceState)
    paintPaper()
    // The page stays clear of the status bar, the navigation bar and the cover screen's camera.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    if (savedInstanceState == null) receive(intent)
  }

  /**
   * The night mode changed while the app runs (Settings, Appearance, or the system's): the
   * activity keeps itself (uiMode is in configChanges), so the WebView is asked to read the theme
   * again; if the page still has the other scheme, the activity is made again.
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    edgeToEdge()
    paintPaper()
    val view = webView ?: return
    val dark = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val zoom = view.settings.textZoom
    view.settings.textZoom = zoom + 1
    view.settings.textZoom = zoom
    main.postDelayed({
      view.evaluateJavascript("matchMedia('(prefers-color-scheme: dark)').matches") { matches ->
        if ((matches == "true") != dark && !isFinishing) recreate()
      }
    }, 300)
  }

  /**
   * The page draws under the system bars, which show the window's paper (paintPaper) through:
   * no scrim on the navigation bar (Android adds a pale one to the three-button bar), and the
   * bars' icons dark on a light page, light on a dark one. Again when the night mode changes.
   */
  private fun edgeToEdge() {
    enableEdgeToEdge()
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
  }

  /**
   * The window behind the page, which the system bars show, in the page's paper: Sienna Grit's
   * ground (the default), or the paper of the theme chosen (Pastel Hand-Drawn, Super Glass,
   * Analog-Digital, Ultramarine, Tube Amp, Caldera Glacier, Hearth), light or dark with the night
   * mode. The page says which theme it is in (Bridge.setTheme) and it is kept here, so the next
   * start has it before the page is drawn. The splash, from the theme in the manifest, is always
   * Sienna Grit's.
   */
  private fun paintPaper() {
    val colour = when (getSharedPreferences(PREFS, MODE_PRIVATE).getString("theme", null)) {
      "default" -> R.color.paper_pastel
      "glass" -> R.color.paper_glass
      "analog-digital" -> R.color.paper_analog_digital
      "ultramarine" -> R.color.paper_ultramarine
      "tube-amp" -> R.color.paper_tube_amp
      "caldera-glacier" -> R.color.paper_caldera_glacier
      "hearth" -> R.color.paper_hearth
      else -> R.color.paper
    }
    val paper = ContextCompat.getColor(this, colour)
    window.setBackgroundDrawable(ColorDrawable(paper))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Bridge(), "ToolshedAndroid")
  }

  /** A file shared to the app (Seal, Files...) or opened with it, or a link shared as text. */
  private fun receive(intent: Intent?) {
    if (intent?.action == Intent.ACTION_SEND && intent.type?.startsWith("text/") == true) {
      intent.getStringExtra(Intent.EXTRA_TEXT)?.let { send(JSONObject().put("type", "text").put("text", it)) }
      return
    }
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

  /** A separation starts ("separation") or a track opens in the player ("playback"). */
  fun startWork(kind: String, title: String) {
    val cls = if (kind == "separation") SeparationService::class.java else PlaybackService::class.java
    if (kind == "separation") askForNotifications()
    ContextCompat.startForegroundService(this, Intent(this, cls).putExtra("title", title))
  }

  fun stopWork(kind: String) {
    val cls = if (kind == "separation") SeparationService::class.java else PlaybackService::class.java
    stopService(Intent(this, cls))
  }

  /** The page's way in. Called on a binder thread: everything that touches views is posted. */
  private val updates by lazy { AppUpdates(this) }

  inner class Bridge {
    @JavascriptInterface
    fun checkUpdate() = updates.checkLatest()

    @JavascriptInterface
    fun installUpdate() = updates.install()


    /** The page listens from now on; returns what arrived before (a JSON array). */
    @JavascriptInterface
    fun ready(): String = synchronized(pending) {
      pageReady = true
      val out = JSONArray()
      for (p in pending) out.put(JSONObject(p))
      pending.clear()
      out.toString()
    }

    /** The page's theme, one of SHELL_THEMES (Settings, Theme; src/mobile/android.ts). */
    @JavascriptInterface
    fun setTheme(theme: String) {
      if (theme !in SHELL_THEMES) return
      getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("theme", theme).apply()
      main.post { paintPaper() }
    }

    /**
     * Android's page for Toolshed's settings, where a permission refused for good (the
     * microphone, for the tuner) can be given: Android no longer asks once it was refused twice.
     */
    @JavascriptInterface
    fun openAppSettings() {
      main.post {
        try {
          startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        } catch (_: Exception) {
          // No settings app to open.
        }
      }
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
  }

  private fun askForNotifications() {
    if (Build.VERSION.SDK_INT < 33) return
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { }
  }
}

/** The themes whose paper the shell knows (colors.xml, day and night); any other id is ignored. */
private val SHELL_THEMES = setOf("sienna", "default", "glass", "analog-digital", "ultramarine", "tube-amp", "caldera-glacier", "hearth")

/** What the shell keeps of the page's choices (the theme). */
private const val PREFS = "toolshed"

/** Settings, Appearance as Android's night mode: light, dark, or the system's. */
fun nightModeFor(appearance: String?): Int = when (appearance) {
  "light" -> AppCompatDelegate.MODE_NIGHT_NO
  "dark" -> AppCompatDelegate.MODE_NIGHT_YES
  else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
}
