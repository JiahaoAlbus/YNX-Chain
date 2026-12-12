package com.ynx.social.matrix

import java.nio.ByteBuffer
import okio.buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** PUBLIC owning-lifecycle controls. No JNI, device, cryptography or real I/O. */
class VeilNativeMessageBusinessTest {
    private fun frame(incoming: Boolean = false): ByteArray = ByteBuffer.allocate(29)
        .put("YNXM".toByteArray()).put(1).put(if (incoming) 2 else 1)
        .put(if (incoming) 2 else 1).put(0)
        .put(ByteArray(16) { if (it == 0) 1 else 0 }).putInt(1).put(65).array()
    private fun view(): Map<String, Any?> = mapOf(
        "kind" to "AUTHORIZED", "accountViewRef" to "PUBLIC-alice", "viewRevision" to "v1",
        "profile" to mapOf("displayName" to "PUBLIC Alice", "publicIdentifier" to "PUBLIC-alice"),
        "conversations" to listOf(mapOf("id" to "PUBLIC-peer", "title" to "PUBLIC Bob", "preview" to "", "unreadCount" to 0)),
        "messages" to emptyList<Any>(), "activeConversationId" to "PUBLIC-peer",
        "contacts" to emptyList<Any>(), "contactRequests" to emptyList<Any>(),
        "moments" to emptyList<Any>(), "devices" to emptyList<Any>(), "audiences" to emptyList<Any>(),
        "recoveries" to emptyList<Any>(), "actions" to listOf("sendMessage", "requestContact", "openConversation"),
        "localAi" to "unsupported")
    private fun command(type: String = "sendMessage") = if (type == "sendMessage") mapOf<String, Any?>(
        "type" to type, "viewRevision" to "v1", "conversationId" to "PUBLIC-peer", "body" to "A", "replyToMessageId" to null)
        else mapOf<String, Any?>("type" to type, "viewRevision" to "v1", "identifier" to "PUBLIC-bob")
    private fun context(type: String = "sendMessage", id: Int = 1) = mapOf<String, Any?>(
        "callId" to id, "epoch" to 1, "action" to type, "accountViewRef" to "PUBLIC-alice", "viewRevision" to "v1")
    private open class Original : VeilNativeMessageBusiness.Original {
        override val reference = "PUBLIC-original"
        var closes = 0
        var checks = 0
        var bindings = 0
        var closeFailure: Throwable? = null
        var state = VeilNativeMessageBusiness.Completion.COMMITTED
        override fun checkCurrent() { checks++ }
        override fun requireRequest(command: Map<String, Any?>, context: Map<String, Any?>) { bindings++ }
        override fun completion() = state
        override fun close() { closes++; closeFailure?.let { throw it } }
    }
    private inner class Message(val incoming: Boolean = false) : Original(), VeilNativeMessageBusiness.Message {
        var consumed = 0
        var transferFailure: Throwable? = null
        override fun sessionRecords() = byteArrayOf(1)
        override fun frame() = this@VeilNativeMessageBusinessTest.frame(incoming)
        override fun consumeOriginalOutput(output: VeilNativeMessageOutput) {
            consumed++
            assertEquals(if (incoming) 2 else 1, output.direction)
            transferFailure?.let { throw it }
        }
    }
    private class Contact : Original(), VeilNativeMessageBusiness.Contact {
        var executions = 0
        override fun executeOriginal() { executions++ }
    }
    private inner class Binding(val original: Original) : VeilNativeMessageBusiness.Binding {
        var prepares = 0
        var checks = 0
        var currentFailure: Throwable? = null
        var lateFailure: Throwable? = null
        var skip = false
        var duplicate = false
        var projectionFailure: Throwable? = null
        override fun checkCurrent() { checks++; currentFailure?.let { throw it } }
        override fun projection(): Map<String, Any?> {
            projectionFailure?.let { throw it }
            return view()
        }
        override fun openConversation(command: Map<String, Any?>) = view()
        override fun prepare(command: Map<String, Any?>, context: Map<String, Any?>,
                             capture: (VeilNativeMessageBusiness.Original) -> Unit) {
            prepares++
            if (!skip) capture(original)
            if (duplicate) capture(original)
            lateFailure?.let { throw it }
        }
        override fun hasRetainedWork() = lateFailure != null || skip
    }
    private class Op : VeilNativeMessageBusiness.NativeOperation
    private inner class Native : VeilNativeMessageBusiness.NativePort {
        var acquisitions = 0; var executes = 0; var advances = 0; var copies = 0; var retires = 0
        var currentChecks = 0
        var held = false; var wait = false; var incoming = false
        var currentFailure: Throwable? = null
        var afterRetire: (() -> Unit)? = null
        val operation = Op()
        override fun deviceCurrent() { currentChecks++; currentFailure?.let { throw it } }
        override fun openSession(records: ByteArray) { assertArrayEquals(byteArrayOf(1), records) }
        override fun epoch() = 1L
        override fun acquire(epoch: Long, frame: ByteArray): VeilNativeMessageBusiness.NativeOperation {
            acquisitions++; held = true; incoming = frame[5].toInt() == 2; return operation
        }
        override fun execute(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long, frame: ByteArray): Long {
            assertSame(operation, original); executes++; return if (wait) 30 else 0
        }
        override fun advance(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long): Long {
            assertSame(operation, original); advances++; return 0
        }
        override fun output(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long,
                            consume: (VeilNativeMessageOutput) -> Unit) {
            assertSame(operation, original); copies++
            val logical = ByteArray(16) { if (it == 0) 1 else 0 }
            val wire = ByteBuffer.allocate(29).put("YNXO".toByteArray()).put(1)
                .put(if (incoming) 2 else 1).put(if (incoming) 1 else 2).put(0)
                .put(logical).putInt(1).put(65).array()
            VeilNativeMessageOutput.decode(wire, 29, logical, if (incoming) 2 else 1).use(consume)
        }
        override fun retire(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long) {
            assertSame(operation, original); retires++; held = false; afterRetire?.invoke()
        }
        override fun hasRetainedWork() = held
    }

    @Test fun normalCoordinatorDispatchConsumesSameNativeOriginalOnce() {
        val m = Message(); val b = Binding(m); val n = Native()
        val business = VeilNativeMessageBusiness.control(n, b)
        val coordinator = VeilSocialMessagingCoordinator(); coordinator.attach(business)
        val commandJson = JSONObject(command()).put("replyToMessageId", JSONObject.NULL).toString()
        val request = VeilSocialMessagingCoordinator.Request.decode(JSONObject(context()).toString(), commandJson)
        val first = coordinator.process(request)
        assertEquals("confirmed", (first["result"] as Map<*, *>)["completion"])
        val sourceChecks = b.checks; val deviceChecks = n.currentChecks
        assertSame(first, coordinator.process(request))
        assertEquals(sourceChecks + 1, b.checks); assertEquals(deviceChecks + 1, n.currentChecks)
        assertEquals(1, b.prepares); assertEquals(1, n.acquisitions); assertEquals(1, n.executes)
        assertEquals(1, m.consumed); assertEquals(1, m.bindings); assertEquals(1, m.closes)
        assertEquals(1, n.retires); assertFalse(business.hasRetainedWork())
    }
    @Test fun cachedReadRefusesSourceOrDeviceRevocationWithoutNewWork() {
        for (sourceRefusal in listOf(true, false)) {
            val b = Binding(Message()); val n = Native()
            val business = VeilNativeMessageBusiness.control(n, b)
            val coordinator = VeilSocialMessagingCoordinator(); coordinator.attach(business)
            val request = VeilSocialMessagingCoordinator.Request.decode(JSONObject(context("readSnapshot")).toString())
            assertEquals("AUTHORIZED", (coordinator.process(request)["snapshot"] as Map<*, *>)["kind"])
            val beforeSource = b.checks; val beforeDevice = n.currentChecks
            val refusal = IllegalStateException("PUBLIC original authority revoked")
            if (sourceRefusal) b.currentFailure = refusal else n.currentFailure = refusal
            try { coordinator.process(request); fail("revoked cached plaintext returned") }
            catch (failure: Throwable) { assertSame(refusal, failure) }
            b.currentFailure = null; n.currentFailure = null
            try { coordinator.process(request); fail("cached authority revived") }
            catch (failure: Throwable) { assertSame(refusal, failure) }
            assertEquals(beforeSource + 1, b.checks)
            assertEquals(beforeDevice + if (sourceRefusal) 0 else 1, n.currentChecks)
            assertEquals(0, b.prepares); assertEquals(0, n.acquisitions); assertEquals(0, n.executes)
            assertTrue(coordinator.hasRetainedWork())
        }
    }
    @Test fun deliveryValidationPreservesOriginalUnknownAndDoesNotAdvance() {
        val original = IllegalStateException("PUBLIC original output unknown")
        val m = Message().also { it.transferFailure = original }
        val b = Binding(m); val n = Native(); val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("unknown", business.execute(command(), context())["disposition"])
        val sourceChecks = b.checks; val deviceChecks = n.currentChecks
        business.requireDeliveryCurrent()
        assertEquals(sourceChecks + 1, b.checks); assertEquals(deviceChecks + 1, n.currentChecks)
        assertSame(original, business.retainedFailure()); assertTrue(business.hasRetainedWork())
        assertEquals(1, b.prepares); assertEquals(1, n.executes); assertEquals(1, m.consumed)
        assertEquals(0, n.advances); assertEquals(0, n.retires); assertEquals(0, m.closes)
    }
    @Test fun wrongWorkerCannotValidateCachedDelivery() {
        val b = Binding(Message()); val n = Native(); val business = VeilNativeMessageBusiness.control(n, b)
        var caught: Throwable? = null
        Thread { try { business.requireDeliveryCurrent() } catch (failure: Throwable) { caught = failure } }
            .also { it.start(); it.join() }
        assertEquals("VEIL_PRODUCT_WRONG_WORKER", caught?.message)
        assertEquals(0, b.checks); assertEquals(0, n.currentChecks); assertEquals(0, b.prepares)
    }
    @Test fun heldNativeWorkAdvancesOriginalWithoutPreparingAgain() {
        val m = Message(); val b = Binding(m); val n = Native().also { it.wait = true }
        val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("queued", business.execute(command(), context())["disposition"])
        assertTrue(business.hasRetainedWork())
        assertEquals("AUTHORIZED", business.read(context("readSnapshot", 2))["kind"])
        assertEquals(1, n.acquisitions); assertEquals(1, n.executes); assertEquals(1, n.advances)
        assertEquals(1, m.consumed); assertEquals(1, m.closes); assertFalse(business.hasRetainedWork())
    }
    @Test fun uncertainTransportNeverResendsAndKeepsOriginalError() {
        val failure = IllegalStateException("PUBLIC lost reply")
        val m = Message().also { it.transferFailure = failure }
        val b = Binding(m); val n = Native(); val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("unknown", business.execute(command(), context())["disposition"])
        repeat(2) { assertEquals("RECOVERY_REQUIRED", business.read(context("readSnapshot", it + 2))["kind"]) }
        business.execute(mapOf("type" to "reviewRecovery", "originalOperationRef" to m.reference), context("reviewRecovery", 5))
        assertEquals(1, m.consumed); assertEquals(0, m.closes); assertEquals(0, n.retires)
        assertEquals(1, n.executes); assertEquals(0, n.advances); assertSame(failure, business.retainedFailure())
        assertTrue(business.hasRetainedWork())
    }
    @Test fun closeFailureDoesNotRetryOrDropCustody() {
        val failure = IllegalStateException("PUBLIC close")
        val m = Message().also { it.closeFailure = failure }
        val business = VeilNativeMessageBusiness.control(Native(), Binding(m))
        assertEquals("unknown", business.execute(command(), context())["disposition"])
        val result = business.execute(mapOf("type" to "reviewRecovery", "originalOperationRef" to m.reference), context("reviewRecovery", 2))
        assertEquals("unresolved", result["resolution"]); assertEquals(1, m.closes)
        assertSame(failure, business.retainedFailure()); assertTrue(business.hasRetainedWork())
    }
    @Test fun postCommitViewFailureStillReportsExactOriginal() {
        val m = Message(); val b = Binding(m); val n = Native()
        n.afterRetire = { b.projectionFailure = IllegalStateException("PUBLIC view") }
        val business = VeilNativeMessageBusiness.control(n, b)
        val result = business.execute(command(), context())
        assertEquals("unknown", result["disposition"]); assertEquals(m.reference, result["originalOperationRef"])
        assertEquals(1, m.closes); assertTrue(business.hasRetainedWork())
    }
    @Test fun staleViewAndUnavailableActionNeverPrepare() {
        val m = Message(); val b = Binding(m); val n = Native()
        val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("STALE_VIEW", business.execute(command(), context() + ("viewRevision" to "v2"))["code"])
        assertEquals("UNAVAILABLE", business.execute(mapOf("type" to "publishMoment"), context("publishMoment"))["code"])
        assertEquals(0, b.prepares); assertEquals(0, n.acquisitions)
    }
    @Test fun latePrepareFailureRetainsOriginalAndNeverExecutes() {
        val failure = IllegalStateException("PUBLIC late capture")
        val m = Message(); val b = Binding(m).also { it.lateFailure = failure }; val n = Native()
        val business = VeilNativeMessageBusiness.control(n, b)
        val result = business.execute(command(), context())
        assertEquals("unknown", result["disposition"]); assertEquals(m.reference, result["originalOperationRef"])
        assertEquals(0, n.acquisitions); assertSame(failure, business.retainedFailure()); assertTrue(business.hasRetainedWork())
    }
    @Test fun missingOrDuplicateCaptureCannotBecomeSuccess() {
        for (duplicate in listOf(false, true)) {
            val m = Message(); val b = Binding(m).also { it.skip = !duplicate; it.duplicate = duplicate }
            val n = Native(); val business = VeilNativeMessageBusiness.control(n, b)
            val result = business.execute(command(), context())
            assertNotEquals("snapshot", result["kind"]); assertEquals(0, n.executes)
            assertTrue(business.hasRetainedWork())
        }
    }
    @Test fun contactUsesOriginalPurposeBoundRequestNotMessageOrCookie() {
        val c = Contact(); val b = Binding(c); val n = Native()
        val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("confirmed", business.execute(command("requestContact"), context("requestContact"))["completion"])
        assertEquals(1, c.executions); assertEquals(1, c.bindings); assertEquals(1, c.closes)
        assertEquals(0, n.acquisitions); assertFalse(business.hasRetainedWork())
    }
    @Test fun receiveConsumesNativePlaintextOnlyThroughOriginalStore() {
        val m = Message(true); val b = Binding(m); val n = Native()
        val business = VeilNativeMessageBusiness.control(n, b)
        business.receive(m)
        assertEquals(1, m.consumed); assertEquals(1, n.executes); assertTrue(n.incoming)
        business.read(context("readSnapshot")); assertFalse(business.hasRetainedWork())
    }
    @Test fun nativeRefusalCannotBeOverriddenByAnAuthorizedLookingView() {
        val refusal = IllegalStateException("PUBLIC Native current refused")
        val b = Binding(Message()); val n = Native().also { it.currentFailure = refusal }
        val business = VeilNativeMessageBusiness.control(n, b)
        assertEquals("OUTCOME_UNKNOWN", business.execute(command(), context())["code"])
        assertEquals(0, b.prepares); assertEquals(0, n.acquisitions); assertSame(refusal, business.retainedFailure())
    }
    @Test fun wrongWorkerCannotUseBusiness() {
        val business = VeilNativeMessageBusiness.control(Native(), Binding(Message()))
        var failure: Throwable? = null
        Thread { try { business.read(context("readSnapshot")) } catch (value: Throwable) { failure = value } }.also { it.start(); it.join() }
        assertTrue(failure is IllegalStateException)
    }
}



class VeilProductMessageContentTest {
    private val reply = "60000000-0000-4000-8000-000000000001"
    @org.junit.Test fun textAndReplyStayInTheSameAuthenticatedPayload() {
        val body = "Hello\n\"quoted\" \\ text"
        val raw = VeilProductMessageContent.encode(body, reply)
        org.junit.Assert.assertEquals(VeilProductMessageContent.Text(body, reply), VeilProductMessageContent.decode(raw))
        org.junit.Assert.assertEquals(VeilProductMessageContent.Text(body, null),
            VeilProductMessageContent.decode(VeilProductMessageContent.encode(body, null)))
    }
    @org.junit.Test fun invalidContentNeverFallsBackToBareText() {
        val originals = listOf(
            "plain old text",
            "{\"version\":\"unknown\",\"body\":\"A\",\"replyToMessageId\":null}",
            "{\"version\":\"ynx.social.text/v1\",\"body\":\"A\",\"body\":\"B\",\"replyToMessageId\":null}",
            "{\"version\":\"ynx.social.text/v1\",\"body\":\"A\"}",
            "{\"version\":\"ynx.social.text/v1\",\"body\":\"A\",\"replyToMessageId\":null,\"grant\":\"yes\"}",
            "{\"version\":\"ynx.social.text/v1\",\"body\":\"A\",\"replyToMessageId\":\"not-an-id\"}",
            "{\"version\":\"ynx.social.text/v1\",\"body\":\"A\",\"replyToMessageId\":null} trailing"
        )
        originals.forEach { value -> org.junit.Assert.assertThrows(Exception::class.java) {
            VeilProductMessageContent.decode(value.toByteArray(Charsets.UTF_8))
        } }
        org.junit.Assert.assertThrows(Exception::class.java) { VeilProductMessageContent.decode(byteArrayOf(0xff.toByte())) }
        org.junit.Assert.assertThrows(Exception::class.java) { VeilProductMessageContent.encode("A".repeat(16001), null) }
        org.junit.Assert.assertThrows(Exception::class.java) { VeilProductMessageContent.encode("\ud800", null) }
    }
}

/** Concrete consumer integration controls with PUBLIC authority and in-memory
 * transaction stand-ins. Not Android key storage, Native or two-client acceptance. */
