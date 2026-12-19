package com.ynx.social.matrix

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/** Presentation of one real same-worker Source read. Never a Source constructor,
 * device grant, signing review, background retry or replacement read operation. */
internal class VeilOwnDirectoryUi(
    private val original: Original,
    private val captureActor: ((String) -> Unit)? = null,
) {
    internal interface Original {
        fun account(): String
        fun open()
        fun read(): ByteArray
        fun revalidateData(): ByteArray
        fun inventory(): VeilNativeMatrixSource.DirectoryCleanupInventory
        fun close()
    }
    private val worker = Thread.currentThread()
    private var selected = false
    private var closed = false
    private var physicallyClosed = false
    private var account: String? = null
    private var scopedRead = false
    private var actorSelected = false
    private var data: String? = null
    private var first: Throwable? = null
    private fun remember(t: Throwable) {
        if (first == null) first = t
        data = null
    }
    private fun requireOriginalCurrent() {
        val inventory = original.inventory()
        if (inventory.firstPresent) throw VeilNativeMatrixSource.Refused(inventory.originalFirstRaw.toLong())
        check(inventory.started && inventory.readSelected && !inventory.closing)
        // Cleanup bits can veto a publication, never authorize it. The
        // selected read and accepted actor must still pass their own checks.
        if (scopedRead) check(inventory.parentHeld && inventory.authHeld)
    }
    // This check is independent of the directory child, including after a failed
    // GET or a close. It cannot select, retire or replace a directory operation.
    private fun localStatus(expected: String): Map<String, Any?> {
        val confirmed = try {
            (account == null || account == expected) && original.account() == expected
        } catch (t: Throwable) {
            if (localFirst == null) localFirst = t
            false
        }
        return mapOf("version" to 1, "accountViewRef" to if (confirmed) expected else null,
            "state" to if (confirmed) "CURRENT_AT_CHECK" else "UNCONFIRMED")
    }
    private var localFirst: Throwable? = null
    // Only a directory explicitly read under this account may be borrowed.
    // Do not open/read the network or relabel a legacy unscoped read here.
    fun <T> withScopedDirectory(expected: String, borrow: () -> T): T? {
        check(Thread.currentThread() === worker)
        if (!selected || !scopedRead || closed || physicallyClosed || data == null ||
            first != null || expected != account) return null
        fun current() {
            check(Thread.currentThread() === worker && selected && scopedRead &&
                !closed && !physicallyClosed && data != null && first == null &&
                expected == account && original.account() == expected)
            requireOriginalCurrent()
        }
        current()
        val result = borrow()
        current()
        return result
    }

    fun observe(action: String, expectedAccount: String? = null): Map<String, Any?> {
        check(Thread.currentThread() === worker)
        if (expectedAccount != null) require(expectedAccount.length in 1..512)
        if (action == "current") return localStatus(requireNotNull(expectedAccount))
        require(action in setOf("read", "observe", "close"))
        // A mismatched UI scope must not consume even the one-shot read or
        // close the existing child. Cleanup of a bound child needs no new grant.
        if (scopedRead && expectedAccount == null) return unavailable()
        if (expectedAccount != null && account != null && expectedAccount != account) return unavailable()
        // Do not relabel a legacy unscoped selection as a scoped one. Allow
        // its original cleanup and observation through the original entry.
        if (expectedAccount != null && selected && !scopedRead && action != "close") return unavailable()
        if (physicallyClosed) return closedView()
        if (action == "close") {
            if (expectedAccount != null && account == null) return unavailable()
            closed = true // UI cannot reopen this original, including partial close.
            data = null
            try { original.close() } catch (t: Throwable) { remember(t) }
        } else if (action == "read" && !selected && !closed && first == null) {
            try {
                val actor = original.account()
                if (expectedAccount != null && actor != expectedAccount) return unavailable()
                account = actor
                scopedRead = expectedAccount != null
                selected = true // before any open / request
                original.open()
                val bytes = original.read()
                require(bytes.size in 1..(4 * 1024 * 1024))
                val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
                check(original.account() == account)
                data = text
            } catch (t: Throwable) { remember(t) }
        }
        val inventory = try { original.inventory() } catch (t: Throwable) {
            remember(t); return view("RETAINED", null)
        }
        if (inventory.firstPresent) remember(VeilNativeMatrixSource.Refused(inventory.originalFirstRaw.toLong()))
        if (closed) {
            if (inventory.held) return view("CLOSING", null)
            physicallyClosed = true
            return closedView()
        }
        if (first != null) return view("RETAINED", null)
        if (!selected) return view("NOT_REQUESTED", null)
        val text = data ?: return view("RETAINED", null)
        return try {
            // Every UI publication needs fresh same-owner current/account.
            check(original.account() == account)
            // The directory bridge can also select the first network read.
            // Check custody before entering it, not only after it returns.
            requireOriginalCurrent()
            val checked = original.revalidateData()
            requireOriginalCurrent()
            check(checked.contentEquals(text.toByteArray(Charsets.UTF_8))) { "VEIL_DIRECTORY_ORIGINAL_CHANGED" }
            check(original.account() == account)
            // The live directory itself counts as retained Source work. Take
            // this read-only sub-borrow here, before the general action gate.
            // An observation, a legacy read or a repeated tap cannot select it.
            if (action == "read" && scopedRead && !actorSelected && captureActor != null) {
                actorSelected = true
                captureActor.invoke(checkNotNull(account))
                requireOriginalCurrent()
                check(!closed && !physicallyClosed && data === text && original.account() == account)
            }
            view("OBSERVED", text)
        } catch (t: Throwable) { remember(t); view("RETAINED", null) }
    }
    private fun closedView() = view(if (first != null) "CLOSED_ERROR" else "CLOSED", null)
    private fun view(state: String, value: String?): Map<String, Any?> = mapOf(
        "version" to 1, "state" to state, "accountViewRef" to account,
        "data" to value, "firstFailureRetained" to (first != null))
    companion object {
        // The revision is a presentation fence, not a device lifetime or
        // authorization. Reuse the already revalidated bytes exactly once.
        fun checkedView(result: Map<String, Any?>, account: String, revision: String): Map<String, Any?> {
            require(result["state"] == "OBSERVED" && result["version"] == 1 &&
                result["accountViewRef"] == account && result["firstFailureRetained"] == false &&
                result["data"] is String && revision.length in 1..512)
            return result + mapOf("version" to 2, "checkedViewRevision" to revision)
        }

        fun unavailable(): Map<String, Any?> = mapOf("version" to 1, "state" to "UNAVAILABLE",
            "accountViewRef" to null, "data" to null, "firstFailureRetained" to false)
    }
}
