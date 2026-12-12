package com.ynx.social.matrix

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

/** Actual normal Kotlin source/binding/business with the explicitly PUBLIC
 * host JNI double. No registered Native, Android, transport or grant acceptance. */
class VeilPersistedOriginalReviewTest {
    companion object {
        init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) }
    }
    @Before fun reset() = VeilMatrixSourcePublicNative.reset()
    private lateinit var lastBinding: VeilMatrixProductBinding
    private fun reopened(status: String): VeilNativeMessageBusiness {
        val ports = VeilNativeProductPorts()
        ports.acceptDeviceRecords(byteArrayOf(1), true)
        val source = VeilNativeMatrixSource.capture(ports) {}
        source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            records.state(JSONObject().put("version", 1).put("account", "public-account").put("revision", 5).put("active", JSONObject.NULL))
            records.operation("public-saved-original", JSONObject()
                .put("version", 1).put("reference", "public-saved-original").put("account", "public-account")
                .put("type", "contact").put("status", status).put("sequence", 1)
                .put("originalCommand", JSONObject().put("type", "requestContact").put("viewRevision", "1").put("identifier", "public-peer"))
                .put("originalContext", JSONObject().put("callId", 1).put("epoch", 1).put("action", "requestContact")
                    .put("accountViewRef", "public-account").put("viewRevision", "1")))
        }
        val binding = VeilMatrixProductBinding.owned(source, source.originalCourier())
        lastBinding = binding
        return VeilNativeMessageBusiness.owned(ports, binding).also { it.requireStartupProjection() }
    }
    private fun context(account: String = "public-account") = mapOf<String, Any?>(
        "callId" to 2, "epoch" to 2, "action" to "reviewRecovery", "accountViewRef" to account, "viewRevision" to "5")
    private val review = mapOf<String, Any?>("type" to "reviewRecovery", "originalOperationRef" to "public-saved-original")
    @Test fun restartWithoutRuntimePendingCanObserveTheSavedOriginalWithoutAcquiringOrExecuting() {
        val business = reopened("UNKNOWN")
        val result = business.execute(review, context())
        assertEquals("originalReview", result["kind"])
        assertEquals("public-saved-original", result["originalOperationRef"])
        assertEquals("unresolved", result["resolution"])
        assertEquals("review-only", result["nextStep"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun persistedCommittedTextIsNotAnOriginalNativeTerminalProof() {
        val result = reopened("COMMITTED").execute(review, context())
        assertEquals("originalReview", result["kind"])
        assertEquals("unresolved", result["resolution"])
        assertEquals("review-only", result["nextStep"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun anotherAccountCannotUseAStoredOriginalReference() {
        val result = reopened("UNKNOWN").execute(review, context("another-account"))
        assertEquals("error", result["kind"])
        assertEquals("STALE_VIEW", result["code"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun finalNativeCommitRequiresTheProtectedBusinessCommitToo() {
        val business = reopened("UNKNOWN")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val before = VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
        assertEquals("unresolved", business.execute(review, context())["resolution"])
        assertEquals("public-saved-original", VeilMatrixSourcePublicNative.observedReference)
        assertEquals(2, VeilMatrixSourcePublicNative.observedKind)
        before.forEach { (key, value) -> assertArrayEquals(value, VeilMatrixSourcePublicNative.rows[key]) }
        assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun finalizedNativeAndProtectedCommitCanBeReviewedAfterRestart() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val result = business.execute(review, context())
        assertEquals("confirmed", result["resolution"])
        assertEquals("none", result["nextStep"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun finalizedSafeAbortPermitsOnlyANewDraft() {
        val business = reopened("UNKNOWN")
        VeilMatrixSourcePublicNative.terminalObservation = 2
        val result = business.execute(review, context())
        assertEquals("aborted", result["resolution"])
        assertEquals("new-draft", result["nextStep"])
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun refusedTerminalObservationCannotTurnSavedCommitIntoSuccess() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = -16
        assertEquals("unresolved", business.execute(review, context())["resolution"])
        assertEquals("unresolved", business.execute(review, context())["resolution"])
        assertEquals(2, VeilMatrixSourcePublicNative.terminalQueries)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun mismatchedAccountNeverQueriesTheNativeOriginal() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        assertEquals("STALE_VIEW", business.execute(review, context("another-account"))["code"])
        assertEquals(0, VeilMatrixSourcePublicNative.terminalQueries)
    }
    @Test fun unknownTransactionEndKeepsTheSameFirstFailureAndNeverFinishesAgain() {
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
        val source = VeilNativeMatrixSource.capture(ports) {}
        VeilMatrixSourcePublicNative.finishStatus = 16
        var first: Throwable? = null
        try { source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() } } catch (error: Throwable) { first = error }
        assertNotNull(first)
        for (outcome in listOf(0, 3, -16)) {
            VeilMatrixSourcePublicNative.transactionOutcome = outcome
            try { source.checkCurrent(); fail("unproven end") } catch (error: Throwable) { assertSame(first, error) }
        }
        assertEquals(1, VeilMatrixSourcePublicNative.finishCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.rollbackCalls)
        assertEquals(1, VeilMatrixSourcePublicNative.beginCalls)
    }
    @Test fun provenTransactionEndClearsOnlyTheJavaFenceWithoutAnotherFinish() {
        for (outcome in listOf(1, 2)) {
            VeilMatrixSourcePublicNative.reset()
            val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
            val source = VeilNativeMatrixSource.capture(ports) {}
            VeilMatrixSourcePublicNative.finishStatus = 16
            try { source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() }; fail("finish refusal") } catch (_: VeilNativeMatrixSource.Refused) {}
            VeilMatrixSourcePublicNative.transactionOutcome = outcome
            source.checkCurrent()
            assertEquals(1, VeilMatrixSourcePublicNative.finishCalls)
            assertEquals(0, VeilMatrixSourcePublicNative.rollbackCalls)
            VeilMatrixSourcePublicNative.finishStatus = 0
            source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() }
            assertEquals(2, VeilMatrixSourcePublicNative.beginCalls)
            assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        }
    }
    @Test fun activeTransactionCannotStartANestedReadOnlyOutcomeQuery() {
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
        val source = VeilNativeMatrixSource.capture(ports) {}
        source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {
            try { source.checkCurrent(); fail("nested external call") } catch (_: IllegalStateException) {}
            assertEquals(0, VeilMatrixSourcePublicNative.outcomeQueries)
            it.state()
        }
        assertEquals(1, VeilMatrixSourcePublicNative.finishCalls)
    }

    @Test fun terminalReadFailureRemainsTheSameHistoricalCauseAfterLaterSuccessfulObservation() {
        val business = reopened("COMMITTED")
        val first = IllegalStateException("public original read refused")
        VeilMatrixSourcePublicNative.terminalFailure = first
        assertEquals("unresolved", business.execute(review, context())["resolution"])
        assertSame(first, lastBinding.firstSavedReviewFailure("public-saved-original"))
        val second = IllegalStateException("public second read refused")
        VeilMatrixSourcePublicNative.terminalFailure = second
        assertEquals("unresolved", business.execute(review, context())["resolution"])
        assertSame(first, lastBinding.firstSavedReviewFailure("public-saved-original"))
        assertTrue(first.suppressed.any { it === second })
        VeilMatrixSourcePublicNative.terminalFailure = null
        VeilMatrixSourcePublicNative.terminalObservation = 1
        assertEquals("confirmed", business.execute(review, context())["resolution"])
        assertSame(first, lastBinding.firstSavedReviewFailure("public-saved-original"))
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
    }
    @Test fun protectedOriginalAccountMismatchNeverQueriesNativeOrRewritesOriginal() {
        val business = reopened("COMMITTED")
        val key = "2:public-saved-original"
        val foreign = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            .put("account", "foreign-account").toString().toByteArray()
        VeilMatrixSourcePublicNative.rows[key] = foreign
        val result = business.execute(review, context())
        assertEquals("error", result["kind"])
        assertEquals(0, VeilMatrixSourcePublicNative.terminalQueries)
        assertArrayEquals(foreign, VeilMatrixSourcePublicNative.rows[key])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun actualIncomingWriterOriginalCanBeReviewedByFreshBusinessWithoutACommandOrResend() {
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
        val source = VeilNativeMatrixSource.capture(ports) {}
        val binding = VeilMatrixProductBinding.owned(source, source.originalCourier())
        val id = "8ba51bba-d4f6-4b0c-b91e-d98e5e131ff3"
        // Actual production incoming writer runs before the real transport
        // validates size. Size0 refuses locally before any network call.
        try {
            binding.incoming("room-a", "$" + "public-event", "@peer:example.invalid",
                VeilMatrixCiphertextHttpTransport.Content(id, 1, "mxc://example.invalid/public", "0".repeat(64), 0)) {}
            fail("expected local ciphertext size refusal")
        } catch (_: IllegalArgumentException) {}
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:$id"]), Charsets.UTF_8))
        assertEquals("incoming", saved.getString("direction"))
        assertEquals("UNKNOWN", saved.getString("status"))
        assertEquals(0, saved.getJSONObject("originalContext").length())
        assertEquals(0, saved.getJSONObject("originalCommand").length())
        val before = VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
        val restoredPorts = VeilNativeProductPorts(); restoredPorts.acceptDeviceRecords(byteArrayOf(1), true)
        val restoredSource = VeilNativeMatrixSource.capture(restoredPorts) {}
        val restoredBinding = VeilMatrixProductBinding.owned(restoredSource, restoredSource.originalCourier())
        val restored = VeilNativeMessageBusiness.owned(restoredPorts, restoredBinding)
        restored.requireStartupProjection()
        val result = restored.execute(mapOf("type" to "reviewRecovery", "originalOperationRef" to id), context())
        assertEquals("originalReview", result["kind"])
        assertEquals("unresolved", result["resolution"])
        assertEquals(id, VeilMatrixSourcePublicNative.observedReference)
        assertEquals(1, VeilMatrixSourcePublicNative.observedKind)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
        before.forEach { (key,value) -> assertArrayEquals(value, VeilMatrixSourcePublicNative.rows[key]) }
        // Exact historical writer shape is accepted without any rewrite.
        saved.put("originalCommand", JSONObject().put("replyToMessageId", JSONObject.NULL))
        val legacy = saved.toString().toByteArray()
        VeilMatrixSourcePublicNative.rows["2:$id"] = legacy
        assertEquals("originalReview", restored.execute(mapOf("type" to "reviewRecovery", "originalOperationRef" to id), context())["kind"])
        assertArrayEquals(legacy, VeilMatrixSourcePublicNative.rows["2:$id"])
        // A nonnull reply would invent an incoming request. Refuse before JNI.
        val queried = VeilMatrixSourcePublicNative.terminalQueries
        saved.put("originalCommand", JSONObject().put("replyToMessageId", "foreign-message"))
        val invalid = saved.toString().toByteArray()
        VeilMatrixSourcePublicNative.rows["2:$id"] = invalid
        assertEquals("error", restored.execute(mapOf("type" to "reviewRecovery", "originalOperationRef" to id), context())["kind"])
        assertEquals(queried, VeilMatrixSourcePublicNative.terminalQueries)
        assertArrayEquals(invalid, VeilMatrixSourcePublicNative.rows["2:$id"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
    }

    @Test fun normalReadCanFinishOnlyFinalizedCommittedBookkeepingAndEnableChatAgain() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertEquals("AUTHORIZED", result["kind"])
        assertTrue((result["recoveries"] as List<*>).isEmpty())
        assertTrue((result["actions"] as List<*>).contains("sendMessage"))
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]), Charsets.UTF_8))
        assertEquals("CLOSED", saved.getString("status"))
        assertEquals("6", result["viewRevision"])
        assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun normalReadMustNotCloseUnknownBusinessEffectsEvenWithNativeCommit() {
        val business = reopened("UNKNOWN")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val before = VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertFalse((result["actions"] as List<*>).contains("sendMessage"))
        before.forEach { (key,value) -> assertArrayEquals(value, VeilMatrixSourcePublicNative.rows[key]) }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun normalReadMustNotCloseCommittedMetadataWithoutFinalNativeProof() {
        val business = reopened("COMMITTED")
        for (observation in listOf(0, 3, -16, 2)) {
            VeilMatrixSourcePublicNative.terminalObservation = observation
            val result = business.read(context().plus("action" to "readSnapshot"))
            assertEquals("AUTHORIZED", result["kind"])
            assertFalse((result["actions"] as List<*>).contains("sendMessage"))
            val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]), Charsets.UTF_8))
            assertEquals("COMMITTED", saved.getString("status"))
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }

    @Test fun originalChangedDuringTerminalQueryCannotBeClosedOrEnableChat() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        VeilMatrixSourcePublicNative.terminalHook = {
            val key = "2:public-saved-original"
            val changed = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
                .put("status", "UNKNOWN").put("originalFirstCause", "public first cause preserved")
            VeilMatrixSourcePublicNative.rows[key] = changed.toString().toByteArray()
        }
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertNotEquals("AUTHORIZED", result["kind"])
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]), Charsets.UTF_8))
        assertEquals("UNKNOWN", saved.getString("status"))
        assertEquals("public first cause preserved", saved.getString("originalFirstCause"))
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun uncertainBookkeepingFinishIsRetainedAndNeverRepeatedByAnotherRead() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        VeilMatrixSourcePublicNative.terminalHook = { VeilMatrixSourcePublicNative.finishStatus = 16 }
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertNotEquals("AUTHORIZED", result["kind"])
        val finishes = VeilMatrixSourcePublicNative.finishCalls
        business.read(context().plus("action" to "readSnapshot"))
        assertEquals(finishes, VeilMatrixSourcePublicNative.finishCalls)
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]), Charsets.UTF_8))
        assertEquals("COMMITTED", saved.getString("status"))
        assertEquals(0, VeilMatrixSourcePublicNative.rollbackCalls)
        assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }

    @Test fun explicitNewUserActionCanEnterNormalNativeConsumerAfterRecoveredBookkeeping() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 1
        val restored = business.read(context().plus("action" to "readSnapshot"))
        assertTrue((restored["actions"] as List<*>).contains("requestContact"))
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        val version = restored["viewRevision"] as String
        val next = business.execute(mapOf("type" to "requestContact", "viewRevision" to version,
            "identifier" to "public-second-peer"), context().plus("action" to "requestContact").plus("viewRevision" to version))
        assertEquals("snapshot", next["kind"])
        assertEquals("confirmed", next["completion"])
        assertEquals("public-contact-original", next["originalOperationRef"])
        assertNotEquals("public-saved-original", next["originalOperationRef"])
        assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(1, VeilMatrixSourcePublicNative.executeCalls)
        val original = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]), Charsets.UTF_8))
        assertEquals("CLOSED", original.getString("status"))
        assertEquals("public-peer", original.getJSONObject("originalCommand").getString("identifier"))
        assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
    }

    @Test fun nativeAbortCannotUndoAlreadyCommittedContactBusinessEffects() {
        val business = reopened("COMMITTED")
        VeilMatrixSourcePublicNative.terminalObservation = 2
        val result = business.execute(review, context())
        assertEquals("unresolved", result["resolution"])
        assertEquals("review-only", result["nextStep"])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun nativeAbortCannotPermitNewDraftForUncertainOutgoingCourierEffects() {
        val business = reopened("UNKNOWN")
        val key = "2:public-saved-original"
        val record = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            .put("type", "message").put("direction", "outgoing")
            .put("originalCommand", JSONObject().put("type", "sendMessage").put("viewRevision", "1")
                .put("conversationId", "room-a").put("body", "Public message").put("replyToMessageId", JSONObject.NULL))
            .put("originalContext", JSONObject().put("callId", 1).put("epoch", 1).put("action", "sendMessage")
                .put("accountViewRef", "public-account").put("viewRevision", "1"))
        VeilMatrixSourcePublicNative.terminalObservation = 2
        for ((field,value) in listOf("ciphertext" to "PUBLIC_CIPHERTEXT", "transportPhase" to "UNKNOWN", "eventId" to "$" + "public-event", "media" to "mxc://example.invalid/public")) {
            val saved = JSONObject(record.toString()).put(field,value).toString().toByteArray()
            VeilMatrixSourcePublicNative.rows[key] = saved
            val result = business.execute(review, context())
            assertEquals("unresolved", result["resolution"])
            assertEquals("review-only", result["nextStep"])
            assertArrayEquals(saved, VeilMatrixSourcePublicNative.rows[key])
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
    }
    @Test fun abortingReceivedMessageCannotOfferANewOutgoingDraft() {
        val business = reopened("UNKNOWN")
        val key = "2:public-saved-original"
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            .put("type", "message").put("direction", "incoming")
            .put("originalCommand", JSONObject()).put("originalContext", JSONObject()).toString().toByteArray()
        VeilMatrixSourcePublicNative.rows[key] = saved
        VeilMatrixSourcePublicNative.terminalObservation = 2
        val result = business.execute(review, context())
        assertEquals("unresolved", result["resolution"])
        assertEquals("review-only", result["nextStep"])
        assertArrayEquals(saved, VeilMatrixSourcePublicNative.rows[key])
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun normalReadStoresSafeAbortedContactAsDistinctTerminalAndPreservesAudit() {
        val business = reopened("UNKNOWN")
        val key = "2:public-saved-original"
        val original = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            .put("originalFirstCause", "public original failure")
        VeilMatrixSourcePublicNative.rows[key] = original.toString().toByteArray()
        VeilMatrixSourcePublicNative.terminalObservation = 2
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertEquals("AUTHORIZED", result["kind"])
        assertTrue((result["recoveries"] as List<*>).isEmpty())
        assertTrue((result["actions"] as List<*>).contains("requestContact"))
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
        assertEquals("ABORTED", saved.getString("status"))
        assertEquals("public original failure", saved.getString("originalFirstCause"))
        assertEquals(original.getJSONObject("originalCommand").toString(), saved.getJSONObject("originalCommand").toString())
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun abortedOutgoingTextStaysVisibleAsNotSentAndNeverConfirmed() {
        val business = reopened("UNKNOWN")
        val key = "2:public-saved-original"
        val original = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            .put("type", "message").put("direction", "outgoing").put("logicalId", "public-saved-original")
            .put("conversationId", "room-a").put("body", "Original unsent text").put("replyToMessageId", JSONObject.NULL)
            .put("originalFirstCause", "public original failure").put("eventId", JSONObject.NULL)
            .put("originalCommand", JSONObject().put("type", "sendMessage").put("viewRevision", "1")
                .put("conversationId", "room-a").put("body", "Original unsent text").put("replyToMessageId", JSONObject.NULL))
            .put("originalContext", JSONObject().put("callId", 1).put("epoch", 1).put("action", "sendMessage")
                .put("accountViewRef", "public-account").put("viewRevision", "1"))
        VeilMatrixSourcePublicNative.rows[key] = original.toString().toByteArray()
        val stateKey = "1:normal-product-v1"
        val state = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[stateKey]), Charsets.UTF_8)).put("active", "room-a")
        VeilMatrixSourcePublicNative.rows[stateKey] = state.toString().toByteArray()
        VeilMatrixSourcePublicNative.terminalObservation = 2
        val result = business.read(context().plus("action" to "readSnapshot"))
        assertEquals("AUTHORIZED", result["kind"])
        val projected = (result["messages"] as List<*>).single() as Map<*, *>
        assertEquals("Original unsent text", projected["body"])
        assertEquals("aborted", projected["submission"])
        assertEquals("unconfirmed", projected["delivery"])
        System.getProperty("ynx.public.projection.output")?.let { destination: String ->
            java.io.FileOutputStream(destination).use { output ->
                output.write(VeilSocialMessagingCoordinator.json(result).toByteArray(Charsets.UTF_8))
            }
        }
        assertTrue((result["recoveries"] as List<*>).isEmpty())
        assertTrue((result["actions"] as List<*>).contains("sendMessage"))
        val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
        assertEquals("ABORTED", saved.getString("status"))
        assertEquals("public original failure", saved.getString("originalFirstCause"))
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun abortRecordChangedDuringNativeQueryOrUncertainFinishCannotUnlockNextDraft() {
        for (uncertain in listOf(false, true)) {
            VeilMatrixSourcePublicNative.reset()
            val business = reopened("UNKNOWN")
            val key = "2:public-saved-original"
            VeilMatrixSourcePublicNative.terminalObservation = 2
            VeilMatrixSourcePublicNative.terminalHook = {
                if (uncertain) VeilMatrixSourcePublicNative.finishStatus = 16
                else {
                    val changed = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
                        .put("originalFirstCause", "late exact original change")
                    VeilMatrixSourcePublicNative.rows[key] = changed.toString().toByteArray()
                }
            }
            assertNotEquals("AUTHORIZED", business.read(context().plus("action" to "readSnapshot"))["kind"])
            val finishes = VeilMatrixSourcePublicNative.finishCalls
            business.read(context().plus("action" to "readSnapshot"))
            assertEquals(finishes, VeilMatrixSourcePublicNative.finishCalls)
            val saved = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]), Charsets.UTF_8))
            assertEquals("UNKNOWN", saved.getString("status"))
            assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
            assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
        }
    }
    private fun reopenedDraftMessage(status: String = "COMMITTED", draftBody: String = "PUBLIC sent text", draftRevision: Long = 1): VeilNativeMessageBusiness {
        val business=reopened(status)
        val stateKey="1:normal-product-v1";val messageKey="2:public-saved-original"
        val state=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[stateKey]),Charsets.UTF_8))
        state.put("active","room-a").put("drafts",JSONObject().put("room-a",JSONObject().put("revision",draftRevision)
            .put("body",draftBody).put("replyToMessageId",JSONObject.NULL)))
        val saved=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[messageKey]),Charsets.UTF_8))
        saved.put("type","message").put("logicalId","public-saved-original").put("conversationId","room-a")
            .put("roomId","!public:example.invalid").put("sender","@public:example.invalid").put("direction","outgoing")
            .put("body","PUBLIC sent text").put("replyToMessageId",JSONObject.NULL).put("savedDraftRevision",1)
            .put("originalFirstCause","PUBLIC historical cause")
            .put("originalCommand",JSONObject().put("type","sendMessage").put("viewRevision","1")
                .put("conversationId","room-a").put("body","PUBLIC sent text").put("replyToMessageId",JSONObject.NULL))
        saved.getJSONObject("originalContext").put("action","sendMessage")
        VeilMatrixSourcePublicNative.rows[stateKey]=state.toString().toByteArray(Charsets.UTF_8)
        VeilMatrixSourcePublicNative.rows[messageKey]=saved.toString().toByteArray(Charsets.UTF_8)
        return business
    }
    private fun coldDraft() = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8)).getJSONObject("drafts").getJSONObject("room-a")
    private fun coldOriginal() = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-saved-original"]),Charsets.UTF_8))
    private fun assertNoColdSend() {
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
    }
    @Test fun normalColdFinalizedBookkeepingClosesAndClearsOnlyTheBoundDraftTogether() {
        val business=reopenedDraftMessage();VeilMatrixSourcePublicNative.terminalObservation=1
        val result=business.read(context().plus("action" to "readSnapshot"))
        assertEquals("AUTHORIZED",result["kind"]);assertEquals("CLOSED",coldOriginal().getString("status"))
        assertEquals("",coldDraft().getString("body"));assertEquals(2,coldDraft().getLong("revision"))
        assertEquals("PUBLIC sent text",coldOriginal().getString("body"))
        assertEquals("PUBLIC historical cause",coldOriginal().getString("originalFirstCause"))
        assertEquals("6",result["viewRevision"]);assertNoColdSend()
    }
    @Test fun coldUnknownBusinessNeverClearsDraftEvenWithNativeCommit() {
        val business=reopenedDraftMessage("UNKNOWN");VeilMatrixSourcePublicNative.terminalObservation=1
        business.read(context().plus("action" to "readSnapshot"))
        assertEquals("UNKNOWN",coldOriginal().getString("status"));assertEquals("PUBLIC sent text",coldDraft().getString("body"))
        assertEquals(1,coldDraft().getLong("revision"));assertNoColdSend()
    }
    @Test fun coldCommittedJournalWithoutNativeFinalProofDoesNotClearDraft() {
        val business=reopenedDraftMessage();VeilMatrixSourcePublicNative.terminalObservation=3
        business.read(context().plus("action" to "readSnapshot"))
        assertEquals("COMMITTED",coldOriginal().getString("status"));assertEquals("PUBLIC sent text",coldDraft().getString("body"))
        assertNoColdSend()
    }
    @Test fun coldFinalizedOriginalCannotClearNewerDraftWithIdenticalText() {
        val business=reopenedDraftMessage(draftRevision=2);VeilMatrixSourcePublicNative.terminalObservation=1
        assertEquals("AUTHORIZED",business.read(context().plus("action" to "readSnapshot"))["kind"])
        assertEquals("CLOSED",coldOriginal().getString("status"));assertEquals("PUBLIC sent text",coldDraft().getString("body"))
        assertEquals(2,coldDraft().getLong("revision"));assertNoColdSend()
    }
    @Test fun coldSameVersionChangedBodyRefusesCloseAndRetainsBothRecords() {
        val business=reopenedDraftMessage(draftBody="changed without CAS");VeilMatrixSourcePublicNative.terminalObservation=1
        val result=business.read(context().plus("action" to "readSnapshot"))
        assertNotEquals("AUTHORIZED",result["kind"]);assertEquals("COMMITTED",coldOriginal().getString("status"))
        assertEquals("changed without CAS",coldDraft().getString("body"));assertEquals(1,coldDraft().getLong("revision"))
        assertNoColdSend()
    }
    @Test fun coldClosedTransactionUnknownDoesNotClearOrRetryItsOriginalFinish() {
        val business=reopenedDraftMessage();VeilMatrixSourcePublicNative.terminalObservation=1
        VeilMatrixSourcePublicNative.terminalHook={VeilMatrixSourcePublicNative.finishStatus=16}
        business.read(context().plus("action" to "readSnapshot"));val finishes=VeilMatrixSourcePublicNative.finishCalls
        assertEquals("COMMITTED",coldOriginal().getString("status"));assertEquals("PUBLIC sent text",coldDraft().getString("body"))
        business.read(context().plus("action" to "readSnapshot"));assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls)
        assertNoColdSend()
    }
    @Test fun readonlyColdReviewRemainsReadonlyForTheDraftAndJournal() {
        val business=reopenedDraftMessage();VeilMatrixSourcePublicNative.terminalObservation=1
        val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
        assertEquals("confirmed",business.execute(review,context())["resolution"])
        before.forEach { (key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key]) }
        assertNoColdSend()
    }
    @Test fun actualColdSafeAbortKeepsDraftForAnExplicitNewUserAction() {
        val business=reopenedDraftMessage("UNKNOWN");VeilMatrixSourcePublicNative.terminalObservation=2
        business.read(context().plus("action" to "readSnapshot"))
        assertEquals("ABORTED",coldOriginal().getString("status"));assertEquals("PUBLIC sent text",coldDraft().getString("body"))
        assertEquals(1,coldDraft().getLong("revision"));assertNoColdSend()
    }
}
