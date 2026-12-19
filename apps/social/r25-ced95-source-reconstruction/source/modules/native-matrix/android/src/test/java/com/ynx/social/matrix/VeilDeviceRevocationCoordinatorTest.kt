package com.ynx.social.matrix

import android.app.AlertDialog
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Binding
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Current
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.HeldReview
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Outcome
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Receipt
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.ReceiptObservation
import com.ynx.social.matrix.VeilDeviceRevocationResult.Original
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.FutureTask

/** No Android UI, grants, registration, network or real device data. */
class VeilDeviceRevocationCoordinatorTest {
    private val operation = "a".repeat(64)
    private val digest = "b".repeat(64)
    private val device = "PUBLIC-device"
    private val original = Original(operation, device, "2", "7", digest)
    private val account = Any()
    private val actor = Any()
    private val registration = Any()
    private val source = Any()
    private val view = Any()
    private val expiry = Any()
    private fun target(who: Any = account, author: Any = actor, subject: Any = registration,
                       src: Any = source, shown: Any = view, window: Any = expiry,
                       request: Original = original) = VeilRevocationTarget(who, author, subject,
        Binding.capture(Current(src, shown, device, operation, digest, window, 1000)), request)

    @Test fun exactIdentitiesIncludeAccountActorRegistrationSourceViewExpiryAndOriginal() {
        val held = target()
        held.requireSame(target())
        for (changed in listOf(target(who = Any()), target(author = Any()), target(subject = Any()),
            target(src = Any()), target(shown = Any()), target(window = Any()),
            target(request = Original(operation, device, "2", "7", digest)))) {
            assertThrows(IllegalStateException::class.java) { held.requireSame(changed) }
        }
    }

    @Test fun cannotAttachAnotherTargetOperationOrBodyToDisplay() {
        for (changed in listOf(Original(operation, "OTHER", "2", "7", digest),
            Original("c".repeat(64), device, "2", "7", digest),
            Original(operation, device, "2", "7", "d".repeat(64)))) {
            assertThrows(IllegalArgumentException::class.java) { target(request = changed) }
        }
    }

    private inner class StopOnly : VeilRevocationOriginal(target()) {
        var stops = 0
        var reads = 0
        val failure = IllegalStateException("public-stop-failure")
        override fun requireCurrentOriginal() = target
        override fun open(dialog: AlertDialog): Nothing = throw AssertionError()
        override fun current(review: HeldReview, dialog: AlertDialog): Nothing = throw AssertionError()
        override fun accept(receipt: Receipt, invalidated: () -> Boolean): Nothing = throw AssertionError()
        override fun readOriginal(receipt: Receipt): Nothing = throw AssertionError()
        override fun stop(review: HeldReview?, dialog: AlertDialog?, outcome: Outcome): Nothing {
            stops++
            throw failure
        }
        override fun readStop(review: HeldReview?, dialog: AlertDialog?): ReceiptObservation {
            reads++
            return if (reads == 1) ReceiptObservation.ORIGINAL_RETAINED else ReceiptObservation.ORIGINAL_OBSERVED
        }
    }

    @Test fun uncertainStopReadsOnlyItsOwnDispositionAndNeverClosesAgain() {
        val owner = StopOnly()
        val coordinator = VeilDeviceRevocationCoordinator(owner)
        val failed = assertThrows(IllegalStateException::class.java) {
            coordinator.stopped(null, null, Outcome.INVALIDATED)
        }
        assertSame(owner.failure, failed)
        assertThrows(IllegalStateException::class.java) { VeilDeviceRevocationCoordinator(owner) }
        assertThrows(IllegalStateException::class.java) { coordinator.stopped(null, null, Outcome.CANCELLED) }
        assertEquals(ReceiptObservation.ORIGINAL_RETAINED, coordinator.observeRetainedOriginal(null, null, null))
        assertEquals(ReceiptObservation.ORIGINAL_OBSERVED, coordinator.observeRetainedOriginal(null, null, null))
        assertSame(failed, coordinator.firstFailure)
        assertEquals(1, owner.stops)
        assertEquals(2, owner.reads)
    }

    @Test fun wrongWorkerCannotReserveTheOriginalAwayFromItsOwner() {
        val owner = StopOnly()
        val attempt = FutureTask { runCatching { VeilDeviceRevocationCoordinator(owner) }.exceptionOrNull() }
        Thread(attempt).start()
        assertTrue(attempt.get() is IllegalStateException)
        VeilDeviceRevocationCoordinator(owner)
        assertEquals(0, owner.stops + owner.reads)
    }

    @Test fun wrongWorkerCannotCloseOrConsumeAnOriginal() {
        val owner = StopOnly()
        val coordinator = VeilDeviceRevocationCoordinator(owner)
        val action = FutureTask {
            assertThrows(IllegalStateException::class.java) { coordinator.stopped(null, null, Outcome.CANCELLED) }
            assertThrows(IllegalStateException::class.java) { coordinator.observeRetainedOriginal(null, null, null) }
            true
        }
        Thread(action).start()
        assertTrue(action.get())
        assertEquals(0, owner.stops)
        assertEquals(0, owner.reads)
    }
}
