package dev.musicencoder.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner

/**
 * Keeps a separation going with the screen off or another app in front: a foreground service
 * with the run's progress in its notification. The work itself runs in the Rust core; this
 * only reads its percent (and hands it the phone's thermal headroom) every two seconds.
 */
class SeparationService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var title = ""
  private var wake: PowerManager.WakeLock? = null
  private var seen = false
  private var idle = 0
  private var shown = -1
  private val tick = Runnable { poll() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    title = intent?.getStringExtra("title") ?: ""
    Notices.channels(this)
    val n = progress(0)
    when {
      Build.VERSION.SDK_INT >= 35 -> startForeground(Notices.SEPARATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING)
      Build.VERSION.SDK_INT >= 29 -> startForeground(Notices.SEPARATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else -> startForeground(Notices.SEPARATION, n)
    }
    if (wake == null) {
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toolshed:separation").apply { acquire(3 * 3600 * 1000L) }
    }
    seen = false
    idle = 0
    main.removeCallbacks(tick)
    main.post(tick)
    return START_NOT_STICKY
  }

  private fun poll() {
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val headroom = if (Build.VERSION.SDK_INT >= 30) pm.getThermalHeadroom(10) else 0f
    val pct = RustBridge.pollRun(headroom)
    if (pct < 0) {
      // Not started yet (the page asks right after this), or over.
      if (seen || ++idle > 10) return finish()
    } else {
      seen = true
      if (pct != shown) {
        shown = pct
        getSystemService(NotificationManager::class.java).notify(Notices.SEPARATION, progress(pct))
      }
    }
    main.postDelayed(tick, 2000)
  }

  private fun finish() {
    main.removeCallbacks(tick)
    stopForeground(STOP_FOREGROUND_REMOVE)
    // Ready while the app is out of sight: say so once.
    val visible = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    if (seen && !visible && RustBridge.lastRunOutcome() == 1) {
      val n = Notification.Builder(this, Notices.CHANNEL_DONE)
        .setSmallIcon(R.drawable.ic_stat_toolshed)
        .setContentTitle(title)
        .setContentText("Parts ready")
        .setContentIntent(Notices.openApp(this))
        .setAutoCancel(true)
        .build()
      getSystemService(NotificationManager::class.java).notify(Notices.DONE, n)
    }
    stopSelf()
  }

  private fun progress(pct: Int): Notification =
    Notification.Builder(this, Notices.CHANNEL_WORK)
      .setSmallIcon(R.drawable.ic_stat_toolshed)
      .setContentTitle(title)
      .setContentText("Separating, $pct%")
      .setProgress(100, pct, false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(Notices.openApp(this))
      .build()

  override fun onDestroy() {
    main.removeCallbacks(tick)
    wake?.let { if (it.isHeld) it.release() }
    wake = null
    super.onDestroy()
  }
}

/** The app's notification channels and ids. */
object Notices {
  const val CHANNEL_WORK = "separation"
  const val CHANNEL_DONE = "ready"
  const val CHANNEL_PLAYER = "player"
  const val SEPARATION = 1
  const val DONE = 2
  const val PLAYER = 3

  fun channels(context: Context) {
    val nm = context.getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel(CHANNEL_WORK, "Separation", NotificationManager.IMPORTANCE_LOW))
    nm.createNotificationChannel(NotificationChannel(CHANNEL_DONE, "Parts ready", NotificationManager.IMPORTANCE_DEFAULT))
    nm.createNotificationChannel(NotificationChannel(CHANNEL_PLAYER, "Player", NotificationManager.IMPORTANCE_LOW))
  }

  fun openApp(context: Context): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }
}
