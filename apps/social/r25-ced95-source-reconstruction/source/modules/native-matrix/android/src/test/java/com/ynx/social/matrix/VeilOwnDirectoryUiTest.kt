package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Presentation and revalidation controls. No Source is installed or acquired. */
class VeilOwnDirectoryUiTest {
    private class Read : VeilOwnDirectoryUi.Original {
        var current = "fixture-A"
        var onCheck: () -> Unit = {}
        var opened = 0
        var dispatched = 0
        var checks = 0
        var closes = 0
        var first: Int? = null
        var valid = true
        var closing = false
        var selected = true
        var parentHeld = true
        var authHeld = true
        var bytes = "frozen".toByteArray()
        override fun account(): String {
            check(valid)
            return current
        }
        override fun open() { opened++ }
        override fun read(): ByteArray {
            dispatched++
            return bytes.copyOf()
        }
        override fun revalidateData(): ByteArray {
            checks++
            onCheck()
            return bytes.copyOf()
        }
        override fun inventory() = VeilNativeMatrixSource.DirectoryCleanupInventory(
            opened != 0, parentHeld && opened > closes, authHeld && opened > closes, closing, dispatched != 0 && selected, first != null, first ?: 0)
        override fun close() { closes++ }
    }

    @Test fun aTargetBorrowCannotSelectOrRelabelAReadOrReopenAfterClose() {
        val raw = Read()
        val ui = VeilOwnDirectoryUi(raw)
        var calls = 0
        fun borrow(who: String) = ui.withScopedDirectory(who) { ++calls }
        assertNull(borrow("fixture-A"))
        assertEquals(0, raw.dispatched)
        assertEquals("OBSERVED", ui.observe("read", "fixture-A")["state"])
        assertNull(borrow("fixture-B"))
        assertEquals(1, borrow("fixture-A"))
        assertEquals(1, raw.dispatched)
        ui.observe("close", "fixture-A")
        assertNull(borrow("fixture-A"))
        assertEquals(1, calls)
        val legacy = VeilOwnDirectoryUi(Read())
        legacy.observe("read")
        assertNull(legacy.withScopedDirectory("fixture-A") { error("unscoped") })
    }

    @Test fun onlyTheInitialSuccessfulUserReadCanTakeTheActorSubBorrow() {
        val original = Read()
        var selected = 0
        lateinit var ui: VeilOwnDirectoryUi
        ui = VeilOwnDirectoryUi(original) { expected ->
            assertEquals("fixture-A", expected)
            assertEquals(1, original.checks)
            assertEquals(1, ui.withScopedDirectory(expected) { ++selected })
        }
        assertEquals("NOT_REQUESTED", ui.observe("observe", "fixture-A")["state"])
        assertEquals("UNAVAILABLE", ui.observe("read", "fixture-B")["state"])
        assertEquals(0, selected)
        for (action in listOf("read", "observe", "read"))
            assertEquals("OBSERVED", ui.observe(action, "fixture-A")["state"])
        assertEquals(1, original.dispatched)
        assertEquals(1, selected)
        assertEquals("CLOSED", ui.observe("close", "fixture-A")["state"])
        assertEquals("CLOSED", ui.observe("read", "fixture-A")["state"])
        assertEquals(1, selected)
        assertEquals("OBSERVED", VeilOwnDirectoryUi(Read()) { error("legacy") }.observe("read")["state"])
        val stale = Read().apply { authHeld = false }
        assertEquals("RETAINED", VeilOwnDirectoryUi(stale) { ++selected }
            .observe("read", "fixture-A")["state"])
        assertEquals(1, selected)
    }

    @Test fun losingTheOwnerDuringCaptureWithdrawsTheDirectoryWithoutASecondRequest() {
        for (lose in listOf<(Read) -> Unit>({ it.authHeld = false }, { it.current = "fixture-B" },
                { it.first = 0 }, { it.closing = true })) {
            val original = Read()
            val ui = VeilOwnDirectoryUi(original) { lose(original) }
            for (action in listOf("read", "observe", "read")) {
                val result = ui.observe(action, "fixture-A")
                assertEquals("RETAINED", result["state"])
                assertNull(result["data"])
                assertEquals(true, result["firstFailureRetained"])
            }
            assertEquals(1, original.dispatched)
        }
    }

