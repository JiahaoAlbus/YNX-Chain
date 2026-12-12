package com.ynx.social.matrix

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID

/** Authenticated application content inside the ordinary new-core ratchet.
 * Never an outer transport envelope, Source proof, key derivation or JS DTO. */
internal object VeilSourceAttachmentContent {
    const val VERSION = "ynx.social.attachment/v1"
    private const val MAGIC = 0x59415431
    private const val MAX_MEDIA = 2048
    private val mediaPattern = Regex("mxc://([A-Za-z0-9.\\[\\]:-]+)/([A-Za-z0-9_-]+)")

    // One attachment locator contract for the descriptor, upload and download.
    // Both components become path segments on the configured homeserver.
    fun mediaParts(value: String): Pair<String, String> {
        require(value.length <= MAX_MEDIA)
        val match = requireNotNull(mediaPattern.matchEntire(value)) { "VEIL_MATRIX_MEDIA_INVALID" }
        val server = match.groupValues[1]
        require(server != "." && server != "..") // HttpUrl would normalize these away.
        return server to match.groupValues[2]
    }

    private val b64 = Base64.getEncoder()
    fun hash(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    fun unbase64(value: String, maximum: Int): ByteArray {
        require(value.length <= ((maximum + 2) / 3) * 4)
        val data = Base64.getDecoder().decode(value)
        try { require(data.size <= maximum && b64.encodeToString(data) == value); return data }
        catch (failure: Throwable) { data.fill(0); throw failure }
    }
    fun base64(value: ByteArray): String = b64.encodeToString(value)
    fun uuid(value: String) { val id = UUID.fromString(value); require(id.toString() == value && id.version() == 4 && id.variant() == 2) }
    private fun utf8(value: String, maximum: Int): ByteArray {
        require(value.isNotBlank() && value.length <= maximum && value.none { it.code < 32 || it.code == 127 })
        val bytes = Charsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).encode(java.nio.CharBuffer.wrap(value))
        return ByteArray(bytes.remaining()).also { bytes.get(it) }
    }
    class Descriptor(val id: String, val room: String, val sender: String, val recipient: String,
        val name: String, val mime: String, val media: String, val clearSize: Int, val wireSize: Int,
        val clearSha: String, val wireSha: String, private val key: ByteArray) : AutoCloseable {
        init {
            uuid(id); require(clearSize in 1..VeilSourceAttachmentCrypto.MAX_CLEAR &&
                wireSize == 35 + clearSize + ((clearSize + 65535) / 65536) * 21 && key.size == 32)
            require(room.startsWith("!") && sender.startsWith("@") && recipient.startsWith("@") && sender != recipient)
            listOf(room, sender, recipient).forEach { utf8(it, 256).fill(0) }
            utf8(name, 255).fill(0); require('/' !in name && '\\' !in name)
            require(mime.length <= 255 && mime.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")))
            if (media.isNotEmpty()) mediaParts(media)
            require(clearSha.matches(Regex("[0-9a-f]{64}")) && wireSha.matches(Regex("[0-9a-f]{64}")))
        }
        private var closed = false
        @Synchronized private fun checkOpen() { check(!closed) { "VEIL_ATTACHMENT_DESCRIPTOR_CLOSED" } }
        @Synchronized private fun copyKey(): ByteArray { checkOpen(); return key.copyOf() }

        fun aad(): ByteArray {
            val out = ByteArrayOutputStream()
            DataOutputStream(out).use { data ->
                for (field in listOf("YNX/VEIL/attachment-aad/v2", id, room, sender, recipient, name, mime, clearSha)) {
                    val bytes = utf8(field, 512); data.writeInt(bytes.size); data.write(bytes); bytes.fill(0)
                }
                data.writeInt(clearSize)
            }
            return out.toByteArray().also { require(it.size in 1..4096) }
        }
        @Synchronized fun encoded(requireMedia: Boolean = true): String {
            checkOpen()
            require(!requireMedia || media.isNotEmpty())
            val out = ByteArrayOutputStream()
            DataOutputStream(out).use { data ->
                data.writeInt(MAGIC)
                for (field in listOf(id, room, sender, recipient, name, mime, media, clearSha, wireSha)) {
                    val bytes = field.toByteArray(Charsets.UTF_8); data.writeInt(bytes.size); data.write(bytes); bytes.fill(0)
                }
                data.writeInt(clearSize); data.writeInt(wireSize)
            }
            // Keep the key out of the growable stream's backing array.
            require(out.size() + key.size <= 8192)
            val bytes = ByteBuffer.allocate(out.size() + key.size).put(out.toByteArray()).put(key).array()
            try { return base64(bytes) } finally { bytes.fill(0) }
        }
        @Synchronized private fun derived(locator: String, digest: String): Descriptor {
            val copy = copyKey()
            try { return Descriptor(id, room, sender, recipient, name, mime, locator, clearSize, wireSize, clearSha, digest, copy) }
            catch (failure: Throwable) { copy.fill(0); throw failure }
        }
        fun withWireSha(value: String) = derived(media, value)
        fun withMedia(value: String) = derived(value, wireSha)

        // Never hold the descriptor monitor across a caller or JNI callback.
        // A concurrent close must not zero the key being used by the primitive.
        private fun transform(body: ByteArray, opening: Boolean, guard: () -> Unit): ByteArray {
            val copy = copyKey()
            try {
                val context = aad()
                try {
                    val current = { checkOpen(); guard(); checkOpen() }
                    return if (opening) VeilSourceAttachmentCrypto.open(copy, context, body, current)
                        else VeilSourceAttachmentCrypto.seal(copy, context, body, current)
                } finally { context.fill(0) }
            } finally { copy.fill(0) }
        }
        fun seal(clear: ByteArray, guard: () -> Unit): ByteArray {
            require(clear.size == clearSize && hash(clear) == clearSha)
            return transform(clear, false, guard)
        }
        fun open(wire: ByteArray, guard: () -> Unit): ByteArray {
            require(wire.size == wireSize && hash(wire) == wireSha)
            val clear = transform(wire, true, guard)
            try { require(clear.size == clearSize && hash(clear) == clearSha); checkOpen(); return clear }
            catch (failure: Throwable) { clear.fill(0); throw failure }
        }
        fun matches(route: VeilMatrixProductBinding.Route, logicalId: String, incoming: Boolean) {
            require(id == logicalId && room == route.roomId && sender == if (incoming) route.remoteSender else route.localSender)
            require(recipient == if (incoming) route.localSender else route.remoteSender)
        }
        @Synchronized override fun close() { closed = true; key.fill(0) }
    }
    fun decode(value: String, requireMedia: Boolean = true): Descriptor {
        val bytes = unbase64(value, 8192)
        var key: ByteArray? = null
        try {
            val b = ByteBuffer.wrap(bytes); require(b.int == MAGIC)
            val fields = (0 until 9).map { index ->
                val n = b.int; require(n in 0..if (index == 6) MAX_MEDIA else 1024); require(n <= b.remaining())
                val field = ByteArray(n); b.get(field)
                try { Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(field)).toString() }
                finally { field.fill(0) }
            }
            val clear = b.int; val wire = b.int; require(b.remaining() == 32)
            val secret = ByteArray(32); key = secret; b.get(secret)
            val descriptor = Descriptor(fields[0], fields[1], fields[2], fields[3], fields[4], fields[5], fields[6], clear, wire, fields[7], fields[8], secret)
            require(!requireMedia || descriptor.media.isNotEmpty()); key = null; return descriptor
        } finally { key?.fill(0); bytes.fill(0) }
    }
    fun message(body: String, descriptor: Descriptor): ByteArray {
        require(body.length <= 16000 && body.none { it.code in 0..8 || it.code in 11..12 || it.code in 14..31 || it.code == 127 })
        val text = "{\"version\":" + org.json.JSONObject.quote(VERSION) + ",\"body\":" + org.json.JSONObject.quote(body) +
            ",\"replyToMessageId\":null,\"attachment\":" + org.json.JSONObject.quote(descriptor.encoded()) + "}"
        return text.toByteArray(Charsets.UTF_8).also { require(it.size <= 65536) }
    }
}
