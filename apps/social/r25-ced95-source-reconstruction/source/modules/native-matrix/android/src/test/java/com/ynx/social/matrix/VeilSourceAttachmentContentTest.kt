package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer

/** PUBLIC content/ownership controls only. No Native grant, JNI crypto success,
 * OS picker, Source transaction or actual two-client proof is simulated. */
class VeilSourceAttachmentContentTest {
    private val id = "e34107ba-47f3-4788-9a82-8d030c29238c"
    private val route = VeilMatrixProductBinding.Route("PUBLIC-conversation", "PUBLIC peer", "PUBLIC-peer", "!PUBLIC:relay", "@sender:relay", "@receiver:relay")
    private fun descriptor(media: String = "mxc://relay/PUBLIC_cipher", name: String = "PUBLIC-file.txt", wireSha: String = "1".repeat(64), key: ByteArray = ByteArray(32) { 7 }) =
        VeilSourceAttachmentContent.Descriptor(id, route.roomId, route.localSender, route.remoteSender,
            name, "text/plain", media, 65537, 35 + 65537 + 2 * 21, "2".repeat(64), wireSha, key)
    private fun rejects(block: () -> Unit) {
        try { block(); fail("Expected rejection") } catch (_: IllegalArgumentException) { } catch (_: IllegalStateException) { }
    }
    @Test fun exactRoundtripInsideOrdinaryAuthenticatedContent() {
        descriptor().use { original ->
            System.getProperty("ynx.attachment.public.descriptor.output")?.let {
                java.io.File(it).writeText(original.encoded())
            }
            val content = VeilSourceAttachmentContent.message("PUBLIC caption", original)
            val result = VeilProductMessageContent.decode(content)
            assertEquals("PUBLIC caption", result.body); assertNull(result.replyToMessageId)
            assertNotNull(result.attachment)
            VeilSourceAttachmentContent.decode(result.attachment!!).use { decoded ->
                decoded.matches(route, id, false)
                assertEquals(original.encoded(), decoded.encoded())
                assertArrayEquals(original.aad(), decoded.aad())
            }
        }
    }
    @Test fun emptyAttachmentCaptionIsValidWithoutMakingEmptyTextValid() {
        descriptor().use { file ->
            assertEquals("", VeilProductMessageContent.decode(VeilSourceAttachmentContent.message("", file)).body)
        }
        rejects { VeilProductMessageContent.encode("", null) }
    }
    @Test fun ordinaryTextRemainsStrictAndHasNoAttachment() {
        val text = VeilProductMessageContent.decode(VeilProductMessageContent.encode("PUBLIC text", null))
        assertNull(text.attachment); assertEquals("PUBLIC text", text.body)
    }
    @Test fun duplicateDescriptorAndUnknownFieldAreRejected() {
        descriptor().use { file ->
            val text = String(VeilSourceAttachmentContent.message("PUBLIC", file), Charsets.UTF_8)
            rejects { VeilProductMessageContent.decode(text.replace("\"attachment\":", "\"attachment\":\"PUBLIC\",\"attachment\":").toByteArray()) }
            rejects { VeilProductMessageContent.decode(text.replace("\"version\":", "\"grant\":\"yes\",\"version\":").toByteArray()) }
            rejects { VeilProductMessageContent.decode(text.replace("\"replyToMessageId\":null", "\"replyToMessageId\":\"$id\"").toByteArray()) }
        }
    }
    @Test fun descriptorCannotMoveAcrossRoomSenderRecipientOrLogicalId() {
        descriptor().use { file ->
            rejects { file.matches(route.copy(roomId = "!OTHER:relay"), id, false) }
            rejects { file.matches(route.copy(localSender = "@OTHER:relay"), id, false) }
            rejects { file.matches(route.copy(remoteSender = "@OTHER:relay"), id, false) }
            rejects { file.matches(route, "e34107ba-47f3-4788-9a82-8d030c29238d", false) }
            rejects { file.matches(route, id, true) }
            file.matches(route.copy(localSender = route.remoteSender, remoteSender = route.localSender), id, true)
        }
    }
    @Test fun aadBindsAuthenticatedMetadataAndDirection() {
        descriptor().use { a -> descriptor(name = "PUBLIC-second.txt").use { b -> assertFalse(a.aad().contentEquals(b.aad())) } }
    }
    @Test fun malformedTruncatedAppendedAndNoncanonicalDescriptorsFail() {
        descriptor().use { file ->
            val bytes = VeilSourceAttachmentContent.unbase64(file.encoded(), 8192)
            rejects { VeilSourceAttachmentContent.decode(VeilSourceAttachmentContent.base64(bytes.copyOf(bytes.size - 1))) }
            rejects { VeilSourceAttachmentContent.decode(VeilSourceAttachmentContent.base64(bytes + 0)) }
            val bad = bytes.copyOf(); ByteBuffer.wrap(bad).putInt(123)
            rejects { VeilSourceAttachmentContent.decode(VeilSourceAttachmentContent.base64(bad)) }
            rejects { VeilSourceAttachmentContent.decode(file.encoded() + "\n") }
        }
    }
    @Test fun outerLocationsPathsAndMissingMediaCannotBecomeAuthenticatedFiles() {
        rejects { descriptor(media = "https://OTHER/private") }
        rejects { descriptor(name = "../PUBLIC-file") }
        descriptor(media = "").use { file ->
            rejects { file.encoded() }
            rejects { VeilSourceAttachmentContent.decode(file.encoded(false)) }
            VeilSourceAttachmentContent.decode(file.encoded(false), false).close()
        }
    }
    @Test fun alteredCiphertextIsRejectedBeforeAnyPrimitiveInvocation() {
        descriptor().use { file ->
            val wire = ByteArray(file.wireSize)
            rejects { file.open(wire) { fail("No primitive/current callback expected after hash mismatch") } }
        }
    }
    @Test fun closeErasesOwnedIndependentKey() {
        val key = ByteArray(32) { 19 }
        descriptor(key = key).close()
        assertArrayEquals(ByteArray(32), key)
    }

