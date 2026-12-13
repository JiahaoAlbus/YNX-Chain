package com.ynx.social.matrix

import android.app.Activity
import com.ynx.social.matrix.VeilSocialMessagingCoordinator.Business
import com.ynx.social.matrix.VeilSocialMessagingCoordinator.Request
import java.util.concurrent.Executor

/** Additional capability of the SAME native matrix Source. No JS setter, public
 * inventory adapter or default provider. All methods run on the owning worker.
 * Lookup borrows an already retained F06 request, never creates one, signs,
 * starts transport, or grants authority from a command. The producer keeps
 * ownership on every incomplete handoff, including exceptions. */
internal interface VeilDeviceReviewSource {
    class Held(
        val request: Request, val original: VeilRevocationOriginal,
        val accountViewRef: String, val viewRevision: String,
        // Opaque product reference reserved by the owner. Not an operation
        // digest, device ID, registration, receipt, or authorization token.
        val reference: String
    ) {
        init {
            require(VeilDeviceRevocationEntry.deviceReference.matches(reference))
        }
    }

    fun retainedDeviceReview(request: Request): Held?
    /** Same request, account, actor, target registration and native Source.
     * Query checks the original association, never renews review eligibility. */
    fun requireReviewCurrent(held: Held, request: Request)
    /** Original business outcome, separately from directory response DATA.
     * A recorded change does not establish session or relay revocation. */
    enum class State { UNKNOWN, STOPPED_BEFORE_SUBMISSION, DIRECTORY_RECORDED }
    fun originalReviewState(held: Held): State
    /** Side-effect free. A terminal reply does not prove child release. */
    fun deviceReviewDrained(held: Held): Boolean
}

/** The module issues a fresh window on each foreground event, even for
 * the same Activity. The window is a cancellation fence, never a grant. */
internal class VeilDeviceReviewWindow(val activity: Activity) {
    class Ended : IllegalStateException("VEIL_REVIEW_WINDOW_ENDED")
    @Volatile private var ended = false
    private var attached: VeilDeviceRevocationConfirmation.Request? = null
    fun live() = !ended && !activity.isDestroyed && !activity.isFinishing

    fun attach(request: VeilDeviceRevocationConfirmation.Request) {
        val accepted = synchronized(this) {
            if (!live() || request.activity !== activity || attached != null) false
            else { attached = request; true }
        }
        if (!accepted) request.stop(VeilDeviceRevocationConfirmation.Outcome.INVALIDATED)
        else request.result.whenComplete { _, _ ->
            synchronized(this) { if (attached === request) attached = null }
        }
    }

    // The module marks the generation dead while selecting its replacement.
    // No callback, UI work or owner dispatch while holding the module gate.
    fun markEnded() { ended = true }
    fun end() {
        markEnded()
        val last = synchronized(this) { attached.also { attached = null } }
        last?.stop(VeilDeviceRevocationConfirmation.Outcome.INVALIDATED)
    }
}

/** Process-local route on the existing business worker. A fresh command
 * never replaces an unresolved request. Only the explicit recovery command
 * reads the retained receipt. A repeated callId only republishes its reply. */
