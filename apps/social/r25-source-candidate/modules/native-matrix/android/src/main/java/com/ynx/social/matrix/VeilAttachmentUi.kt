package com.ynx.social.matrix

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** Concrete OS boundary, supplied only by this actual Expo module. No JS URI,
 * global picker callback, persistent URI grant or authorization provider. */
internal class VeilAttachmentUi(private val context: Context, private val activity: () -> Activity?) {
    data class Selected(val name: String, val mime: String, val clear: ByteArray)
    private class Pick(val activity: Activity, val stamp: VeilAttachmentUiLifetime.Token) { val result = CompletableFuture<Uri?>() }
    private val gate = Any()
    private val lifetime = VeilAttachmentUiLifetime(gate)
    private val main = Handler(Looper.getMainLooper())
    private var pending: Pick? = null
    private var closed = false
    private var cleanupFailure: Throwable? = null
    private val shown = mutableListOf<Uri>()
    private enum class Cleanup { SELECTED, IN_PROGRESS, UNKNOWN }
    // Keep the original URI and first failure. A returned revoke call is only
    // an observed return, not proof that Android physically removed a grant.
    private val cleanup = linkedMapOf<Uri, Cleanup>()
    private var cleanupReturned = false
    fun cleanupObservation(): String = synchronized(gate) {
        when {
            cleanup.values.any { it == Cleanup.UNKNOWN } -> "UNKNOWN"
            cleanup.values.any { it == Cleanup.SELECTED || it == Cleanup.IN_PROGRESS } -> "PENDING"
            cleanup.isEmpty() && !cleanupReturned -> "NONE"
            else -> "RETURNED"
        }
    }
    fun available(): Boolean = synchronized(gate) { !closed && activity()?.isFinishing == false }
    fun canShow(): Boolean = synchronized(gate) { !closed && cleanupFailure == null && activity()?.isFinishing == false }
    fun choose(guard: () -> Unit): Selected? {
        check(Looper.myLooper() != Looper.getMainLooper())
        guard()
        val original = synchronized(gate) {
            check(!closed && pending == null)
            checkNotNull(activity()).let { Pick(it, lifetime.capture(it)) }.also { pending = it }
        }
        val selectionCurrent = {
            lifetime.current(original.stamp, activity()) { check(!closed && pending === original) }
            guard()
        }
        try {
            check(main.post {
                try {
                    lifetime.current(original.stamp, activity()) {
                        check(!closed && pending === original)
                        original.activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE); type = "*/*"
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }, REQUEST)
                    }
                } catch (failure: Throwable) { original.result.completeExceptionally(failure) }
            }) { "VEIL_ATTACHMENT_PICKER_DISPATCH_NOT_ACCEPTED" }
            val uri = original.result.get(120, TimeUnit.SECONDS) ?: return null
            selectionCurrent()
            require(uri.scheme == "content")
            val resolver = context.contentResolver
            var name = "attachment"
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex)
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) require(cursor.getLong(sizeIndex) in 1..VeilSourceAttachmentCrypto.MAX_CLEAR.toLong())
                }
            }
            val baseName = name.substringAfterLast('/').substringAfterLast('\\')
            var index = 0
            while (index < baseName.length) {
                val unit = baseName[index]
                if (unit.isHighSurrogate()) {
                    require(index + 1 < baseName.length && baseName[index + 1].isLowSurrogate()) { "VEIL_ATTACHMENT_NAME_INVALID" }
                    index += 2
                } else {
                    require(!unit.isLowSurrogate()) { "VEIL_ATTACHMENT_NAME_INVALID" }
                    index++
                }
            }
            val filtered = baseName.filter { it.code >= 32 && it.code != 127 }
            var end = minOf(filtered.length, 255)
            if (end < filtered.length && end > 0 && filtered[end - 1].isHighSurrogate()) end--
            name = filtered.substring(0, end).ifBlank { "attachment" }
            val mime = resolver.getType(uri)?.takeIf { it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) && it.length <= 255 } ?: "application/octet-stream"
            val buffer = ByteArray(65536)
            val output = object : ByteArrayOutputStream() {
                @Synchronized override fun write(value: ByteArray, offset: Int, length: Int) {
                    val previous = buf
                    super.write(value, offset, length)
                    if (previous !== buf) previous.fill(0)
                }
                fun wipe() { buf.fill(0); reset() }
            }
            try {
                checkNotNull(resolver.openInputStream(uri)).use { input ->
                    var zeroReads = 0
                    while (true) {
                        selectionCurrent()
                        val count = input.read(buffer)
                        if (count < 0) break
                        if (count == 0) {
                            check(++zeroReads < 8) { "VEIL_ATTACHMENT_PROVIDER_NO_PROGRESS" }
                            continue
                        }
                        zeroReads = 0
                        require(output.size().toLong() + count <= VeilSourceAttachmentCrypto.MAX_CLEAR)
                        output.write(buffer, 0, count)
                    }
                }
                val bytes = output.toByteArray()
                try { require(bytes.isNotEmpty()); selectionCurrent(); return Selected(name, mime, bytes) }
                catch (failure: Throwable) { bytes.fill(0); throw failure }
            } finally { buffer.fill(0); output.wipe() }
        } finally {
            synchronized(gate) { if (pending === original) pending = null }
            original.result.completeExceptionally(IllegalStateException("VEIL_ATTACHMENT_PICKER_RESULT_UNRESOLVED")) // late result has no remaining recipient
        }
    }
    fun onActivityResult(owner: Activity, request: Int, result: Int, data: Intent?) {
        if (request != REQUEST) return
        val original = synchronized(gate) { pending?.takeIf { !closed && it.activity === owner } } ?: return
        try {
            lifetime.current(original.stamp, owner) {
                if (pending === original) when (result) {
                    Activity.RESULT_CANCELED -> original.result.complete(null)
                    Activity.RESULT_OK -> {
                        val uri = data?.data
                        if (uri == null) original.result.completeExceptionally(IllegalStateException("VEIL_ATTACHMENT_PICKER_RESULT_UNRESOLVED"))
                        else original.result.complete(uri)
                    }
                    else -> original.result.completeExceptionally(IllegalStateException("VEIL_ATTACHMENT_PICKER_RESULT_UNRESOLVED"))
                }
            }
        } catch (failure: IllegalStateException) { original.result.completeExceptionally(failure) }
    }
    fun show(name: String, mime: String, clear: ByteArray, guard: () -> Unit) {
        guard()
        val stamp = synchronized(gate) { check(!closed); lifetime.capture(checkNotNull(activity())) }
        val selected = lifetime.current(stamp, activity()) {
            check(!closed && cleanupFailure == null) { "VEIL_ATTACHMENT_CLEANUP_UNKNOWN" }
            VeilAuthenticatedAttachmentProvider.publish(context, clear, name, mime).also {
                shown.add(it); cleanup[it] = Cleanup.SELECTED
            }
        }
        try {
            guard()
            val done = CompletableFuture<Unit>()
            check(main.post {
                try {
                    lifetime.current(stamp, activity()) {
                        check(!closed && selected in shown)
                        (stamp.activity as Activity).startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(selected, mime); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            clipData = android.content.ClipData.newRawUri(name, selected)
                        }, name))
                    }
                    done.complete(Unit)
                } catch (failure: Throwable) { done.completeExceptionally(failure) }
            }) { "VEIL_ATTACHMENT_VIEW_DISPATCH_NOT_ACCEPTED" }
            done.get(30, TimeUnit.SECONDS)
            lifetime.current(stamp, activity()) { check(!closed && selected in shown) }
            guard()
            check(main.postDelayed({
                try { erase(selected) } catch (failure: Throwable) { synchronized(gate) { if (cleanupFailure == null) cleanupFailure = failure } }
            }, 120000)) { "VEIL_ATTACHMENT_CLEANUP_SCHEDULE_NOT_ACCEPTED" }
        } catch (failure: Throwable) {
            try { erase(selected) } catch (cleanup: Throwable) { failure.addSuppressed(cleanup) }
            throw failure
        }
    }
    private fun erase(uri: Uri) {
        val chosen = synchronized(gate) {
            if (cleanup[uri] != Cleanup.SELECTED) false else {
                cleanup[uri] = Cleanup.IN_PROGRESS; shown.remove(uri); true
            }
        }
        if (!chosen) return
        var first: Throwable? = null
        try { context.revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        catch (failure: Throwable) { first = failure }
        try { VeilAuthenticatedAttachmentProvider.erase(uri) }
        catch (failure: Throwable) {
            if (first == null) first = failure else if (first !== failure) first.addSuppressed(failure)
        }
        synchronized(gate) {
            if (first == null) { cleanup.remove(uri); cleanupReturned = true }
            else { cleanup[uri] = Cleanup.UNKNOWN; if (cleanupFailure == null) cleanupFailure = first }
        }
        first?.let { throw it }
    }
    fun onActivityDestroyed() = invalidate()
    fun invalidate() = invalidate(false)
    fun close() = invalidate(true)
    private fun invalidate(closing: Boolean) {
        val entries = synchronized(gate) {
            if (closing) { closed = true; lifetime.close() } else lifetime.invalidate()
            pending?.result?.completeExceptionally(IllegalStateException("VEIL_ATTACHMENT_PICKER_RESULT_UNRESOLVED")); pending = null
            shown.toList()
        }
        entries.forEach { uri ->
            try { erase(uri) } catch (failure: Throwable) { synchronized(gate) { if (cleanupFailure == null) cleanupFailure = failure } }
        }
    }
    companion object { private const val REQUEST = 0x5941 }
}