class VeilMatrixProductBindingTest {
    private class MemoryStore : VeilMatrixProductBinding.Store {
        var savedState: String? = null
        var transactionOpen = false
        val saved = linkedMapOf<String, String>()
        val history = linkedMapOf<String, String>()
        var historyLimitBytes = Long.MAX_VALUE
        var failHistoryWrites = false
        var failHistoryWritesIo = false
        var failGapRead = false
        var onGapCommit: (() -> Unit)? = null
        var failHistoryIds = false
        var failHistoryRemoval = false
        var failOperationRead = false
        var failStatus: String? = null
        var failClosedCommit = false
        val storeFailure = IllegalStateException("PUBLIC store failure")
        override fun <T> transaction(access: VeilMatrixProductBinding.RecordAccess, block: (VeilMatrixProductBinding.Records) -> T): T {
            check(!transactionOpen); transactionOpen = true
            try {
            var localState = savedState
            val local = LinkedHashMap(saved)
            val localHistory = LinkedHashMap(history)
            val result = block(object : VeilMatrixProductBinding.Records {
                override fun state(): JSONObject? {
                    if (access == VeilMatrixProductBinding.RecordAccess.READ && failGapRead && localState?.let { JSONObject(it).has("syncGap") } == true) throw storeFailure
                    return localState?.let { JSONObject(it) }
                }
                override fun state(value: JSONObject) { check(access == VeilMatrixProductBinding.RecordAccess.WRITE); localState = value.toString() }
                override fun operation(id: String) = local[id]?.let { JSONObject(it) }
                override fun operation(id: String, value: JSONObject) {
                    check(access == VeilMatrixProductBinding.RecordAccess.WRITE)
                    if (value.getString("status") == failStatus) throw storeFailure
                    local[id] = value.toString()
                }
                override fun operations(): List<String> {
                    if (failOperationRead) throw storeFailure
                    return local.keys.toList()
                }
                // PUBLIC fixture returns the identifiers in its same transaction.
                override fun historyIds(): List<String> {
                    if (failHistoryIds) throw IllegalStateException("PUBLIC enumeration failure")
                    return localHistory.keys.toList()
                }
                override fun history(id: String) = localHistory[id]?.let { JSONObject(it) }
                override fun history(id: String, value: JSONObject) {
                    check(access == VeilMatrixProductBinding.RecordAccess.WRITE)
                    if (failHistoryWritesIo) throw java.io.IOException("PUBLIC history store I/O")
                    if (failHistoryWrites) throw storeFailure
                    val bytes = value.toString()
                    val total = localHistory.entries.sumOf { if (it.key == id) 0L else it.value.toByteArray().size.toLong() }
                    if (total + bytes.toByteArray().size > historyLimitBytes) throw VeilMatrixProductBinding.HistoryCapacity()
                    localHistory[id] = bytes
                }
                override fun removeHistory(id: String) {
                    check(access == VeilMatrixProductBinding.RecordAccess.WRITE)
                    if (failHistoryRemoval) throw storeFailure
                    localHistory.remove(id)
                }
            })
            if (failClosedCommit && local.any { (id, text) ->
                JSONObject(text).optString("status") == "CLOSED" && saved[id]?.let { JSONObject(it).optString("status") } != "CLOSED"
            }) throw storeFailure
            val newGap = access == VeilMatrixProductBinding.RecordAccess.WRITE && localState?.let { JSONObject(it).has("syncGap") } == true && savedState?.let { JSONObject(it).has("syncGap") } != true
            savedState = localState; saved.clear(); saved.putAll(local)
            history.clear(); history.putAll(localHistory)
            if (newGap) onGapCommit?.invoke()
            return result
            } finally { transactionOpen = false }
        }
        fun only() = JSONObject(saved.values.single())
    }
    private class Source : VeilMatrixProductBinding.NativeSource {
        val route = VeilMatrixProductBinding.Route("PUBLIC-peer", "PUBLIC Bob", "PUBLIC-bob",
            "!room:qa.invalid", "@alice:qa.invalid", "@bob:qa.invalid")
        var prepares = 0; var checks = 0; var closes = 0; var verifies = 0; var contactCalls = 0
        val ownPublic = "PUBLIC own bundle DATA only".toByteArray()
        var publicReads = 0; var initialFrames = 0
        var publicReadHook: (() -> Unit)? = null
        override fun initialPublicBundle(): ByteArray {
            checkCurrent(); publicReads++
            publicReadHook?.invoke(); checkCurrent()
            return ownPublic.copyOf()
        }
        override fun initialSessionSendFrame(logical: ByteArray, peerBundle: ByteArray): ByteArray {
            checkCurrent()
            val prefix = "YNX/SOCIAL/SESSION-ESTABLISH/V1\u0000".toByteArray(Charsets.US_ASCII)
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(peerBundle)
            val payload = prefix + logical + digest
            return ByteBuffer.allocate(28 + payload.size).put("YNXM".toByteArray()).put(1).put(1).put(4).put(0)
                .put(logical).putInt(payload.size).put(payload).array()
        }
        override fun initialSessionReceiveFrame(logical: ByteArray, preKey: ByteArray, ownBundle: ByteArray): ByteArray {
            checkCurrent(); initialFrames++; assertArrayEquals(ownPublic, ownBundle)
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(ownBundle)
            // PUBLIC frame DATA fixture only; production calls the existing Native builder.
            return ByteBuffer.allocate(60 + preKey.size).put("YNXM".toByteArray()).put(1).put(2).put(5).put(0)
                .put(logical).putInt(32 + preKey.size).put(digest).put(preKey).array()
        }
        var stopped = false
        var failCurrentIo = false
        var routeEnabled = true
        var pendingInvitations = emptyList<VeilMatrixProductBinding.Invitation>()
        // Explicit PUBLIC unit-model operation support only, never a Native grant.
        // Remains empty unless a specific test supplies its exact precondition.
        var contactActionCapabilities: Set<String> = emptySet()
        var extraRoutes = emptyList<VeilMatrixProductBinding.Route>()
        var lastContent: VeilProductMessageContent.Text? = null
        var custodyFailure: Throwable? = null
        var commitFailure: Throwable? = null; var closeFailure: Throwable? = null
        override fun checkCurrent() { checks++; if (failCurrentIo) throw java.io.IOException("PUBLIC current I/O"); check(!stopped) { "PUBLIC device revoked" } }
        override fun identity() = VeilMatrixProductBinding.Identity("PUBLIC-alice", "PUBLIC Alice", "PUBLIC-alice")
        override fun routes() = if (routeEnabled) listOf(route) + extraRoutes else emptyList()
        // PUBLIC view metadata follows only this existing controlled route set.
        // It does not create a relation, principal or Native authorization.
        override fun contacts(): List<VeilMatrixProductBinding.ContactEntry> = routes().map { value ->
            VeilMatrixProductBinding.ContactEntry(value.id, value.peerIdentifier, value.title, value.peerIdentifier, value.id)
        }
        var invitationHook: (() -> Unit)? = null
        var selectedPeer: String? = null
        override fun invitations(): List<VeilMatrixProductBinding.Invitation> { invitationHook?.invoke(); return pendingInvitations }
        override fun blockedContacts(): List<VeilMatrixProductBinding.BlockedContact> = emptyList()
        // No real owning source or business permission is supplied by this fixture.
        override fun contactActions(): Set<String> = contactActionCapabilities
        private inner class Authority(override val reference: String,
                                      val command: Map<String, Any?>, val context: Map<String, Any?>) :
            VeilMatrixProductBinding.MessageAuthority {
            override fun checkCurrent() = this@Source.checkCurrent()
            override fun requireRequest(command: Map<String, Any?>, context: Map<String, Any?>) {
                assertEquals(this.command, command); assertEquals(this.context, context)
            }
            override fun sessionRecords() = byteArrayOf(1)
            override fun requireCommittedOutput(output: VeilNativeMessageOutput) {
                verifies++; commitFailure?.let { throw it }
            }
            override fun completion() = VeilNativeMessageBusiness.Completion.COMMITTED
            override fun close() { closes++; closeFailure?.let { throw it } }
        }
        override fun prepareMessage(command: Map<String, Any?>, context: Map<String, Any?>, logicalId: String,
                                    originalFrame: ByteArray, capture: (VeilMatrixProductBinding.MessageAuthority) -> Unit) {
            prepares++; assertEquals(1, originalFrame[5].toInt())
            if (originalFrame[6].toInt() == 4) {
                assertEquals(setOf("type", "viewRevision", "conversationId"), command.keys)
                assertEquals("establishSession", command["type"]); assertEquals("establishSession", context["action"])
                VeilNativeProductPorts.validateInitialSessionFrame(originalFrame)
            } else {
                val content = VeilProductMessageContent.decode(originalFrame.copyOfRange(28, originalFrame.size))
                assertEquals(command["body"], content.body)
                assertEquals(command["replyToMessageId"], content.replyToMessageId)
                lastContent = content
            }
            capture(Authority(logicalId, command, context))
        }
        override fun prepareIncoming(route: VeilMatrixProductBinding.Route, eventId: String, logicalId: String,
                                     originalFrame: ByteArray, capture: (VeilMatrixProductBinding.MessageAuthority) -> Unit) {
            prepares++; assertTrue(route in routes()); assertEquals(2, originalFrame[5].toInt())
            capture(Authority(logicalId, emptyMap(), emptyMap()))
        }
        override fun prepareContact(command: Map<String, Any?>, context: Map<String, Any?>,
                                    capture: (VeilNativeMessageBusiness.Contact) -> Unit) {
            prepares++
            selectedPeer = pendingInvitations.singleOrNull { it.id == command["requestId"] }?.peerAccountId
            capture(object : VeilNativeMessageBusiness.Contact {
                override val reference = "PUBLIC-contact-original"
                override fun checkCurrent() = this@Source.checkCurrent()
                override fun requireRequest(command: Map<String, Any?>, context: Map<String, Any?>) {}
                override fun completion() = VeilNativeMessageBusiness.Completion.COMMITTED
                override fun close() { closes++; closeFailure?.let { throw it } }
                override fun executeOriginal() { contactCalls++ }
            })
        }
        override fun hasRetainedWork(): Boolean {
            custodyFailure?.let { throw it }
            return false
        }
    }
    private class Op(val frame: ByteArray) : VeilNativeMessageBusiness.NativeOperation
    private class Native(val store: MemoryStore) : VeilNativeMessageBusiness.NativePort {
        var executes = 0; var retires = 0; var held = false; var initialBegins = 0
        var initialSends = 0; var wrongInitialOutputKind = false
        override fun deviceCurrent() {}
        override fun openSession(records: ByteArray) { assertArrayEquals(byteArrayOf(1), records) }
        override fun epoch() = 1L
        override fun acquire(epoch: Long, frame: ByteArray): VeilNativeMessageBusiness.NativeOperation {
            val id = ByteBuffer.wrap(frame, 8, 16).let { java.util.UUID(it.long, it.long).toString() }
            assertEquals("PREPARED", JSONObject(checkNotNull(store.saved[id])).getString("status"))
            held = true; return Op(frame.copyOf())
        }
        override fun beginInitialSend(epoch: Long, frame: ByteArray, canonicalPeerBundle: ByteArray): VeilNativeMessageBusiness.NativeOperation {
            initialSends++; VeilNativeProductPorts.validateInitialSessionFrame(frame)
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(canonicalPeerBundle)
            assertArrayEquals(digest, frame.copyOfRange(frame.size - 32, frame.size))
            return acquire(epoch, frame)
        }
        override fun beginInitialReceive(epoch: Long, frame: ByteArray): VeilNativeMessageBusiness.NativeOperation {
            initialBegins++; VeilNativeProductPorts.validateInitialSessionReceiveFrame(frame)
            return acquire(epoch, frame)
        }
        override fun execute(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long, frame: ByteArray): Long {
            executes++; return 0
        }
        override fun advance(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long): Long =
            throw AssertionError("PUBLIC control does not need advance")
        override fun output(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long,
                            consume: (VeilNativeMessageOutput) -> Unit) {
            val frame = (original as Op).frame
            val incoming = frame[5].toInt() == 2
            val initial = incoming && frame[6].toInt() == 5
            val initialSend = !incoming && frame[6].toInt() == 4
            val bytes = if (initial) byteArrayOf(0xff.toByte(), 0, 2, 3) // deliberately not UTF-8/text JSON
                else if (incoming) VeilProductMessageContent.encode("PUBLIC reply", null) else byteArrayOf(0x44, 1, 2, 3)
            val logical = frame.copyOfRange(8, 24)
            val wire = ByteBuffer.allocate(28 + bytes.size).put("YNXO".toByteArray()).put(1)
                .put(if (incoming) 2 else 1).put(if (initial) 4 else if (incoming) 1 else if (initialSend && !wrongInitialOutputKind) 3 else 2).put(0)
                .put(logical).putInt(bytes.size).put(bytes).array()
            if (initial) VeilNativeMessageOutput.decodeInitialControl(wire, wire.size.toLong(), logical).use(consume)
            else VeilNativeMessageOutput.decode(wire, wire.size.toLong(), logical, if (incoming) 2 else 1).use(consume)
        }
        override fun retire(original: VeilNativeMessageBusiness.NativeOperation, epoch: Long) { retires++; held = false }
        override fun hasRetainedWork() = held
    }
    private class Harness {
        val store = MemoryStore()
        val source = Source()
        val methods = mutableListOf<String>()
        var syncCode = 200
        var retryAfter: String? = null
        var duplicateRetry = false
        var responseDate: String? = null
        var rateBody: String? = null
        var syncCloses = 0
        var failMediaClose = false
        var mediaCloses = 0
        var stopOnSyncClose = false
        var failSyncClose = false
        var malformedSync = false
        var wrongSyncUrl = false
        var priorSyncResponse = false
        val syncUrls = mutableListOf<String>()
        var failureOn: String? = null
        var content: JSONObject? = null
        var checkBeforeHttp: (() -> Unit)? = null
        var syncEvents = org.json.JSONArray()
        var syncJoined: JSONObject? = null
        var syncNext: Any = "PUBLIC-sync-next"
        var rawSyncOverride: String? = null
        var syncLimited = false
        var rawHistoryOverride: String? = null
        var historyEvents = org.json.JSONArray()
        var historyEnd: String? = null
        var historyCode = 200
        var historyCloses = 0
        var historyFailClose = false
        var historyStopOnClose = false
        var onHistoryClose: (() -> Unit)? = null
        var malformedHistory = false
        var wrongHistoryUrl = false
        var priorHistoryResponse = false
        val historyUrls = mutableListOf<String>()
        val historyFrom = mutableListOf<String?>()
        val syncSince = mutableListOf<String?>()
        private val client = okhttp3.OkHttpClient.Builder().followRedirects(false)
            .followSslRedirects(false).retryOnConnectionFailure(false)
            .addInterceptor { chain ->
                val r = chain.request()
                methods.add(r.method); checkBeforeHttp?.invoke()
                if (failureOn == r.method) throw java.io.IOException("PUBLIC lost response")
                val text = when (r.method) {
                    "POST" -> """{"content_uri":"mxc://qa.invalid/opaque"}"""
                    "PUT" -> {
                        val out = okio.Buffer(); checkNotNull(r.body).writeTo(out)
                        content = JSONObject(out.readUtf8())
                        JSONObject().put("event_id", "$" + "PUBLIC-event").toString()
                    }
                    else -> when {
                        r.url.encodedPath.endsWith("/sync") -> {
                            syncSince.add(r.url.queryParameter("since")); syncUrls.add(r.url.toString())
                            assertEquals("0", r.url.queryParameter("timeout"))
                            assertEquals("offline", r.url.queryParameter("set_presence"))
                            rawSyncOverride ?: JSONObject().put("next_batch", syncNext).put("rooms", JSONObject().put("join",
                                (syncJoined ?: JSONObject().put("!room:qa.invalid", JSONObject().put("timeline",
                                    JSONObject().put("limited", syncLimited).put("prev_batch", "PUBLIC-prev-gap")
                                        .put("events", syncEvents)))))).toString()
                        }
                        r.url.encodedPath.endsWith("/messages") -> {
                            historyFrom.add(r.url.queryParameter("from")); historyUrls.add(r.url.toString())
                            assertEquals("b", r.url.queryParameter("dir"))
                            assertNull(r.url.queryParameter("to"))
                            rawHistoryOverride ?: JSONObject().put("start", r.url.queryParameter("from") ?: "PUBLIC-first-visible")
                                .put("chunk", historyEvents).also { row -> historyEnd?.let { row.put("end", it) } }.toString()
                        }
                        r.url.encodedPath.contains("/media/download/") ->
                            String(byteArrayOf(0x44, 1, 2, 3), Charsets.ISO_8859_1)
                        else -> JSONObject().put("event_id", "$" + "PUBLIC-event")
                            .put("room_id", "!room:qa.invalid").put("sender", "@alice:qa.invalid")
                            .put("type", VeilMatrixCiphertextHttpTransport.EVENT).put("content", checkNotNull(content)).toString()
                    }
                }
                val isSync = r.url.encodedPath.endsWith("/sync")
                val isHistory = r.url.encodedPath.endsWith("/messages")
                val isMedia = r.url.encodedPath.contains("/media/download/")
                val body = if (isSync || isHistory || (isMedia && failMediaClose)) {
                    val data = (if ((isSync && malformedSync) || (isHistory && malformedHistory)) "{bad" else if ((isSync && syncCode == 429) || (isHistory && historyCode == 429)) rateBody ?: text else text).toByteArray()
                    val content = object : okio.ForwardingSource(okio.Buffer().write(data)) {
                        override fun close() { super.close(); if(isSync) { syncCloses++; if (stopOnSyncClose) source.stopped=true; if (failSyncClose) throw java.io.IOException("PUBLIC response close") } else if(isMedia) { mediaCloses++; if(failMediaClose) throw java.io.IOException("PUBLIC incoming media close") } else { historyCloses++; onHistoryClose?.invoke(); if (historyStopOnClose) source.stopped=true; if (historyFailClose) throw java.io.IOException("PUBLIC history response close") } }
                    }.buffer()
                    object : okhttp3.ResponseBody() {
                        override fun contentType(): okhttp3.MediaType? = null
                        override fun contentLength(): Long = data.size.toLong()
                        override fun source(): okio.BufferedSource = content
                    }
                } else okhttp3.ResponseBody.create(null, text)
                val prior = if ((isSync && priorSyncResponse) || (isHistory && priorHistoryResponse)) okhttp3.Response.Builder().request(r)
                    .protocol(okhttp3.Protocol.HTTP_1_1).code(302).message("PUBLIC prior").build() else null
                val responseRequest = if ((isSync && wrongSyncUrl) || (isHistory && wrongHistoryUrl)) r.newBuilder().url("https://other.invalid/").build() else r
                val builder=okhttp3.Response.Builder().request(responseRequest).protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(if (isSync) syncCode else if (isHistory) historyCode else 200).message("PUBLIC").body(body).priorResponse(prior)
                retryAfter?.let { builder.header("Retry-After",it); if (duplicateRetry) builder.addHeader("Retry-After",it) }
                responseDate?.let { builder.header("Date",it) };builder.build()
            }.build()
        fun newCourier() = VeilMatrixCiphertextHttpTransport.control("https://qa.invalid/", "PUBLIC-token".toCharArray(), client)
        val courier = newCourier()
        val binding = VeilMatrixProductBinding.control(source, store, courier)
        val native = Native(store)
        val business = VeilNativeMessageBusiness.control(native, binding)
        fun select() {
            binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to binding.projection()["viewRevision"]))
        }
        fun provisionPickerIndex() {
            // Explicit fixture precondition only; not a production fresh-store proof.
            val state=JSONObject(checkNotNull(store.savedState))
            check(!state.has("attachmentPickerOriginals"))
            store.savedState=state.put("attachmentPickerOriginals",org.json.JSONArray()).toString()
        }
        fun command(type: String = "sendMessage"): Map<String, Any?> {
            val revision = binding.projection()["viewRevision"]
            return if (type == "sendMessage") mapOf("type" to type, "viewRevision" to revision,
                "conversationId" to "PUBLIC-peer", "body" to "PUBLIC hello", "replyToMessageId" to null)
            else mapOf("type" to type, "viewRevision" to revision, "identifier" to "PUBLIC-bob")
        }
        fun context(command: Map<String, Any?>) = mapOf<String, Any?>("callId" to 1, "epoch" to 1,
            "action" to command["type"], "accountViewRef" to "PUBLIC-alice", "viewRevision" to command["viewRevision"])
        fun send(): Map<String, Any?> { val c = command(); return business.execute(c, context(c)) }
    }
    @Test fun fiveBusyRoomsRestoreAll160EventsFromProtectedPagesWithoutRefetchOrPrematureCursor() {
        val h=Harness()
        h.source.extraRoutes=(1..4).map { n -> h.source.route.copy(id="PUBLIC-peer-$n",title="PUBLIC room $n",peerIdentifier="PUBLIC-bob-$n",roomId="!room$n:qa.invalid") }
        val joined=JSONObject();val expected=linkedSetOf<String>()
        for((roomIndex,route) in h.source.routes().withIndex()) {
            val rows=org.json.JSONArray()
            repeat(32) { n ->
                val id="00000000-0000-4000-8000-"+(roomIndex*32+n+1).toString().padStart(12,'0');expected.add(id)
                rows.put(syncEvent(id).put("event_id","$"+"PUBLIC-multi-${roomIndex}-$n").put("room_id",route.roomId))
            }
            joined.put(route.roomId,JSONObject().put("timeline",JSONObject().put("limited",false).put("events",rows)))
        }
        h.syncJoined=joined
        assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"])
        val captured=JSONObject(checkNotNull(h.store.savedState))
        assertTrue(captured.has("syncGap"));assertFalse(captured.has("syncCursor"));assertEquals(0,h.native.executes)
        assertEquals(5,captured.getJSONObject("syncGap").getJSONArray("rooms").length())
        assertEquals(1,h.syncSince.size)
        val restored=VeilMatrixProductBinding.control(h.source,h.store,h.courier)
        val native=Native(h.store);val business=VeilNativeMessageBusiness.control(native,restored)
        repeat(512) {
            val state=JSONObject(checkNotNull(h.store.savedState))
            if(state.has("syncGap")) {
                assertFalse(state.has("syncCursor"));assertEquals("AUTHORIZED",business.read(emptyMap())["kind"])
                assertTrue((JSONObject(checkNotNull(h.store.savedState)).optJSONArray("syncQueue")?.length()?:0)<=128)
            }
        }
        val complete=JSONObject(checkNotNull(h.store.savedState))
        assertFalse(complete.has("syncGap"));assertEquals(h.syncNext,complete.getString("syncCursor"))
        assertEquals(expected,h.store.saved.keys);assertEquals(160,native.executes);assertEquals(160,native.retires)
        assertTrue(h.store.saved.values.all {JSONObject(it).getString("status")=="CLOSED"})
        assertTrue(h.store.history.isEmpty());assertEquals(1,h.syncSince.size);assertTrue(h.historyFrom.isEmpty())
        assertTrue(h.methods.all {it=="GET"})
    }
    @Test fun publicContactCapabilityIsAbsentByDefaultAndCannotCaptureAnOriginal() {
        val h=Harness()
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-visible-request", "PUBLIC-dana", "PUBLIC Dana", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val before=h.store.savedState
        val command=mapOf<String,Any?>("type" to "acceptContact",
            "viewRevision" to h.binding.projection()["viewRevision"], "requestId" to "PUBLIC-visible-request")
        assertTrue(h.source.contactActions().isEmpty())
        assertEquals("LOCKED",h.business.execute(command,h.context(command))["code"])
        assertEquals(0,h.source.prepares);assertEquals(0,h.source.contactCalls)
        assertTrue(h.store.saved.isEmpty());assertEquals(before,h.store.savedState)
    }
    @Test fun unknownInvitationIsStaleBeforeOriginalCaptureAndDoesNotPoisonTheVisibleRequest() {
        val h=Harness()
        h.source.contactActionCapabilities=setOf("acceptContact") // PUBLIC unit precondition, not real authorization.
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-visible-request", "PUBLIC-dana", "PUBLIC Dana", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val revision=h.binding.projection()["viewRevision"];val before=h.store.savedState
        val stale=mapOf<String,Any?>("type" to "acceptContact","viewRevision" to revision,"requestId" to "PUBLIC-absent-request")
        assertEquals("STALE_VIEW",h.business.execute(stale,h.context(stale))["code"])
        assertEquals(0,h.source.prepares);assertEquals(0,h.source.contactCalls);assertTrue(h.store.saved.isEmpty());assertEquals(before,h.store.savedState)
        h.business.requireStartupProjection()
        val valid=stale+mapOf("requestId" to "PUBLIC-visible-request")
        assertEquals("confirmed",h.business.execute(valid,h.context(valid))["completion"])
        assertEquals(1,h.source.prepares);assertEquals(1,h.source.contactCalls)
        assertEquals("PUBLIC-visible-request",h.store.only().getJSONObject("originalCommand").getString("requestId"))
    }
    @Test fun invitationRemovedAfterRenderedRevisionIsStaleWithoutAnUnknownOriginal() {
        val h=Harness()
        h.source.contactActionCapabilities=setOf("acceptContact") // Only this modeled operation is supported.
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-removed-request", "PUBLIC-dana", "PUBLIC Dana", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val command=mapOf<String,Any?>("type" to "acceptContact","viewRevision" to h.binding.projection()["viewRevision"],"requestId" to "PUBLIC-removed-request")
        val before=h.store.savedState;h.source.pendingInvitations=emptyList()
        assertEquals("STALE_VIEW",h.business.execute(command,h.context(command))["code"])
        assertEquals(0,h.source.prepares);assertEquals(0,h.source.contactCalls);assertTrue(h.store.saved.isEmpty());assertEquals(before,h.store.savedState)
        h.business.requireStartupProjection()
    }
    @Test fun removedRouteIsStaleBeforeMessageCaptureAndReturningRouteCanStillSend() {
        val h=Harness();h.select(); h.provisionPickerIndex();val command=h.command();val before=h.store.savedState;h.source.routeEnabled=false
        assertEquals("STALE_VIEW",h.business.execute(command,h.context(command))["code"])
        assertEquals(0,h.source.prepares);assertEquals(0,h.native.executes);assertTrue(h.store.saved.isEmpty());assertEquals(before,h.store.savedState)
        h.source.routeEnabled=true;assertEquals("confirmed",h.send()["completion"])
        assertEquals(1,h.source.prepares);assertEquals(1,h.native.executes)
    }
    @Test fun contactRouteComesFromTheCurrentSourceAndCannotOutliveIt() {
        val h = Harness()
        assertTrue(h.source.contactActions().isEmpty())
        assertTrue(h.source.blockedContacts().isEmpty())
        val contact = (h.binding.projection()["contacts"] as List<*>).single() as Map<*, *>
        assertEquals(h.source.route.id, contact["conversationId"])
        h.source.routeEnabled = false
        assertTrue((h.binding.projection()["contacts"] as List<*>).isEmpty())
        assertThrows(NoSuchElementException::class.java) { h.binding.openConversation(mapOf(
            "conversationId" to contact["conversationId"], "viewRevision" to h.binding.projection()["viewRevision"])) }
        assertEquals(0, h.source.prepares)
    }
    @Test fun replyUsesCommittedSameConversationTargetAndEncryptedContent() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        assertEquals("confirmed", h.send()["completion"])
        val target = h.store.only().getString("logicalId")
        val command = h.command() + ("replyToMessageId" to target)
        assertEquals("confirmed", h.business.execute(command, h.context(command))["completion"])
        assertEquals(target, h.source.lastContent?.replyToMessageId)
        val rows = h.binding.projection()["messages"] as List<*>
        assertEquals(target, (rows.last() as Map<*, *>)["replyToMessageId"])
        assertFalse(checkNotNull(h.content).has("replyToMessageId"))
        assertEquals(2, h.native.executes)
    }
    @Test fun missingOrForeignReplyTargetCannotPrepareOrSend() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val absent = h.command() + ("replyToMessageId" to "60000000-0000-4000-8000-000000000001")
        assertEquals("INPUT_INVALID", h.business.execute(absent, h.context(absent))["code"])
        assertEquals(0, h.source.prepares); assertTrue(h.store.saved.isEmpty())
        assertEquals("confirmed", h.send()["completion"])
        val target = h.store.only().getString("logicalId")
        h.store.saved[target] = JSONObject(checkNotNull(h.store.saved[target])).put("conversationId", "PUBLIC-foreign").toString()
        val foreign = h.command() + ("replyToMessageId" to target)
        assertEquals("INPUT_INVALID", h.business.execute(foreign, h.context(foreign))["code"])
        assertEquals(1, h.source.prepares); assertEquals(1, h.native.executes)
    }
    @Test fun normalCoordinatorCallsConcreteJournalAndCiphertextTransport() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        h.checkBeforeHttp = {
            val saved = h.store.only()
            assertEquals("NATIVE_COMMITTED", saved.getString("status"))
            assertTrue(saved.has("ciphertext"))
        }
        val coordinator = VeilSocialMessagingCoordinator(); coordinator.attach(h.business)
        val command = h.command()
        val request = VeilSocialMessagingCoordinator.Request.decode(JSONObject(h.context(command)).toString(),
            JSONObject(command).put("replyToMessageId", JSONObject.NULL).toString())
        val response = coordinator.process(request)
        assertEquals("confirmed", (response["result"] as Map<*, *>)["completion"])
        assertSame(response, coordinator.process(request))
        assertEquals(listOf("POST", "PUT", "GET"), h.methods)
        assertEquals(1, h.source.prepares); assertEquals(1, h.source.verifies)
        assertEquals(1, h.native.retires); assertEquals(1, h.source.closes)
        assertEquals("CLOSED", h.store.only().getString("status"))
        val messages = h.binding.projection()["messages"] as List<*>
        assertEquals("PUBLIC hello", (messages.single() as Map<*, *>)["body"])
        assertEquals("unconfirmed", (messages.single() as Map<*, *>)["delivery"])
        assertFalse(h.business.hasRetainedWork())
        assertFalse(checkNotNull(h.content).has("body"))
    }
    @Test fun nativeCommitRefusalCannotReachCourierOrClearOriginal() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val rejected = IllegalStateException("PUBLIC original ratchet not committed")
        h.source.commitFailure = rejected
        assertEquals("unknown", h.send()["disposition"])
        assertTrue(h.methods.isEmpty()); assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertEquals(0, h.native.retires); assertEquals(0, h.source.closes)
        assertSame(rejected, h.business.retainedFailure())
        assertTrue(h.business.hasRetainedWork())
    }
    @Test fun failedSealedJournalPreventsNetworkAndKeepsCause() {
        val h = Harness(); h.select(); h.provisionPickerIndex(); h.store.failStatus = "NATIVE_COMMITTED"
        assertEquals("unknown", h.send()["disposition"])
        assertTrue(h.methods.isEmpty()); assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertSame(h.store.storeFailure, h.business.retainedFailure())
        assertEquals(0, h.native.retires)
    }
    @Test fun lostUploadReplySurvivesReconstructionWithoutNewSend() {
        val h = Harness(); h.select(); h.provisionPickerIndex(); h.failureOn = "POST"
        assertEquals("unknown", h.send()["disposition"])
        val original = h.store.only().getString("reference")
        repeat(2) { assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"]) }
        val restored = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        assertTrue(restored.hasRetainedWork())
        val view = restored.projection()
        val recovery = (view["recoveries"] as List<*>).single() as Map<*, *>
        assertEquals(original, recovery["originalOperationRef"])
        assertFalse((view["actions"] as List<*>).contains("sendMessage"))
        assertEquals(listOf("POST"), h.methods); assertEquals(1, h.source.prepares)
        assertEquals(0, h.native.retires)
    }
    @Test fun closedHistoryRemainsAfterBindingReconstruction() {
        val h = Harness(); h.select(); h.provisionPickerIndex(); assertEquals("confirmed", h.send()["completion"])
        val restored = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        val view = restored.projection()
        assertEquals("PUBLIC hello", ((view["messages"] as List<*>).single() as Map<*, *>)["body"])
        assertFalse(restored.hasRetainedWork())
        assertEquals("PUBLIC-peer", view["activeConversationId"])
    }
    private fun establishCommand(h: Harness): Map<String, Any?> = mapOf("type" to "establishSession",
        "viewRevision" to h.binding.projection().getValue("viewRevision"), "conversationId" to "PUBLIC-peer")
    private fun establishContext(command: Map<String, Any?>): Map<String, Any?> = mapOf("callId" to 1,
        "epoch" to 1, "action" to "establishSession", "accountViewRef" to "PUBLIC-alice", "viewRevision" to command.getValue("viewRevision"))
    private val initialLogical = "00000000-0000-4000-8000-000000000009"
    private val publicPeerBundle = "PUBLIC canonical peer DATA fixture only".toByteArray()
    @Test fun actualBusinessInitialProducerUsesTypedBeginAndClosedV3Courier() {
        val h = Harness(); val n = Native(h.store)
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        val command = establishCommand(h)
        val business = VeilNativeMessageBusiness.control(n, h.binding)
        val result = business.establishSession(command, establishContext(command), initialLogical, publicPeerBundle)
        assertEquals("confirmed", result["completion"]); assertEquals(initialLogical, result["originalOperationRef"])
        assertEquals(1, n.initialSends); assertEquals(1, n.executes)
        val sent = checkNotNull(h.content)
        assertEquals(setOf("version", "suite", "ciphertext_type", "sender_message_id", "ciphertext", "purpose", "recipient_bundle_sha256"), sent.keys().asSequence().toSet())
        assertEquals(3, sent.getInt("version")); assertEquals(3, sent.getInt("ciphertext_type"))
        assertEquals(initialLogical, sent.getString("sender_message_id"))
        assertEquals(VeilMatrixCiphertextHttpTransport.INITIAL_SESSION_PURPOSE, sent.getString("purpose"))
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(publicPeerBundle).joinToString("") { "%02x".format(it.toInt() and 255) }
        assertEquals(digest, sent.getString("recipient_bundle_sha256"))
        val saved = h.store.only(); assertEquals("initialSession", saved.getString("type")); assertEquals("CLOSED", saved.getString("status"))
        assertEquals(setOf("type", "viewRevision", "conversationId"), saved.getJSONObject("originalCommand").keys().asSequence().toSet())
        assertTrue((h.binding.projection()["messages"] as List<*>).isEmpty()); assertFalse(business.hasRetainedWork())
    }
    @Test fun initialControlCompletionNeverClearsTheUsersProtectedDraft() {
        val h = Harness(); val n = Native(h.store)
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        h.provisionPickerIndex()
        val revision = h.binding.projection().getValue("viewRevision")
        val draftContext = mapOf<String, Any?>("callId" to 1, "epoch" to 1, "action" to "saveDraft", "accountViewRef" to "PUBLIC-alice", "viewRevision" to revision)
        val draft = h.binding.saveProtectedDraft(mapOf("type" to "saveDraft", "viewRevision" to revision,
            "conversationId" to "PUBLIC-peer", "draftRevision" to "0", "body" to "PUBLIC preserved draft", "replyToMessageId" to null), draftContext)
        assertEquals("stored", draft["completion"])
        val command = establishCommand(h)
        val result = VeilNativeMessageBusiness.control(n, h.binding).establishSession(command, establishContext(command), initialLogical, publicPeerBundle)
        assertEquals("confirmed", result["completion"]); assertFalse(h.store.only().has("savedDraftRevision"))
        val after = h.binding.projection().getValue("viewRevision")
        val loaded = h.binding.loadProtectedDraft(mapOf("type" to "loadDraft", "viewRevision" to after, "conversationId" to "PUBLIC-peer"),
            mapOf("callId" to 2, "epoch" to 1, "action" to "loadDraft", "accountViewRef" to "PUBLIC-alice", "viewRevision" to after))
        assertEquals("PUBLIC preserved draft", loaded["body"]); assertEquals("1", loaded["draftRevision"])
    }
    @Test fun unknownInitialEventKeepsSameClaimLogicalAndNeverResends() {
        val h = Harness(); val n = Native(h.store); h.failureOn = "PUT"
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        val command = establishCommand(h); val business = VeilNativeMessageBusiness.control(n, h.binding)
        business.establishSession(command, establishContext(command), initialLogical, publicPeerBundle)
        val saved = h.store.only().toString(); val requests = h.methods.toList()
        assertEquals(1, n.initialSends); assertEquals(1, h.methods.count { it == "POST" }); assertEquals(1, h.methods.count { it == "PUT" })
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertEquals("REVIEW_REQUIRED", business.establishSession(command, establishContext(command), initialLogical, publicPeerBundle)["code"])
        assertEquals(requests, h.methods); assertEquals(saved, h.store.only().toString()); assertEquals(1, n.initialSends)
    }
    @Test fun ordinaryCipherKindCannotBeRelabeledAsAnInitialControlSend() {
        val h = Harness(); val n = Native(h.store); n.wrongInitialOutputKind = true
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        val command = establishCommand(h)
        val result = VeilNativeMessageBusiness.control(n, h.binding).establishSession(command, establishContext(command), initialLogical, publicPeerBundle)
        assertNotEquals("confirmed", result["completion"]); assertTrue(h.methods.isEmpty())
        assertNotEquals("CLOSED", h.store.only().getString("status")); assertEquals(1, n.initialSends)
    }
    @Test fun missingInitialAuthorizerNeverStartsNativeOrSendsMatrixEvent() {
        val h = Harness(); val n = Native(h.store); h.source.stopped = true
        val command = mapOf<String, Any?>("type" to "establishSession", "viewRevision" to "0", "conversationId" to "PUBLIC-peer")
        val result = VeilNativeMessageBusiness.control(n, h.binding).establishSession(command, establishContext(command), initialLogical, publicPeerBundle)
        assertNotEquals("confirmed", result["completion"]); assertEquals(0, n.initialSends)
        assertTrue(h.methods.isEmpty()); assertTrue(h.store.saved.isEmpty())
    }

    private fun initialMetadata(source: Source, recipient: String? = null): VeilMatrixCiphertextHttpTransport.Content {
        fun digest(bytes: ByteArray) = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        return VeilMatrixCiphertextHttpTransport.Content("00000000-0000-4000-8000-000000000002", 3,
            "mxc://remote.invalid/opaque", digest(byteArrayOf(0x44, 1, 2, 3)), 4,
            VeilMatrixCiphertextHttpTransport.INITIAL_SESSION_PURPOSE, recipient ?: digest(source.ownPublic))
    }
    @Test fun normalInitialReceiveUsesTypedNativeAndNeverCreatesTextBubble() {
        val h = Harness(); val n = Native(h.store)
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        var original: VeilNativeMessageBusiness.Message? = null
        h.binding.incoming("PUBLIC-peer", "$" + "initial-event", "@bob:qa.invalid", initialMetadata(h.source)) { original = it }
        assertTrue(original is VeilNativeMessageBusiness.InitialSessionReceive)
        val business = VeilNativeMessageBusiness.control(n, h.binding)
        business.receive(checkNotNull(original))
        val saved = h.store.only()
        assertEquals("initialSession", saved.getString("type")); assertEquals("CLOSED", saved.getString("status"))
        assertTrue(saved.has("controlSha256")); assertEquals("", saved.getString("body"))
        assertTrue((h.binding.projection()["messages"] as List<*>).isEmpty())
        assertEquals(1, n.initialBegins); assertEquals(1, n.executes)
        assertEquals(1, h.source.publicReads); assertEquals(1, h.source.initialFrames)
        assertEquals(1, n.retires); assertEquals(1, h.source.closes)
        assertTrue(business.hasRetainedWork()) // closed original awaits SAME owner's authorized view
        assertNull(business.retainedFailure())
        val published = business.read(emptyMap())
        assertEquals("AUTHORIZED", published["kind"])
        assertTrue((published["messages"] as List<*>).isEmpty())
        assertEquals(1, n.initialBegins); assertEquals(1, n.executes)
        assertEquals(1, n.retires); assertEquals(1, h.source.closes)
        assertFalse(business.hasRetainedWork())
    }
    @Test fun initialReceiveKeepsClosedOriginalWhenAuthorizedViewCannotPublish() {
        val h = Harness(); val n = Native(h.store)
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        var original: VeilNativeMessageBusiness.Message? = null
        h.binding.incoming("PUBLIC-peer", "$" + "initial-view-failure", "@bob:qa.invalid", initialMetadata(h.source)) { original = it }
        val business = VeilNativeMessageBusiness.control(n, h.binding)
        business.receive(checkNotNull(original))
        val closed = h.store.only().toString()
        val methods = h.methods.toList()
        assertEquals("CLOSED", h.store.only().getString("status"))
        assertTrue(business.hasRetainedWork())
        h.source.stopped = true
        assertNotEquals("AUTHORIZED", business.read(emptyMap())["kind"])
        val first = business.retainedFailure(); assertNotNull(first)
        repeat(2) {
            assertNotEquals("AUTHORIZED", business.read(emptyMap())["kind"])
            assertSame(first, business.retainedFailure())
            assertTrue(business.hasRetainedWork())
        }
        assertEquals(closed, h.store.only().toString())
        assertEquals(methods, h.methods)
        assertEquals(1, n.initialBegins); assertEquals(1, n.executes)
        assertEquals(1, n.retires); assertEquals(1, h.source.closes)
    }
    @Test fun wrongOwnBundleHashRejectsBeforeNativeCaptureAndPreservesOriginal() {
        val h = Harness()
        try {
            h.binding.incoming("PUBLIC-peer", "$" + "wrong-initial", "@bob:qa.invalid", initialMetadata(h.source, "0".repeat(64))) {}
            fail("wrong receiver bundle accepted")
        } catch (error: IllegalArgumentException) { assertEquals("VEIL_INITIAL_RECEIVER_BUNDLE_MISMATCH", error.message) }
        assertEquals(0, h.source.prepares); assertEquals(0, h.source.initialFrames)
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        val saved = h.store.only().toString()
        try { h.binding.incoming("PUBLIC-peer", "$" + "wrong-initial", "@bob:qa.invalid", initialMetadata(h.source)) {}; fail("reentered") }
        catch (_: IllegalStateException) {}
        assertEquals(saved, h.store.only().toString())
    }
    @Test fun revocationDuringOwnBundleReadCannotBuildOrCaptureInitialFrame() {
        val h = Harness(); h.source.publicReadHook = { h.source.stopped = true }
        try {
            h.binding.incoming("PUBLIC-peer", "$" + "revoked-initial", "@bob:qa.invalid", initialMetadata(h.source)) {}
            fail("revoked Source accepted")
        } catch (_: IllegalStateException) {}
        assertEquals(0, h.source.initialFrames); assertEquals(0, h.source.prepares)
        assertTrue(h.store.saved.values.none { JSONObject(it).getString("status") in setOf("COMMITTED", "CLOSED") })
    }
    @Test fun ordinaryPreKeyThreeDoesNotReadOwnBundleOrEnterInitialNative() {
        val h = Harness(); val n = Native(h.store); val initial = initialMetadata(h.source)
        val ordinary = VeilMatrixCiphertextHttpTransport.Content(initial.logicalId, 3, initial.media, initial.sha256, initial.bytes)
        var original: VeilNativeMessageBusiness.Message? = null
        h.binding.incoming("PUBLIC-peer", "$" + "ordinary-prekey", "@bob:qa.invalid", ordinary) { original = it }
        assertFalse(original is VeilNativeMessageBusiness.InitialSessionReceive)
        VeilNativeMessageBusiness.control(n, h.binding).receive(checkNotNull(original))
        assertEquals(0, h.source.publicReads); assertEquals(0, n.initialBegins)
        assertEquals("message", h.store.only().getString("type")); assertEquals("PUBLIC reply", h.store.only().getString("body"))
    }
    @Test fun initialCommitRefusalDoesNotShowSuccessOrDecodeBinaryControlAsText() {
        val h = Harness(); val n = Native(h.store)
        val denied = IllegalStateException("PUBLIC initial commit refused"); h.source.commitFailure = denied
        var original: VeilNativeMessageBusiness.Message? = null
        h.binding.incoming("PUBLIC-peer", "$" + "refused-initial", "@bob:qa.invalid", initialMetadata(h.source)) { original = it }
        val business = VeilNativeMessageBusiness.control(n, h.binding)
        try { business.receive(checkNotNull(original)); fail("commit refusal ignored") } catch (_: IllegalStateException) {}
        assertNotEquals("CLOSED", h.store.only().getString("status"))
        assertFalse(h.store.only().has("controlSha256")); assertEquals(1, n.initialBegins)
        assertTrue((h.binding.projection()["messages"] as List<*>).isEmpty())
    }

    @Test fun incomingGoesThroughDownloadNativeOutputAndSameJournal() {
        val store = MemoryStore(); val source = Source(); var downloads = 0
        val ciphertext = byteArrayOf(0x44, 7, 8, 9)
        val client = okhttp3.OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).addInterceptor { chain ->
                downloads++; assertEquals("PREPARED", store.only().getString("status"))
                assertEquals("GET", chain.request().method)
                okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(200).message("PUBLIC").body(okhttp3.ResponseBody.create(null, ciphertext)).build()
            }.build()
        val courier = VeilMatrixCiphertextHttpTransport.control("https://qa.invalid/", "PUBLIC-token".toCharArray(), client)
        val binding = VeilMatrixProductBinding.control(source, store, courier)
        binding.openConversation(mapOf("conversationId" to "PUBLIC-peer", "viewRevision" to "0"))
        val business = VeilNativeMessageBusiness.control(Native(store), binding)
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(ciphertext)
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        val content = VeilMatrixCiphertextHttpTransport.Content("00000000-0000-4000-8000-000000000002", 2,
            "mxc://remote.invalid/opaque", digest, ciphertext.size)
        var original: VeilNativeMessageBusiness.Message? = null
        binding.incoming("PUBLIC-peer", "$" + "remote-event", "@bob:qa.invalid", content) { original = it }
        business.receive(checkNotNull(original))
        assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
        assertEquals(1, downloads); assertEquals(1, source.verifies)
        assertEquals("CLOSED", store.only().getString("status"))
        assertEquals("PUBLIC reply", ((binding.projection()["messages"] as List<*>).single() as Map<*, *>)["body"])
        assertFalse(business.hasRetainedWork())
    }
    @Test fun revokedOrWrongPeerCannotDownloadOrPrepare() {
        val h = Harness()
        try {
            h.binding.incoming("PUBLIC-peer", "$" + "bad", "@mallory:qa.invalid",
                VeilMatrixCiphertextHttpTransport.Content("00000000-0000-4000-8000-000000000002", 2,
                    "mxc://qa.invalid/x", "a".repeat(64), 1)) { fail("wrong peer captured") }
            fail("wrong peer accepted")
        } catch (_: NoSuchElementException) {}
        assertTrue(h.methods.isEmpty()); assertTrue(h.store.saved.isEmpty())
        h.source.stopped = true
        try { h.binding.projection(); fail("revoked device published") } catch (_: IllegalStateException) {}
        assertEquals(0, h.source.prepares)
    }
    @Test fun contactUsesItsOriginalSourceAndDurableOperation() {
        val h = Harness()
        h.source.contactActionCapabilities=setOf("requestContact") // PUBLIC unit precondition only.
        val command = h.command("requestContact")
        assertEquals("confirmed", h.business.execute(command, h.context(command))["completion"])
        assertEquals(1, h.source.contactCalls); assertEquals(1, h.source.closes)
        assertEquals("contact", h.store.only().getString("type")); assertEquals("CLOSED", h.store.only().getString("status"))
        assertEquals(0, h.native.executes); assertTrue(h.methods.isEmpty())
    }
    @Test fun lateCloseFailureRetainsJournalAndNeverRecloses() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val broken = IllegalStateException("PUBLIC close uncertain")
        h.source.closeFailure = broken
        assertEquals("unknown", h.send()["disposition"])
        repeat(2) { h.business.read(emptyMap()) }
        assertSame(broken, h.business.retainedFailure())
        assertEquals(1, h.source.closes); assertEquals(1, h.native.retires)
        assertEquals("UNKNOWN", h.store.only().getString("status")); assertTrue(h.business.hasRetainedWork())
    }
    @Test fun absentReplyTargetAndWrongStoreAccountDoNotCreateAuthority() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val command = h.command() + ("replyToMessageId" to "PUBLIC-old-message")
        assertEquals("INPUT_INVALID", h.business.execute(command, h.context(command))["code"])
        assertTrue(h.store.saved.isEmpty()); assertEquals(0, h.source.prepares)
        h.store.savedState = JSONObject().put("version", 1).put("account", "PUBLIC-another-account")
            .put("revision", 0).put("active", JSONObject.NULL).toString()
        try { h.binding.projection(); fail("wrong account published") } catch (_: IllegalArgumentException) {}
        assertEquals(0, h.source.prepares); assertTrue(h.methods.isEmpty())
    }
    @Test fun failedIncomingDownloadKeepsExactFailureAtOriginalOwner() {
        val store = MemoryStore(); val source = Source()
        val missing = java.io.IOException("PUBLIC receive download interrupted")
        var downloads = 0
        val client = okhttp3.OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).addInterceptor { downloads++; throw missing }.build()
        val courier = VeilMatrixCiphertextHttpTransport.control("https://qa.invalid/", "PUBLIC-token".toCharArray(), client)
        val binding = VeilMatrixProductBinding.control(source, store, courier)
        var captured: VeilNativeMessageBusiness.Message? = null
        try {
            binding.incoming("PUBLIC-peer", "$" + "interrupted-event", "@bob:qa.invalid",
                VeilMatrixCiphertextHttpTransport.Content("00000000-0000-4000-8000-000000000003", 2,
                    "mxc://remote.invalid/opaque", "a".repeat(64), 4)) { captured = it }
            fail("download unexpectedly succeeded")
        } catch (error: java.io.IOException) { assertSame(missing, error) }
        assertNotNull(captured)
        assertEquals("UNKNOWN", store.only().getString("status"))
        assertEquals(VeilNativeMessageBusiness.Completion.UNKNOWN, checkNotNull(captured).completion())
        assertEquals(1, downloads); assertEquals(0, source.prepares)
        assertTrue(binding.hasRetainedWork())
    }

    private fun syncEvent(id: String = "00000000-0000-4000-8000-000000000009",
                          sender: String = "@bob:qa.invalid"): JSONObject {
        val bytes = byteArrayOf(0x44, 1, 2, 3)
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        val content = JSONObject().put("version", 2).put("suite", VeilMatrixCiphertextHttpTransport.SUITE)
            .put("ciphertext_type", 2).put("sender_message_id", id)
            .put("ciphertext", JSONObject().put("url", "mxc://qa.invalid/opaque")
                .put("sha256", digest).put("size", bytes.size))
        return JSONObject().put("type", VeilMatrixCiphertextHttpTransport.EVENT)
            .put("event_id", "$" + "incoming-sync").put("sender", sender).put("content", content)
    }
    @Test fun publicMalformedIndexOrEnumerationFailureDoesNotSend() {
        for (enumerationFailure in listOf(false,true)) {
            val h=Harness();h.select();h.provisionPickerIndex()
            if (enumerationFailure) h.store.failHistoryIds=true
            else h.store.savedState=JSONObject(checkNotNull(h.store.savedState)).put("attachmentPickerOriginals",7).toString()
            val before=checkNotNull(h.store.savedState);val result=h.send()
            assertEquals("OUTCOME_UNKNOWN",result["code"]);assertEquals(before,h.store.savedState)
            assertEquals(0,h.source.prepares);assertEquals(0,h.native.executes);assertTrue(h.methods.isEmpty())
        }
    }
    /** Generate PUBLIC interop samples using the actual current projection/codec. */
    fun writeCurrentInteropFixtures(directory: String) {
        val output=java.io.File(directory);check(output.isDirectory)
        val h=Harness();h.select()
        java.io.File(output,"PUBLIC_UNREAD_PROJECTION_V2.json").writeText(VeilSocialMessagingCoordinator.json(h.binding.projection()))
        val empty=Harness();val readContext=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "readSnapshot","accountViewRef" to null,"viewRevision" to null)
        java.io.File(output,"PUBLIC_NULLABLE_SNAPSHOT_V2.json").writeText(VeilSocialMessagingCoordinator.json(mapOf("context" to readContext,"snapshot" to empty.binding.projection())))
        val id="PUBLIC-stored-message";h.store.saved[id]=JSONObject().put("version",1).put("account","PUBLIC-alice").put("reference",id).put("logicalId",id)
            .put("type","message").put("conversationId","PUBLIC-peer").put("sequence",1).put("direction","outgoing").put("status","CLOSED").put("body","PUBLIC saved").put("replyToMessageId",JSONObject.NULL).toString()
        val revision=h.binding.projection().getValue("viewRevision")
        val command=mapOf<String,Any?>("type" to "viewStoredMessage","viewRevision" to revision,"conversationId" to "PUBLIC-peer","messageId" to id)
        val context=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "viewStoredMessage","accountViewRef" to "PUBLIC-alice","viewRevision" to revision)
        val snapshot=h.binding.viewStoredMessage(command);check(snapshot["kind"]=="AUTHORIZED")
        val result=mapOf<String,Any?>("kind" to "snapshot","completion" to "read","originalOperationRef" to null,"snapshot" to snapshot)
        java.io.File(output,"PUBLIC_HISTORY_WINDOW_V2.json").writeText(VeilSocialMessagingCoordinator.json(mapOf("context" to context,"command" to command,"result" to result)))
    }
    @Test fun publicMissingPickerIndexDoesNotAuthorizeMessageOrSend() {
        val h=Harness();h.select();val before=checkNotNull(h.store.savedState)
        val result=h.send();assertEquals("REVIEW_REQUIRED",result["code"])
        assertEquals(before,h.store.savedState);assertEquals(0,h.source.prepares);assertEquals(0,h.native.executes);assertTrue(h.methods.isEmpty())
    }
    @Test fun androidMalformedStoredCursorAndGapLeaveOriginalStateUntouched() {
        var admitted=0
        for(value in listOf<Any>(7,true,JSONObject.NULL)) {
            val h=Harness();h.select();h.store.savedState=JSONObject(checkNotNull(h.store.savedState)).put("syncCursor",value).toString();val before=h.store.savedState;h.business.read(emptyMap());val changed=h.store.savedState!=before;println("ANDROID_JSON stored cursor=$value requests=${h.methods} changed=$changed");if(h.methods.isNotEmpty() || changed)admitted++
        }
        for(value in listOf<Any>(7,true)) {
            val h=Harness();h.select();h.syncLimited=true;h.business.read(emptyMap());val state=JSONObject(checkNotNull(h.store.savedState));val gap=state.getJSONObject("syncGap");gap.getJSONArray("rooms").getJSONObject(0).put("from",value);h.store.savedState=state.toString();val before=h.store.savedState;val count=h.methods.size;h.business.read(emptyMap());val changed=h.store.savedState!=before;println("ANDROID_JSON stored gap=$value extraRequests=${h.methods.size-count} changed=$changed");if(h.methods.size!=count || changed)admitted++
        }
        assertEquals("malformed protected cursor/gap must not be used or modified",0,admitted)
    }
    @Test fun syncResponseCannotCrossGapSelectedWhileGetInFlight() {
        for(kind in listOf("gap","pending")) for(hasEvent in listOf(false,true)) {
            val h=Harness();h.select();if(hasEvent)h.syncEvents=org.json.JSONArray().put(syncEvent());var selected=""
            h.checkBeforeHttp={h.checkBeforeHttp=null;val state=JSONObject(checkNotNull(h.store.savedState));if(kind=="gap"){val rooms=org.json.JSONArray().put(JSONObject().put("room","!room:qa.invalid").put("previous","PUBLIC-previous").put("from","PUBLIC-previous").put("anchor",JSONObject.NULL).put("head",JSONObject.NULL).put("connected",false));state.put("syncGap",JSONObject().put("id","PUBLIC-other-original").put("since",JSONObject.NULL).put("next","PUBLIC-other-next").put("tail",org.json.JSONArray()).put("rooms",rooms).put("segments",0))}else state.put("syncNext","PUBLIC-other-next");selected=state.toString();h.store.savedState=selected}
            val response=h.business.read(emptyMap());val after=checkNotNull(h.store.savedState);println("PUBLIC_GAP_RACE kind=$kind event=$hasEvent result=${response["kind"]} same=${selected==after}");assertEquals(selected,after);assertFalse(JSONObject(after).has("syncCursor"));assertEquals(1,h.methods.size);assertEquals(0,h.native.executes);val first=h.business.retainedFailure();assertNotNull(first);h.business.read(emptyMap());assertSame(first,h.business.retainedFailure());assertEquals(1,h.methods.size)
        }
    }
    @Test fun existingEmptyQueueWithPendingCursorCannotStartSync() {
        val h=Harness();h.select();h.store.savedState=JSONObject(checkNotNull(h.store.savedState)).put("syncNext","PUBLIC-pending").toString();val before=h.store.savedState;h.business.read(emptyMap());assertEquals(before,h.store.savedState);assertTrue(h.methods.isEmpty());assertEquals(0,h.native.executes)
    }
    @Test fun androidNonStringEventTypeNeverAdvancesSyncOrHistory() {
        var advanced=0
        for(value in listOf<Any>(7,true,JSONObject.NULL)) {
            val h=Harness();h.select();val before=h.store.savedState;h.syncEvents=org.json.JSONArray().put(JSONObject().put("type",value));val result=h.business.read(emptyMap());val changed=before!=h.store.savedState;println("ANDROID_EVENT_TYPE business=sync raw=$value result=${result["kind"]} changed=$changed");if(changed)advanced++
            val g=Harness();beginHistoryGap(g);val state=JSONObject(checkNotNull(g.store.savedState));val from=state.getJSONObject("syncGap").getJSONArray("rooms").getJSONObject(0).getString("from");val exec=g.native.executes;g.historyEvents=org.json.JSONArray().put(JSONObject().put("room_id","!room:qa.invalid").put("type",value));g.historyEnd="PUBLIC-next-history";g.business.read(emptyMap());val after=JSONObject(checkNotNull(g.store.savedState));val room=after.getJSONObject("syncGap").getJSONArray("rooms").getJSONObject(0);val moved=room.isNull("from")||room.getString("from")!=from;println("ANDROID_EVENT_TYPE business=history raw=$value moved=$moved");if(moved)advanced++;assertEquals(exec,g.native.executes)
        }
        assertEquals(0,advanced)
    }
    @Test fun duplicateHistoryEndDoesNotAdvanceOriginalGap() {
        val h=Harness();beginHistoryGap(h);val before=JSONObject(checkNotNull(h.store.savedState));val old=before.getJSONObject("syncGap");val from=old.getJSONArray("rooms").getJSONObject(0).getString("from");val cursorBefore=before.opt("syncCursor");val count=h.methods.size;val priorExecutes=h.native.executes
        h.rawHistoryOverride="""{"start":"$from","end":"PUBLIC-old","\u0065nd":"PUBLIC-new","chunk":[]}""";val result=h.business.read(emptyMap());val after=JSONObject(checkNotNull(h.store.savedState));val gap=after.getJSONObject("syncGap");assertEquals(from,gap.getJSONArray("rooms").getJSONObject(0).getString("from"));assertEquals(cursorBefore,after.opt("syncCursor"));assertTrue(gap.has("failure"));assertEquals(1,h.methods.size-count);assertEquals(priorExecutes,h.native.executes);println("ANDROID_DUP history result=${result["kind"]} from=$from preserved=true failure=${gap.getString("failure")}")
    }
    @Test fun duplicateSyncCursorDoesNotAdvanceBusinessState() {
        val h=Harness();h.select();val before=h.store.savedState;h.rawSyncOverride="""{"next_batch":"PUBLIC-old","next_\u0062atch":"PUBLIC-new","rooms":{}}""";val result=h.business.read(emptyMap());val changed=before!=h.store.savedState;println("ANDROID_DUP business result=${result["kind"]} changed=$changed state=${h.store.savedState}");assertEquals(before,h.store.savedState);assertEquals(0,h.native.executes)
    }
    @Test fun androidNonStringSyncCursorDoesNotAdvanceBusinessStore() {
        var advanced=0
        for(value in listOf<Any>(7,true,JSONObject.NULL)) {
            val h=Harness();h.select();val before=checkNotNull(h.store.savedState);h.syncNext=value
            val result=h.business.read(emptyMap());val after=checkNotNull(h.store.savedState);val changed=before!=after
            println("ANDROID_JSON business raw=$value result=${result["kind"]} changed=$changed state=$after")
            if(changed)advanced++;assertEquals(0,h.native.executes)
        }
        assertEquals("non-string cursor must never advance protected state",0,advanced)
    }
    @Test fun publicTransient503ThenNormalSyncDoesNotRetainFailureOrMutateOriginal() {
        val h = Harness(); h.select(); val before=checkNotNull(h.store.savedState); h.syncCode=503
        assertEquals("NOT_OBSERVED",h.binding.projection()["lastSyncObservation"])
        val first=h.business.read(emptyMap())
        assertEquals(listOf("GET"),h.methods); assertEquals(before,h.store.savedState); assertEquals(0,h.native.executes)
        assertEquals("AUTHORIZED",first["kind"]); assertEquals("TEMPORARY_FAILURE",first["lastSyncObservation"]); assertEquals(1,h.syncCloses)
        val originalFailure=h.binding.firstTemporarySyncFailure(); assertTrue(originalFailure is VeilMatrixCiphertextHttpTransport.SyncTemporarilyUnavailable)
        h.syncCode=200
        val recovered=h.business.read(emptyMap());assertEquals("AUTHORIZED",recovered["kind"]);assertEquals("COMPLETED",recovered["lastSyncObservation"])
        assertEquals(listOf("GET","GET"),h.methods);assertEquals(listOf<String?>(null,null),h.syncSince);assertEquals(h.syncUrls[0],h.syncUrls[1]);assertEquals(2,h.syncCloses);assertSame(originalFailure,h.binding.firstTemporarySyncFailure())
        assertEquals(0,h.native.executes); assertEquals("PUBLIC-sync-next",JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun publicNon503AndMalformedSyncRemainRetained() {
        for (code in listOf(302,401,403,500)) {
            val h=Harness();h.select();h.syncCode=code
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
            h.syncCode=200;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("GET"),h.methods)
            assertNull(h.binding.firstTemporarySyncFailure());assertEquals(0,h.native.executes)
        }
        val h=Harness();h.select();h.malformedSync=true
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);h.malformedSync=false
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("GET"),h.methods)
    }
    @Test fun publicSourceFailureAfter503CloseDoesNotBecomeTransient() {
        val h=Harness();h.select();h.syncCode=503;h.stopOnSyncClose=true
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
        h.source.stopped=false;h.syncCode=200;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"])
        assertEquals(listOf("GET"),h.methods);assertNull(h.binding.firstTemporarySyncFailure());assertEquals(0,h.native.executes)
    }
    @Test fun publicResponseCloseFailureAfter503DoesNotBecomeTransient() {
        val h=Harness();h.select();h.syncCode=503;h.failSyncClose=true
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
        h.failSyncClose=false;h.syncCode=200;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"])
        assertEquals(listOf("GET"),h.methods);assertNull(h.binding.firstTemporarySyncFailure());assertEquals(0,h.native.executes)
    }
    @Test fun public503WrongUrlOrPriorResponseDoesNotBecomeTransient() {
        for (case in 0..1) {
            val h=Harness();h.select();h.syncCode=503;h.wrongSyncUrl=case==0;h.priorSyncResponse=case==1
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
            h.syncCode=200;h.wrongSyncUrl=false;h.priorSyncResponse=false
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("GET"),h.methods)
            assertNull(h.binding.firstTemporarySyncFailure());assertEquals(0,h.native.executes)
        }
    }
    @Test fun normalReadFetchesSyncAndAdvancesOnlyAfterNativeAndJournalClose() {
        val h = Harness(); h.select()
        h.syncEvents.put(syncEvent())
        h.checkBeforeHttp = {
            assertFalse(h.store.transactionOpen)
            assertFalse(JSONObject(checkNotNull(h.store.savedState)).has("syncCursor"))
            if (h.store.saved.isNotEmpty()) {
                val saved = JSONObject(checkNotNull(h.store.savedState))
                assertEquals(1, saved.getJSONArray("syncQueue").length())
                assertEquals("PREPARED", h.store.only().getString("status"))
            }
        }
        val view = h.business.read(emptyMap())
        assertEquals("AUTHORIZED", view["kind"])
        assertEquals("PUBLIC reply", ((view["messages"] as List<*>).single() as Map<*, *>)["body"])
        val persisted = JSONObject(checkNotNull(h.store.savedState))
        assertEquals("PUBLIC-sync-next", persisted.getString("syncCursor"))
        assertEquals(0, persisted.getJSONArray("syncQueue").length())
        assertEquals("CLOSED", h.store.only().getString("status"))
        assertEquals(1, h.source.verifies); assertEquals(1, h.source.closes); assertEquals(1, h.native.retires)
        assertEquals(listOf("GET", "GET"), h.methods); assertEquals(listOf<String?>(null), h.syncSince)
    }
    @Test fun incomingCiphertextCloseFailureRetainsOriginalAndCursorWithoutReplay() {
        val h=Harness();h.select();h.syncEvents.put(syncEvent());h.failMediaClose=true
        assertEquals("RECOVERY_REQUIRED",h.business.read(emptyMap())["kind"]);assertEquals(1,h.mediaCloses)
        val state=JSONObject(checkNotNull(h.store.savedState));assertFalse(state.has("syncCursor"));assertEquals(1,state.getJSONArray("syncQueue").length());assertEquals("UNKNOWN",h.store.only().getString("status"));assertEquals(0,h.source.prepares);assertEquals(0,h.native.executes)
        val first=checkNotNull(h.business.retainedFailure());assertEquals("PUBLIC incoming media close",first.cause?.message);assertTrue(h.courier.hasRetainedWork())
        h.failMediaClose=false;h.business.read(emptyMap());assertSame(first,h.business.retainedFailure());assertEquals(listOf("GET","GET"),h.methods);assertEquals(1,h.mediaCloses)
    }
    @Test fun syncNativeRefusalKeepsOriginalQueueAndOldCursor() {
        val h = Harness(); h.select(); h.syncEvents.put(syncEvent())
        h.source.commitFailure = IllegalStateException("PUBLIC Native did not commit")
        assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"])
        val saved = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(saved.has("syncCursor")); assertEquals(1, saved.getJSONArray("syncQueue").length())
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        h.business.read(emptyMap())
        assertEquals(1, h.source.prepares); assertEquals(0, h.source.closes)
        assertEquals(listOf("GET", "GET"), h.methods)
    }
    @Test fun syncFinalStoreFailureCannotAcknowledgeCursor() {
        val h = Harness(); h.select(); h.syncEvents.put(syncEvent()); h.store.failStatus = "CLOSED"
        assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"])
        val saved = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(saved.has("syncCursor")); assertEquals(1, saved.getJSONArray("syncQueue").length())
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertSame(h.store.storeFailure, h.business.retainedFailure())
    }
    @Test fun exactSelfEchoAcknowledgesWithoutNativeReexecutionOrDeliveryClaim() {
        val h = Harness(); h.select(); h.provisionPickerIndex(); h.send()
        val event = JSONObject().put("type", VeilMatrixCiphertextHttpTransport.EVENT)
            .put("event_id", "$" + "PUBLIC-event").put("sender", "@alice:qa.invalid")
            .put("content", checkNotNull(h.content))
        h.syncEvents.put(event)
        h.binding.nextIncoming { fail("self echo must not be decrypted again") }
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertEquals(1, h.source.prepares); assertEquals(1, h.native.executes)
        assertEquals("unconfirmed", ((h.binding.projection()["messages"] as List<*>).single() as Map<*, *>)["delivery"])
    }
    @Test fun duplicateConflictRetainsQueueWithoutNewNativeCall() {
        val h = Harness(); h.select(); h.provisionPickerIndex(); h.send()
        val altered = JSONObject(checkNotNull(h.content).toString())
        altered.getJSONObject("ciphertext").put("sha256", "f".repeat(64))
        h.syncEvents.put(JSONObject().put("type", VeilMatrixCiphertextHttpTransport.EVENT)
            .put("event_id", "$" + "PUBLIC-event").put("sender", "@alice:qa.invalid").put("content", altered))
        try { h.binding.nextIncoming { fail("conflict captured") }; fail("conflict accepted") }
        catch (error: IllegalStateException) { assertEquals("VEIL_MATRIX_SYNC_ORIGINAL_CONFLICT", error.message) }
        val saved = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(saved.has("syncCursor")); assertEquals(1, saved.getJSONArray("syncQueue").length())
        assertEquals(1, h.source.prepares)
    }
    @Test fun limitedTimelinePreservesExactGapAndDoesNotPretendFullHistory() {
        val h = Harness(); h.select(); h.syncEvents.put(syncEvent()); h.syncLimited = true
        h.binding.nextIncoming { fail("gap must not be crossed") }
        val error = h.binding.retainedSyncFailure() as VeilMatrixCiphertextHttpTransport.SyncGap
        assertEquals("PUBLIC-prev-gap", error.previous)
        val state = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(state.has("syncCursor"))
        val gap = state.getJSONObject("syncGap")
        val room = gap.getJSONArray("rooms").getJSONObject(0)
        assertEquals("!room:qa.invalid", room.getString("room"))
        assertEquals("PUBLIC-prev-gap", room.getString("previous"))
        assertEquals("PUBLIC-sync-next", gap.getString("next"))
        assertEquals(1, gap.getJSONArray("tail").length())
        assertEquals(0, h.source.prepares); assertTrue(h.store.saved.isEmpty())
    }
    @Test fun emptyBatchResumesOpaqueCursorAndReadOnlyNetworkFailureCanRecover() {
        val h = Harness(); h.select()
        h.failureOn = "GET"
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertNotNull(h.binding.retainedSyncFailure())
        assertFalse(JSONObject(checkNotNull(h.store.savedState)).has("syncCursor"))
        h.failureOn = null
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertNull(h.binding.retainedSyncFailure())
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        h.syncNext = "PUBLIC-sync-after"
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertEquals("PUBLIC-sync-next", h.syncSince.last())
        assertEquals("PUBLIC-sync-after", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertEquals(0, h.source.prepares); assertTrue(h.store.saved.isEmpty())
    }

    private fun beginHistoryGap(h: Harness): JSONObject {
        h.select()
        val anchor = syncEvent("00000000-0000-4000-8000-000000000090")
            .put("event_id", "$" + "history-anchor").put("room_id", "!room:qa.invalid")
        h.syncEvents.put(anchor)
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertEquals("CLOSED", h.store.only().getString("status"))
        h.syncEvents = org.json.JSONArray().put(syncEvent())
        h.syncNext = "PUBLIC-sync-tail"; h.syncLimited = true
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        return anchor
    }
    private fun historyEvent(last: String, label: String) =
        syncEvent("00000000-0000-4000-8000-0000000000$last")
            .put("event_id", "$" + label).put("room_id", "!room:qa.invalid")
    @Test fun publicSyncGapKeepsReceivedObservationWithoutCompletingHistory() {
        val h=Harness();beginHistoryGap(h);val state=JSONObject(checkNotNull(h.store.savedState));val before=h.methods.size
        assertTrue(state.has("syncGap"));assertEquals("PUBLIC-sync-next",state.getString("syncCursor"));assertTrue(h.historyFrom.isEmpty())
        assertEquals("PARTIAL",h.binding.projection()["lastSyncObservation"]);assertEquals(before,h.methods.size)
        assertEquals("NOT_OBSERVED",h.binding.projection()["lastHistoryObservation"])
    }
    @Test fun publicPartialSyncGapReadbackFailureRetainsOriginalAndFirst() {
        for (case in 0..3) {
            val h=Harness();h.select();val anchor=syncEvent("00000000-0000-4000-8000-000000000090").put("event_id", "$"+"history-anchor").put("room_id","!room:qa.invalid")
            h.syncEvents.put(anchor);assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"])
            h.syncEvents=org.json.JSONArray().put(syncEvent());h.syncNext="PUBLIC-sync-tail";h.syncLimited=true
            h.store.onGapCommit={when(case) {
                0 -> throw h.store.storeFailure
                1 -> h.store.failGapRead=true
                2 -> {val state=JSONObject(checkNotNull(h.store.savedState));state.getJSONObject("syncGap").put("next","PUBLIC-altered");h.store.savedState=state.toString()}
                3 -> h.source.stopped=true
            }}
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);val first=checkNotNull(h.business.retainedFailure());val retained=h.store.savedState;val calls=h.methods.size
            assertTrue(JSONObject(checkNotNull(retained)).has("syncGap"));h.store.failGapRead=false;h.source.stopped=false;h.store.onGapCommit=null
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(retained,h.store.savedState);assertEquals(calls,h.methods.size)
        }
    }
    @Test fun publicPartialSyncCloseFailureCannotPublishOrSaveGap() {
        val h=Harness();h.select();h.syncLimited=true;h.failSyncClose=true;val before=h.store.savedState
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses);assertEquals(before,h.store.savedState)
        val first=checkNotNull(h.business.retainedFailure());h.failSyncClose=false;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(1,h.methods.size)
    }
    @Test fun publicReadCurrentFailurePreservesFirstWhenCloseAlsoFails() {
        val h=Harness();h.select();h.syncLimited=true;h.failSyncClose=true;h.checkBeforeHttp={h.source.stopped=true}
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
        val first=checkNotNull(h.business.retainedFailure());assertEquals("PUBLIC device revoked",first.message);assertEquals("PUBLIC response close",first.suppressed.single().message)
        h.source.stopped=false;h.failSyncClose=false;h.checkBeforeHttp=null;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(1,h.methods.size)
    }
    @Test fun publicHistory200CloseFailureKeepsOriginalGapAndStopsFurtherRead() {
        val h=Harness();beginHistoryGap(h);val old=JSONObject(checkNotNull(h.store.savedState)).getJSONObject("syncGap");val beforeFrom=old.getJSONArray("rooms").getJSONObject(0).getString("from");h.historyCode=200;h.historyFailClose=true
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.historyCloses)
        val now=JSONObject(checkNotNull(h.store.savedState)).getJSONObject("syncGap");assertEquals(beforeFrom,now.getJSONArray("rooms").getJSONObject(0).getString("from"));assertTrue(now.has("failure"))
        val first=checkNotNull(h.business.retainedFailure());h.historyFailClose=false;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom)
    }
    @Test fun publicReadSourceCurrentIOExceptionNeverBecomesNetworkRetry() {
        val h=Harness();h.select();h.checkBeforeHttp={h.source.failCurrentIo=true}
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
        val first=checkNotNull(h.business.retainedFailure());assertEquals("VEIL_MATRIX_SOURCE_CURRENT_UNKNOWN",first.message);assertEquals("PUBLIC current I/O",first.cause?.message)
        h.source.failCurrentIo=false;h.checkBeforeHttp=null;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(1,h.methods.size)
    }
    @Test fun publicHistoryStoreIOExceptionNeverBecomesNetworkRetry() {
        val h=Harness();beginHistoryGap(h);h.store.failHistoryWritesIo=true;val before=h.historyFrom.size
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);val first=checkNotNull(h.business.retainedFailure());assertEquals("PUBLIC history store I/O",first.message)
        val gap=JSONObject(checkNotNull(h.store.savedState)).getJSONObject("syncGap");assertTrue(gap.has("failure"));h.store.failHistoryWritesIo=false
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertSame(first,h.business.retainedFailure());assertEquals(before+1,h.historyFrom.size)
    }
    @Test fun publicHistoryObservationIsAccountScopedWhenAnotherRoomIsDisplayed() {
        val h=Harness();h.source.extraRoutes=listOf(h.source.route.copy(id="PUBLIC-peer-b", title="PUBLIC B", peerIdentifier="PUBLIC-bob-b", roomId="!other:qa.invalid"))
        val anchor=beginHistoryGap(h)
        val revision=h.binding.projection().getValue("viewRevision")
        h.binding.openConversation(mapOf("conversationId" to "PUBLIC-peer-b","viewRevision" to revision))
        val before=checkNotNull(h.store.savedState);val prepares=h.source.prepares;val executes=h.native.executes
        h.historyCode=503;val first=h.business.read(emptyMap())
        assertEquals("AUTHORIZED",first["kind"]);assertEquals("PUBLIC-peer-b",first["activeConversationId"]);assertEquals("TEMPORARY_FAILURE",first["lastHistoryObservation"])
        assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom);assertFalse(h.historyUrls.single().contains("other"));assertEquals(before,h.store.savedState)
        assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes)
        h.historyCode=200;h.historyEvents=org.json.JSONArray().put(anchor);h.historyEnd=null
        val after=h.business.read(emptyMap());assertEquals("PUBLIC-peer-b",after["activeConversationId"]);assertEquals("RESPONSE_RECEIVED",after["lastHistoryObservation"])
        assertEquals(h.historyUrls[0],h.historyUrls[1]);assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes)
    }
    @Test fun public429ActorReconstructionHasNoDurableWaitProof() {
        val h=Harness();h.select();h.syncCode=429;h.retryAfter="60";val before=checkNotNull(h.store.savedState)
        assertEquals("RATE_WAITING",h.business.read(emptyMap())["lastSyncObservation"]);assertEquals(before,h.store.savedState);assertEquals(listOf("GET"),h.methods)
        val restored=VeilMatrixProductBinding.control(h.source,h.store,h.newCourier());val native=Native(h.store);val business=VeilNativeMessageBusiness.control(native,restored)
        h.syncCode=200;h.retryAfter=null;assertEquals("AUTHORIZED",business.read(emptyMap())["kind"]);assertEquals(listOf("GET","GET"),h.methods);assertEquals(0,native.executes)
    }
    @Test fun publicSyntheticRateMarkerDoesNotFenceExistingReader() {
        val h=Harness();h.select();val state=JSONObject(checkNotNull(h.store.savedState)).put("PUBLIC_rateLimitCandidate","UNKNOWN");h.store.savedState=state.toString()
        assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"]);assertEquals(listOf("GET"),h.methods);assertEquals(0,h.native.executes)
    }
    @Test fun public429InProcessWaitsThenAllowsOriginalRead() {
        run { val h=Harness();h.select();h.syncCode=429;h.retryAfter="1";val state=checkNotNull(h.store.savedState)
            assertEquals("RATE_WAITING",h.business.read(emptyMap())["lastSyncObservation"]);assertEquals(listOf("GET"),h.methods);assertEquals(state,h.store.savedState)
            repeat(3) { assertEquals("RATE_WAITING",h.business.read(emptyMap())["lastSyncObservation"]) };assertEquals(listOf("GET"),h.methods)
            Thread.sleep(1100);assertEquals("RATE_READY",h.binding.projection()["lastSyncObservation"]);assertEquals(1,h.methods.size);h.syncCode=200;h.retryAfter=null;assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"]);assertEquals(2,h.methods.size);assertEquals(0,h.native.executes) }
        run { val h=Harness();val anchor=beginHistoryGap(h);val prepares=h.source.prepares;val executes=h.native.executes;val state=h.store.savedState;h.historyCode=429;h.retryAfter="1"
            assertEquals("RATE_WAITING",h.business.read(emptyMap())["lastHistoryObservation"]);assertEquals(state,h.store.savedState);assertEquals(1,h.historyCloses)
            repeat(3) { h.business.read(emptyMap()) };assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom)
            Thread.sleep(1100);assertEquals("RATE_READY",h.binding.projection()["lastHistoryObservation"]);assertEquals(1,h.historyFrom.size);h.historyCode=200;h.retryAfter=null;h.historyEvents=org.json.JSONArray().put(anchor);h.historyEnd=null;assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"]);assertEquals(listOf("PUBLIC-prev-gap","PUBLIC-prev-gap"),h.historyFrom);assertEquals(h.historyUrls[0],h.historyUrls[1]);assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes) }
    }
    @Test fun public429BadHeaderStaysUnknown() {
        for (header in listOf(null,"bad","-1","999999999999999999")) {
            val h=Harness();h.select();h.syncCode=429;h.retryAfter=header
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);h.syncCode=200;h.retryAfter=null
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("GET"),h.methods);assertEquals(0,h.native.executes)
        }
    }
    @Test fun public429HistoryCloseCurrentAndGapFailuresStayUnknown() {
        for (case in 0..3) {
            val h=Harness();beginHistoryGap(h);h.historyCode=429;h.retryAfter="1"
            h.wrongHistoryUrl=case==0;h.historyFailClose=case==1;h.historyStopOnClose=case==2
            var changed: String? = null
            if(case==3) h.onHistoryClose={val state=JSONObject(checkNotNull(h.store.savedState));state.getJSONObject("syncGap").getJSONArray("rooms").getJSONObject(0).put("from","PUBLIC-new-original");changed=state.toString();h.store.savedState=changed}
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.historyCloses)
            if (changed != null) assertEquals(changed,h.store.savedState)
            h.source.stopped=false;h.historyCode=200;h.retryAfter=null;h.wrongHistoryUrl=false;h.historyFailClose=false;h.historyStopOnClose=false;h.onHistoryClose=null
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom)
        }
    }
    @Test fun public429DateLegacyAnd503HonorWait() {
        for (case in 0..2) {
            val h=Harness();h.select();h.syncCode=if(case==2)503 else 429
            when(case) {
                0 -> { h.retryAfter="Sun, 06 Nov 1994 08:49:38 GMT";h.responseDate="Sun, 06 Nov 1994 08:49:37 GMT" }
                1 -> h.rateBody="""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1000}"""
                2 -> h.retryAfter="1"
            }
            assertEquals("RATE_WAITING",h.business.read(emptyMap())["lastSyncObservation"]);repeat(2){h.business.read(emptyMap())};assertEquals(1,h.syncCloses);assertEquals(1,h.methods.size)
            Thread.sleep(1100);h.syncCode=200;h.retryAfter=null;h.responseDate=null;h.rateBody=null
            assertEquals("AUTHORIZED",h.business.read(emptyMap())["kind"]);assertEquals(2,h.methods.size);assertEquals(h.syncUrls[0],h.syncUrls[1])
        }
    }
    @Test fun public429AmbiguousHeaderAndLegacyStayUnknown() {
        for(case in 0..9) {
            val h=Harness();h.select();h.syncCode=429
            when(case) {
                0 -> {h.retryAfter="1";h.duplicateRetry=true}
                1 -> h.retryAfter="Sun, 06 Nov 1994 08:49:38 GMT"
                2 -> {h.retryAfter="Sun, 06 Nov 1994 08:49:38 GMT";h.responseDate="bad"}
                3 -> h.rateBody="""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":-1}"""
                4 -> h.rateBody="""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":999999999999999999}"""
                5 -> h.rateBody="""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1,"retry_after_ms":2}"""
                6 -> h.rateBody="x".repeat(8193)
                7 -> h.rateBody="""{"errcode":"OTHER","errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1}"""
                8 -> h.rateBody="""{errcode:"M_LIMIT_EXCEEDED",retry_after_ms:1}"""
                9 -> h.rateBody="""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1,"extra":{"x":1,"x":2}}"""
            }
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses);h.syncCode=200
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.methods.size)
        }
    }
    @Test fun public429TransportScopeCancellationAndReentry() {
        val h=Harness();h.syncCode=429;h.retryAfter="1"
        var current=true
        val guard=object:VeilMatrixCiphertextHttpTransport.Guard {
            override fun checkCurrent(){check(current)}
            override fun persistOriginal(snapshot:VeilMatrixCiphertextHttpTransport.Snapshot){error("no write")}
        }
        try { h.courier.sync(null,listOf("!room:qa.invalid"),guard);fail() } catch (_:VeilMatrixCiphertextHttpTransport.SyncTemporarilyUnavailable) {}
        try { h.courier.history("!another:qa.invalid","PUBLIC-other",guard);fail() } catch (_:VeilMatrixCiphertextHttpTransport.HistoryTemporarilyUnavailable) {}
        assertEquals(1,h.methods.size);current=false
        try { h.courier.sync(null,listOf("!room:qa.invalid"),guard);fail() } catch (_:IllegalStateException) {}
        assertEquals(1,h.methods.size);current=true
        Thread.sleep(1100);h.historyCode=200;h.retryAfter=null;h.courier.history("!another:qa.invalid","PUBLIC-other",guard)
        assertEquals(2,h.methods.size)
        val j=Harness();var inner=0
        j.checkBeforeHttp={try { j.courier.sync(null,listOf("!room:qa.invalid"),guard);fail() } catch (_:IllegalStateException){inner++}}
        j.courier.sync(null,listOf("!room:qa.invalid"),guard);assertEquals(1,inner);assertEquals(1,j.methods.size)
        val results=java.util.concurrent.atomic.AtomicInteger(0)
        val t=Thread {try {j.courier.sync(null,listOf("!room:qa.invalid"),guard)}catch (_:IllegalStateException){results.incrementAndGet()}}
        t.start();t.join();assertEquals(1,results.get());assertEquals(1,j.methods.size)
    }
    @Test fun public503RateCloseOrCurrentFailureRemainUnknown() {
        for (case in 0..2) {
            val h=Harness();h.select();h.syncCode=503;h.retryAfter="1"
            h.failSyncClose=case==0;h.stopOnSyncClose=case==1;h.wrongSyncUrl=case==2
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.syncCloses)
            h.failSyncClose=false;h.stopOnSyncClose=false;h.source.stopped=false;h.wrongSyncUrl=false;h.syncCode=200
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.methods.size)
        }
    }
    @Test fun publicHistory503Then200KeepsExactOriginalGapAndResumes() {
        val h=Harness(); val anchor=beginHistoryGap(h);val before=checkNotNull(h.store.savedState);val operations=h.store.saved.toMap();val prepares=h.source.prepares;val executes=h.native.executes
        assertEquals("NOT_OBSERVED",h.binding.projection()["lastHistoryObservation"])
        h.historyCode=503;val first=h.business.read(emptyMap())
        assertEquals("TEMPORARY_FAILURE",first["lastHistoryObservation"])
        assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom);assertEquals(1,h.historyCloses)
        assertEquals("AUTHORIZED",first["kind"]);assertEquals(before,h.store.savedState);assertEquals(operations,h.store.saved);assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes)
        val firstFailure=h.binding.firstTemporaryHistoryFailure();assertTrue(firstFailure is VeilMatrixCiphertextHttpTransport.HistoryTemporarilyUnavailable)
        h.historyCode=200;h.historyEvents=org.json.JSONArray().put(anchor);h.historyEnd=null
        val recovered=h.business.read(emptyMap());assertEquals("AUTHORIZED",recovered["kind"]);assertEquals("RESPONSE_RECEIVED",recovered["lastHistoryObservation"]);assertEquals(listOf("PUBLIC-prev-gap","PUBLIC-prev-gap"),h.historyFrom)
        assertEquals(h.historyUrls[0],h.historyUrls[1]);assertEquals(2,h.historyCloses);assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes);assertSame(firstFailure,h.binding.firstTemporaryHistoryFailure())
        assertFalse(JSONObject(checkNotNull(h.store.savedState)).getJSONObject("syncGap").has("failure"));assertEquals("PUBLIC-sync-next",JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun publicHistoryNon503OrMalformedRemainRetained() {
        for (case in 0..4) {
            val h=Harness();beginHistoryGap(h);val prepares=h.source.prepares;val executes=h.native.executes
            if(case<4)h.historyCode=listOf(302,401,403,500)[case] else h.malformedHistory=true
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.historyCloses)
            assertTrue(JSONObject(checkNotNull(h.store.savedState)).getJSONObject("syncGap").has("failure"))
            h.historyCode=200;h.malformedHistory=false;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"])
            assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom);assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes);assertNull(h.binding.firstTemporaryHistoryFailure())
        }
    }
    @Test fun publicHistory503WrongResponseIdentityOrLateFailureRemainsUnknown() {
        for(case in 0..3) {
            val h=Harness();beginHistoryGap(h);val prepares=h.source.prepares;val executes=h.native.executes;h.historyCode=503
            h.wrongHistoryUrl=case==0;h.priorHistoryResponse=case==1;h.historyFailClose=case==2;h.historyStopOnClose=case==3
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(1,h.historyCloses)
            h.source.stopped=false;h.historyCode=200;h.wrongHistoryUrl=false;h.priorHistoryResponse=false;h.historyFailClose=false;h.historyStopOnClose=false
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom)
            assertEquals(prepares,h.source.prepares);assertEquals(executes,h.native.executes);assertNull(h.binding.firstTemporaryHistoryFailure())
        }
    }
    @Test fun publicExistingHistoryFailureIsNeverClearedOrRetried() {
        val h=Harness();beginHistoryGap(h);val state=JSONObject(checkNotNull(h.store.savedState));state.getJSONObject("syncGap").put("failure","VEIL_MATRIX_HISTORY_ORIGINAL_UNKNOWN");h.store.savedState=state.toString();val before=h.store.savedState
        assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(before,h.store.savedState);assertTrue(h.historyFrom.isEmpty());assertNull(h.binding.firstTemporaryHistoryFailure())
    }
    @Test fun publicHistoryGapChangedDuring503CloseIsNotOverwrittenOrRetried() {
        for (case in 0..1) {
            val h=Harness();beginHistoryGap(h);h.historyCode=503;var changed=""
            h.onHistoryClose={
                val state=JSONObject(checkNotNull(h.store.savedState));val room=state.getJSONObject("syncGap").getJSONArray("rooms").getJSONObject(0)
                if(case==0)room.put("from","PUBLIC-other-original") else room.getJSONObject("anchor").put("eventId", "PUBLIC-other-boundary")
                changed=state.toString();h.store.savedState=changed
            }
            assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(changed,h.store.savedState);assertEquals(1,h.historyCloses)
            h.historyCode=200;h.onHistoryClose=null;assertEquals("UNAVAILABLE",h.business.read(emptyMap())["kind"]);assertEquals(changed,h.store.savedState);assertEquals(listOf("PUBLIC-prev-gap"),h.historyFrom)
        }
    }
    @Test fun backwardPagesAndEmptyPageRestoreExactBoundaryBeforeNativeAndCursor() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        val first = historyEvent("10", "first")
        val second = historyEvent("11", "second")
        val third = historyEvent("12", "third")
        h.historyEnd = "PUBLIC-empty-end"
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertEquals(1, h.source.prepares)
        h.historyEvents = org.json.JSONArray().put(third).put(second)
        h.historyEnd = "PUBLIC-older-end"
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertEquals(1, h.source.prepares) // No reverse-order decryption while the gap is open.
        val midway = JSONObject(checkNotNull(h.store.savedState))
        assertEquals(0, midway.optJSONArray("syncQueue")?.length() ?: 0)
        assertEquals("PUBLIC-sync-next", midway.getString("syncCursor"))
        val restored = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        val native = Native(h.store)
        val business = VeilNativeMessageBusiness.control(native, restored)
        h.historyEvents = org.json.JSONArray().put(first).put(anchor); h.historyEnd = null
        assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
        val pending = JSONObject(checkNotNull(h.store.savedState))
        assertTrue(pending.has("syncGap")); assertEquals(0, pending.getJSONArray("syncQueue").length())
        assertEquals("PUBLIC-sync-next", pending.getString("syncCursor"))
        drainHistory(h, business)
        val complete = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(complete.has("syncGap"))
        assertEquals("PUBLIC-sync-tail", complete.getString("syncCursor"))
        assertEquals(listOf("PUBLIC-prev-gap", "PUBLIC-empty-end", "PUBLIC-older-end"), h.historyFrom)
        assertEquals(2, h.syncSince.size) // The captured limited tail was not fetched again.
        assertEquals(5, h.source.prepares); assertEquals(4, native.executes)
        val ids = (restored.projection()["messages"] as List<*>).map { (it as Map<*, *>)["id"] }
        assertEquals(listOf("90", "10", "11", "12", "09").map {
            "00000000-0000-4000-8000-0000000000$it" }, ids)
    }
    @Test fun missingEndWithoutOriginalBoundaryIsUnavailableNotGapCompletion() {
        val h = Harness(); beginHistoryGap(h)
        h.historyEvents.put(historyEvent("13", "not-the-boundary")); h.historyEnd = null
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        val state = JSONObject(checkNotNull(h.store.savedState))
        assertEquals("PUBLIC-sync-next", state.getString("syncCursor"))
        assertEquals("VEIL_MATRIX_HISTORY_UNAVAILABLE", state.getJSONObject("syncGap").getString("failure"))
        assertEquals(1, h.source.prepares)
        val calls = h.methods.size
        val restored = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        assertEquals("UNAVAILABLE", VeilNativeMessageBusiness.control(Native(h.store), restored).read(emptyMap())["kind"])
        assertEquals(calls, h.methods.size)
    }
    @Test fun initialLimitedTimelineDoesNotInventAnExistingHistoryBoundary() {
        val h = Harness(); h.select(); h.syncLimited = true; h.syncEvents.put(syncEvent())
        h.business.read(emptyMap())
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        val state = JSONObject(checkNotNull(h.store.savedState))
        assertFalse(state.has("syncCursor")); assertEquals(0, h.historyFrom.size)
        assertEquals("VEIL_MATRIX_HISTORY_BOUNDARY_REQUIRED", state.getJSONObject("syncGap").getString("failure"))
        assertEquals(0, h.source.prepares)
    }
    @Test fun opaqueHistoryCycleRetainsFirstGapAndNeverExecutesNative() {
        val h = Harness(); beginHistoryGap(h)
        h.historyEnd = "PUBLIC-middle"; h.business.read(emptyMap())
        h.historyEnd = "PUBLIC-prev-gap"
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        val state = JSONObject(checkNotNull(h.store.savedState))
        val gap = state.getJSONObject("syncGap")
        assertTrue(gap.has("failure")); assertEquals("PUBLIC-sync-next", state.getString("syncCursor"))
        assertEquals("PUBLIC-middle", gap.getJSONArray("rooms").getJSONObject(0).getString("from"))
        assertEquals(1, h.source.prepares)
        val first = h.business.retainedFailure()
        h.business.read(emptyMap()); assertSame(first, h.business.retainedFailure())
        assertEquals(2, h.historyFrom.size)
    }
    @Test fun historyDuplicateWithDifferentContentDoesNotReplaceBoundary() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        val conflict = JSONObject(anchor.toString())
        conflict.getJSONObject("content").getJSONObject("ciphertext").put("sha256", "f".repeat(64))
        h.historyEvents.put(conflict); h.historyEnd = null
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        assertEquals("CLOSED", h.store.only().getString("status"))
        assertEquals(1, h.source.prepares)
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertEquals("VEIL_MATRIX_HISTORY_EVENT_CONFLICT", h.business.retainedFailure()?.message)
    }
    @Test fun exactContiguousPageOverlapIsNotDecryptedTwice() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        val one = historyEvent("14", "one")
        val two = historyEvent("15", "two")
        h.historyEvents = org.json.JSONArray().put(two); h.historyEnd = "PUBLIC-overlap"
        h.business.read(emptyMap())
        h.historyEvents = org.json.JSONArray().put(two).put(one).put(anchor); h.historyEnd = null
        h.business.read(emptyMap())
        drainHistory(h)
        assertEquals(4, h.source.prepares)
        assertEquals("PUBLIC-sync-tail", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun historyNativeAndFinalStoreRefusalKeepConnectedGapAndOldCursor() {
        for (nativeFailure in listOf(true, false)) {
            val h = Harness(); val anchor = beginHistoryGap(h)
            h.historyEvents = org.json.JSONArray().put(historyEvent("16", "refusal")).put(anchor)
            if (nativeFailure) h.source.commitFailure = IllegalStateException("PUBLIC history Native refused")
            else h.store.failStatus = "CLOSED"
            assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"])
            val state = JSONObject(checkNotNull(h.store.savedState))
            assertEquals("PUBLIC-sync-next", state.getString("syncCursor"))
            assertTrue(state.getJSONObject("syncGap").getJSONArray("rooms").getJSONObject(0).getBoolean("connected"))
            assertEquals(1, state.getJSONArray("syncQueue").length())
            val failed = JSONObject(checkNotNull(h.store.saved["00000000-0000-4000-8000-000000000016"]))
            assertEquals("UNKNOWN", failed.getString("status"))
            h.business.read(emptyMap()); assertEquals(2, h.source.prepares)
            assertEquals(1, h.historyFrom.size)
        }
    }
    @Test fun historyReadNetworkFailureKeepsOriginalPageAndNextNormalReadCanRecover() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        h.failureOn = "GET"
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        assertTrue(h.binding.retainedSyncFailure() is java.io.IOException)
        h.failureOn = null; h.historyEvents = org.json.JSONArray().put(anchor)
        assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        drainHistory(h)
        assertEquals(2, h.source.prepares)
        assertEquals("PUBLIC-sync-tail", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertEquals(listOf("PUBLIC-prev-gap"), h.historyFrom)
    }
    private fun drainHistory(h: Harness, business: VeilNativeMessageBusiness = h.business) {
        repeat(512) {
            if (!JSONObject(checkNotNull(h.store.savedState)).has("syncGap")) return
            assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
            assertTrue((JSONObject(checkNotNull(h.store.savedState)).optJSONArray("syncQueue")?.length() ?: 0) <= 128)
        }
        fail("PUBLIC bounded test calls did not finish the protected original history")
    }
    private fun longHistoryEvent(number: Int) = syncEvent("10000000-0000-4000-8000-" + number.toString().padStart(12, '0'))
        .put("event_id", "$" + "long-history-$number").put("room_id", "!room:qa.invalid")
    @Test fun moreThan128EventsAnd32PagesRecoverAcrossProtectedSegmentReconstruction() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        var binding = h.binding
        var native = h.native
        var business = h.business
        repeat(34) { page ->
            h.historyEvents = org.json.JSONArray()
            for (number in (170 - page * 5) downTo (166 - page * 5)) h.historyEvents.put(longHistoryEvent(number))
            if (page == 33) h.historyEvents.put(anchor)
            h.historyEnd = if (page == 33) null else "PUBLIC-long-page-$page"
            assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
            assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
            if (page < 33) assertEquals(1, h.source.prepares)
            if (page == 17) {
                assertTrue(h.store.history.isNotEmpty())
                binding = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
                native = Native(h.store)
                business = VeilNativeMessageBusiness.control(native, binding)
            }
        }
        assertEquals(34, h.historyFrom.size)
        val inFlight = JSONObject(checkNotNull(h.store.savedState))
        assertTrue(inFlight.has("syncGap"))
        assertEquals(4, inFlight.getJSONArray("syncQueue").length())
        val before = h.historyFrom.size
        drainHistory(h, business)
        assertEquals(before, h.historyFrom.size)
        assertEquals(172, h.source.prepares)
        assertEquals("PUBLIC-sync-tail", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertTrue(h.store.history.isEmpty()) // Only actual CLOSED segments were released.
        val ids = (binding.projection()["messages"] as List<*>).map { (it as Map<*, *>)["id"] }
        assertEquals(172, ids.size)
        assertEquals((1..170).map { "10000000-0000-4000-8000-" + it.toString().padStart(12, '0') }, ids.drop(1).dropLast(1))
        assertEquals(171, native.executes)
    }
    @Test fun conflictWithAnEarlierPersistedSegmentIsRejectedAfterReconstruction() {
        val h = Harness(); beginHistoryGap(h)
        val original = longHistoryEvent(50)
        h.historyEvents = org.json.JSONArray().put(original); h.historyEnd = "PUBLIC-one"
        h.business.read(emptyMap())
        h.historyEvents = org.json.JSONArray().put(longHistoryEvent(49)); h.historyEnd = "PUBLIC-two"
        h.business.read(emptyMap())
        val conflict = JSONObject(original.toString())
        conflict.getJSONObject("content").getJSONObject("ciphertext").put("sha256", "f".repeat(64))
        h.historyEvents = org.json.JSONArray().put(conflict); h.historyEnd = "PUBLIC-three"
        val binding = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        val business = VeilNativeMessageBusiness.control(Native(h.store), binding)
        assertEquals("UNAVAILABLE", business.read(emptyMap())["kind"])
        assertEquals("VEIL_MATRIX_HISTORY_EVENT_CONFLICT", business.retainedFailure()?.message)
        assertEquals(1, h.source.prepares)
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun conflictWithOriginalLimitedTailCannotBeHiddenInAnOlderPage() {
        val h = Harness(); beginHistoryGap(h)
        val altered = JSONObject(h.syncEvents.getJSONObject(0).toString()).put("room_id", "!room:qa.invalid")
        altered.getJSONObject("content").getJSONObject("ciphertext").put("size", 99)
        h.historyEvents.put(longHistoryEvent(60)); h.historyEnd = "PUBLIC-tail-check"
        h.business.read(emptyMap())
        h.historyEvents = org.json.JSONArray().put(altered); h.historyEnd = "PUBLIC-conflict"
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        assertEquals(1, h.source.prepares)
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun moreThan32EmptyPagesKeepTokensAndDetectOldCycleAcrossReconstruction() {
        val h = Harness(); beginHistoryGap(h)
        repeat(34) { page ->
            h.historyEnd = "PUBLIC-empty-$page"
            assertEquals("AUTHORIZED", h.business.read(emptyMap())["kind"])
        }
        val binding = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        val business = VeilNativeMessageBusiness.control(Native(h.store), binding)
        h.historyEnd = "PUBLIC-empty-0"
        assertEquals("UNAVAILABLE", business.read(emptyMap())["kind"])
        assertEquals("VEIL_MATRIX_HISTORY_CURSOR_CYCLE", business.retainedFailure()?.message)
        assertEquals(1, h.source.prepares)
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
    }
    @Test fun trueCapacityHasRecoverableStatusWithoutDiscardingSegmentsOrGrantingSuccess() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        h.historyEvents.put(longHistoryEvent(1)); h.historyEnd = "PUBLIC-capacity-next"
        h.store.historyLimitBytes = h.store.history.values.sumOf { it.toByteArray().size.toLong() }
        val held = h.store.history.toMap()
        val view = h.business.read(emptyMap())
        assertEquals("UNAVAILABLE", view["kind"])
        assertEquals(listOf("SOCIAL_STORAGE_CAPACITY"), view["gaps"])
        assertNull(h.business.retainedFailure())
        assertEquals(held, h.store.history)
        val saved = JSONObject(checkNotNull(h.store.savedState))
        assertEquals("SOCIAL_STORAGE_CAPACITY", saved.getJSONObject("syncGap").getString("capacity"))
        assertFalse(saved.getJSONObject("syncGap").has("failure"))
        assertEquals("PUBLIC-sync-next", saved.getString("syncCursor"))
        h.store.historyLimitBytes = Long.MAX_VALUE
        val restored = VeilMatrixProductBinding.control(h.source, h.store, h.courier)
        val business = VeilNativeMessageBusiness.control(Native(h.store), restored)
        assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
        h.historyEvents = org.json.JSONArray().put(anchor); h.historyEnd = null
        assertEquals("AUTHORIZED", business.read(emptyMap())["kind"])
        drainHistory(h, business)
        assertEquals(3, h.source.prepares)
        assertTrue(h.store.history.isEmpty())
        assertEquals(listOf("PUBLIC-prev-gap", "PUBLIC-prev-gap", "PUBLIC-capacity-next"), h.historyFrom)
    }
    @Test fun segmentStoreWriteFailureIsNotReclassifiedAsRecoverableCapacity() {
        val h = Harness(); beginHistoryGap(h)
        val protected = h.store.history.toMap()
        h.store.failHistoryWrites = true
        h.historyEvents.put(longHistoryEvent(1)); h.historyEnd = "PUBLIC-store-failure"
        assertEquals("UNAVAILABLE", h.business.read(emptyMap())["kind"])
        assertSame(h.store.storeFailure, h.business.retainedFailure())
        assertEquals(protected, h.store.history)
        val state = JSONObject(checkNotNull(h.store.savedState))
        assertTrue(state.getJSONObject("syncGap").has("failure"))
        assertEquals("PUBLIC-sync-next", state.getString("syncCursor"))
        assertEquals(1, h.source.prepares)
    }
    @Test fun committedEarlierSegmentDoesNotAdvanceGlobalCursorWhenLaterNativeFails() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        h.historyEvents = org.json.JSONArray().put(longHistoryEvent(2)); h.historyEnd = "PUBLIC-before-oldest"
        h.business.read(emptyMap())
        h.historyEvents = org.json.JSONArray().put(longHistoryEvent(1)).put(anchor); h.historyEnd = null
        h.business.read(emptyMap())
        assertEquals(2, h.source.prepares)
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        h.source.commitFailure = IllegalStateException("PUBLIC later segment Native refusal")
        assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"])
        assertEquals("PUBLIC-sync-next", JSONObject(checkNotNull(h.store.savedState)).getString("syncCursor"))
        assertTrue(h.store.history.isNotEmpty())
        assertEquals("CLOSED", JSONObject(checkNotNull(h.store.saved["10000000-0000-4000-8000-000000000001"])).getString("status"))
        assertEquals("UNKNOWN", JSONObject(checkNotNull(h.store.saved["10000000-0000-4000-8000-000000000002"])).getString("status"))
    }
    @Test fun failedSegmentReleaseRollsBackCursorQueueAndOriginalJournalClose() {
        val h = Harness(); val anchor = beginHistoryGap(h)
        h.historyEvents = org.json.JSONArray().put(longHistoryEvent(1)).put(anchor); h.historyEnd = null
        h.store.failHistoryRemoval = true
        assertEquals("RECOVERY_REQUIRED", h.business.read(emptyMap())["kind"])
        assertSame(h.store.storeFailure, h.business.retainedFailure())
        val state = JSONObject(checkNotNull(h.store.savedState))
        assertEquals("PUBLIC-sync-next", state.getString("syncCursor"))
        assertEquals(1, state.getJSONArray("syncQueue").length())
        assertTrue(state.getJSONObject("syncGap").has("activePage"))
        assertTrue(h.store.history.isNotEmpty())
        assertEquals("UNKNOWN", JSONObject(checkNotNull(h.store.saved["10000000-0000-4000-8000-000000000001"])).getString("status"))
    }


    @Test fun closeInspectionCurrentFailureRetainsOriginalWithoutThrowingOrRetry() {
        val h = Harness(); h.source.stopped = true
        assertTrue(h.binding.hasRetainedWork())
        val first = checkNotNull(h.binding.retainedCloseFailure())
        assertEquals("PUBLIC device revoked", first.message)
        h.source.stopped = false
        val checks = h.source.checks
        assertTrue(h.binding.hasRetainedWork())
        assertSame(first, h.binding.retainedCloseFailure())
        assertEquals(checks, h.source.checks)
        assertEquals(0, h.source.prepares); assertEquals(0, h.source.closes)
        assertTrue(h.methods.isEmpty()); assertTrue(h.store.saved.isEmpty())
    }
    @Test fun closeInspectionProducerFailureKeepsExactCauseAndDoesNotReleaseCustody() {
        val h = Harness()
        val first = IllegalStateException("PUBLIC producer ownership unknown")
        h.source.custodyFailure = first
        assertTrue(h.binding.hasRetainedWork())
        assertSame(first, h.binding.retainedCloseFailure())
        h.source.custodyFailure = IllegalStateException("PUBLIC later observation")
        assertTrue(h.binding.hasRetainedWork())
        assertSame(first, h.binding.retainedCloseFailure())
        assertEquals(0, h.source.closes); assertEquals(0, h.native.retires)
    }
    @Test fun closeInspectionStoreFailureDoesNotPretendThereAreNoOriginals() {
        val h = Harness(); h.store.failOperationRead = true
        assertTrue(h.binding.hasRetainedWork())
        assertSame(h.store.storeFailure, h.binding.retainedCloseFailure())
        h.store.failOperationRead = false
        assertTrue(h.binding.hasRetainedWork())
        assertSame(h.store.storeFailure, h.binding.retainedCloseFailure())
        assertEquals(0, h.source.closes); assertEquals(0, h.native.retires)
    }
    @Test fun closeInspectionKeepsPriorNativeUnknownWithoutFreshAuthorityObservation() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val original = IllegalStateException("PUBLIC Native commit unknown")
        h.source.commitFailure = original
        assertEquals("unknown", h.send()["disposition"])
        val checks = h.source.checks
        assertTrue(h.binding.hasRetainedWork())
        assertSame(original, h.binding.retainedCloseFailure())
        assertEquals(checks, h.source.checks)
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertEquals(0, h.source.closes); assertEquals(0, h.native.retires)
    }
    @Test fun cleanCloseInspectionIsReadOnlyAndNotANativeRelease() {
        val h = Harness()
        assertFalse(h.binding.hasRetainedWork())
        assertNull(h.binding.retainedCloseFailure())
        assertEquals(0, h.source.prepares); assertEquals(0, h.source.closes)
        assertEquals(0, h.native.executes); assertEquals(0, h.native.retires)
        assertTrue(h.methods.isEmpty()); assertNull(h.store.savedState)
    }
    @Test fun wrongWorkerCannotInspectOrReplaceOriginalCloseFailure() {
        val h = Harness()
        var caught: Throwable? = null
        val thread = Thread { try { h.binding.hasRetainedWork() } catch (error: Throwable) { caught = error } }
        thread.start(); thread.join()
        assertEquals("VEIL_PRODUCT_WRONG_WORKER", caught?.message)
        assertNull(h.binding.retainedCloseFailure())
        assertFalse(h.binding.hasRetainedWork())
    }


    @Test fun cachedDeliveryValidationUsesCurrentWithoutPollingOrSending() {
        val h = Harness()
        val checks = h.source.checks
        h.business.requireDeliveryCurrent()
        assertEquals(checks + 1, h.source.checks)
        assertTrue(h.methods.isEmpty()); assertNull(h.store.savedState)
        assertEquals(0, h.source.prepares); assertEquals(0, h.native.executes)
        assertEquals(0, h.source.closes); assertEquals(0, h.native.retires)
    }
    @Test fun startupProjectionUsesCurrentOriginalWithoutPollingOrSending() {
        val h = Harness()
        h.business.requireStartupProjection()
        assertTrue(h.source.checks > 0)
        assertTrue(h.methods.isEmpty())
        assertEquals(0, h.source.prepares); assertEquals(0, h.native.executes)
    }
    @Test fun startupProjectionCannotMaskAnOriginalNativeFailure() {
        val h = Harness(); h.select(); h.provisionPickerIndex()
        val original = IllegalStateException("PUBLIC prior Native unknown")
        h.source.commitFailure = original; h.send()
        try { h.business.requireStartupProjection(); fail("UNKNOWN startup accepted") }
        catch (error: Throwable) { assertSame(original, error) }
        assertEquals("UNKNOWN", h.store.only().getString("status"))
        assertEquals(1, h.source.prepares); assertEquals(0, h.source.closes)
    }

 /** Lazy protected-record reader shape. Unused private native evidence is
  * allocated only for the one requested record; no test store retains it.
  * Run this real production projection in a dedicated -Xmx64m host JVM. */
 @Test fun restoredProjectionDoesNotRetainEveryLargePrivateNativeOriginal() {
  if(System.getProperty("ynx.public.low.heap")!="true")return
  val h=Harness();var reads=0
  val store=object:VeilMatrixProductBinding.Store {
   override fun <T> transaction(access:VeilMatrixProductBinding.RecordAccess,block:(VeilMatrixProductBinding.Records)->T):T=block(object:VeilMatrixProductBinding.Records {
    override fun state()=JSONObject().put("version",1).put("account","PUBLIC-alice").put("revision",1000).put("active","PUBLIC-peer")
    override fun state(value:JSONObject){error("PUBLIC read-only")}
    override fun operations()=(0 until 80).map {"large-$it"}
    override fun operation(id:String):JSONObject {
     val n=id.substringAfter('-').toInt();reads++
     return JSONObject().put("version",1).put("account","PUBLIC-alice").put("reference",id).put("logicalId",id)
      .put("type","message").put("status","CLOSED").put("direction","incoming").put("conversationId","PUBLIC-peer")
      .put("sequence",n+1).put("body","Visible text $n").put("replyToMessageId",JSONObject.NULL)
      .put("privateNativeEvidence","q".repeat(2*1024*1024))
    }
    override fun operation(id:String,value:JSONObject){error("PUBLIC read-only")}
    override fun history(id:String):JSONObject?=null
    override fun history(id:String,value:JSONObject){error("PUBLIC read-only")}
    override fun removeHistory(id:String){error("PUBLIC read-only")}
   })
  }
  val binding=VeilMatrixProductBinding.control(h.source,store,h.courier)
  val view=binding.projection();val messages=view["messages"] as List<*>
  assertEquals(80,messages.size);assertEquals("large-79",(messages.last() as Map<*,*>)["id"])
  val conversation=(view["conversations"] as List<*>).single() as Map<*,*>
  assertEquals(80,conversation["unreadCount"]);assertEquals("Visible text 79",conversation["preview"])
  assertEquals(80,reads);assertEquals(0,h.source.prepares);assertTrue(h.methods.isEmpty())
  val first=binding.searchLocalMessages(mapOf("viewRevision" to "1000","query" to "Visible","beforeMessageId" to null))
  assertEquals("messageSearch",first["kind"]);assertEquals(50,(first["matches"] as List<*>).size)
  val next=binding.searchLocalMessages(mapOf("viewRevision" to "1000","query" to "Visible","beforeMessageId" to first["nextBeforeMessageId"]))
  assertEquals(30,(next["matches"] as List<*>).size);assertNull(next["nextBeforeMessageId"])
  assertEquals(241,reads);assertEquals(0,h.source.prepares);assertTrue(h.methods.isEmpty())
 }
 @Test fun streamedProjectionPreservesStableTiesRoutesUnreadPreviewAndOriginalRecoveryOrder() {
  val h=Harness();val peer=h.source.route;val other=peer.copy(id="PUBLIC-other",title="Other peer",roomId="!other:qa.invalid")
  val source=object:VeilMatrixProductBinding.NativeSource by h.source {override fun routes()=listOf(peer,other)}
  h.store.savedState=JSONObject().put("version",1).put("account","PUBLIC-alice").put("revision",1000).put("active",peer.id).toString()
  for(n in (0 until 480).shuffled(kotlin.random.Random(17))) {
   val id="case-$n";val room=if(n%4==0)other.id else peer.id
   val status=when {n%17==0->"ABORTED";n%13==0->"UNKNOWN";else->"CLOSED"}
   val direction=if(status=="ABORTED"||n%7==0)"outgoing" else "incoming"
   h.store.saved[id]=JSONObject().put("version",1).put("account","PUBLIC-alice").put("reference",id).put("logicalId",id)
    .put("type","message").put("conversationId",room).put("sequence",n/3+1).put("direction",direction).put("status",status)
    .put("body","Body $n").put("replyToMessageId",JSONObject.NULL).put("privateNativeEvidence","opaque-private-$n").toString()
  }
  val before=h.store.saved.toMap();val state=h.store.savedState
  val ordered=h.store.saved.values.map {JSONObject(it)}.sortedBy {it.getLong("sequence")}
  val expected=ordered.filter {it.getString("conversationId")==peer.id && (it.getString("direction")=="outgoing"||it.getString("status") in setOf("CLOSED","COMMITTED"))}.takeLast(250)
  val view=VeilMatrixProductBinding.control(source,h.store,h.courier).projection()
  val messages=view["messages"] as List<*>
  assertEquals(250,messages.size);assertEquals(expected.map {it.getString("reference")},messages.map {(it as Map<*,*>)["id"]})
  assertEquals(expected.map {it.getString("body")},messages.map {(it as Map<*,*>)["body"]})
  for(conversation in view["conversations"] as List<*>) {
   val row=conversation as Map<*,*>;val same=ordered.filter {it.getString("conversationId")==row["id"] && it.getString("status") in setOf("CLOSED","COMMITTED")}
   assertEquals(same.last().getString("body"),row["preview"])
   assertEquals(same.count {it.getString("direction")=="incoming"},row["unreadCount"])
  }
  assertEquals(ordered.filter {it.getString("status") !in setOf("CLOSED","ABORTED")}.map {it.getString("reference")},
   (view["recoveries"] as List<*>).map {(it as Map<*,*>)["originalOperationRef"]})
  assertFalse(JSONObject(view).toString().contains("opaque-private-"));assertEquals(before,h.store.saved);assertEquals(state,h.store.savedState)
  assertEquals(0,h.source.prepares);assertTrue(h.methods.isEmpty())
 }

    private fun saveEditorDraft(h: Harness, body: String = "PUBLIC hello", reply: String? = null) {
        val command=mapOf<String,Any?>("type" to "saveDraft","viewRevision" to h.binding.projection()["viewRevision"],
            "conversationId" to "PUBLIC-peer","draftRevision" to "0","body" to body,"replyToMessageId" to reply)
        assertEquals("stored",h.binding.saveProtectedDraft(command,h.context(command))["completion"])
    }
    private fun editorDraft(h: Harness) = JSONObject(checkNotNull(h.store.savedState)).getJSONObject("drafts").getJSONObject("PUBLIC-peer")
    private fun replaceEditorDraft(h: Harness, body: String, revision: Long) {
        val state=JSONObject(checkNotNull(h.store.savedState))
        state.getJSONObject("drafts").put("PUBLIC-peer",JSONObject().put("revision",revision).put("body",body).put("replyToMessageId",JSONObject.NULL))
        h.store.savedState=state.toString()
    }
    @Test fun actualClosedOriginalAndMatchingSavedDraftClearInOneProtectedCommit() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h)
        assertEquals("confirmed",h.send()["completion"])
        assertEquals("CLOSED",h.store.only().getString("status"))
        assertEquals("",editorDraft(h).getString("body"));assertEquals(2,editorDraft(h).getLong("revision"))
        assertEquals(1,h.store.only().getLong("savedDraftRevision"))
        assertTrue(editorDraft(h).isNull("replyToMessageId"));assertEquals(1,h.source.prepares)
        val restored=VeilMatrixProductBinding.control(h.source,h.store,h.courier)
        val command=mapOf<String,Any?>("type" to "loadDraft","conversationId" to "PUBLIC-peer","viewRevision" to restored.projection()["viewRevision"])
        assertEquals("",restored.loadProtectedDraft(command,h.context(command))["body"])
    }
    @Test fun lostCourierReplyKeepsSavedDraftAndOriginalUnknownWithoutResend() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h);h.failureOn="POST"
        assertEquals("unknown",h.send()["disposition"])
        assertEquals("UNKNOWN",h.store.only().getString("status"));assertEquals("PUBLIC hello",editorDraft(h).getString("body"))
        assertEquals(1,editorDraft(h).getLong("revision"));assertEquals(1,h.store.only().getLong("savedDraftRevision"))
        val methods=h.methods.toList();h.business.read(emptyMap());assertEquals(methods,h.methods);assertEquals(1,h.source.prepares)
    }
    @Test fun newerDraftRevisionSurvivesOriginalCloseEvenWhenTextIsIdentical() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h)
        var replaced=false
        h.checkBeforeHttp={ if(!replaced) { replaced=true;replaceEditorDraft(h,"PUBLIC hello",2) } }
        assertEquals("confirmed",h.send()["completion"])
        assertEquals(1,h.store.only().getLong("savedDraftRevision"))
        assertEquals("PUBLIC hello",editorDraft(h).getString("body"));assertEquals(2,editorDraft(h).getLong("revision"))
    }
    @Test fun changedNewerDraftBodySurvivesOriginalClose() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h);var replaced=false
        h.checkBeforeHttp={ if(!replaced) { replaced=true;replaceEditorDraft(h,"new draft",2) } }
        assertEquals("confirmed",h.send()["completion"])
        assertEquals("new draft",editorDraft(h).getString("body"));assertEquals(2,editorDraft(h).getLong("revision"))
    }
    @Test fun sameRevisionChangedBodyIsRefusedRatherThanDeleted() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h);var replaced=false
        h.checkBeforeHttp={ if(!replaced) { replaced=true;replaceEditorDraft(h,"changed without CAS",1) } }
        assertEquals("unknown",h.send()["disposition"])
        assertEquals("UNKNOWN",h.store.only().getString("status"))
        assertEquals("changed without CAS",editorDraft(h).getString("body"));assertEquals(1,editorDraft(h).getLong("revision"))
        assertTrue(h.business.hasRetainedWork());assertEquals(1,h.source.closes)
    }
    @Test fun failedClosedCommitRollsBackDraftClearWithTheJournal() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h);h.store.failClosedCommit=true
        assertEquals("unknown",h.send()["disposition"])
        assertSame(h.store.storeFailure,h.business.retainedFailure())
        assertEquals("UNKNOWN",h.store.only().getString("status"));assertEquals("PUBLIC hello",editorDraft(h).getString("body"))
        assertEquals(1,editorDraft(h).getLong("revision"));assertEquals(1,h.source.closes)
    }
    @Test fun nonMatchingDraftWasNotCapturedAndIsNotClearedBySend() {
        val h=Harness();h.select(); h.provisionPickerIndex();saveEditorDraft(h,"different unsent body")
        assertEquals("confirmed",h.send()["completion"])
        assertFalse(h.store.only().has("savedDraftRevision"));assertEquals("different unsent body",editorDraft(h).getString("body"))
    }
    @Test fun draftCreatedAfterOriginalPreparationIsNotCleared() {
        val h=Harness();h.select(); h.provisionPickerIndex();var inserted=false
        h.checkBeforeHttp={ if(!inserted) {
            inserted=true;val state=JSONObject(checkNotNull(h.store.savedState));state.put("drafts",JSONObject().put("PUBLIC-peer",
                JSONObject().put("revision",1).put("body","PUBLIC hello").put("replyToMessageId",JSONObject.NULL)));h.store.savedState=state.toString()
        } }
        assertEquals("confirmed",h.send()["completion"])
        assertFalse(h.store.only().has("savedDraftRevision"));assertEquals("PUBLIC hello",editorDraft(h).getString("body"))
    }
    @Test fun contactClosureDoesNotClearConversationDraft() {
        val h=Harness()
        h.source.contactActionCapabilities=setOf("requestContact") // No production permission is supplied.
        h.select(); h.provisionPickerIndex();saveEditorDraft(h)
        val command=h.command("requestContact");assertEquals("confirmed",h.business.execute(command,h.context(command))["completion"])
        assertEquals("PUBLIC hello",editorDraft(h).getString("body"));assertFalse(h.store.only().has("savedDraftRevision"))
    }
    @Test fun confirmedReplyClearsOnlyItsCapturedDraftReply() {
        val h=Harness();h.select(); h.provisionPickerIndex();assertEquals("confirmed",h.send()["completion"])
        val target=h.store.only().getString("reference");saveEditorDraft(h,reply=target)
        val command=h.command()+mapOf("replyToMessageId" to target)
        assertEquals("confirmed",h.business.execute(command,h.context(command))["completion"])
        val latest=JSONObject(h.store.saved.values.last());assertEquals(target,latest.getString("replyToMessageId"))
        assertEquals(1,latest.getLong("savedDraftRevision"));assertTrue(editorDraft(h).isNull("replyToMessageId"))
        assertEquals("",editorDraft(h).getString("body"));assertEquals(2,editorDraft(h).getLong("revision"))
    }
    @Test fun publicContactPeerChangesBetweenProjectionAndValidation() {
        for (action in listOf("acceptContact", "rejectContact")) {
        val h=Harness();h.source.contactActionCapabilities=setOf(action)
        val a=VeilMatrixProductBinding.Invitation("PUBLIC-same", "PUBLIC-alice-peer", "PUBLIC Alice", VeilMatrixProductBinding.ContactRequestDirection.INCOMING)
        val b=VeilMatrixProductBinding.Invitation("PUBLIC-same", "PUBLIC-bob-peer", "PUBLIC Bob", VeilMatrixProductBinding.ContactRequestDirection.INCOMING)
        h.source.pendingInvitations=listOf(a)
        val command=mapOf<String,Any?>("type" to action, "viewRevision" to h.binding.projection()["viewRevision"], "requestId" to "PUBLIC-same")
        var reads=0;h.source.invitationHook={ if (++reads==2) h.source.pendingInvitations=listOf(b) }
        val result=h.business.execute(command,h.context(command))
        println("PUBLIC observed reads=$reads result=$result prepares=${h.source.prepares} selectedPeer=${h.source.selectedPeer} calls=${h.source.contactCalls}")
        assertEquals("STALE_VIEW", result["code"]);assertEquals(0,h.source.prepares);assertNull(h.source.selectedPeer)
        }
    }
    @Test fun contactPeerRecheckFailureRetainsFirstAndNeverPrepares() {
        val h=Harness();h.source.contactActionCapabilities=setOf("acceptContact")
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-same", "PUBLIC-peer-a", "PUBLIC Alice", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val c=mapOf<String,Any?>("type" to "acceptContact", "viewRevision" to h.binding.projection()["viewRevision"], "requestId" to "PUBLIC-same")
        val first=IllegalStateException("PUBLIC same-source observation failure");var reads=0
        h.source.invitationHook={if (++reads==3) throw first}
        assertEquals("OUTCOME_UNKNOWN",h.business.execute(c,h.context(c))["code"]);assertSame(first,h.business.retainedFailure())
        assertEquals(0,h.source.prepares);assertEquals("REVIEW_REQUIRED",h.business.execute(c,h.context(c))["code"]);assertEquals(0,h.source.contactCalls);assertSame(first,h.business.retainedFailure())
    }
    @Test fun sourceRevocationDuringPeerRecheckDoesNotPrepareOrRetry() {
        val h=Harness();h.source.contactActionCapabilities=setOf("acceptContact")
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-same", "PUBLIC-peer-a", "PUBLIC Alice", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val c=mapOf<String,Any?>("type" to "acceptContact", "viewRevision" to h.binding.projection()["viewRevision"], "requestId" to "PUBLIC-same")
        var reads=0;h.source.invitationHook={if (++reads==3) h.source.stopped=true}
        assertEquals("OUTCOME_UNKNOWN",h.business.execute(c,h.context(c))["code"]);val first=h.business.retainedFailure();assertNotNull(first)
        assertEquals(0,h.source.prepares);assertEquals("REVIEW_REQUIRED",h.business.execute(c,h.context(c))["code"]);assertSame(first,h.business.retainedFailure());assertEquals(0,h.source.contactCalls)
    }
    @Test fun contactPeerRecheckRejectsReentrantSelectionWithoutDuplicatingOriginal() {
        val h=Harness();h.source.contactActionCapabilities=setOf("acceptContact")
        h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-same", "PUBLIC-peer-a", "PUBLIC Alice", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
        val c=mapOf<String,Any?>("type" to "acceptContact", "viewRevision" to h.binding.projection()["viewRevision"], "requestId" to "PUBLIC-same")
        var reads=0;var nested:Map<String,Any?>?=null
        h.source.invitationHook={if (++reads==3) nested=h.business.execute(c,h.context(c))}
        assertEquals("confirmed",h.business.execute(c,h.context(c))["completion"]);assertEquals("REVIEW_REQUIRED",nested?.get("code"));assertEquals(1,h.source.prepares);assertEquals(1,h.source.contactCalls)
    }
    @Test fun outgoingRequestCannotCreateAcceptOrRejectOriginalAndKeepsPriorState() {
        for (action in listOf("acceptContact", "rejectContact")) {
            val h=Harness();h.source.contactActionCapabilities=setOf(action)
            h.source.pendingInvitations=listOf(VeilMatrixProductBinding.Invitation("PUBLIC-sent", "PUBLIC-dana", "PUBLIC Dana", VeilMatrixProductBinding.ContactRequestDirection.OUTGOING))
            val before=h.store.savedState
            val command=mapOf<String,Any?>("type" to action,"viewRevision" to h.binding.projection()["viewRevision"],"requestId" to "PUBLIC-sent")
            assertEquals("STALE_VIEW",h.business.execute(command,h.context(command))["code"])
            assertEquals(0,h.source.prepares);assertEquals(0,h.source.contactCalls);assertTrue(h.store.saved.isEmpty());assertEquals(before,h.store.savedState)
        }
    }
}

