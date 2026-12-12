package com.ynx.social.matrix

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

/** Actual protected recordStore + actual Source terminal-query adapter with
 * existing PUBLIC Native controls. Not twelve real sends, disk reboot or grants.
 * No histories/chunks/keys are erased to make quota tests pass. */
class VeilAttachmentSelectionLifecycleTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    private class Fixture(initialize: Boolean = true) {
        val source: VeilNativeMatrixSource
        val account = "public-account"
        val store: VeilMatrixProductBinding.Store
        init {
            VeilMatrixSourcePublicNative.reset()
            val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
            source = VeilNativeMatrixSource.capture(ports) {}; store = source.recordStore
            if (initialize) store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
                it.state(JSONObject().put("version", 1).put("account", account).put("revision", 5).put("active", "room-a"))
            }
        }
        fun owner() = VeilSourceAttachmentStore(source, store, source.originalCourier(), null)
        fun key(id: String, part: String) = VeilAttachmentSelectionLifecycle.key(id, part)
        val wire = ByteArray(96) { (it * 13).toByte() }
        fun seed(id: String = UUID.randomUUID().toString(), phase: String = "MEDIA_OBSERVED", status: String = "CLOSED"): String {
            val route = source.routes().single()
            VeilSourceAttachmentContent.Descriptor(id, route.roomId, route.localSender, route.remoteSender,
                "PUBLIC-file.bin", "application/octet-stream", "", 40, wire.size, "2".repeat(64),
                VeilSourceAttachmentContent.hash(wire), ByteArray(32) { 7 }).use { descriptor ->
                descriptor.withMedia("mxc://example.invalid/PUBLIC_media").use { uploaded ->
                    store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                        VeilAttachmentSelectionLifecycle.register(records, account, id, wire.size.toLong())
                        records.history(key(id, "meta"), JSONObject().put("version", 1).put("id", id).put("account", account)
                            .put("conversation", "room-a").put("view", "5").put("epoch", 3).put("phase", phase)
                            .put("descriptor", descriptor.encoded(false)).put("chunks", 1))
                        records.history(key(id, "0"), JSONObject().put("bytes", VeilSourceAttachmentContent.base64(wire)))
                        records.operation(id, JSONObject().put("version", 1).put("reference", id).put("logicalId", id)
                            .put("account", account).put("type", "message").put("direction", "outgoing").put("status", status)
                            .put("conversationId", "room-a").put("roomId", route.roomId).put("sender", route.localSender)
                            .put("body", "PUBLIC caption").put("attachmentDescriptor", uploaded.encoded())
                            .put("originalCommand", JSONObject().put("type", "sendAttachment").put("selectionReference", id))
                            .put("originalContext", JSONObject().put("accountViewRef", account)))
                    }
                }
            }
            return id
        }
        fun active() = store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { VeilAttachmentSelectionLifecycle.active(it, account).map { row -> row.getString("id") } }
        fun operation(id: String) = store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { checkNotNull(it.operation(id)).toString() }
        fun meta(id: String) = store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { checkNotNull(it.history(key(id, "meta"))).toString() }
        fun chunk(id: String) = store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { checkNotNull(it.history(key(id, "0"))).toString() }
    }
    private fun failure(block: () -> Unit): Throwable { try { block() } catch (error: Throwable) { return error }; throw AssertionError("Expected refusal") }
    @Test fun moreThanEightConfirmedSelectionsReleaseQuotaWithoutDeletingHistoryKeysOrCiphertext() {
        val f = Fixture(); VeilMatrixSourcePublicNative.terminalObservation = 1
        val retained = mutableMapOf<String, Triple<String, String, String>>()
        repeat(12) {
            val id = f.seed(); retained[id] = Triple(f.operation(id), f.meta(id), f.chunk(id))
            assertEquals(listOf(id), f.active()); assertTrue(f.owner().reconcileOneFinalizedQuota(f.account))
            assertTrue(f.active().isEmpty())
        }
        assertEquals(12, VeilMatrixSourcePublicNative.terminalQueries)
        retained.forEach { (id, original) ->
            assertEquals(original.first, f.operation(id)); assertEquals(original.second, f.meta(id)); assertEquals(original.third, f.chunk(id))
            assertTrue(JSONObject(f.meta(id)).has("descriptor"))
        }
        assertEquals(0, VeilMatrixSourcePublicNative.recordRemoveAttempts)
    }
    @Test fun unknownAndClaimedOriginalsStayReservedEvenWhenAnotherMessageIsConfirmed() {
        val f = Fixture(); val unknown = f.seed(phase = "UNKNOWN", status = "UNKNOWN"); val claimed = f.seed(phase = "CLAIMED", status = "PREPARED")
        val originalUnknown = f.operation(unknown); val originalMeta = f.meta(unknown); val originalChunk = f.chunk(unknown)
        val done = f.seed(); VeilMatrixSourcePublicNative.terminalObservation = 1
        assertTrue(f.owner().reconcileOneFinalizedQuota(f.account)); assertFalse(done in f.active())
        assertEquals(setOf(unknown, claimed), f.active().toSet()); assertFalse(f.owner().reconcileOneFinalizedQuota(f.account))
        assertEquals(originalUnknown, f.operation(unknown)); assertEquals(originalMeta, f.meta(unknown)); assertEquals(originalChunk, f.chunk(unknown))
        assertEquals(0, VeilMatrixSourcePublicNative.recordRemoveAttempts)
    }
    @Test fun storedClosedAloneAndNativeUnknownCannotReleaseAnyQuota() {
        val f = Fixture(); val id = f.seed(); val meta = f.meta(id)
        VeilMatrixSourcePublicNative.terminalObservation = 3
        assertFalse(f.owner().reconcileOneFinalizedQuota(f.account)); assertEquals(listOf(id), f.active()); assertEquals(meta, f.meta(id))
        VeilMatrixSourcePublicNative.terminalObservation = 2
        assertFalse(f.owner().reconcileOneFinalizedQuota(f.account)); assertEquals(listOf(id), f.active())
    }
    @Test fun recreatedConsumerReadsSameProtectedQuotaAndDoesNotRepeatOrInventSend() {
        val f = Fixture(); val unknown = f.seed(phase = "UNKNOWN", status = "UNKNOWN"); val done = f.seed()
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val first = f.owner(); assertTrue(first.reconcileOneFinalizedQuota(f.account))
        val queries = VeilMatrixSourcePublicNative.terminalQueries
        val second = f.owner(); assertFalse(second.reconcileOneFinalizedQuota(f.account))
        assertEquals(listOf(unknown), f.active()); assertEquals(queries, VeilMatrixSourcePublicNative.terminalQueries)
        assertEquals("CLOSED", JSONObject(f.operation(done)).getString("status")); assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
    }
    @Test fun twoLargeReservationsAllowSmallFileWithoutWorstCaseReservation() {
        val f = Fixture()
        f.store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            repeat(2) { VeilAttachmentSelectionLifecycle.register(records, f.account, UUID.randomUUID().toString(), VeilSourceAttachmentCrypto.MAX_WIRE.toLong()) }
            assertTrue(VeilAttachmentSelectionLifecycle.canAdmit(records, f.account, 96))
            assertFalse(VeilAttachmentSelectionLifecycle.canAdmit(records, f.account, VeilSourceAttachmentCrypto.MAX_WIRE.toLong()))
        }
    }
    @Test fun changingOriginalDuringTerminalQueryCannotFreeStaleSelection() {
        val f = Fixture(); val id = f.seed(); VeilMatrixSourcePublicNative.terminalObservation = 1
        VeilMatrixSourcePublicNative.terminalHook = {
            f.store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                val value = checkNotNull(records.operation(id)); value.put("body", "PUBLIC newer original"); records.operation(id, value)
            }
        }
        failure { f.owner().reconcileOneFinalizedQuota(f.account) }
        assertEquals(listOf(id), f.active()); assertFalse(JSONObject(f.meta(id)).has("selectionState"))
    }
    @Test fun releasedCiphertextCanStillBeAssembledOfflineWithoutReusingSendSelection() {
        val f = Fixture(); val id = f.seed(); VeilMatrixSourcePublicNative.terminalObservation = 1
        assertTrue(f.owner().reconcileOneFinalizedQuota(f.account))
        val saved = JSONObject(f.operation(id))
        val reader = f.owner()
        VeilSourceAttachmentContent.decode(saved.getString("attachmentDescriptor")).use { descriptor ->
            f.store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { records ->
                val wire = reader.readCached(records, descriptor, f.account)
                try { assertArrayEquals(f.wire, wire) } finally { wire?.fill(0) }
            }
        }
        val command = mapOf<String, Any?>("type" to "sendAttachment", "conversationId" to "room-a", "selectionReference" to id, "caption" to "PUBLIC caption")
        val context = mapOf<String, Any?>("accountViewRef" to f.account, "epoch" to 3, "viewRevision" to "5")
        failure { f.owner().prepare(command, context, f.source.routes().single()) }
        assertEquals(0, VeilMatrixSourcePublicNative.recordRemoveAttempts)
    }
    @Test fun uncertainQuotaCommitIsNotFinishedAgainAndDoesNotChangeMessageHistory() {
        val f = Fixture(); val id = f.seed(); val original = f.operation(id); VeilMatrixSourcePublicNative.terminalObservation = 1
        VeilMatrixSourcePublicNative.finishHook = {
            if (VeilMatrixSourcePublicNative.currentRecordKind == 4) VeilMatrixSourcePublicNative.finishStatus = 16
        }
        failure { f.owner().reconcileOneFinalizedQuota(f.account) }
        val finishes = VeilMatrixSourcePublicNative.finishCalls
        failure { f.owner().reconcileOneFinalizedQuota(f.account) }
        assertEquals(finishes, VeilMatrixSourcePublicNative.finishCalls); assertNotNull(f.source.retainedFailure())
        // Existing PUBLIC native snapshot retains rows, never a disk-restart claim.
        assertTrue(VeilMatrixSourcePublicNative.rows.values.any { String(it, Charsets.UTF_8) == original })
    }
    @Test fun provenTerminalCanFreeQuotaWhilePreservingOriginalUnknownReceiptAndCiphertext() {
        val f = Fixture(); val id = f.seed(phase = "UNKNOWN", status = "CLOSED"); val original = f.operation(id); val chunk = f.chunk(id)
        VeilMatrixSourcePublicNative.terminalObservation = 1
        assertTrue(f.owner().reconcileOneFinalizedQuota(f.account)); assertTrue(f.active().isEmpty())
        assertEquals("UNKNOWN", JSONObject(f.meta(id)).getString("phase")); assertEquals(original, f.operation(id)); assertEquals(chunk, f.chunk(id))
    }
    @Test fun missingChunksAreNotFalselyReportedAsPresentAndDoNotDeleteOtherOriginals() {
        val f = Fixture(); val id = f.seed(); VeilMatrixSourcePublicNative.terminalObservation = 1
        f.store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { it.removeHistory(f.key(id, "0")) }
        failure { f.owner().reconcileOneFinalizedQuota(f.account) }
        assertEquals(listOf(id), f.active()); assertFalse(JSONObject(f.meta(id)).has("selectionState"))
    }

    @Test fun eightUnknownsStayPinnedAcrossConsumerRecreationAndNeverTriggerSendOrTimeReset() {
        val f = Fixture(); val ids = (0 until 8).map { f.seed(phase = "UNKNOWN", status = "UNKNOWN") }
        VeilMatrixSourcePublicNative.terminalObservation = 1
        repeat(3) { assertFalse(f.owner().reconcileOneFinalizedQuota(f.account)) }
        assertEquals(ids, f.active())
        f.store.transaction(VeilMatrixProductBinding.RecordAccess.READ) { assertFalse(VeilAttachmentSelectionLifecycle.canAdmit(it, f.account, 96)) }
        assertEquals(0, VeilMatrixSourcePublicNative.terminalQueries); assertEquals(0, VeilMatrixSourcePublicNative.recordRemoveAttempts)
    }
    @Test fun initialEmptyProtectedStateDoesNotBreakNormalStartupRead() {
        val f = Fixture(initialize = false)
        assertFalse(f.owner().reconcileOneFinalizedQuota(f.account))
        assertEquals(0, VeilMatrixSourcePublicNative.recordWriteAttempts); assertEquals(0, VeilMatrixSourcePublicNative.terminalQueries)
    }

    @Test fun mismatchedProtectedJournalCannotReleaseAnotherSelectionsQuota() {
        val f = Fixture(); val a = f.seed(); val b = f.seed(phase = "UNKNOWN", status = "UNKNOWN")
        val other = JSONObject(f.operation(b)).put("status", "CLOSED")
        f.store.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { it.operation(a, other) }
        VeilMatrixSourcePublicNative.terminalObservation = 1
        failure { f.owner().reconcileOneFinalizedQuota(f.account) }
        assertEquals(setOf(a, b), f.active().toSet()); assertEquals(0, VeilMatrixSourcePublicNative.terminalQueries)
        assertEquals(0, VeilMatrixSourcePublicNative.recordRemoveAttempts)
    }

}
