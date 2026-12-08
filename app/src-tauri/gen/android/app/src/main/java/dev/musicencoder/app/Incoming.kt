package dev.musicencoder.app

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Files that come in, copied into the app's cache for the Rust core to read. */
object Incoming {
  class Received(val path: String, val name: String)

  /** What the Rust core decodes itself (symphonia); anything else Android decodes first. */
  private val READ_BY_RUST = setOf(
    MediaFormat.MIMETYPE_AUDIO_AAC, MediaFormat.MIMETYPE_AUDIO_MPEG, MediaFormat.MIMETYPE_AUDIO_FLAC,
    MediaFormat.MIMETYPE_AUDIO_VORBIS, MediaFormat.MIMETYPE_AUDIO_RAW, "audio/alac",
  )

  fun receive(context: Context, uri: Uri): Received {
    val dir = File(context.cacheDir, "incoming").apply { mkdirs() }
    // Files of runs that never started (the app was closed in between) go after a day.
    dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 24 * 3600 * 1000L }?.forEach { it.deleteRecursively() }
    val name = displayName(context, uri)
    // A folder per file, so the file keeps its own name: it is the track's name, as on the desktop.
    val dest = File(File(dir, System.currentTimeMillis().toString()).apply { mkdirs() }, safe(name))
    val input = context.contentResolver.openInputStream(uri) ?: throw IllegalStateException("The file could not be opened.")
    input.use { i -> dest.outputStream().use { o -> i.copyTo(o, 1 shl 16) } }
    return Received(readable(dest).path, name.substringBeforeLast('.', name))
  }

  /**
   * `file` itself when the Rust core reads it, else a WAV decoded by the phone next to it (Opus,
   * Seal's usual download and YouTube's usual audio, and the rest); the original is deleted.
   */
  fun readable(file: File): File {
    val mime = audioMime(file)
    if (mime == null || mime in READ_BY_RUST) return file
    val wav = File(file.parentFile, "${file.name}.wav")
    try {
      toWav(file, wav)
    } finally {
      file.delete()
    }
    return wav
  }

  private fun displayName(context: Context, uri: Uri): String {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0)?.let { if (it.isNotBlank()) return it }
    }
    return uri.lastPathSegment?.substringAfterLast('/') ?: "track"
  }

  private fun safe(name: String): String = name.replace(Regex("[^A-Za-z0-9._ -]"), "_").take(80)

  private fun audioTrack(ex: MediaExtractor): Int =
    (0 until ex.trackCount).firstOrNull { ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true } ?: -1

  /** The first audio track's type, or null when Android cannot read the file either. */
  private fun audioMime(file: File): String? {
    val ex = MediaExtractor()
    return try {
      ex.setDataSource(file.path)
      val t = audioTrack(ex)
      if (t < 0) null else ex.getTrackFormat(t).getString(MediaFormat.KEY_MIME)
    } catch (e: Exception) {
      null
    } finally {
      ex.release()
    }
  }

  /** Decode the first audio track to 16-bit WAV with MediaCodec. */
  fun toWav(src: File, dest: File) {
    val ex = MediaExtractor()
    ex.setDataSource(src.path)
    val track = audioTrack(ex)
    if (track < 0) throw IllegalStateException("The file has no sound.")
    ex.selectTrack(track)
    val format = ex.getTrackFormat(track)
    val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
    codec.configure(format, null, null, 0)
    codec.start()
    var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    var float = false
    val out = RandomAccessFile(dest, "rw")
    out.setLength(0)
    out.write(ByteArray(44))
    var bytes = 0L
    val info = MediaCodec.BufferInfo()
    var inputDone = false
    try {
      while (true) {
        if (!inputDone) {
          val i = codec.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buf = codec.getInputBuffer(i)!!
            val n = ex.readSampleData(buf, 0)
            if (n < 0) {
              codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
              ex.advance()
            }
          }
        }
        val o = codec.dequeueOutputBuffer(info, 10_000)
        if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val f = codec.outputFormat
          rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          float = Build.VERSION.SDK_INT >= 24 && f.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
            f.getInteger(MediaFormat.KEY_PCM_ENCODING) == android.media.AudioFormat.ENCODING_PCM_FLOAT
        } else if (o >= 0) {
          val buf = codec.getOutputBuffer(o)!!
          buf.position(info.offset)
          buf.limit(info.offset + info.size)
          val chunk = if (float) floatTo16(buf) else ByteArray(info.size).also { buf.get(it) }
          out.write(chunk)
          bytes += chunk.size
          codec.releaseOutputBuffer(o, false)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
        }
      }
      out.seek(0)
      out.write(wavHeader(bytes, rate, channels))
    } finally {
      out.close()
      codec.stop()
      codec.release()
      ex.release()
    }
  }

  private fun floatTo16(buf: ByteBuffer): ByteArray {
    val f = buf.order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
    val out = ByteBuffer.allocate(f.remaining() * 2).order(ByteOrder.LITTLE_ENDIAN)
    while (f.hasRemaining()) out.putShort((f.get().coerceIn(-1f, 1f) * 32767f).toInt().toShort())
    return out.array()
  }

  private fun wavHeader(dataBytes: Long, rate: Int, channels: Int): ByteArray {
    val b = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    b.put("RIFF".toByteArray()).putInt((36 + dataBytes).toInt()).put("WAVE".toByteArray())
    b.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(channels.toShort())
    b.putInt(rate).putInt(rate * channels * 2).putShort((channels * 2).toShort()).putShort(16)
    b.put("data".toByteArray()).putInt(dataBytes.toInt())
    return b.array()
  }
}
