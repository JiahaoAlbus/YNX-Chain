package com.ynx.social.matrix

import android.app.AlertDialog
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Binding
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Current
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.HeldReview
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Outcome
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.Receipt
import com.ynx.social.matrix.VeilDeviceRevocationConfirmation.ReceiptObservation
import com.ynx.social.matrix.VeilDeviceRevocationResult.Original
import com.ynx.social.matrix.VeilDeviceRevocationResult.Result
import com.ynx.social.matrix.VeilDeviceRevocationResult.Route
import java.util.concurrent.atomic.AtomicBoolean

/** One already-held F06 target. These are original object identities, not JS
 * account/device labels. Matching them is a rejection check only. */
internal class VeilRevocationTarget(
    val account: Any, val actor: Any, val registration: Any,
    val display: Binding, val original: Original,
) {
    val presentation = VeilDeviceReviewTarget.from(original)
    init {
        val current = display.original
        require(current.operation == original.operation && current.targetDevice == original.device &&
            current.bodySHA256 == original.bodySHA256) { "REVOCATION_ORIGINAL_MISMATCH" }
    }

    fun requireSame(other: VeilRevocationTarget) {
        check(account === other.account && actor === other.actor && registration === other.registration &&
            original === other.original && display.matches(other.display.original)) { "REVOCATION_OWNER_CHANGED" }
    }
}

/** Exactly one Native-owned original, created on its serial worker. No provider
 * is installed here. The producer must independently verify its dedicated
 * authority and keep the same live Source and target through every effect. */
internal abstract class VeilRevocationOriginal(val target: VeilRevocationTarget) {
    internal val worker = Thread.currentThread()
    private val selected = AtomicBoolean()
    internal fun selectOnce() {
        // A rejected handoff must not spend the original worker's selection.
        check(Thread.currentThread() === worker) { "REVOCATION_ORIGINAL_WORKER_REQUIRED" }
        check(selected.compareAndSet(false, true)) { "REVOCATION_ALREADY_SELECTED" }
    }

    /** Revalidate the live account, actor, Source and *original* association.
     * Readback may outlive display expiry or a change to the directory head.
     * It must never renew the window or require an already revoked target to
     * still be eligible for a fresh revocation. */
    abstract fun requireCurrentOriginal(): VeilRevocationTarget
    abstract fun open(dialog: AlertDialog): HeldReview
    /** Verify actual target registration, eligibility, epoch and remaining time. */
    abstract fun current(review: HeldReview, dialog: AlertDialog): Current
    /** Native must recheck the real receipt, dialog, permit and invalidation
     * at admission. Only this call may consume the positive click, once. */
    abstract fun accept(receipt: Receipt, invalidated: () -> Boolean): Reply
    /** Only read the already selected original. Never repeat accept or stop. */
    abstract fun readOriginal(receipt: Receipt): Reply
    /** Includes a partial open with no returned review. The owner retains any
     * ambiguous close and resolves it via readStop, never another close. */
    abstract fun stop(review: HeldReview?, dialog: AlertDialog?, outcome: Outcome): ReceiptObservation
    abstract fun readStop(review: HeldReview?, dialog: AlertDialog?): ReceiptObservation

    /** Native disposition and response DATA are independent. The receipt has
     * to be the exact private positive-click object even on a later query. */
    class Reply(val receipt: Receipt, val route: Route, val disposition: ReceiptObservation,
                private val status: Int, bytes: ByteArray) {
        private val body = bytes.also { require(it.size in 1..8192) }.copyOf()
        fun decode(expected: Receipt, original: Original, expectedRoute: Route): Result {
            check(receipt === expected && route == expectedRoute) { "REVOCATION_REPLY_MISMATCH" }
            return VeilDeviceRevocationResult.decode(status, body, original, route)
        }
    }
}

/** One reservation per original, including a failed open or uncertain stop.
 * Only the native dialog owns the positive receipt. No action hint, numeric
 * status, public directory row or JS callback can supply one. */
