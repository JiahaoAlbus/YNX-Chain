package com.ynx.social.matrix

import com.ynx.social.matrix.VeilDeviceReviewSource.State

/**
 * Display-only facts, extracted on the original worker. A directory epoch is
 * not a target registration generation. Never export a permit, body, proof,
 * digest, native token, Java dialog, or the click receipt to JS.
 */
internal class VeilDeviceReviewTarget private constructor(
    val id: String,
    val directoryEpoch: String,
) {
    companion object {
        fun from(original: VeilDeviceRevocationResult.Original) =
            VeilDeviceReviewTarget(original.device, original.directoryEpoch)
    }

    fun confirmationText() = "Confirm revocation for device $id.\nOriginal directory epoch $directoryEpoch.\n" +
        "Revocation of message sessions and relay delivery must be checked separately."
}

internal class VeilDeviceReviewReceipt private constructor(
    private val target: VeilDeviceReviewTarget,
    private val progress: Progress,
    private val recordedDirectoryEpoch: String?,
) {
    enum class Progress {
        AWAITING_CONFIRMATION, SUBMISSION_UNCONFIRMED, STOP_UNCONFIRMED, UNKNOWN,
        STOPPED_BEFORE_SUBMISSION, DIRECTORY_RECORDED
    }

    val terminal get() = progress == Progress.DIRECTORY_RECORDED || progress == Progress.STOPPED_BEFORE_SUBMISSION

    val resolution get() = when (progress) {
        Progress.DIRECTORY_RECORDED -> "confirmed"
        Progress.STOPPED_BEFORE_SUBMISSION -> "aborted"
        else -> "unresolved"
    }

    val nextStep get() = when (progress) {
        Progress.DIRECTORY_RECORDED -> "none"
        Progress.STOPPED_BEFORE_SUBMISSION -> "new-draft"
        else -> "review-only"
    }

    companion object {
        // Disagreement leaves the slot unconfirmed. Only the exact selected
        // request can supply a validated original result or a terminal stop.
        fun describe(target: VeilDeviceReviewTarget, state: State,
                     request: VeilDeviceRevocationConfirmation.Request?): VeilDeviceReviewReceipt {
            check(request == null || request.displayTarget === target)
            val progress = when {
                state == State.DIRECTORY_RECORDED && request?.terminalSubmission() == true -> Progress.DIRECTORY_RECORDED
                state == State.STOPPED_BEFORE_SUBMISSION && request?.terminalSubmission() == false -> Progress.STOPPED_BEFORE_SUBMISSION
                else -> request?.pendingProgress() ?: Progress.UNKNOWN
            }
            val recorded = if (progress == Progress.DIRECTORY_RECORDED)
                checkNotNull(request).recordedEpoch(target) else null
            return VeilDeviceReviewReceipt(target, progress, recorded)
        }
    }

    fun presentation(): Map<String, String> = buildMap {
        put("id", target.id)
        put("directoryEpoch", target.directoryEpoch)
        put("progress", progress.name)
        if (recordedDirectoryEpoch != null) put("recordedDirectoryEpoch", recordedDirectoryEpoch)
    }
}
