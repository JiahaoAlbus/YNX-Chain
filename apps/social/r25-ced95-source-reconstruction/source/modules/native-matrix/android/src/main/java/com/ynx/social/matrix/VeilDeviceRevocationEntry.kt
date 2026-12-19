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
    // An authenticated own-device read does not imply a management permit.
    // Only Held, with its own original and private positive-click route, may
    // advance to preflight. Target observations never leave this worker.
    sealed interface Borrow
    class Held(
        val request: Request, val original: VeilRevocationOriginal,
        val accountViewRef: String, val viewRevision: String,
        // Opaque product reference reserved by the owner. Not an operation
        // digest, device ID, registration, receipt, or authorization token.
        val reference: String
    ) : Borrow {
        init {
            require(VeilDeviceRevocationEntry.deviceReference.matches(reference))
        }
        fun sameSelection(call: Request) = accountViewRef == call.context["accountViewRef"] &&
            viewRevision == call.context["viewRevision"] && request.context["epoch"] == call.context["epoch"]

        // Only the already-selected launch can answer status. A reference
        // narrows this association and cannot search another slot.
        fun matchesStatus(call: Request): Boolean {
            if (!sameSelection(call)) return false
            val command = call.command ?: return false
            if (command["type"] != "readRetainedDeviceReview") return false
            val launch = request.command ?: return false
            if (launch["type"] != "reviewDevice") return false
            if ("reviewReference" !in command) return "deviceId" !in command
            return launch["inspectionId"] != null && launch["reviewReference"] == reference &&
                command["reviewReference"] == reference && command["deviceId"] == original.target.presentation.id &&
                command["deviceId"] == launch["deviceId"]
        }
    }

    fun retainedDeviceReview(request: Request): Borrow?
    /** Optional read capability on the actual Source. Both lookups must borrow
     * the same original, with a separate Held for each exact bridge request.
     * Check the existing signed permit, actor, target registration/generation,
     * current directory epoch, expiry and non-revocation without opening, signing
     * or submitting anything. The inspection remains recheckable up to the
     * launch handoff. A positive answer cannot replace dialog.current. */
    interface Inspectable : VeilDeviceReviewSource {
        fun eligibleForReview(held: Held): Boolean
    }
    /** Same request, account, actor, target registration and native Source.
     * Query checks the original association, never renews review eligibility.
     * readRetainedDeviceReview only reads this exact held slot. Any echoed
     * ID/reference pair can reject a mismatch but cannot select a holder.
     * Refuse if the current association is not provable. */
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
    val incarnation = Any()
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
        var terminal: VeilDeviceReviewReceipt? = null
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
    // A short-lived pointer to Source-owned evidence, never an authority.
    // Do not keep an Activity or a transferable permission in this selection.
    private class Inspection(val held: VeilDeviceReviewSource.Held, val incarnation: Any)
    private var inspection: Inspection? = null

    companion object {
        val deviceReference = Regex("f06\\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
        fun routes(call: Request) = when (call.command?.get("type")) {
            "inspectDeviceReview", "readRetainedDeviceReview", "reviewDevice" -> true
            "reviewRecovery" -> (call.command["originalOperationRef"] as? String)?.matches(deviceReference) == true
            else -> false
        }

        fun refused(call: Request) = mapOf("kind" to "error", "code" to
            if (call.command?.get("type") == "reviewRecovery") "REVIEW_REQUIRED" else "UNAVAILABLE")
    }

    fun owns(selected: Business?, actual: VeilDeviceReviewSource) =
        Thread.currentThread() === worker && selected === business && actual === source

    private fun requireAssociation(held: VeilDeviceReviewSource.Held, call: Request) {
        check(!closed)
        verifyOwner(held, call)
        check(!closed)
    }

    private fun verifyOwner(held: VeilDeviceReviewSource.Held, call: Request) {
        check(Thread.currentThread() === worker && held.original.worker === worker)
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
        val submitted = active.request?.terminalSubmission() ?: return true
        if (active.terminal != null) return !source.deviceReviewDrained(active.held)
        if (!closed || submitted) return true
        // invalidate() has already ended the window. JS cannot ask for a
        // terminal reply now. Only a positively acknowledged, unsubmitted
        // stop can finish here. No readStop/readOriginal, network, retry,
        // new eligibility or publication of a result during owner shutdown.
        val held = active.held
        fun sameStoppedRequest() {
            check(slot === active && active.request?.terminalSubmission() == false)
            verifyOwner(held, held.request)
            held.original.target.requireSame(held.original.requireCurrentOriginal())
            business.requireDeliveryCurrent()
        }
        try {
            sameStoppedRequest()
            if (source.originalReviewState(held) != VeilDeviceReviewSource.State.STOPPED_BEFORE_SUBMISSION)
                return true
            sameStoppedRequest()
            if (!source.deviceReviewDrained(held)) return true
            sameStoppedRequest()
            return false
        } catch (failure: Exception) {
            if (active.firstFailure == null) active.firstFailure = failure
            throw failure
        }
    }

    // No "most recent by ID" lookup. An empty device list can lose the JS
    // affordance, not the selected owner. Never follow a changed account or
    // view without an explicit, independently retained recovery reference.
    fun requirePublication(selected: Business?, call: Request, window: VeilDeviceReviewWindow?, reference: String) {
        check(Thread.currentThread() === worker && selected === business)
        if (window == null || !window.live()) throw VeilDeviceReviewWindow.Ended()
        if (call.command?.get("type") == "inspectDeviceReview") {
            val inspected = checkNotNull(inspection)
            val original = inspected.held
            check(original.request === call && original.reference == reference)
            current(original, call)
            val provider = source as VeilDeviceReviewSource.Inspectable
            if (window.incarnation !== inspected.incarnation || !provider.eligibleForReview(original) || !window.live()) {
                inspection = null
                throw VeilDeviceReviewWindow.Ended()
            }
            return
        }
        val held = checkNotNull(slot).held
        check(reference == held.reference)
        if (call.command?.get("type") == "reviewDevice") check(call === held.request)
        else if (call.command?.get("type") == "readRetainedDeviceReview") check(held.matchesStatus(call))
        else check(call.command?.get("originalOperationRef") == reference)
        current(held, call)
        if (!window.live()) throw VeilDeviceReviewWindow.Ended()
    }

    fun process(selected: Business?, call: Request, window: VeilDeviceReviewWindow?,
                preflight: () -> String?): Map<String, Any?> {
        check(Thread.currentThread() === worker && routes(call))
        val previous = inspection
        inspection = null
        if (closed || business !== selected || window == null || !window.live()) return refused(call)
        val command = checkNotNull(call.command)
        val readRetained = command["type"] == "readRetainedDeviceReview"
        if (readRetained || command["type"] == "reviewRecovery") {
            val active = slot ?: return refused(call)
            if (readRetained) {
                if (!active.held.matchesStatus(call)) return refused(call)
            } else if (active.held.reference != command["originalOperationRef"] ||
                active.held.accountViewRef != call.context["accountViewRef"]) return refused(call)
            current(active.held, call)
            preflight()?.let { return mapOf("kind" to "error", "code" to it) }
            if (!window.live()) return refused(call)
            val result = review(active, call, window)
            if (!readRetained) return result
            // Status only. Do not grant a command, release any unrelated
            // pending item, or return a "new draft" next step to this caller.
            val status = mapOf("kind" to "retainedDeviceStatus", "id" to active.held.original.target.presentation.id,
                "originalOperationRef" to active.held.reference, "resolution" to result.getValue("resolution"))
            return if ("reviewReference" in command) status + ("deviceReceipt" to result.getValue("deviceReceipt"))
                else status
        }
        val inspecting = command["type"] == "inspectDeviceReview"
        val scoped = command.containsKey("inspectionId")
        val provider = source as? VeilDeviceReviewSource.Inspectable
        if ((inspecting || scoped) && provider == null) return refused(call)
        if (!inspecting && provider != null && !scoped) return refused(call)
        if (scoped && (previous == null || previous.incarnation !== window.incarnation ||
                previous.held.request.callId.toString() != command["inspectionId"] ||
                previous.held.reference != command["reviewReference"] ||
                !previous.held.sameSelection(call) ||
                previous.held.original.target.original.device != command["deviceId"])) return refused(call)
        if (blocksClose()) return mapOf("kind" to "error", "code" to "REVIEW_REQUIRED")
        business.requireDeliveryCurrent()
        if (business.hasRetainedWork()) return mapOf("kind" to "error", "code" to "REVIEW_REQUIRED")
        if (scoped) {
            // A separate launch borrow must not revive an expired inspection.
            // Check the original request while it is still the selected one,
            // before asking for a second Held or entering launch preflight.
            val inspected = checkNotNull(previous).held
            current(inspected, inspected.request)
            if (!checkNotNull(provider).eligibleForReview(inspected) || !window.live()) return refused(call)
        }
        val held = source.retainedDeviceReview(call) as? VeilDeviceReviewSource.Held ?: return refused(call)
        if (held.request !== call || held.original.worker !== worker ||
            held.original.target.display.original.sourceOriginal !== source ||
            held.original.target.original.device != command["deviceId"] ||
            held.accountViewRef != call.context["accountViewRef"] || held.viewRevision != command["viewRevision"] ||
            held.reference in usedReferences || held.original.target.original.operation in usedOperations) return refused(call)
        if (scoped && (previous?.held?.original !== held.original || held.reference != command["reviewReference"]))
            return refused(call)
        current(held, call)
        if (provider != null && !provider.eligibleForReview(held)) return refused(call)
        if (!window.live()) return refused(call)
        preflight()?.let { return mapOf("kind" to "error", "code" to it) }
        current(held, call)
        if (provider != null && !provider.eligibleForReview(held)) return refused(call)
        if (!window.live()) return refused(call)
        if (inspecting) {
            inspection = Inspection(held, window.incarnation)
            return mapOf("kind" to "deviceReviewCheck", "id" to held.original.target.original.device,
                "reference" to held.reference)
        }
        // Preserve the slot across post failures, worker refusal, and lost replies.
        val active = Slot(held)
        usedReferences.add(held.reference)
        usedOperations.add(held.original.target.original.operation)
        slot = active
        try {
            val confirmation = VeilDeviceRevocationConfirmation(executor)
            active.confirmation = confirmation
            check(!closed)
            val eligibility: (() -> Unit)? = provider?.let { actual ->
                { check(actual.eligibleForReview(held)) { "VEIL_REVIEW_NO_LONGER_CURRENT" } }
            }
            active.request = confirmation.request(window.activity, held.original, window, requireEligible = eligibility) {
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
        val target = active.held.original.target.presentation
        if (request != null && active.terminal == null) {
            try {
                current(active.held, call)
                check(window.live())
                if (request.retainedForRead()) {
                    // The owner executor runs inline on this exact worker.
                    // Never join the UI, submit the receipt, or repeat stop.
                    checkNotNull(active.confirmation).observeRetainedOriginal(request).getNow(null)
                }
                if (request.terminalSubmission() != null) {
                    val state = source.originalReviewState(active.held)
                    current(active.held, call)
                    check(window.live())
                    val observed = VeilDeviceReviewReceipt.describe(target, state, request)
                    if (observed.terminal) {
                        current(active.held, call)
                        check(window.live())
                        active.terminal = observed
                    }
                }
            } catch (failure: Exception) {
                if (active.firstFailure == null) active.firstFailure = failure
            }
        }
        val receipt = active.terminal ?: VeilDeviceReviewReceipt.describe(target, VeilDeviceReviewSource.State.UNKNOWN, request)
        return mapOf("kind" to "originalReview", "originalOperationRef" to active.held.reference,
            "deviceReceipt" to receipt, "resolution" to receipt.resolution, "nextStep" to receipt.nextStep)
    }
}