internal class VeilDeviceRevocationEntry(
    private val business: Business,
    private val source: VeilDeviceReviewSource,
    private val executor: Executor,
) {
    private val worker = Thread.currentThread()
    private class Slot(val held: VeilDeviceReviewSource.Held) {
        @Volatile var confirmation: VeilDeviceRevocationConfirmation? = null
        var request: VeilDeviceRevocationConfirmation.Request? = null
        var resolution: String? = null
        var firstFailure: Exception? = null
    }
    @Volatile private var slot: Slot? = null
    @Volatile private var closed = false
    fun invalidate() {
        closed = true
        slot?.confirmation?.invalidate()
    }
    private val usedReferences = mutableSetOf<String>()
    private val usedOperations = mutableSetOf<String>()

    companion object {
        val deviceReference = Regex("f06\\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
        fun routes(call: Request) = when (call.command?.get("type")) {
            "reviewDevice" -> true
            "reviewRecovery" -> (call.command["originalOperationRef"] as? String)?.matches(deviceReference) == true
            else -> false
        }

        fun refused(call: Request) = mapOf("kind" to "error", "code" to
            if (call.command?.get("type") == "reviewDevice") "UNAVAILABLE" else "REVIEW_REQUIRED")
    }

    fun owns(selected: Business?, actual: VeilDeviceReviewSource) =
        Thread.currentThread() === worker && selected === business && actual === source

    private fun requireAssociation(held: VeilDeviceReviewSource.Held, call: Request) {
        check(!closed && Thread.currentThread() === worker && held.original.worker === worker)
        check(held.original.target.display.original.sourceOriginal === source)
        check(held.accountViewRef == call.context["accountViewRef"])
        business.requireDeliveryCurrent()
        source.requireReviewCurrent(held, call)
    }

    private fun current(held: VeilDeviceReviewSource.Held, call: Request) {
        requireAssociation(held, call)
        held.original.target.requireSame(held.original.requireCurrentOriginal())
        business.requireDeliveryCurrent()
    }

    fun blocksClose(): Boolean {
        check(Thread.currentThread() === worker)
        val active = slot ?: return false
        return active.resolution == null || active.request?.terminalSubmission() == null ||
            !source.deviceReviewDrained(active.held)
    }

    fun requirePublication(selected: Business?, call: Request, window: VeilDeviceReviewWindow?, reference: String) {
        check(Thread.currentThread() === worker && selected === business)
        if (window == null || !window.live()) throw VeilDeviceReviewWindow.Ended()
        val held = checkNotNull(slot).held
        check(reference == held.reference)
        if (call.command?.get("type") == "reviewDevice") check(call === held.request)
        else check(call.command?.get("originalOperationRef") == reference)
        current(held, call)
        if (!window.live()) throw VeilDeviceReviewWindow.Ended()
    }

    fun process(selected: Business?, call: Request, window: VeilDeviceReviewWindow?,
                preflight: () -> String?): Map<String, Any?> {
        check(Thread.currentThread() === worker && routes(call))
        if (closed || business !== selected || window == null || !window.live()) return refused(call)
        val command = checkNotNull(call.command)
        if (command["type"] == "reviewRecovery") {
            val active = slot ?: return refused(call)
            if (active.held.reference != command["originalOperationRef"] ||
                active.held.accountViewRef != call.context["accountViewRef"]) return refused(call)
            current(active.held, call)
            preflight()?.let { return mapOf("kind" to "error", "code" to it) }
            if (!window.live()) return refused(call)
            return review(active, call, window)
        }
        if (blocksClose()) return mapOf("kind" to "error", "code" to "REVIEW_REQUIRED")
        business.requireDeliveryCurrent()
        if (business.hasRetainedWork()) return mapOf("kind" to "error", "code" to "REVIEW_REQUIRED")
        val held = source.retainedDeviceReview(call) ?: return refused(call)
        if (held.request !== call || held.original.worker !== worker ||
            held.original.target.display.original.sourceOriginal !== source ||
            held.original.target.original.device != command["deviceId"] ||
            held.accountViewRef != call.context["accountViewRef"] || held.viewRevision != command["viewRevision"] ||
            held.reference in usedReferences || held.original.target.original.operation in usedOperations) return refused(call)
        current(held, call)
        if (!window.live()) return refused(call)
        preflight()?.let { return mapOf("kind" to "error", "code" to it) }
        current(held, call)
        if (!window.live()) return refused(call)
        // Preserve the slot across post failures, worker refusal, and lost replies.
        val active = Slot(held)
        usedReferences.add(held.reference)
        usedOperations.add(held.original.target.original.operation)
        slot = active
        try {
            val confirmation = VeilDeviceRevocationConfirmation(executor)
            active.confirmation = confirmation
            check(!closed)
            active.request = confirmation.request(window.activity, held.original, window) {
                requireAssociation(held, held.request)
            }
        } catch (failure: Exception) {
            active.firstFailure = failure
        }
        val pending = mapOf("kind" to "pending", "originalOperationRef" to held.reference,
            "disposition" to if (active.request?.result?.isDone == false) "queued" else "unknown")
        // The inbox may have no recoveries. Advertise just this retained
        // request's read route, never a generic review or a fresh write.
        // Publication and each later explicit query still require current().
        return if (active.request != null) pending + ("nextStep" to "review-only") else pending
    }

    private fun review(active: Slot, call: Request, window: VeilDeviceReviewWindow): Map<String, Any?> {
        val request = active.request
        if (request != null && active.resolution == null) {
            try {
                current(active.held, call)
                check(window.live())
                if (request.retainedForRead()) {
                    // The owner executor runs inline on this exact worker.
                    // Never join the UI, submit the receipt, or repeat stop.
                    checkNotNull(active.confirmation).observeRetainedOriginal(request).getNow(null)
                }
                val submitted = request.terminalSubmission()
                if (submitted != null) {
                    val state = source.originalReviewState(active.held)
                    current(active.held, call)
                    check(window.live())
                    active.resolution = when {
                        submitted && state == VeilDeviceReviewSource.State.DIRECTORY_RECORDED -> "confirmed"
                        !submitted && state == VeilDeviceReviewSource.State.STOPPED_BEFORE_SUBMISSION -> "aborted"
                        else -> null
                    }
                }
            } catch (failure: Exception) {
                if (active.firstFailure == null) active.firstFailure = failure
            }
        }
        return mapOf("kind" to "originalReview", "originalOperationRef" to active.held.reference,
            "resolution" to (active.resolution ?: "unresolved"),
            "nextStep" to when (active.resolution) {
                "confirmed" -> "none"
                "aborted" -> "new-draft"
                else -> "review-only"
            })
    }
}
