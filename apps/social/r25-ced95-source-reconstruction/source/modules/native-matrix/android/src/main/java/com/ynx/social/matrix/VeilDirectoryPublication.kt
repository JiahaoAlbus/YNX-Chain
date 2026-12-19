package com.ynx.social.matrix

/**
 * One bridge call takes two turns on the engine worker. Holding the engine
 * alone does not bind the second turn to the first Source or product. Object
 * identity can only veto delivery. The actual Source performs both checks.
 */
internal class VeilDirectoryPublication(val action: String, val account: String?) {
    private class Origin(val worker: Thread, val matrix: Any, val binding: Any?, val business: Any?,
                         val result: Map<String, Any?>)

    private var selected = false
    private var original: Origin? = null

    fun observe(matrix: Any, binding: Any?, business: Any?, publishing: Boolean,
                read: (String, String?) -> Map<String, Any?>): Map<String, Any?> {
        if (!publishing) {
            check(!selected) { "VEIL_DIRECTORY_ALREADY_SELECTED" }
            selected = true
            // All values are immutable scalars. Never retain a mutable map
            // as the baseline for comparison with the publication response.
            val result = read(action, account)
            if (result["state"] != "UNAVAILABLE" && result["state"] != "UNCONFIRMED")
                original = Origin(Thread.currentThread(), matrix, binding, business, result.toMap())
            return result
        }
        val first = checkNotNull(original) { "VEIL_DIRECTORY_ORIGINAL_REQUIRED" }
        check(first.worker === Thread.currentThread()) { "VEIL_DIRECTORY_WORKER_CHANGED" }
        original = null // consumed before any callback, including an exceptional check
        check(first.matrix === matrix && (action == "close" ||
            first.binding === binding && first.business === business)) { "VEIL_DIRECTORY_OWNER_CHANGED" }

        val checked = read(if (action == "current") "current" else "observe", account)
        val before = first.result
        if (checked == before) return checked
        // A later observation may withdraw data, never replace the view,
        // bytes, account or local confirmation, or promote a prior failure.
        check(checked["data"] == null && checked["state"] != "OBSERVED" &&
            checked["state"] != "CURRENT_AT_CHECK" &&
            (checked["accountViewRef"] == null || checked["accountViewRef"] == before["accountViewRef"])) {
            "VEIL_DIRECTORY_ORIGINAL_CHANGED"
        }
        if (before["firstFailureRetained"] == true && checked["firstFailureRetained"] != true) {
            check(before["data"] == null && before["state"] in setOf("RETAINED", "CLOSING", "CLOSED_ERROR"))
            return before
        }
        return checked
    }
}
