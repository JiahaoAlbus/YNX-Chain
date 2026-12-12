package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Actual same-source Rust JNI + statically linked admitted sodium1.0.22 on
 * the host JVM. Not Android linkage, Source authorization or device acceptance. */
class VeilSourceAttachmentCryptoTest {
    companion object { init {
        val path = checkNotNull(System.getProperty("ynx.attachment.primitive.host")) { "Actual host JNI input required" }
        val expected = checkNotNull(System.getProperty("ynx.attachment.primitive.host.sha256")) { "Actual host JNI digest required" }
        require(expected.matches(Regex("[0-9a-f]{64}")))
        val file = java.io.File(path)
        require(file.isAbsolute && file.isFile && !java.nio.file.Files.isSymbolicLink(file.toPath()) && file.length() in 1..134217728L)
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input -> val buffer = ByteArray(65536); while (true) { val n = input.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) } }
        require(digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) } == expected) { "Actual host JNI bytes changed" }
        System.load(path)
    } }
    private val aad = "PUBLIC route/account-bound AAD".toByteArray()
    private fun failure(block: () -> Unit): Throwable { try { block() } catch (failure: Throwable) { return failure }; throw AssertionError("Expected refusal") }
    @Test fun actualJniRequiresAdmittedSodiumAndGeneratesIndependentKeys() {
        assertTrue(VeilSourceAttachmentCrypto.available())
        val a = VeilSourceAttachmentCrypto.key {}; val b = VeilSourceAttachmentCrypto.key {}
        try { assertEquals(32, a.size); assertFalse(a.contentEquals(b)); assertFalse(a.contentEquals(ByteArray(32))) }
        finally { a.fill(0); b.fill(0) }
    }
    @Test fun actualSecretstreamRoundtripsChunkBoundaries() {
        val key = VeilSourceAttachmentCrypto.key {}
        try {
            for (size in listOf(1, 65535, 65536, 65537, 1048577)) {
                val clear = ByteArray(size) { (it * 13).toByte() }
                val wire = VeilSourceAttachmentCrypto.seal(key, aad, clear) {}
                val opened = VeilSourceAttachmentCrypto.open(key, aad, wire) {}
                try { assertArrayEquals(clear, opened); assertEquals(35 + size + ((size + 65535) / 65536) * 21, wire.size) }
                finally { clear.fill(0); wire.fill(0); opened.fill(0) }
            }
        } finally { key.fill(0) }
    }
    @Test fun sameInputDoesNotReuseSecretstreamHeaderOrCiphertext() {
        val key = VeilSourceAttachmentCrypto.key {}
        try {
            val clear = "PUBLIC body".toByteArray()
            val a = VeilSourceAttachmentCrypto.seal(key, aad, clear) {}; val b = VeilSourceAttachmentCrypto.seal(key, aad, clear) {}
            try { assertFalse(a.contentEquals(b)) } finally { a.fill(0); b.fill(0); clear.fill(0) }
        } finally { key.fill(0) }
    }
    @Test fun wrongContextKeyAndChangedChunkAreRejectedByActualAead() {
        val key = VeilSourceAttachmentCrypto.key {}
        val clear = ByteArray(65539) { it.toByte() }
        val wire = VeilSourceAttachmentCrypto.seal(key, aad, clear) {}
        try {
            assertTrue(failure { VeilSourceAttachmentCrypto.open(key, "OTHER route".toByteArray(), wire) {} } is IllegalStateException)
            assertTrue(failure { VeilSourceAttachmentCrypto.open(ByteArray(32) { 3 }, aad, wire) {} } is IllegalStateException)
            val changed = wire.copyOf(); changed[60] = (changed[60].toInt() xor 1).toByte()
            assertTrue(failure { VeilSourceAttachmentCrypto.open(key, aad, changed) {} } is IllegalStateException)
            changed.fill(0)
        } finally { key.fill(0); clear.fill(0); wire.fill(0) }
    }
    @Test fun truncatedAppendedAndReorderedChunksCannotProducePlaintext() {
        val key = VeilSourceAttachmentCrypto.key {}; val clear = ByteArray(131072) { it.toByte() }
        val wire = VeilSourceAttachmentCrypto.seal(key, aad, clear) {}
        try {
            failure { VeilSourceAttachmentCrypto.open(key, aad, wire.copyOf(wire.size - 1)) {} }
            failure { VeilSourceAttachmentCrypto.open(key, aad, wire + 0) {} }
            val changed = wire.copyOf()
            val stride = 65536 + 17 + 4
            wire.copyInto(changed, 35, 35 + stride, 35 + 2 * stride)
            wire.copyInto(changed, 35 + stride, 35, 35 + stride)
            failure { VeilSourceAttachmentCrypto.open(key, aad, changed) {} }
            changed.fill(0)
        } finally { key.fill(0); clear.fill(0); wire.fill(0) }
    }
    @Test fun nativeGuardFailureBeforeAndAfterCryptoDoesNotPublishOutput() {
        var checks = 0
        val cause = IllegalStateException("PUBLIC current changed")
        val key = VeilSourceAttachmentCrypto.key {}; val clear = "PUBLIC".toByteArray()
        try {
            assertSame(cause, failure { VeilSourceAttachmentCrypto.seal(key, aad, clear) { throw cause } })
            assertSame(cause, failure { VeilSourceAttachmentCrypto.seal(key, aad, clear) { if (++checks == 2) throw cause } })
            assertEquals(2, checks)
        } finally { key.fill(0); clear.fill(0) }
    }
    @Test fun descriptorContentAndActualJniComposeWithoutExposingClearOrKeyToOuterTransport() {
        val id = "e34107ba-47f3-4788-9a82-8d030c29238c"
        val route = VeilMatrixProductBinding.Route("PUBLIC-route", "PUBLIC-peer", "PUBLIC-peer", "!PUBLIC:relay", "@sender:relay", "@receiver:relay")
        val clear = "PUBLIC secret file bytes".toByteArray()
        val key = VeilSourceAttachmentCrypto.key {}
        VeilSourceAttachmentContent.Descriptor(id, route.roomId, route.localSender, route.remoteSender,
            "PUBLIC-file.txt", "text/plain", "", clear.size, 35 + clear.size + 21,
            VeilSourceAttachmentContent.hash(clear), "0".repeat(64), key).use { initial ->
            val wire = initial.seal(clear) {}
            try {
                initial.withWireSha(VeilSourceAttachmentContent.hash(wire)).use { sealed ->
                    sealed.withMedia("mxc://relay/PUBLIC-cipher").use { uploaded ->
                        val decoded = VeilProductMessageContent.decode(VeilSourceAttachmentContent.message("PUBLIC caption", uploaded))
                        VeilSourceAttachmentContent.decode(decoded.attachment!!).use { received ->
                            received.matches(route.copy(localSender = route.remoteSender, remoteSender = route.localSender), id, true)
                            val opened = received.open(wire) {}
                            try { assertArrayEquals(clear, opened) } finally { opened.fill(0) }
                        }
                    }
                }
            } finally { wire.fill(0); clear.fill(0) }
        }
        assertArrayEquals(ByteArray(32), key)
    }
}
