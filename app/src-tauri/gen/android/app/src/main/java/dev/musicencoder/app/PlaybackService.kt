package dev.musicencoder.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.content.ContextCompat

/**
 * The track in the player, outside the app: lock-screen and notification controls (a media
 * session), playback kept going with the screen off (a foreground service while it plays),
 * a pause when headphones come out or another app takes the sound. The sound itself is the
 * Rust core's; this reads its state twice a second and sends it the buttons.
 */
class PlaybackService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private lateinit var session: MediaSession
  private lateinit var audio: AudioManager
  private var focus: AudioFocusRequest? = null
  private var title = ""
  private var playing = false
  private var foreground = false
  private var lastPosition = -1L
  private val tick = Runnable { poll() }

  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) RustBridge.playerCommand(2)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    Notices.channels(this)
    audio = getSystemService(AudioManager::class.java)
    session = MediaSession(this, "Toolshed").apply {
      setCallback(object : MediaSession.Callback() {
        override fun onPlay() = RustBridge.playerCommand(1)
        override fun onPause() = RustBridge.playerCommand(2)
        override fun onStop() = RustBridge.playerCommand(2)
        override fun onSeekTo(pos: Long) = RustBridge.playerSeekMs(pos)
        override fun onSkipToPrevious() = RustBridge.playerCommand(4)
      })
      setSessionActivity(Notices.openApp(this@PlaybackService))
      isActive = true
    }
    ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_TOGGLE -> RustBridge.playerCommand(3)
      else -> {
        title = intent?.getStringExtra("title") ?: title
        session.setMetadata(
          MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, RustBridge.playerDurationMs())
            .build()
        )
        // Started from the app in front: foreground at once, as Android requires.
        goForeground()
      }
    }
    main.removeCallbacks(tick)
    main.post(tick)
    return START_NOT_STICKY
  }

  private fun poll() {
    val state = RustBridge.playerState()
    if (state < 0) {
      stopSelf()
      return
    }
    val nowPlaying = state and 1L == 1L
    val position = state / 2
    if (nowPlaying != playing || kotlin.math.abs(position - lastPosition) > 1500 || nowPlaying) {
      if (nowPlaying != playing) {
        playing = nowPlaying
        if (playing) {
          takeFocus()
          goForeground()
        } else {
          // Paused: the notification stays and can be swiped away; the process may sleep.
          stopForeground(STOP_FOREGROUND_DETACH)
          foreground = false
          getSystemService(NotificationManager::class.java).notify(Notices.PLAYER, notification())
        }
      }
      lastPosition = position
      session.setPlaybackState(
        PlaybackState.Builder()
          .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_SKIP_TO_PREVIOUS)
          .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, position, if (playing) 1f else 0f)
          .build()
      )
    }
    main.postDelayed(tick, if (playing) 1000 else 500)
  }

  private fun goForeground() {
    val n = notification()
    if (Build.VERSION.SDK_INT >= 29) startForeground(Notices.PLAYER, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    else startForeground(Notices.PLAYER, n)
    foreground = true
  }

  private fun takeFocus() {
    if (focus != null) return
    val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
      .setOnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
          RustBridge.playerCommand(2)
          if (change == AudioManager.AUDIOFOCUS_LOSS) dropFocus()
        }
      }
      .build()
    audio.requestAudioFocus(req)
    focus = req
  }

  private fun dropFocus() {
    focus?.let { audio.abandonAudioFocusRequest(it) }
    focus = null
  }

  private fun notification(): Notification {
    val toggle = PendingIntent.getService(
      this, 1, Intent(this, PlaybackService::class.java).setAction(ACTION_TOGGLE),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val action = Notification.Action.Builder(
      android.graphics.drawable.Icon.createWithResource(this, if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play),
      if (playing) "Pause" else "Play", toggle,
    ).build()
    return Notification.Builder(this, Notices.CHANNEL_PLAYER)
      .setSmallIcon(R.drawable.ic_stat_toolshed)
      .setContentTitle(title)
      .setContentIntent(Notices.openApp(this))
      .addAction(action)
      .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0))
      .setOngoing(playing)
      .build()
  }

  override fun onDestroy() {
    main.removeCallbacks(tick)
    unregisterReceiver(noisy)
    dropFocus()
    session.release()
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  companion object {
    const val ACTION_TOGGLE = "dev.musicencoder.app.TOGGLE"
  }
}