    @Test fun aTargetBorrowCannotPublishAfterAccountLossOrAuthRetirement() {
        for (fail in listOf<(Read) -> Unit>({ it.current = "fixture-B" },
            { it.authHeld = false }, { it.selected = false }, { it.first = 0 })) {
            val raw = Read()
            val ui = VeilOwnDirectoryUi(raw)
            ui.observe("read", "fixture-A")
            val result = runCatching { ui.withScopedDirectory("fixture-A") { fail(raw); "row" } }
            assertTrue(result.isFailure)
            assertEquals(1, raw.dispatched)
        }
    }

    @Test fun originalAccountMustStayCurrentThroughLastCheck() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        assertEquals("OBSERVED", ui.observe("read")["state"])
        read.onCheck = { read.current = "fixture-B" }
        val result = ui.observe("observe")
        assertEquals("RETAINED", result["state"])
        assertNull(result["data"])
        assertEquals(true, result["firstFailureRetained"])
        assertEquals(1, read.dispatched)
    }

    @Test fun firstReportedByTheLastCheckHidesTheCachedRowsEvenForRawZero() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        assertEquals("OBSERVED", ui.observe("read")["state"])
        read.onCheck = { read.first = 0 }
        val result = ui.observe("observe")
        assertEquals("RETAINED", result["state"])
        assertNull(result["data"])
        assertEquals(true, result["firstFailureRetained"])
    }

    @Test fun onlyTheExpectedAccountCanSelectAndDrainTheOriginal() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        assertEquals("UNAVAILABLE", ui.observe("read", "fixture-B")["state"])
        assertEquals(0, read.opened)
        assertEquals("OBSERVED", ui.observe("read", "fixture-A")["state"])
        assertEquals("UNAVAILABLE", ui.observe("observe", "fixture-B")["state"])
        assertEquals("UNAVAILABLE", ui.observe("close", "fixture-B")["state"])
        assertEquals("UNAVAILABLE", ui.observe("close")["state"])
        assertEquals("UNAVAILABLE", ui.observe("observe")["state"])
        read.current = "fixture-B"
        assertEquals("UNCONFIRMED", ui.observe("current", "fixture-B")["state"])
        read.current = "fixture-A"
        assertEquals(0, read.closes)
        assertEquals("frozen", ui.observe("observe", "fixture-A")["data"])
        assertEquals(1, read.dispatched)
        read.valid = false
        assertEquals("CLOSED", ui.observe("close", "fixture-A")["state"])
        assertEquals(1, read.closes)
    }

    @Test fun differentDataForTheFrozenReadCannotReplaceItOrRepublishItsOldBytes() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        assertEquals("frozen", ui.observe("read", "fixture-A")["data"])
        read.bytes = "change".toByteArray()
        val uncertain = ui.observe("observe", "fixture-A")
        assertNull(uncertain["data"])
        assertEquals(true, uncertain["firstFailureRetained"])
        read.bytes = "frozen".toByteArray()
        assertEquals("RETAINED", ui.observe("read", "fixture-A")["state"])
        assertEquals(1, read.dispatched)
        assertEquals(1, read.opened)
        assertEquals("CLOSED_ERROR", ui.observe("close", "fixture-A")["state"])
    }

    @Test fun thisDeviceCheckDoesNotSelectTheDirectoryOrGrantAnything() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        val result = ui.observe("current", "fixture-A")
        assertEquals(mapOf("version" to 1, "accountViewRef" to "fixture-A", "state" to "CURRENT_AT_CHECK"), result)
        assertEquals("NOT_REQUESTED", ui.observe("observe", "fixture-A")["state"])
        for (account in listOf("fixture-B", "fixture-A")) {
            if (account == "fixture-A") read.valid = false
            val refused = ui.observe("current", account)
            assertEquals("UNCONFIRMED", refused["state"])
            assertNull(refused["accountViewRef"])
        }
        assertEquals(0, read.opened + read.dispatched + read.checks + read.closes)
        assertThrows(IllegalArgumentException::class.java) { ui.observe("current") }
    }

    @Test fun currentCheckCannotClearTheDirectoryFirstOrReopenAfterClose() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        read.onCheck = { error("public-fault") }
        assertEquals("RETAINED", ui.observe("read", "fixture-A")["state"])
        assertEquals("CURRENT_AT_CHECK", ui.observe("current", "fixture-A")["state"])
        assertEquals("RETAINED", ui.observe("observe", "fixture-A")["state"])
        assertEquals("CLOSED_ERROR", ui.observe("close", "fixture-A")["state"])
        assertEquals("CURRENT_AT_CHECK", ui.observe("current", "fixture-A")["state"])
        assertEquals("CLOSED_ERROR", ui.observe("read", "fixture-A")["state"])
        assertEquals(1, read.dispatched)
        assertEquals(1, read.closes)
    }

    @Test fun aDifferentWorkerCannotProbeEitherStatus() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        val failures = mutableListOf<Throwable?>()
        Thread {
            for (mode in listOf("current", "read")) {
                failures += runCatching { ui.observe(mode, "fixture-A") }.exceptionOrNull()
            }
        }.apply { start(); join() }
        assertEquals(2, failures.size)
        assertTrue(failures.all { it is IllegalStateException })
        assertEquals(0, read.opened)
    }

    @Test fun observationCannotEnterTheReadBridgeAfterLosingTheOriginalSelection() {
        for (invalidate in listOf<(Read) -> Unit>(
            { it.selected = false }, { it.parentHeld = false }, { it.authHeld = false },
            { it.closing = true }, { it.first = 0 }
        )) {
            val read = Read()
            val ui = VeilOwnDirectoryUi(read)
            assertEquals("OBSERVED", ui.observe("read", "fixture-A")["state"])
            val before = read.checks
            invalidate(read)
            val reply = ui.observe("observe", "fixture-A")
            assertEquals("RETAINED", reply["state"])
            assertNull(reply["data"])
            assertEquals("must refuse before calling a bridge capable of the first read", before, read.checks)
            assertEquals(1, read.dispatched)
            assertEquals(1, read.opened)
        }
    }

    @Test fun missingSelectionOrLateCloseCannotPublishAnOtherwiseEqualRead() {
        for (closing in listOf(true, false)) {
            val read = Read()
            val ui = VeilOwnDirectoryUi(read)
            assertEquals("OBSERVED", ui.observe("read", "fixture-A")["state"])
            read.onCheck = { if (closing) read.closing = true else read.selected = false }
            val result = ui.observe("observe", "fixture-A")
            assertEquals("RETAINED", result["state"])
            assertNull(result["data"])
            assertEquals(1, read.dispatched)
        }
    }

    @Test fun aLegacyReadCannotBecomeAnAccountScopedDeviceListByEchoingItsAccount() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        assertEquals("OBSERVED", ui.observe("read")["state"])
        for (action in listOf("read", "observe")) {
            val result = ui.observe(action, "fixture-A")
            assertEquals("UNAVAILABLE", result["state"])
            assertNull(result["data"])
        }
        assertEquals(1, read.opened)
        assertEquals(1, read.dispatched)
        assertEquals("CLOSED", ui.observe("close", "fixture-A")["state"])
    }

    @Test fun aLostDirectoryOwnerAtPublicationCannotProvideAnAccountDeviceList() {
        for (parent in listOf(true, false)) {
            val read = Read()
            val ui = VeilOwnDirectoryUi(read)
            assertEquals("OBSERVED", ui.observe("read", "fixture-A")["state"])
            read.onCheck = { if (parent) read.parentHeld = false else read.authHeld = false }
            val result = ui.observe("observe", "fixture-A")
            assertEquals("RETAINED", result["state"])
            assertNull(result["data"])
            assertEquals(true, result["firstFailureRetained"])
            read.parentHeld = true
            read.authHeld = true
            assertEquals("RETAINED", ui.observe("read", "fixture-A")["state"])
            assertEquals(1, read.dispatched)
        }
    }

    @Test fun checkedAccountProjectionNarrowsOnlyTheSameObservedBytes() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        val idle = ui.observe("observe", "fixture-A")
        assertThrows(IllegalArgumentException::class.java) {
            VeilOwnDirectoryUi.checkedView(idle, "fixture-A", "1")
        }
        assertEquals(0, read.opened)
        val original = ui.observe("read", "fixture-A")
        for (wrong in listOf(original + ("firstFailureRetained" to true),
            original + ("accountViewRef" to "fixture-B"), original + ("data" to null))) {
            assertThrows(IllegalArgumentException::class.java) {
                VeilOwnDirectoryUi.checkedView(wrong, "fixture-A", "1")
            }
        }
        val result = VeilOwnDirectoryUi.checkedView(original, "fixture-A", "1")
        assertEquals(original + mapOf("version" to 2, "checkedViewRevision" to "1"), result)
        assertEquals(1, read.opened)
        assertEquals(1, read.dispatched)
    }

    @Test fun failedInitialAccountCheckCannotReachTheDirectory() {
        val read = Read()
        val ui = VeilOwnDirectoryUi(read)
        read.valid = false
        assertEquals("RETAINED", ui.observe("read", "fixture-A")["state"])
        read.valid = true
        assertEquals("RETAINED", ui.observe("read", "fixture-A")["state"])
        assertEquals(0, read.opened + read.dispatched)
    }
}
