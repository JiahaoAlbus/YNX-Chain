package com.ynx.social.matrix

import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

/** PUBLIC decoder and dispatch controls, not a real Source/native receipt. */
class VeilInitialControlOutputTest {
    private val id = ByteArray(16) { (it + 1).toByte() }
    private val binary = byteArrayOf(0, 0xff.toByte(), 0xc3.toByte(), 0x28, 7)
    private fun frame(kind: Int = 4, direction: Int = 2, body: ByteArray = binary) =
        ByteBuffer.allocate(28 + body.size).put("YNXO".toByteArray()).put(1)
            .put(direction.toByte()).put(kind.toByte()).put(0).put(id).putInt(body.size).put(body).array()
    private fun refusal(block: () -> Unit): Throwable {
        try { block() } catch (caught: Throwable) { return caught }
        throw AssertionError("expected refusal")
    }
    @Test fun binaryControlUsesOnlyDedicatedKind4Decoder() {
        val raw = frame()
        refusal { VeilNativeMessageOutput.decode(raw, raw.size.toLong(), id, 2) }
        VeilNativeMessageOutput.decodeInitialControl(raw, raw.size.toLong(), id).use {
            assertEquals(2, it.direction); assertEquals(4, it.kind); assertArrayEquals(binary, it.body())
        }
    }
    @Test fun normalTextRemainsStrictUtf8AndCannotBePromotedToControl() {
        val invalid = frame(1)
        refusal { VeilNativeMessageOutput.decode(invalid, invalid.size.toLong(), id, 2) }
        val text = frame(1, body = "{\"version\":1,\"body\":\"PUBLIC\"}".toByteArray())
        VeilNativeMessageOutput.decode(text, text.size.toLong(), id, 2).use { assertEquals(1, it.kind) }
        refusal { VeilNativeMessageOutput.decodeInitialControl(text, text.size.toLong(), id) }
    }
    @Test fun outgoingCipherCannotBecomeIncomingControl() {
        for (kind in listOf(2, 3)) {
            val raw = frame(kind, 1)
            VeilNativeMessageOutput.decode(raw, raw.size.toLong(), id, 1).close()
            refusal { VeilNativeMessageOutput.decodeInitialControl(raw, raw.size.toLong(), id) }
        }
    }
    @Test fun controlLogicalAndHeaderAreExact() {
        val original = frame()
        for (at in 0 until 28) {
            val changed = original.copyOf(); changed[at] = (changed[at].toInt() xor 1).toByte()
            refusal { VeilNativeMessageOutput.decodeInitialControl(changed, changed.size.toLong(), id) }
        }
    }
    @Test fun truncatedAndTrailingControlNeverDecode() {
        val original = frame()
        for (n in 0 until original.size)
            refusal { VeilNativeMessageOutput.decodeInitialControl(original.copyOf(n), n.toLong(), id) }
        val extra = original + 0.toByte()
        refusal { VeilNativeMessageOutput.decodeInitialControl(extra, extra.size.toLong(), id) }
    }
    @Test fun controlOwnsItsCopyAndDuplicateWithoutClaimingAuthority() {
        val raw = frame()
        val parsed = VeilNativeMessageOutput.decodeInitialControl(raw, raw.size.toLong(), id)
        raw.fill(0)
        val copy = parsed.duplicate()
        assertTrue(parsed.sameOriginal(copy)); assertArrayEquals(binary, parsed.body())
        parsed.close(); refusal { parsed.body() }
        assertArrayEquals(binary, copy.body()); copy.close()
    }
    @Test fun receiveControlFrameCannotUseNormalTextProgress() {
        val raw = ByteBuffer.allocate(61).put("YNXM".toByteArray()).put(1).put(2).put(5).put(0)
            .put(id).putInt(33).put(ByteArray(33)).array()
        var calls = 0
        refusal { VeilNativeProductPorts.advancePreparedFrame(raw, raw.copyOf()) { calls++; 0L } }
        assertEquals(0, calls)
        assertEquals(30L, VeilNativeProductPorts.advancePreparedInitialReceiveFrame(raw, raw.copyOf()) { calls++; 30L })
        assertEquals(1, calls)
        val changed = raw.copyOf(); changed[60] = 1
        refusal { VeilNativeProductPorts.advancePreparedInitialReceiveFrame(raw, changed) { calls++; 0L } }
        assertEquals(1, calls)
    }
}
