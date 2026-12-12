package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** The actual mechanical gate used by OS dispatch. No Android/Native authority
 * is simulated; these are stale callback and lifecycle ordering controls. */
class VeilAttachmentUiLifetimeTest {
    private fun refused(block: () -> Unit) { try { block(); fail("Expected stale UI refusal") } catch (_: IllegalStateException) { } }
    @Test fun queuedDisplayCannotRunAfterSynchronousLockInvalidation() {
        val gate = VeilAttachmentUiLifetime(); val activity = Any(); val original = gate.capture(activity)
        var calls = 0; val queuedMain = { gate.current(original, activity) { calls++ } }
        gate.invalidate(); refused { queuedMain() }; assertEquals(0, calls)
    }
    @Test fun accountCompletionInvalidatesEvenWhenActorIsStillWaiting() {
        val gate = VeilAttachmentUiLifetime(); val activity = Any(); val original = gate.capture(activity)
        val waitingActor = java.util.concurrent.CompletableFuture<Unit>()
        gate.invalidate() // Same synchronous callsite as account completion/close selection.
        refused { gate.current(original, activity) { waitingActor.complete(Unit) } }
        assertFalse(waitingActor.isDone)
        waitingActor.cancel(false)
    }
    @Test fun activityReplacementCannotInheritOldPickerOrDisplayToken() {
        val gate = VeilAttachmentUiLifetime(); val a = Any(); val original = gate.capture(a)
        refused { gate.current(original, Any()) { fail("No OS dispatch") } }
        refused { gate.current(original, null) { fail("No OS dispatch") } }
    }
    @Test fun newCaptureAfterInvalidationDoesNotReviveOldCallback() {
        val gate = VeilAttachmentUiLifetime(); val a = Any(); val old = gate.capture(a)
        gate.invalidate(); val fresh = gate.capture(a)
        assertEquals("PUBLIC display", gate.current(fresh, a) { "PUBLIC display" })
        refused { gate.current(old, a) { fail("Old callback") } }
    }
    @Test fun anotherUiInstanceCannotConsumeToken() {
        val gate = VeilAttachmentUiLifetime(); val other = VeilAttachmentUiLifetime(); val a = Any()
        val original = gate.capture(a)
        refused { other.current(original, a) { fail("Foreign UI token") } }
    }
    @Test fun destroyedUiCannotBeReopenedByInvalidationOrNewCapture() {
        val gate = VeilAttachmentUiLifetime(); val a = Any(); val original = gate.capture(a)
        gate.close(); gate.invalidate()
        refused { gate.capture(a) }; refused { gate.current(original, a) { fail("Destroyed UI") } }
    }
}
