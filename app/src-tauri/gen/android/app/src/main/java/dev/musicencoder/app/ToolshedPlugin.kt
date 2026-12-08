package dev.musicencoder.app

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import android.webkit.WebView
import androidx.appcompat.app.AppCompatDelegate
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.util.concurrent.ConcurrentHashMap

@InvokeArg
class LinksArgs {
  var op: String = "resolve"
  var text: String = ""
  var limit: Int = 10
}

@InvokeArg
class FetchArgs {
  var job: String = ""
  var text: String = ""
  var dest: String = ""
}

@InvokeArg
class SaveArgs {
  var name: String = ""
  var mime: String = "application/octet-stream"
  var tree: String = ""
  var uri: String = ""
}

@InvokeArg
class AnalysisArgs {
  var job: String = ""
  var op: String = ""
  var args: String = "{}"
}

@InvokeArg
class JobArgs {
  var job: String = ""
}

@InvokeArg
class DownloadArgs {
  var url: String = ""
  var dest: String = ""
  var size: Long = 0
}

@InvokeArg
class LookArgs {
  var appearance: String? = null
  var zoom: Double? = null
}

@InvokeArg
class ShareArgs {
  var path: String = ""
  var mime: String = "application/octet-stream"
  var title: String = ""
}

@InvokeArg
class ServiceArgs {
  var kind: String = ""
  var title: String = ""
}

/**
 * What the Rust core (src-tauri/src/mobile) asks of Android: the desktop engine's links code
 * (search, look up, fetch) run by Python through Chaquopy, the model's download, and the
 * foreground services that keep a separation or playback going with the screen off. Rust calls
 * these with `run_mobile_plugin` and polls the long ones, so nothing here calls back into Rust.
 */
@TauriPlugin
class ToolshedPlugin(private val activity: Activity) : Plugin(activity) {
  private class Fetch {
    @Volatile var fraction = 0.0
    @Volatile var message = ""
    @Volatile var result: String? = null

    /** Called by Python (toolshed_android.fetch) as the download goes. */
    @Suppress("unused")
    fun update(fraction: Double, message: String) {
      this.fraction = fraction
      this.message = message
    }
  }

  private val fetches = ConcurrentHashMap<String, Fetch>()
  @Volatile private var download: ModelDownload? = null

  private fun python(): PyObject = synchronized(ToolshedPlugin::class.java) {
    if (!Python.isStarted()) Python.start(AndroidPlatform(activity.applicationContext))
    val module = Python.getInstance().getModule("toolshed_android")
    if (!ready) {
      val qjs = File(activity.applicationInfo.nativeLibraryDir, "libqjs.so").path
      module.callAttr("setup", activity.cacheDir.path, qjs)
      ready = true
    }
    module
  }

  /** Python and yt-dlp take a moment and use the network: never on the caller's thread. */
  private fun background(invoke: Invoke, work: () -> JSObject) {
    Thread {
      try {
        invoke.resolve(work())
      } catch (e: Throwable) {
        invoke.reject(e.message ?: e.toString())
      }
    }.start()
  }

  /** `resolve --json` or `search --json`, as the engine prints them. */
  @Command
  fun links(invoke: Invoke) {
    val args = invoke.parseArgs(LinksArgs::class.java)
    background(invoke) {
      val py = python()
      val json = if (args.op == "search") py.callAttr("search", args.text, args.limit) else py.callAttr("resolve", args.text)
      JSObject().apply { put("json", json.toString()) }
    }
  }

  @Command
  fun fetchStart(invoke: Invoke) {
    val args = invoke.parseArgs(FetchArgs::class.java)
    val fetch = Fetch()
    fetches[args.job] = fetch
    Thread {
      fetch.result = try {
        val out = org.json.JSONObject(python().callAttr("fetch", args.job, args.text, args.dest, fetch).toString())
        // What yt-dlp downloads is usually Opus: decoded here into a WAV the Rust core reads.
        if (out.optBoolean("ok")) {
          fetch.update(1.0, "Decoding the audio")
          out.put("file", Incoming.readable(File(out.getString("file"))).path)
        }
        out.toString()
      } catch (e: Throwable) {
        org.json.JSONObject().put("ok", false).put("error_type", "internal").put("message", e.message ?: e.toString()).toString()
      }
    }.start()
    invoke.resolve()
  }

  @Command
  fun fetchStatus(invoke: Invoke) {
    val args = invoke.parseArgs(JobArgs::class.java)
    val fetch = fetches[args.job]
    if (fetch == null) {
      invoke.reject("No such fetch.")
      return
    }
    val out = JSObject()
    out.put("fraction", fetch.fraction)
    out.put("message", fetch.message)
    fetch.result?.let {
      out.put("result", it)
      fetches.remove(args.job)
    }
    invoke.resolve(out)
  }

  /** One of the desktop engine's analyses (toolshed_android.analysis), polled as a fetch is. */
  @Command
  fun analysisStart(invoke: Invoke) {
    val args = invoke.parseArgs(AnalysisArgs::class.java)
    val job = Fetch()
    fetches[args.job] = job
    Thread {
      job.result = try {
        python().callAttr("analysis", args.op, args.args, args.job, job).toString()
      } catch (e: Throwable) {
        org.json.JSONObject().put("ok", false).put("message", e.message ?: e.toString()).toString()
      }
    }.start()
    invoke.resolve()
  }

  @Command
  fun analysisStatus(invoke: Invoke) = fetchStatus(invoke)

  @Command
  fun fetchCancel(invoke: Invoke) {
    val args = invoke.parseArgs(JobArgs::class.java)
    background(invoke) {
      python().callAttr("cancel", args.job)
      JSObject()
    }
  }