    @Test fun descriptorRefusesPathsThatDoNotPreserveBothLocatorSegments() {
        for (server in listOf(".", "..")) rejects { descriptor(media = "mxc://$server/blob").close() }
        rejects { descriptor(media = "mxc://relay/".padEnd(2049, 'a')).close() }
    }

    @Test fun closedDescriptorCannotSerializeOrDeriveAnotherDescriptor() {
        val original = descriptor()
        val encoded = original.encoded()
        val independent = original.withMedia(original.media)
        original.close()
        original.close()
        independent.use { assertEquals(encoded, it.encoded()) }
        rejects { original.encoded() }
        rejects { original.encoded(false) }
        rejects { original.withMedia(original.media).close() }
        rejects { original.withWireSha(original.wireSha).close() }
        rejects { VeilSourceAttachmentContent.message("PUBLIC", original) }
    }

    @Test fun closedDescriptorDoesNotEnterEvenTheFirstCryptoGuard() {
        val bytes = ByteArray(1)
        val payload = ByteArray(57)
        val original = VeilSourceAttachmentContent.Descriptor(
            id, route.roomId, route.localSender, route.remoteSender, "file", "text/plain",
            "mxc://relay/blob", bytes.size, payload.size, VeilSourceAttachmentContent.hash(bytes),
            VeilSourceAttachmentContent.hash(payload), ByteArray(32) { 7 })
        original.close()
        rejects { original.seal(bytes) { fail("closed seal entered guard") } }
        rejects { original.open(payload) { fail("closed open entered guard") } }
    }

    @Test fun closeInCryptoGuardStopsTheCallBeforeJniAndKeepsTheFirstFailure() {
        val bytes = ByteArray(1)
        val payload = ByteArray(57)
        for (opening in listOf(false, true)) for (failGuard in listOf(false, true)) {
            val owned = ByteArray(32) { 7 }
            val original = VeilSourceAttachmentContent.Descriptor(
                id, route.roomId, route.localSender, route.remoteSender, "file", "text/plain",
                "mxc://relay/blob", bytes.size, payload.size, VeilSourceAttachmentContent.hash(bytes),
                VeilSourceAttachmentContent.hash(payload), owned)
            val first = IllegalStateException("PUBLIC guard stopped")
            var calls = 0
            val guard: () -> Unit = {
                calls++
                assertFalse(Thread.holdsLock(original))
                original.close()
                if (failGuard) throw first
            }
            val error = assertThrows(IllegalStateException::class.java) {
                if (opening) original.open(payload, guard) else original.seal(bytes, guard)
            }
            if (failGuard) assertSame(first, error)
            else assertEquals("VEIL_ATTACHMENT_DESCRIPTOR_CLOSED", error.message)
            assertEquals(1, calls)
            assertArrayEquals(ByteArray(32), owned)
        }
    }
}