internal class VeilDeviceRevocationCoordinator(
    private val owner: VeilRevocationOriginal,
    private val window: VeilDeviceReviewWindow? = null,
    private val requireEligible: (() -> Unit)? = null,
    private val requireAssociation: (() -> Unit)? = null,
) {
    private enum class Phase { NEW, OPENING, DISPLAY, ENTERED, STOP_SELECTED, FINISHED }
    private var phase = Phase.NEW
    private val target = owner.target
    private var dialog: AlertDialog? = null
    private var review: HeldReview? = null
    private var receipt: Receipt? = null
    private var lastRemaining = target.display.original.remainingMillis
    private var inCallback = false
    @Volatile private var invalidated = false
    private var firstResult: Result? = null
    private var latestResult: Result? = null
    private var latestRoute: Route? = null
    var firstFailure: Exception? = null
        private set

    init { owner.selectOnce() }

    val displayTarget get() = target.presentation

    fun recordedEpoch(expected: VeilDeviceReviewTarget): String = serial {
        checkOwner()
        check(expected === displayTarget && phase == Phase.ENTERED && receipt != null)
        val result = latestResult as VeilDeviceRevocationResult.Result.Recorded
        check(result.original === target.original)
        checkOwner()
        result.directoryEpoch
    }

    // This is only a one-way local fence. It never closes an original from UI.
    fun invalidateWindow() { invalidated = true }

    private inline fun <T> serial(block: () -> T): T {
        check(Thread.currentThread() === owner.worker && !inCallback) { "REVOCATION_ORIGINAL_WORKER_REQUIRED" }
        inCallback = true
        try {
            return block()
        } catch (failure: LinkageError) {
            val cause = IllegalStateException("REVOCATION_NATIVE_INTERFACE_REQUIRED", failure)
            if (firstFailure == null) firstFailure = cause
            throw cause
        } catch (failure: Exception) {
            if (firstFailure == null) firstFailure = failure
            throw failure
        } finally {
            inCallback = false
        }
    }

    private fun checkOwner() {
        requireAssociation?.invoke()
        target.requireSame(owner.requireCurrentOriginal())
        // Selection can expire while the Android dialog is visible. Check
        // before and after each native display/current call, including the
        // last positive-click gate. Never make an entered receipt or stop
        // read depend on still being eligible to open a fresh review.
        if (phase == Phase.OPENING || phase == Phase.DISPLAY) requireEligible?.invoke()
    }

    fun open(actual: AlertDialog): HeldReview = serial {
        check(phase == Phase.NEW && !invalidated)
        dialog = actual
        phase = Phase.OPENING
        checkOwner()
        check(!invalidated)
        val held = owner.open(actual)
        review = held
        checkOwner()
        check(!invalidated)
        phase = Phase.DISPLAY
        held
    }

    private fun currentWindow(held: HeldReview, actual: AlertDialog): Current {
        check(phase == Phase.DISPLAY && !invalidated && held === review && actual === dialog)
        checkOwner()
        val current = owner.current(held, actual)
        checkOwner()
        check(!invalidated && current.remainingMillis <= lastRemaining) { "REVOCATION_WINDOW_CHANGED" }
        lastRemaining = current.remainingMillis
        if (current.remainingMillis > 0) check(target.display.matches(current)) { "REVOCATION_TARGET_CHANGED" }
        return current
    }

    fun current(held: HeldReview, actual: AlertDialog): Current = serial { currentWindow(held, actual) }

    fun confirmed(held: HeldReview, actual: AlertDialog, event: Receipt, select: () -> Unit): ReceiptObservation = serial {
        check(phase == Phase.DISPLAY && receipt == null)
        check(event.review === held && event.dialog === actual && held === review && actual === dialog)
        val current = currentWindow(held, actual)
        check(event.binding.matches(current) && !invalidated && actual.isShowing)
        select()
        // Retain before entering Native, including a lost response or exception.
        receipt = event
        phase = Phase.ENTERED
        consume(owner.accept(event) { invalidated || window?.live() == false }, event, Route.REVOKE)
    }

    private fun consume(reply: VeilRevocationOriginal.Reply, event: Receipt, route: Route): ReceiptObservation {
        val decoded = reply.decode(event, target.original, route)
        checkOwner()
        // A refusal, missing operation, or ambiguous Native disposition never
        // unlocks the request. A recorded directory change is not delivery.
        val settled = decoded is Result.Recorded && reply.disposition == ReceiptObservation.ORIGINAL_OBSERVED
        latestRoute = route
        latestResult = decoded.takeUnless { it is Result.Recorded && !settled }
        if (route == Route.REVOKE) firstResult = latestResult
        return if (settled && (route == Route.QUERY_ORIGINAL || (!invalidated && window?.live() != false)))
            ReceiptObservation.ORIGINAL_OBSERVED else ReceiptObservation.ORIGINAL_RETAINED
    }

    fun stopped(held: HeldReview?, actual: AlertDialog?, outcome: Outcome) = serial {
        check(phase in setOf(Phase.NEW, Phase.OPENING, Phase.DISPLAY))
        check(outcome != Outcome.RECEIPT_OBSERVED && outcome != Outcome.SUBMISSION_UNRESOLVED)
        check(held === review || (held == null && phase == Phase.OPENING))
        if (phase == Phase.NEW) dialog = actual
        check(actual === dialog)
        phase = Phase.STOP_SELECTED
        check(owner.stop(review, actual, outcome) == ReceiptObservation.ORIGINAL_OBSERVED) {
            "REVOCATION_STOP_UNKNOWN"
        }
        phase = Phase.FINISHED
    }

    fun observeRetainedOriginal(held: HeldReview?, actual: AlertDialog?, event: Receipt?): ReceiptObservation = serial {
        check(actual === dialog && event === receipt)
        when (phase) {
            Phase.STOP_SELECTED -> {
                check(event == null && (held == null || held === review))
                checkOwner()
                val status = owner.readStop(review, actual)
                checkOwner()
                if (status == ReceiptObservation.ORIGINAL_OBSERVED) phase = Phase.FINISHED
                status
            }
            Phase.ENTERED -> {
                check(held === review && event != null && event.review === held && event.dialog === actual)
                checkOwner()
                // The window may have been invalidated while accept was in
                // flight. Its late acknowledgement cannot resolve that race.
                consume(owner.readOriginal(event), event, Route.QUERY_ORIGINAL)
            }
            else -> ReceiptObservation.ORIGINAL_RETAINED
        }
    }

    /** Recheck the owner even when presenting a cached public result. The
     * request's initial failure and UNKNOWN are never overwritten by a query. */
    fun describe(locale: String, first: Boolean = false): VeilDeviceRevocationPresentation.Text = serial {
        checkOwner()
        check(phase == Phase.ENTERED)
        val result = when {
            invalidated && (first || latestRoute != Route.QUERY_ORIGINAL) -> null
            first -> firstResult
            else -> latestResult
        }
        val text = if (result == null) VeilDeviceRevocationPresentation.unconfirmed(locale)
            else VeilDeviceRevocationPresentation.describe(result, locale)
        checkOwner()
        text
    }
}
