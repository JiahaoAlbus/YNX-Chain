package com.ynx.social.matrix

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/** Presentation of one real same-worker Source read. Never a Source constructor,
 * device grant, signing review, background retry or replacement read operation. */
internal class VeilOwnDirectoryUi(private val original: Original) {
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
    fun observe(action: String, expectedAccount: String? = null): Map<String, Any?> {
        check(Thread.currentThread() === worker)
        if (expectedAccount != null) require(expectedAccount.length in 1..512)
        if (action == "current") return localStatus(requireNotNull(expectedAccount))
        require(action in setOf("read", "observe", "close"))
        // A mismatched UI scope must not consume even the one-shot read or
        // close the existing child. Cleanup of a bound child needs no new grant.
        if (scopedRead && expectedAccount == null) return unavailable()
        if (expectedAccount != null && account != null && expectedAccount != account) return unavailable()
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
            val checked = original.revalidateData()
            requireOriginalCurrent()
            check(checked.contentEquals(text.toByteArray(Charsets.UTF_8))) { "VEIL_DIRECTORY_ORIGINAL_CHANGED" }
            check(original.account() == account)
            view("OBSERVED", text)
        } catch (t: Throwable) { remember(t); view("RETAINED", null) }
    }
    private fun closedView() = view(if (first != null) "CLOSED_ERROR" else "CLOSED", null)
    private fun view(state: String, value: String?): Map<String, Any?> = mapOf(
        "version" to 1, "state" to state, "accountViewRef" to account,
        "data" to value, "firstFailureRetained" to (first != null))
    companion object {
        fun unavailable(): Map<String, Any?> = mapOf("version" to 1, "state" to "UNAVAILABLE",
            "accountViewRef" to null, "data" to null, "firstFailureRetained" to false)
    }
}
