package com.ynxweb4.cloud

import android.content.ContentProvider
import android.content.ContentValues
import android.content.ClipData
import android.content.Intent
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.os.Handler
import android.os.Looper
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import java.io.FileNotFoundException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

// Candidate: process-local snapshots only. Process death or expiry refuses new opens.
private object ControlledShareStore {
  private const val MAX_BYTES = 8 * 1024 * 1024
  private const val TTL_MS = 60_000L
  private data class Entry(val bytes: ByteArray, val deadline: Long, val name: String)
  private val entries = mutableMapOf<String, Entry>()
  @Synchronized fun put(encoded: String, expected: String, name: String): String {
    require(encoded.length <= ((MAX_BYTES + 2) / 3) * 4 && expected.matches(Regex("^[0-9a-f]{128}$")))
    val bytes = Base64.decode(encoded, Base64.NO_WRAP)
    require(bytes.size <= MAX_BYTES && Base64.encodeToString(bytes, Base64.NO_WRAP) == encoded)
    val hash = MessageDigest.getInstance("SHA-512").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    require(MessageDigest.isEqual(hash.toByteArray(Charsets.US_ASCII), expected.toByteArray(Charsets.US_ASCII)))
    val now = SystemClock.elapsedRealtime(); entries.entries.removeAll { it.value.deadline <= now }
    require(entries.isEmpty()) // one live snapshot; no unbounded accumulation
    val id = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 255) }
    entries[id] = Entry(bytes.clone(), now + TTL_MS, name)
    Handler(Looper.getMainLooper()).postDelayed({ discard(id) }, TTL_MS)
    return id
  }
  @Synchronized fun get(id: String): Pair<ByteArray, String>? {
    val entry = entries[id] ?: return null
    if (SystemClock.elapsedRealtime() >= entry.deadline) { entries.remove(id); return null }
    return Pair(entry.bytes.clone(), entry.name)
  }
  @Synchronized fun describe(id: String): Pair<Int, String>? {
    val entry = entries[id] ?: return null
    if (SystemClock.elapsedRealtime() >= entry.deadline) { entries.remove(id); return null }
    return Pair(entry.bytes.size, entry.name)
  }
  @Synchronized fun discard(id: String) { entries.remove(id) }
}

class CloudControlledShareProvider : ContentProvider() {
  private val executor = ThreadPoolExecutor(1, 2, 30, TimeUnit.SECONDS, ArrayBlockingQueue(2), ThreadPoolExecutor.AbortPolicy())
  override fun onCreate() = true
  private fun token(uri: Uri): String {
    if (uri.scheme != "content" || uri.authority != context?.packageName + ".cloud.controlledshare" || uri.pathSegments.size != 1) throw FileNotFoundException()
    val id = uri.lastPathSegment ?: throw FileNotFoundException()
    if (!id.matches(Regex("^[0-9a-f]{64}$"))) throw FileNotFoundException()
    return id
  }
  override fun getType(uri: Uri): String { ControlledShareStore.describe(token(uri)) ?: throw FileNotFoundException(); return "application/octet-stream" }
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
    val (size, name) = ControlledShareStore.describe(token(uri)) ?: throw FileNotFoundException(); val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    return MatrixCursor(columns).apply { addRow(columns.map { when (it) { OpenableColumns.DISPLAY_NAME -> name; OpenableColumns.SIZE -> size.toLong(); else -> null } }) }
  }
  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") throw FileNotFoundException()
    val bytes = ControlledShareStore.get(token(uri))?.first ?: throw FileNotFoundException()
    val pipe = ParcelFileDescriptor.createReliablePipe()
    try { executor.execute { try { val out = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]); out.write(bytes); out.close() } catch (_: Exception) { try { pipe[1].closeWithError("share unavailable") } catch (_: Exception) {} } } }
    catch (e: Exception) { pipe[0].close(); pipe[1].close(); throw FileNotFoundException() }
    return pipe[0]
  }
  override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}

class CloudControlledSharePackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(CloudControlledShare(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<in Nothing, in Nothing>> = emptyList()
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == "YNXCloudControlledShare") CloudControlledShare(reactContext) else null
}
class CloudControlledShare(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "YNXCloudControlledShare"
  @ReactMethod fun share(encoded: String, sha512: String, name: String, promise: Promise) {
    var id: String? = null
    try {
      require(name.matches(Regex("^[A-Za-z0-9._-]{1,96}$")))
      val activity = context.currentActivity ?: throw IllegalStateException("Activity unavailable")
      val token = ControlledShareStore.put(encoded, sha512, name); id = token
      val uri = Uri.Builder().scheme("content").authority(context.packageName + ".cloud.controlledshare").appendPath(token).build()
      val intent = Intent(Intent.ACTION_SEND).setType("application/octet-stream").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      intent.clipData = ClipData.newRawUri(name, uri)
      activity.runOnUiThread { try {
        if (!CloudShareActivityGuard.permits(context.currentActivity === activity, activity.isFinishing, Build.VERSION.SDK_INT >= 17 && activity.isDestroyed, ControlledShareStore.describe(token) != null)) throw IllegalStateException("Share unavailable")
        activity.startActivity(Intent.createChooser(intent, "Share verified file")); promise.resolve(null)
      } catch (_: Exception) { ControlledShareStore.discard(token); promise.reject("SHARE_UNAVAILABLE", "Share unavailable") } }
    } catch (_: Exception) { id?.let { ControlledShareStore.discard(it) }; promise.reject("SHARE_UNAVAILABLE", "Share unavailable") }
  }
}