  @Command
  fun modelDownloadStart(invoke: Invoke) {
    val args = invoke.parseArgs(DownloadArgs::class.java)
    download?.cancel()
    download = ModelDownload(args.url, File(args.dest), args.size).start()
    invoke.resolve()
  }

  @Command
  fun modelDownloadStatus(invoke: Invoke) {
    val d = download
    val out = JSObject()
    if (d == null) {
      out.put("finished", true)
      out.put("error", "No download.")
    } else {
      out.put("received", d.received)
      out.put("total", d.total)
      out.put("finished", d.finished)
      d.error?.let { out.put("error", it) }
    }
    invoke.resolve(out)
  }

  @Command
  fun modelDownloadCancel(invoke: Invoke) {
    download?.cancel()
    invoke.resolve()
  }

  /** "separation" or "playback": a notification, and the process kept up with the screen off. */
  @Command
  fun serviceStart(invoke: Invoke) {
    val args = invoke.parseArgs(ServiceArgs::class.java)
    activity.runOnUiThread { (activity as MainActivity).startWork(args.kind, args.title) }
    invoke.resolve()
  }

  @Command
  fun serviceStop(invoke: Invoke) {
    val args = invoke.parseArgs(ServiceArgs::class.java)
    activity.runOnUiThread { (activity as MainActivity).stopWork(args.kind) }
    invoke.resolve()
  }

  private var webView: WebView? = null
  /** The WebView's own text zoom (it carries the phone's font size): Toolshed's 100 %. */
  private var baseTextZoom = 100

  override fun load(webView: WebView) {
    this.webView = webView
    baseTextZoom = webView.settings.textZoom
  }

  /**
   * Settings, Appearance and Interface size (saved by Rust as on the desktop): the night mode of
   * the app's DayNight theme, which the page's prefers-color-scheme follows, and the WebView's
   * text zoom, on top of the phone's own font size.
   */
  @Command
  fun look(invoke: Invoke) {
    val args = invoke.parseArgs(LookArgs::class.java)
    activity.runOnUiThread {
      // MainActivity.onConfigurationChanged has the page follow.
      args.appearance?.let { AppCompatDelegate.setDefaultNightMode(nightModeFor(it)) }
      args.zoom?.let { z ->
        webView?.settings?.textZoom = Math.round(z * baseTextZoom).toInt()
      }
      invoke.resolve(JSObject())
    }
  }

  // ---------- the Export dialog: Android's save dialogs (the storage access framework) ----------

  /** A document opened for writing: its descriptor, detached for Rust to write and close. */
  private fun opened(uri: Uri): JSObject {
    val pfd = activity.contentResolver.openFileDescriptor(uri, "wt") ?: throw IllegalStateException("The file could not be opened.")
    return JSObject().apply {
      put("uri", uri.toString())
      put("name", displayName(uri))
      put("fd", pfd.detachFd())
    }
  }

  private fun displayName(uri: Uri): String =
    activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    } ?: (uri.lastPathSegment ?: "")

  private fun cancelled(): JSObject = JSObject().apply { put("cancelled", true) }

  /** "Save as": the system's dialog for one new file, suggested `name`. */
  @Command
  fun saveCreate(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType(args.mime)
      .putExtra(Intent.EXTRA_TITLE, args.name)
    activity.runOnUiThread {
      (activity as MainActivity).launchActivityForResult(intent) { result ->
        val uri = result?.data?.data
        if (result?.resultCode != Activity.RESULT_OK || uri == null) invoke.resolve(cancelled())
        else Thread {
          try {
            invoke.resolve(opened(uri))
          } catch (e: Throwable) {
            invoke.reject(e.message ?: e.toString())
          }
        }.start()
      }
    }
  }

  /** "Choose a folder": the system's folder picker; the folder's name for the dialog's message. */
  @Command
  fun saveFolder(invoke: Invoke) {
    activity.runOnUiThread {
      (activity as MainActivity).launchActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)) { result ->
        val tree = result?.data?.data
        if (result?.resultCode != Activity.RESULT_OK || tree == null) invoke.resolve(cancelled())
        else Thread {
          try {
            val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
            invoke.resolve(JSObject().apply {
              put("tree", tree.toString())
              put("folder", displayName(doc))
            })
          } catch (e: Throwable) {
            invoke.reject(e.message ?: e.toString())
          }
        }.start()
      }
    }
  }

  /** A new file in the folder `saveFolder` gave (Android adds " (1)" if the name is taken). */
  @Command
  fun saveCreateIn(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    background(invoke) {
      val tree = Uri.parse(args.tree)
      val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
      val uri = DocumentsContract.createDocument(activity.contentResolver, parent, args.mime, args.name)
        ?: throw IllegalStateException("The file could not be made in that folder.")
      opened(uri)
    }
  }

  /** Remove a file an export did not finish. */
  @Command
  fun saveDelete(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    background(invoke) {
      try {
        DocumentsContract.deleteDocument(activity.contentResolver, Uri.parse(args.uri))
      } catch (_: Exception) {
      }
      JSObject()
    }
  }

  /** A file of the app's (the activity log) to Android's share sheet: Files, Drive, mail... */
  @Command
  fun shareFile(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", File(args.path))
    val send = Intent(Intent.ACTION_SEND)
      .setType(args.mime)
      .putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    activity.runOnUiThread {
      // Not Toolshed itself, which takes in audio and links.
      val chooser = Intent.createChooser(send, args.title)
        .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(activity, MainActivity::class.java)))
      activity.startActivity(chooser)
      invoke.resolve(JSObject())
    }
  }

  companion object {
    @Volatile private var ready = false
  }
}
