package com.ynx.social.matrix

import java.nio.ByteBuffer
import org.junit.Assert.*
import org.junit.Test

/** Actual production dispatch helpers only; no JNI, Source, device, session
 * or successful private communication is supplied by these PUBLIC controls. */
class VeilPreparedMessageAdvanceTest {
    private fun frame(direction: Int = 1, kind: Int = if (direction == 1) 1 else 2) =
        ByteBuffer.allocate(31).put("YNXM".toByteArray()).put(1).put(direction.toByte())
            .put(kind.toByte()).put(0).put(ByteArray(16) { (it + 1).toByte() })
            .putInt(3).put(byteArrayOf(65, 66, 67)).array()
    private fun refusal(block: () -> Unit): Throwable {
        try { block() } catch (caught: Throwable) { return caught }
        throw AssertionError("expected refusal")
    }
    @Test fun outgoingPreparedInputInvokesOnlyOneAdvance() {
        val original = frame(); val before = original.copyOf(); var calls = 0
        assertEquals(0L, VeilNativeProductPorts.advancePreparedFrame(original, before.copyOf()) { calls++; 0L })
        assertEquals(1, calls); assertArrayEquals(before, original)
    }
    @Test fun incomingPreparedInputInvokesOnlyOneAdvanceAndPreservesHeld() {
        for (kind in listOf(2, 3)) {
            val original = frame(2, kind); val before = original.copyOf(); var calls = 0
            assertEquals(30L, VeilNativeProductPorts.advancePreparedFrame(original, before.copyOf()) { calls++; 30L })
            assertEquals(1, calls); assertArrayEquals(before, original)
        }
    }
    @Test fun changedHeaderLogicalAndBodyRefuseBeforeAnyAdvance() {
        val original = frame(); val before = original.copyOf()
        for (at in original.indices) {
            val changed = original.copyOf(); changed[at] = (changed[at].toInt() xor 1).toByte()
            var calls = 0
            refusal { VeilNativeProductPorts.advancePreparedFrame(original, changed) { calls++; 0L } }
            assertEquals(0, calls); assertArrayEquals(before, original)
        }
    }
    @Test fun truncationAndTrailingBytesNeverAdvance() {
        val original = frame()
        for (size in 0 until original.size) {
            var calls = 0
            refusal { VeilNativeProductPorts.advancePreparedFrame(original, original.copyOf(size)) { calls++; 0L } }
            assertEquals(0, calls)
        }
        var calls = 0
        refusal { VeilNativeProductPorts.advancePreparedFrame(original, original + 0.toByte()) { calls++; 0L } }
        assertEquals(0, calls)
    }
    @Test fun initialControlCannotBorrowNormalTextDispatch() {
        val control = frame(1, 4); var calls = 0
        refusal { VeilNativeProductPorts.advancePreparedFrame(control, control.copyOf()) { calls++; 0L } }
        assertEquals(0, calls)
        val text = frame()
        refusal { VeilNativeProductPorts.advancePreparedInitialFrame(text, text.copyOf()) { calls++; 0L } }
        assertEquals(0, calls)
    }
    @Test fun initialPreparedControlAdvancesOnlySameOriginal() {
        val original = frame(1, 4); val before = original.copyOf(); var calls = 0
        assertEquals(30L, VeilNativeProductPorts.advancePreparedInitialFrame(original, before.copyOf()) { calls++; 30L })
        assertEquals(1, calls)
        val changed = original.copyOf(); changed[30] = 0
        refusal { VeilNativeProductPorts.advancePreparedInitialFrame(original, changed) { calls++; 0L } }
        assertEquals(1, calls); assertArrayEquals(before, original)
    }
    @Test fun nativeFailureObjectPropagatesWithoutClearingOriginal() {
        val original = frame(); val before = original.copyOf()
        val cause = IllegalStateException("PUBLIC uncertain original"); var calls = 0
        assertSame(cause, refusal {
            VeilNativeProductPorts.advancePreparedFrame(original, original.copyOf()) { calls++; throw cause }
        })
        assertEquals(1, calls); assertArrayEquals(before, original)
    }
    @Test fun invalidNativeStatusIsNotSuccessfulCompletion() {
        val original = frame(); val before = original.copyOf(); var calls = 0
        refusal { VeilNativeProductPorts.advancePreparedFrame(original, original.copyOf()) { calls++; 16L } }
        assertEquals(1, calls); assertArrayEquals(before, original)
    }
}