/** PUBLIC result/publication controls, not a genuine Native factory or login. */
class VeilSocialLoginProductStartTest {
    private fun invoke(current: () -> Boolean, start: () -> VeilCryptoEngineOwner.ProductStartObservation) =
        VeilSocialLoginCoordinator.consumeProductStartObservation(current, start)
    @Test fun absentOwningFactoryRemainsExplicitlyRequired() {
        assertEquals("ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED",
            invoke({ true }) { VeilCryptoEngineOwner.ProductStartObservation.NATIVE_SOURCE_REQUIRED })
    }
    @Test fun actualFactoryObservationPublishesOnlyAfterBothPublicationChecks() {
        var checks = 0; var starts = 0
        assertEquals("NATIVE_PRODUCT_ATTACHED_OBSERVED", invoke({ checks++; true }) {
            starts++; VeilCryptoEngineOwner.ProductStartObservation.ATTACHED_OBSERVED
        })
        assertEquals(2, checks); assertEquals(1, starts)
    }
    @Test fun cancellationBeforeConsumptionDoesNotStartOrAcquireAgain() {
        var starts = 0
        try { invoke({ false }) { starts++; VeilCryptoEngineOwner.ProductStartObservation.ATTACHED_OBSERVED }
            fail("cancelled start published")
        } catch (error: IllegalStateException) { assertEquals("VEIL_LOGIN_PUBLICATION_NOT_CURRENT", error.message) }
        assertEquals(0, starts)
    }
    @Test fun lateCancellationDoesNotPublishOrPretendConsumedOriginalWasUndone() {
        var checks = 0; var retainedOriginal = 0
        try { invoke({ ++checks == 1 }) {
            retainedOriginal++; VeilCryptoEngineOwner.ProductStartObservation.ATTACHED_OBSERVED
        }; fail("late cancelled start published")
        } catch (error: IllegalStateException) { assertEquals("VEIL_LOGIN_PUBLICATION_NOT_CURRENT", error.message) }
        assertEquals(1, retainedOriginal); assertEquals(2, checks)
    }
    @Test fun originalFactoryFailureIsNotMappedToSuccessOrMissingSource() {
        val original = IllegalStateException("PUBLIC original factory unknown")
        var calls = 0
        try { invoke({ true }) { calls++; throw original }; fail("factory failure swallowed") }
        catch (error: Throwable) { assertSame(original, error) }
        assertEquals(1, calls)
    }
    @Test fun publicationFailureRetainsItsExactCauseAfterOriginalConsumption() {
        val original = IllegalStateException("PUBLIC publication owner closed")
        var checks = 0; var starts = 0
        try { invoke({ if (++checks == 2) throw original else true }) {
            starts++; VeilCryptoEngineOwner.ProductStartObservation.NATIVE_SOURCE_REQUIRED
        }; fail("publication error swallowed")
        } catch (error: Throwable) { assertSame(original, error) }
        assertEquals(1, starts)
    }



}

