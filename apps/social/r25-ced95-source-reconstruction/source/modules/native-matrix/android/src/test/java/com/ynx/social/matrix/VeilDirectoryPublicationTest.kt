package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.FutureTask

/** Only identity comparisons and presentation. No Source, credentials or JNI. */
class VeilDirectoryPublicationTest {
    private val account = "public"
    private val matrix = Any()
    private val binding = Any()
    private val business = Any()
    private val empty = VeilNativeMatrixSource.DirectoryCleanupInventory(
        false, false, false, false, false, false, 0)

    @Test fun firstReadAndRevalidationCannotTradePlacesOrForgetAFirstCause() {
        val open = empty.copy(started = true, parentHeld = true, authHeld = true)
        for (recheck in listOf(false, true)) {
            val facts = open.copy(readSelected = recheck)
            facts.requireReadPhase(recheck)
            for (invalid in listOf(empty, facts.copy(parentHeld = false), facts.copy(authHeld = false),
                facts.copy(closing = true), facts.copy(readSelected = !recheck))) {
                assertThrows(IllegalStateException::class.java) { invalid.requireReadPhase(recheck) }
            }
            for (raw in listOf(0, 16, -7)) {
                val first = assertThrows(VeilNativeMatrixSource.Refused::class.java) {
                    facts.copy(firstPresent = true, originalFirstRaw = raw, closing = true).requireReadPhase(recheck)
                }
                assertEquals(raw.toLong(), first.status)
            }
        }
    }

    @Test fun absentOrContradictoryFactsCannotDrainAnEstablishedChild() {
        val life = VeilNativeMatrixSource.DirectoryLifetime()
        life.observe(empty)
        assertFalse(life.drained)
        life.opened()
        life.beginClose()
        assertThrows(IllegalStateException::class.java) { life.observe(empty) }
        val known = empty.copy(started = true, readSelected = true)
        assertThrows(IllegalStateException::class.java) { life.observe(known) }
        for (parent in listOf(false, true)) {
            life.observe(known.copy(closing = true, parentHeld = parent, authHeld = !parent))
            assertFalse(life.drained)
        }
        life.observe(known.copy(closing = true, firstPresent = true, originalFirstRaw = 0))
        assertTrue(life.drained)
        assertThrows(IllegalStateException::class.java) { life.observe(empty) }
        assertThrows(IllegalStateException::class.java) { life.observe(known.copy(parentHeld = true)) }
    }

    @Test fun evenAPartialOpenRetainsTheSlotUntilBothChildrenAreGone() {
        val life = VeilNativeMatrixSource.DirectoryLifetime()
        val partial = empty.copy(started = true, parentHeld = true, firstPresent = true)
        life.observe(partial)
        life.beginClose()
        assertThrows(IllegalStateException::class.java) { life.observe(empty) }
        life.observe(partial.copy(closing = true))
        assertFalse(life.drained)
        life.observe(partial.copy(closing = true, parentHeld = false))
        assertTrue(life.drained)
    }

    private val visible = mapOf("version" to 2, "state" to "OBSERVED", "accountViewRef" to account,
        "checkedViewRevision" to "7", "data" to "original", "firstFailureRetained" to false)
    private fun hidden(state: String, first: Boolean) = mapOf("version" to 1, "state" to state,
        "accountViewRef" to account, "firstFailureRetained" to first, "data" to null)
    private fun original(action: String = "read", result: Map<String, Any?> = visible) =
        VeilDirectoryPublication(action, account).also { invocation ->
            assertEquals(result, invocation.observe(matrix, binding, business, false) { mode, who ->
                assertEquals(action, mode)
                assertEquals(account, who)
                result
            })
        }

    @Test fun recheckCanOnlyObserveTheSameBytesAndRevisionOnce() {
        val call = original()
        assertEquals(visible, call.observe(matrix, binding, business, true) { action, who ->
            assertEquals("observe", action)
            assertEquals(account, who)
            visible.toMap()
        })
        for (publish in listOf(true, false)) assertThrows(IllegalStateException::class.java) {
            call.observe(matrix, binding, business, publish) { _, _ -> throw AssertionError() }
        }
        for (replacement in listOf(visible + ("accountViewRef" to "other"), visible + ("data" to "different"),
            visible + ("checkedViewRevision" to "9"), visible - "checkedViewRevision" + ("version" to 1))) {
            assertThrows(IllegalStateException::class.java) {
                original().observe(matrix, binding, business, true) { _, _ -> replacement }
            }
        }
    }

    @Test fun sameAccountCannotTransferAnInvocationToAnotherOwnerOrWorker() {
        for (i in 0..2) {
            val call = original()
            assertThrows(IllegalStateException::class.java) {
                call.observe(if (i == 0) Any() else matrix, if (i == 1) Any() else binding,
                    if (i == 2) Any() else business, true) { _, _ -> throw AssertionError() }
            }
        }
        val call = original()
        val other = FutureTask {
            assertThrows(IllegalStateException::class.java) {
                call.observe(matrix, binding, business, true) { _, _ -> throw AssertionError() }
            }
        }
        Thread(other).start()
        other.get()
        assertEquals(visible, call.observe(matrix, binding, business, true) { _, _ -> visible })
    }

    @Test fun noRecoveryFromALaterSuccessAndNoLossOfTheOriginalFailure() {
        for (state in listOf("NOT_REQUESTED", "RETAINED", "CLOSING", "CLOSED_ERROR")) {
            assertThrows(IllegalStateException::class.java) {
                original("observe", hidden(state, state != "NOT_REQUESTED")).observe(
                    matrix, binding, business, true) { _, _ -> visible }
            }
        }
        val failure = hidden("RETAINED", true)
        assertEquals(failure, original("observe", failure).observe(matrix, binding, business, true) { _, _ ->
            VeilOwnDirectoryUi.unavailable()
        })
        assertEquals(failure, original().observe(matrix, binding, business, true) { _, _ -> failure })
    }

    @Test fun closeRechecksTheChildWithoutRequiringAnAttachedProductOrSelectingCloseTwice() {
        val closing = hidden("CLOSING", true)
        val closed = hidden("CLOSED_ERROR", true)
        assertEquals(closed, original("close", closing).observe(matrix, null, null, true) { action, _ ->
            assertEquals("observe", action)
            closed
        })
        assertThrows(IllegalStateException::class.java) {
            original("close", closing).observe(Any(), null, null, true) { _, _ -> throw AssertionError() }
        }
    }

    @Test fun localRecheckCannotPromoteAnUnconfirmedResultOrBorrowAnotherAccount() {
        val current = mapOf("version" to 1, "state" to "CURRENT_AT_CHECK", "accountViewRef" to account)
        val lost = mapOf("version" to 1, "state" to "UNCONFIRMED", "accountViewRef" to null)
        assertEquals(lost, original("current", current).observe(matrix, binding, business, true) { action, _ ->
            assertEquals("current", action)
            lost
        })
        assertThrows(IllegalStateException::class.java) {
            original("current", lost).observe(matrix, binding, business, true) { _, _ -> throw AssertionError() }
        }
        assertThrows(IllegalStateException::class.java) {
            original("current", current).observe(matrix, binding, business, true) { _, _ ->
                current + ("accountViewRef" to "other")
            }
        }
    }
}
