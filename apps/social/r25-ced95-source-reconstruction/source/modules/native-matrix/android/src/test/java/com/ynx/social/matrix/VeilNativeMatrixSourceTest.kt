package com.ynx.social.matrix

import com.ynx.social.veil.VeilMessageFrame
import java.nio.ByteBuffer
import java.util.UUID
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

/** PUBLIC native doubles loaded only by the standalone host test command.
 * Actual Kotlin adapter + JNI declarations are compiled unchanged. This is
 * never an Android library, registered Source/Native instance or device grant. */
internal object VeilMatrixSourcePublicNative {
    var contactActionRows = emptyArray<String>()
    var contactActionReads = 0
    var contactActionHook: (() -> Unit)? = null
    var courierInstalls = 0
    var installStatus = 0
    var installFailure: Throwable? = null
    var installedCopy: ByteArray? = null
    var requireCourierInstall = false
    var courierReads = 0
    @JvmStatic fun installCourierRecord(value: Long, bytes: ByteArray): Int {
        source(value); courierInstalls++; installedCopy = bytes
        check(courierReads == 0)
        installFailure?.let { throw it }
        return installStatus
    }
    var terminalHook: (() -> Unit)? = null
    var terminalObservation = 3
    var terminalQueries = 0
    var terminalFailure: Throwable? = null
    var transactionOutcome = 3
    var outcomeQueries = 0
    var observedReference: String? = null
    var observedKind = 0
    var abi = 2
    var cleanupReport = longArrayOf(1,1,0,0,0,0,1,1,0,0,0)
    var cleanupStatus = 0
    var cleanupQueries = 0
    var cleanupOutput: LongArray? = null
    var slotRemoved = false
    var closeStatus = 0
    var deviceCurrentStatus = 0
    var deviceQueries = 0
    var nativeRetained = 0L
    var device = false
    var sourceStatus = 0
    var acquireStatus = 0
    var failNavigationFinish = false
    var failWatermarkFinish = false
    var commitWatermarkBeforeFailure = false
    var recordWriteCalls = 0
    var blockCurrentWhenCommitted = false
    var nativeExecuteCalls = 0
    var nativeRetireCalls = 0
    var lastNativeFrame: ByteArray? = null
    var executeStatus = 0
    var prepareStatus = 0
    var finishStatus = 0
    var readStatus = 0
    var acquisitionCalls = 0
    var prepareCalls = 0
    var finishCalls = 0
    var rollbackCalls = 0
    var executeCalls = 0
    var closeCalls = 0
    var originalCloseCalls = 0
    var currentCalls = 0
    val beginKinds = mutableListOf<Int>()
    var recordWriteAttempts = 0
    var recordRemoveAttempts = 0
    var outcomeHook: (() -> Unit)? = null
    var finishHook: (() -> Unit)? = null
    var beginStatus = 0
    var currentRecordKind = 0
    var beginCalls = 0
    var pendingReference = "public-contact-original"
    var nativeCompletion = 1
    var account = "public-account"
    var display = "Public name"
    var sender = "@public:example.invalid"
    var rowSender = sender
    var mutateFrame = false
    var changeReadSize = false
    var lastToken: CharArray? = null
    var lastFrame: ByteArray? = null
    var lastCommand: ByteArray? = null
    var lastRead: ByteArray? = null
    val rows = linkedMapOf<String, ByteArray>()
    private var staged = linkedMapOf<String, ByteArray>()
    fun reset() {
        contactActionRows = emptyArray(); contactActionReads = 0; contactActionHook = null
        courierInstalls = 0; installStatus = 0; installFailure = null; installedCopy = null; requireCourierInstall = false; courierReads = 0
        terminalHook = null
        terminalObservation = 3; terminalQueries = 0; terminalFailure = null
        transactionOutcome = 3; outcomeQueries = 0; observedReference = null; observedKind = 0
        failNavigationFinish = false; failWatermarkFinish = false; commitWatermarkBeforeFailure = false; recordWriteCalls = 0
        blockCurrentWhenCommitted = false; nativeExecuteCalls = 0; nativeRetireCalls = 0; lastNativeFrame = null
        executeStatus = 0
        cleanupReport = longArrayOf(1,1,0,0,0,0,1,1,0,0,0)
        cleanupStatus = 0; cleanupQueries = 0; cleanupOutput = null; slotRemoved = false
        closeStatus = 0; deviceCurrentStatus = 0; deviceQueries = 0
        abi = 2; nativeRetained = 0L
        device = false; sourceStatus = 0; acquireStatus = 0; prepareStatus = 0; finishStatus = 0; readStatus = 0
        outcomeHook = null; finishHook = null
        recordWriteAttempts = 0; recordRemoveAttempts = 0; beginStatus = 0
        currentRecordKind = 0; beginKinds.clear()
        acquisitionCalls = 0; prepareCalls = 0; finishCalls = 0; rollbackCalls = 0; executeCalls = 0
        closeCalls = 0; originalCloseCalls = 0; currentCalls = 0; beginCalls = 0
        account = "public-account"; display = "Public name"; sender = "@public:example.invalid"; rowSender = sender
        pendingReference = "public-contact-original"; nativeCompletion = 1; mutateFrame = false; changeReadSize = false
        lastToken = null; lastFrame = null; lastCommand = null; lastRead = null; rows.clear(); staged.clear()
    }
    private fun source(value: Long) { require(value == 10L && device) }
    private fun original(value: Long, child: Long) { source(value); require(child == 101L) }
    var historicalReads = 0
    @JvmStatic fun historicalRecord(value: Long, reference: String): ByteArray {
        source(value); historicalReads++
        check(readStatus == 0) { "PUBLIC_READ3_REFUSED" }
        return (rows["2:$reference"]?.copyOf() ?: byteArrayOf()).also { lastRead = it }
    }
    @JvmStatic fun observeTerminal(value: Long, reference: String, kind: Int): Int {
        source(value); terminalQueries++; observedReference = reference; observedKind = kind
        terminalFailure?.let { throw it }
        terminalHook?.invoke()
        return terminalObservation
    }
    @JvmStatic fun recordsOutcome(value: Long, transaction: Long): Int {
        currentRecords(value, transaction); outcomeQueries++; outcomeHook?.invoke()
        return transactionOutcome
    }
    @JvmStatic fun abiVersion() = abi
    @JvmStatic fun acquireOriginal(out: LongArray): Int { acquisitionCalls++; check(device); out[0] = 10; if (acquireStatus == 16) cleanupReport[10] = 1; return acquireStatus }
    @JvmStatic fun current(value: Long): Int { currentCalls++; source(value)
        if (blockCurrentWhenCommitted && rows.values.any { String(it, Charsets.UTF_8).contains("\"status\":\"COMMITTED\"") }) return 16
        return sourceStatus }
    @JvmStatic fun identity(value: Long): Array<String> { source(value); return arrayOf(account, display, "public-user") }
    @JvmStatic fun routes(value: Long): Array<String> { source(value); return arrayOf("room-a", "Public peer", "public-peer", "!public:example.invalid", rowSender, "@peer:example.invalid") }
    @JvmStatic fun contacts(value: Long): Array<String> { source(value); return emptyArray() }
    @JvmStatic fun contactActions(value: Long): Array<String> {
        source(value); contactActionReads++; contactActionHook?.invoke()
        return contactActionRows.copyOf() // PUBLIC projection only, never a device/Source grant
    }
    @JvmStatic fun blockedContacts(value: Long): Array<String> { source(value); return emptyArray() }
    @JvmStatic fun invitations(value: Long): Array<String> { source(value); return arrayOf("public-request", "public-peer", "Public requester", "", "incoming") }
    @JvmStatic fun courierIdentity(value: Long): Array<String> { source(value); if (requireCourierInstall) check(courierInstalls == 1); courierReads++; return arrayOf("https://example.invalid", sender) }
    @JvmStatic fun courierToken(value: Long): CharArray { source(value); return "PUBLIC_FIXTURE_ONLY".toCharArray().also { lastToken = it } }
    @JvmStatic fun retainedWork(value: Long): Long { source(value); return nativeRetained }
    @JvmStatic fun cleanupInventory(value: Long, output: LongArray): Int {
        require(value == 10L && !slotRemoved && output.size == 11 && output.all { it == 0L })
        cleanupQueries++; cleanupOutput = output
        if (cleanupStatus != 0) return cleanupStatus
        cleanupReport.copyInto(output)
        if (nativeRetained != 0L) output[4] = nativeRetained
        return 0
    }
    @JvmStatic fun close(value: Long): Int {
        require(value == 10L && !slotRemoved); closeCalls++
        if (closeStatus == 0) { slotRemoved = true; cleanupReport = longArrayOf(0,1,0,0,0,0,0,0,1,0,0) }
        return closeStatus
    }
    @JvmStatic fun beginRecords(value: Long, operationKind: Int, out: LongArray): Int {
        source(value); require(operationKind in 3..4); currentRecordKind = operationKind; beginKinds.add(operationKind); beginCalls++; staged = LinkedHashMap(rows.mapValues { it.value.copyOf() }); out[0] = 77; return beginStatus
    }
    @JvmStatic fun currentRecords(value: Long, transaction: Long): Int { source(value); require(transaction == 77L); return 0 }
    @JvmStatic fun readRecord(value: Long, transaction: Long, namespace: Int, id: String, output: ByteArray): Long {
        currentRecords(value, transaction)
        if (readStatus != 0) return -readStatus.toLong()
        val record = staged["$namespace:$id"] ?: return 0
        if (output.isNotEmpty()) { record.copyInto(output); lastRead = output }
        return (record.size - if (changeReadSize && output.isNotEmpty()) 1 else 0).toLong()
    }
    @JvmStatic fun writeRecord(value: Long, transaction: Long, namespace: Int, id: String, input: ByteArray): Int {
        recordWriteAttempts++; currentRecords(value, transaction); require(currentRecordKind == 4); recordWriteCalls++; require(namespace in 1..2); staged["$namespace:$id"] = input.copyOf(); return 0
    }
    @JvmStatic fun removeRecord(value: Long, transaction: Long, namespace: Int, id: String): Int {
        recordRemoveAttempts++; currentRecords(value, transaction); require(currentRecordKind == 4); staged.remove("$namespace:$id"); return 0
    }
    @JvmStatic fun recordIds(value: Long, transaction: Long, namespace: Int): Array<String> {
        currentRecords(value, transaction); return staged.keys.filter { it.startsWith("$namespace:") }.map { it.substringAfter(':') }.toTypedArray()
    }
    @JvmStatic fun finishRecords(value: Long, transaction: Long, commit: Boolean): Int {
        currentRecords(value, transaction); finishCalls++; finishHook?.invoke()
        if (!commit) rollbackCalls++
        val stateKey = "1:normal-product-v1"
        val stateChanged = staged[stateKey]?.let { next -> rows[stateKey]?.contentEquals(next) != true } == true
        if (commit && stateChanged && ((failWatermarkFinish && staged[stateKey]?.let { JSONObject(String(it, Charsets.UTF_8)).has("readThrough") } == true) ||
            (failNavigationFinish && staged[stateKey]?.let { JSONObject(String(it, Charsets.UTF_8)).has("messageAnchor") } == true))) {
            if (commitWatermarkBeforeFailure) { rows.clear(); rows.putAll(staged) }
            return 16
        }
        if (finishStatus != 0) return finishStatus
        if (commit) { rows.clear(); rows.putAll(staged) }
        return 0
    }
    @JvmStatic fun prepareMessage(value: Long, route: String, logical: String, frame: ByteArray,
                                  command: ByteArray, context: ByteArray, out: LongArray): Int {
        source(value); require(route == "room-a"); prepareCalls++; pendingReference = logical
        lastFrame = frame; lastCommand = command; out[0] = 101
        if (mutateFrame) frame[28] = (frame[28].toInt() xor 1).toByte()
        return prepareStatus
    }
    @JvmStatic fun prepareIncoming(value: Long, route: String, event: String, logical: String,
                                   frame: ByteArray, out: LongArray): Int {
        source(value); require(route == "room-a" && event.startsWith("$")); prepareCalls++; pendingReference = logical
        lastFrame = frame; out[0] = 101; return prepareStatus
    }
    @JvmStatic fun prepareContact(value: Long, command: ByteArray, context: ByteArray, out: LongArray): Int {
        source(value); prepareCalls++; lastCommand = command; out[0] = 101; return prepareStatus
    }
    @JvmStatic fun originalCurrent(value: Long, child: Long): Int { original(value, child); return sourceStatus }
    @JvmStatic fun originalReference(value: Long, child: Long): String { original(value, child); return pendingReference }
    @JvmStatic fun sessionRecords(value: Long, child: Long, output: ByteArray): Long {
        original(value, child); output[0] = 7; output[1] = 8; return 2
    }
    @JvmStatic fun completion(value: Long, child: Long): Int { original(value, child); return nativeCompletion }
    @JvmStatic fun requireCommittedOutput(value: Long, child: Long, logical: ByteArray, direction: Int, kind: Int, body: ByteArray): Int {
        original(value, child); require(logical.size == 16 && direction in 1..2 && kind in 1..3 && body.isNotEmpty())
        return if (nativeCompletion == 1) 0 else 16
    }
    @JvmStatic fun executeContact(value: Long, child: Long): Int { original(value, child); executeCalls++; return executeStatus }
    @JvmStatic fun closeOriginal(value: Long, child: Long): Int { original(value, child); originalCloseCalls++; return 0 }
    @JvmStatic fun nativeReadSnapshot(output: ByteArray): Long {
        val data = JSONObject().put("version",1).put("authorized_projection","not-supplied")
            .put("owner_status",0).put("closed",false).put("inventory",JSONObject().put("capacity",32)
                .put("entries",org.json.JSONArray()).put("engine_present",true)).toString().toByteArray()
        java.nio.ByteBuffer.wrap(output).putLong(7).put(data)
        return 8L+data.size
    }
    @JvmStatic fun nativeOpenSession(records: ByteArray): Int { check(device && records.isNotEmpty()); return 0 }
    @JvmStatic fun nativeSessionCurrent(): Int = if (device) 0 else 25
    @JvmStatic fun nativeOutputAbi(): Int = 1
    @JvmStatic fun nativeExecute(epoch: Long, action: Int, selector: Long, frame: ByteArray): Long {
        require(epoch==7L && action in 1..4 && frame.isNotEmpty()); nativeExecuteCalls++; lastNativeFrame=frame
        return if (action==1) 201 else 0
    }
    @JvmStatic fun nativeCopyOutput(epoch: Long, selector: Long, output: ByteArray): Long = -4
    @JvmStatic fun nativeRetireOutput(epoch: Long, selector: Long): Int { nativeRetireCalls++; return 0 }
    @JvmStatic fun productAbiVersion() = 1
    @JvmStatic fun acquireDevice(records: ByteArray): Int { require(records.isNotEmpty()); device = true; return 0 }
    @JvmStatic fun deviceCurrent(): Int { deviceQueries++; return if (device) deviceCurrentStatus else 25 }
}

class VeilNativeMatrixSourceTest {
    companion object {
        init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) }
    }
    @Before fun reset() = VeilMatrixSourcePublicNative.reset()
    private fun source(retain: (VeilNativeMatrixSource) -> Unit = {}): VeilNativeMatrixSource {
        val ports = VeilNativeProductPorts()
        ports.acceptDeviceRecords(byteArrayOf(1), false) // PUBLIC native double only
        VeilMatrixSourcePublicNative.contactActionRows = arrayOf("requestContact") // explicit healthy PUBLIC fixture
        return VeilNativeMatrixSource.capture(ports, retain)
    }
    private fun context(type: String) = mapOf<String, Any?>("callId" to 1, "epoch" to 1,
        "action" to type, "accountViewRef" to "public-account", "viewRevision" to "1")
    private fun contact() = mapOf<String, Any?>("type" to "requestContact", "viewRevision" to "1", "identifier" to "public-peer")
    private fun message(id: String): Triple<Map<String, Any?>, ByteArray, ByteArray> {
        val command = mapOf<String, Any?>("type" to "sendMessage", "viewRevision" to "1", "conversationId" to "room-a", "body" to "Public text", "replyToMessageId" to null)
        val uuid = UUID.fromString(id)
        val logical = ByteBuffer.allocate(16).putLong(uuid.mostSignificantBits).putLong(uuid.leastSignificantBits).array()
        return Triple(command, VeilMessageFrame.send(logical, VeilProductMessageContent.encode("Public text", null)), logical)
    }
    /** PUBLIC DATA fixture only. This does not generate an authorized session,
     * prekey grant or Root. The actual adapter must still call original JNI. */
    private fun establishCommand() = mapOf<String, Any?>("type" to "establishSession",
        "viewRevision" to "1", "conversationId" to "room-a")
    private fun publicInitialSendFrame(id: String): ByteArray {
        val uuid = UUID.fromString(id)
        val logical = ByteBuffer.allocate(16).putLong(uuid.mostSignificantBits).putLong(uuid.leastSignificantBits).array()
        val prefix = "YNX/SOCIAL/SESSION-ESTABLISH/V1\u0000".toByteArray(Charsets.US_ASCII)
        val payload = prefix + logical + ByteArray(32) { 7 }
        return ByteBuffer.allocate(28 + payload.size).put(byteArrayOf(89, 78, 88, 77, 1, 1, 4, 0))
            .put(logical).putInt(payload.size).put(payload).array()
    }
    @Test fun submittedInitialControlStillCapturesTheSameOriginalInsteadOfComparingUserText() {
        val s = source(); val id = UUID.randomUUID().toString(); val command = establishCommand()
        val frame = publicInitialSendFrame(id); val expected = frame.copyOf()
        var captured: VeilMatrixProductBinding.MessageAuthority? = null
        s.prepareMessage(command, context("establishSession"), id, frame) { captured = it }
        assertNotNull(captured); assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
        assertArrayEquals(expected, frame)
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastFrame).all { it == 0.toByte() })
        checkNotNull(captured).close(); assertFalse(s.hasRetainedWork())
    }
    @Test fun initialControlNativeRefusalRetainsTheOriginalAndNeverRecapturesIt() {
        val s = source(); val id = UUID.randomUUID().toString(); val command = establishCommand()
        val frame = publicInitialSendFrame(id); val expected = frame.copyOf()
        VeilMatrixSourcePublicNative.prepareStatus = 16
        val first = assertThrows(VeilNativeMatrixSource.Refused::class.java) {
            s.prepareMessage(command, context("establishSession"), id, frame) { fail("Native refused") }
        }
        assertTrue(s.hasRetainedWork()); assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
        assertArrayEquals(expected, frame)
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastFrame).all { it == 0.toByte() })
        assertThrows(IllegalStateException::class.java) {
            s.prepareMessage(command, context("establishSession"), id, frame) { fail("duplicate") }
        }
        assertSame(first, s.retainedFailure()); assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun malformedInitialControlCannotCaptureAnOriginal() {
        val s = source(); val id = UUID.randomUUID().toString(); val command = establishCommand()
        val frame = publicInitialSendFrame(id)
        val malformed = listOf(
            frame.copyOf().also { it[4] = 2 }, frame.copyOf().also { it[5] = 2 },
            frame.copyOf().also { it[6] = 5 }, frame.copyOf().also { it[7] = 1 },
            frame.copyOf().also { it[8] = (it[8].toInt() xor 1).toByte() },
            frame.copyOf().also { ByteBuffer.wrap(it, 24, 4).putInt(it.size - 27) },
            frame.copyOf(frame.size - 1)
        )
        for (bad in malformed) assertThrows(IllegalArgumentException::class.java) {
            s.prepareMessage(command, context("establishSession"), id, bad) { fail("invalid control") }
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls); assertFalse(s.hasRetainedWork())
    }
    @Test fun ordinarySendRequestCannotCaptureInitialControlEvenBeforeNativeEffect() {
        val s = source(); val id = UUID.randomUUID().toString(); val (command, _, _) = message(id)
        assertThrows(IllegalArgumentException::class.java) {
            s.prepareMessage(command, context("sendMessage"), id, publicInitialSendFrame(id)) { fail("ordinary request upgraded") }
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls); assertFalse(s.hasRetainedWork())
    }
    @Test fun establishRequestCannotCaptureOrdinaryTextFrame() {
        val s = source(); val id = UUID.randomUUID().toString(); val (_, frame, _) = message(id)
        assertThrows(IllegalArgumentException::class.java) {
            s.prepareMessage(establishCommand(), context("establishSession"), id, frame) { fail("control request downgraded") }
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls); assertFalse(s.hasRetainedWork())
    }
    @Test fun outgoingControlFamilyCannotBeCapturedAsIncoming() {
        val s = source(); val id = UUID.randomUUID().toString()
        assertThrows(IllegalArgumentException::class.java) {
            s.prepareIncoming(s.routes().single(), "$" + "PUBLIC_INITIAL_EVENT", id, publicInitialSendFrame(id)) { fail("wrong direction") }
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls); assertFalse(s.hasRetainedWork())
    }
    @Test fun companionIsInstalledBeforeFirstCourierReadAndCallerCopyIsErased() {
        val native = VeilMatrixSourcePublicNative
        native.requireCourierInstall = true
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        val input = "PUBLIC_COMPANION_DATA".toByteArray()
        val source = VeilNativeMatrixSource.capture(ports, input) {}
        assertEquals(1, native.acquisitionCalls); assertEquals(1, native.courierInstalls)
        assertEquals(1, native.courierReads)
        assertTrue(checkNotNull(native.installedCopy).all { it == 0.toByte() })
        assertEquals("PUBLIC_COMPANION_DATA", input.toString(Charsets.UTF_8))
        source.initialize(input.copyOf())
        assertEquals(1, native.courierInstalls); assertEquals(1, native.acquisitionCalls)
        assertThrows(IllegalStateException::class.java) { source.initialize("CHANGED".toByteArray()) }
        assertEquals(1, native.courierInstalls)
    }
    @Test fun unknownCompanionInstallNeverRewritesOrReadsCredentials() {
        val native = VeilMatrixSourcePublicNative; native.installStatus = 16
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        val input = "PUBLIC_COMPANION_DATA".toByteArray(); var retained: VeilNativeMatrixSource? = null
        val first = assertThrows(VeilNativeMatrixSource.Refused::class.java) {
            VeilNativeMatrixSource.capture(ports, input) { retained = it }
        }
        assertSame(first, assertThrows(VeilNativeMatrixSource.Refused::class.java) { retained!!.initialize(input) })
        assertSame(first, assertThrows(VeilNativeMatrixSource.Refused::class.java) { retained!!.initialize() })
        assertEquals(1, native.courierInstalls); assertEquals(0, native.courierReads)
        assertEquals(1, native.acquisitionCalls)
        assertTrue(checkNotNull(native.installedCopy).all { it == 0.toByte() })
    }
    @Test fun thrownOriginalInstallFailureIsPreservedAndCopyErased() {
        val native = VeilMatrixSourcePublicNative
        val cause = IllegalStateException("PUBLIC_FIRST_CAUSE"); native.installFailure = cause
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        var retained: VeilNativeMatrixSource? = null
        assertSame(cause, assertThrows(IllegalStateException::class.java) {
            VeilNativeMatrixSource.capture(ports, byteArrayOf(1)) { retained = it }
        })
        assertSame(cause, assertThrows(IllegalStateException::class.java) { retained!!.initialize(byteArrayOf(2)) })
        assertEquals(1, native.courierInstalls); assertEquals(0, native.courierReads)
        assertTrue(checkNotNull(native.installedCopy).all { it == 0.toByte() })
    }
    @Test fun rejectedNativeSourceNeverInstallsCompanion() {
        VeilMatrixSourcePublicNative.acquireStatus = 16
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        assertThrows(VeilNativeMatrixSource.Refused::class.java) {
            VeilNativeMatrixSource.capture(ports, byteArrayOf(1)) {}
        }
        assertEquals(0, VeilMatrixSourcePublicNative.courierInstalls)
        assertEquals(0, VeilMatrixSourcePublicNative.courierReads)
    }
    @Test fun missingNativeAbiOrAcceptedOriginalCannotCreateAnySource() {
        VeilMatrixSourcePublicNative.abi = 1
        assertFalse(VeilNativeMatrixSource.available())
        assertThrows(IllegalStateException::class.java) { source() }
        assertEquals(0, VeilMatrixSourcePublicNative.acquisitionCalls)
        VeilMatrixSourcePublicNative.abi = 2
        VeilMatrixSourcePublicNative.device = false
        assertThrows(IllegalStateException::class.java) { VeilNativeMatrixSource.capture(VeilNativeProductPorts()) {} }
        assertEquals(0, VeilMatrixSourcePublicNative.acquisitionCalls)
    }
    @Test fun actualRetainedNativeWorkPreventsSourceAndCredentialClose() {
        val s = source(); VeilMatrixSourcePublicNative.nativeRetained = 1
        assertTrue(s.hasRetainedWork())
        assertThrows(IllegalStateException::class.java) { s.closeForOwner() }
        assertEquals(0, VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun actualAdapterUsesNativeIdentityAndErasesCopiedCourierToken() {
        val s = source()
        assertEquals("public-account", s.identity().accountViewRef)
        assertEquals("room-a", s.routes().single().id)
        assertEquals("public-request", s.invitations().single().id)
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastToken).all { it == '\u0000' })
        assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        s.initialize(); assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        s.closeForOwner(); assertEquals(1, VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun profileMetadataMayChangeButTheOriginalAccountCannotRebind() {
        val s = source(); VeilMatrixSourcePublicNative.display = "Updated public name"
        assertEquals("Updated public name", s.identity().displayName)
        VeilMatrixSourcePublicNative.account = "another-account"
        assertThrows(IllegalStateException::class.java) { s.identity() }
    }
    @Test fun wrongThreadAndMismatchedCourierRouteNeverPublishMetadata() {
        val s = source(); val before = VeilMatrixSourcePublicNative.currentCalls
        var failure: Throwable? = null
        Thread { try { s.identity() } catch (e: Throwable) { failure = e } }.apply { start(); join() }
        assertTrue(failure is IllegalStateException); assertEquals(before, VeilMatrixSourcePublicNative.currentCalls)
        VeilMatrixSourcePublicNative.rowSender = "@foreign:example.invalid"
        assertThrows(IllegalStateException::class.java) { s.routes() }
    }
    @Test fun partialSourceAcquisitionKeepsTheSameBorrowAndFirstFailure() {
        VeilMatrixSourcePublicNative.acquireStatus = 16
        var retained: VeilNativeMatrixSource? = null
        val first = assertThrows(VeilNativeMatrixSource.Refused::class.java) { source { retained = it } }
        val s = checkNotNull(retained); assertTrue(s.hasRetainedWork())
        assertSame(first, s.retainedFailure())
        // Same native original now has a checked current observation; no second acquire.
        VeilMatrixSourcePublicNative.acquireStatus = 0
        s.initialize(); assertEquals(1, VeilMatrixSourcePublicNative.acquisitionCalls)
        assertSame(first, s.retainedFailure())
    }
    @Test fun realStoreAdapterCommitsAndDistinguishesAuthenticatedAbsence() {
        val s = source()
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            assertNull(records.state()); records.state(JSONObject().put("version", 1))
            records.operation("public-operation", JSONObject().put("status", "PREPARED"))
        }
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { records ->
            assertEquals(1, records.state()!!.getInt("version"))
            assertEquals(listOf("public-operation"), records.operations())
        }
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastRead).all { it == 0.toByte() })
    }
    @Test fun recordRefusalCannotBecomeAnEmptyStateOrStartNestedNativeWork() {
        val s = source(); VeilMatrixSourcePublicNative.readStatus = 16
        assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() } }
        assertEquals(1, VeilMatrixSourcePublicNative.rollbackCalls)
        assertThrows(IllegalStateException::class.java) { s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { s.identity() } }
        assertEquals(2, VeilMatrixSourcePublicNative.rollbackCalls)
    }
    @Test fun uncertainCommitIsNeverRetriedOrFollowedByRollback() {
        val s = source(); VeilMatrixSourcePublicNative.finishStatus = 16
        assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { it.state(JSONObject()) } }
        assertEquals(1, VeilMatrixSourcePublicNative.finishCalls); assertEquals(0, VeilMatrixSourcePublicNative.rollbackCalls)
        assertTrue(s.hasRetainedWork())
        assertThrows(IllegalStateException::class.java) { s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() } }
        assertEquals(1, VeilMatrixSourcePublicNative.beginCalls)
    }
    @Test fun failedRollbackKeepsTheCallbackPrimaryAndOriginalTransaction() {
        val s = source(); val primary = IllegalArgumentException("PUBLIC callback failure")
        VeilMatrixSourcePublicNative.finishStatus = 16
        assertSame(primary, assertThrows(IllegalArgumentException::class.java) { s.recordStore.transaction<Unit>(VeilMatrixProductBinding.RecordAccess.READ) { throw primary } })
        assertSame(primary, s.retainedFailure()); assertEquals(1, primary.suppressed.size)
        assertTrue(s.hasRetainedWork())
    }
    @Test fun changedRecordSizeFailsClosedAndErasesTheCopiedRecord() {
        val s = source(); VeilMatrixSourcePublicNative.rows["1:normal-product-v1"] = "{}".toByteArray()
        VeilMatrixSourcePublicNative.changeReadSize = true
        assertThrows(IllegalArgumentException::class.java) { s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() } }
        assertEquals(1, VeilMatrixSourcePublicNative.rollbackCalls)
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastRead).all { it == 0.toByte() })
    }
    @Test fun mismatchedPlaintextFrameCannotAcquireAnyNativeMessageOriginal() {
        val s = source(); val id = UUID.randomUUID().toString(); val (command, frame, _) = message(id)
        assertThrows(IllegalArgumentException::class.java) {
            s.prepareMessage(command + ("body" to "Different text"), context("sendMessage"), id, frame) {}
        }
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertFalse(s.hasRetainedWork())
    }
    @Test fun nativePartialMessageCaptureCannotBeReplacedOrLoseItsFrozenInput() {
        val s = source(); val id = UUID.randomUUID().toString(); val (command, frame, _) = message(id)
        VeilMatrixSourcePublicNative.prepareStatus = 16
        assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.prepareMessage(command, context("sendMessage"), id, frame) { fail("not complete") } }
        assertTrue(s.hasRetainedWork())
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastFrame).all { it == 0.toByte() })
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastCommand).all { it == 0.toByte() })
        assertThrows(IllegalStateException::class.java) { s.prepareMessage(command, context("sendMessage"), id, frame) {} }
        assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun nativeMutationOfBorrowedFrameCannotChangeTheRetainedOrCallerFrame() {
        val s = source(); val id = UUID.randomUUID().toString(); val (command, frame, _) = message(id); val expected = frame.copyOf()
        VeilMatrixSourcePublicNative.mutateFrame = true
        assertThrows(IllegalArgumentException::class.java) { s.prepareMessage(command, context("sendMessage"), id, frame) {} }
        assertArrayEquals(expected, frame)
        assertTrue(s.hasRetainedWork()); assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun callbackFailureRetainsTheCapturedNativeOriginalAndExactFirstCause() {
        val s = source(); val primary = IllegalStateException("PUBLIC capture failure")
        assertSame(primary, assertThrows(IllegalStateException::class.java) { s.prepareContact(contact(), context("requestContact")) { throw primary } })
        assertSame(primary, s.retainedFailure()); assertTrue(s.hasRetainedWork())
        assertThrows(IllegalStateException::class.java) { s.prepareContact(contact(), context("requestContact")) {} }
        assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun contactActionsRequireExplicitUniqueKnownDataBeforeAnyCapture() {
        val s = source()
        val before = VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
        val invalid = listOf(emptyArray<String>(), arrayOf("requestContact", "requestContact"),
            arrayOf("unknownContactAction"), Array(6) { "requestContact" })
        for (actions in invalid) {
            VeilMatrixSourcePublicNative.contactActionRows = actions
            assertThrows(IllegalArgumentException::class.java) {
                s.prepareContact(contact(), context("requestContact")) { fail("invalid action captured") }
            }
            assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
            assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
            assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
            assertFalse(s.hasRetainedWork()); assertNull(s.retainedFailure())
            assertEquals(before.keys, VeilMatrixSourcePublicNative.rows.keys)
            before.forEach { (key, value) -> assertArrayEquals(value, VeilMatrixSourcePublicNative.rows[key]) }
        }
        assertEquals(invalid.size, VeilMatrixSourcePublicNative.contactActionReads)
    }
    @Test fun contactActionReadRefusalAfterProjectionPreventsCaptureAndRetainsCause() {
        val s = source()
        VeilMatrixSourcePublicNative.contactActionHook = { VeilMatrixSourcePublicNative.sourceStatus = 16 }
        val failure = assertThrows(VeilNativeMatrixSource.Refused::class.java) {
            s.prepareContact(contact(), context("requestContact")) { fail("late refusal captured") }
        }
        assertEquals(16L, failure.status); assertSame(failure, s.retainedFailure())
        assertEquals(1, VeilMatrixSourcePublicNative.contactActionReads)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.executeCalls)
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
    }
    @Test fun contactActionProjectionIsCopiedAndDoesNotCaptureAnOriginal() {
        val s = source(); val projected = s.contactActions()
        VeilMatrixSourcePublicNative.contactActionRows[0] = "blockContact"
        assertEquals(setOf("requestContact"), projected)
        assertEquals(1, VeilMatrixSourcePublicNative.contactActionReads)
        assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls)
        assertFalse(s.hasRetainedWork())
    }
    @Test fun contactExecutesOnlyItsCapturedRequestOnceAndClosesOnlyAfterTerminalObservation() {
        val s = source(); var captured: VeilNativeMessageBusiness.Contact? = null
        s.prepareContact(contact(), context("requestContact")) { captured = it }
        val original = checkNotNull(captured)
        assertThrows(IllegalArgumentException::class.java) { original.requireRequest(contact()+ ("identifier" to "foreign"), context("requestContact")) }
        original.requireRequest(contact(), context("requestContact")); original.executeOriginal()
        assertThrows(IllegalStateException::class.java) { original.executeOriginal() }
        assertEquals(1, VeilMatrixSourcePublicNative.executeCalls)
        VeilMatrixSourcePublicNative.nativeCompletion = 0
        assertThrows(IllegalStateException::class.java) { original.close() }
        assertEquals(0, VeilMatrixSourcePublicNative.originalCloseCalls)
        VeilMatrixSourcePublicNative.nativeCompletion = 1
        original.close(); assertEquals(1, VeilMatrixSourcePublicNative.originalCloseCalls)
        assertFalse(s.hasRetainedWork())
    }
    @Test fun sessionRecordsAndCommittedOutputAlwaysConsultTheSameNativeOriginal() {
        val s = source(); val id = UUID.randomUUID().toString(); val (command, frame, logical) = message(id)
        var captured: VeilMatrixProductBinding.MessageAuthority? = null
        s.prepareMessage(command, context("sendMessage"), id, frame) { captured = it }
        val original = checkNotNull(captured); assertArrayEquals(byteArrayOf(7, 8), original.sessionRecords())
        val raw = ByteBuffer.allocate(29).put(byteArrayOf(89, 78, 88, 79, 1, 1, 2, 0)).put(logical).putInt(1).put(64).array()
        val output = VeilNativeMessageOutput.decode(raw, raw.size.toLong(), logical, 1)
        VeilMatrixSourcePublicNative.nativeCompletion = 0
        assertThrows(VeilNativeMatrixSource.Refused::class.java) { original.requireCommittedOutput(output) }
        VeilMatrixSourcePublicNative.nativeCompletion = 1
        original.requireCommittedOutput(output); original.close(); output.close()
        assertFalse(s.hasRetainedWork())
    }
    @Test fun normalProjectionAndSearchDeclareReadBeforeTheNativeTransactionBegins() {
        val s=source();val b=VeilMatrixProductBinding.owned(s,s.originalCourier())
        b.projection();assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds)
        VeilMatrixSourcePublicNative.beginKinds.clear()
        b.searchLocalMessages(mapOf("viewRevision" to "0","query" to "PUBLIC","beforeMessageId" to null))
        assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds)
    }
    @Test fun normalMixedLocalNavigationDeclaresWriteThenItsSeparateProjectionIsRead() {
        val s=source();val b=VeilMatrixProductBinding.owned(s,s.originalCourier())
        b.openConversation(mapOf("viewRevision" to "0","conversationId" to "room-a"))
        assertEquals(listOf(4,3),VeilMatrixSourcePublicNative.beginKinds)
    }

    @Test fun explicitReadCannotWriteOrRemoveBeforeAnyNativeMutationCall() {
        for(action in 0..3) {
            VeilMatrixSourcePublicNative.reset();val s=source()
            val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
            assertThrows(IllegalStateException::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {records->
                when(action) {0->records.state(JSONObject());1->records.operation("operation",JSONObject());2->records.history("history",JSONObject());else->records.removeHistory("history")}
            }}
            assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds)
            assertEquals(0,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(0,VeilMatrixSourcePublicNative.recordRemoveAttempts)
            assertEquals(1,VeilMatrixSourcePublicNative.finishCalls);assertEquals(1,VeilMatrixSourcePublicNative.rollbackCalls)
            assertEquals(before.keys,VeilMatrixSourcePublicNative.rows.keys)
            before.forEach {(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
        }
    }
    @Test fun explicitWriteAllowsOneAtomicStateOperationAndHistoryScopeThenPureReadback() {
        val s=source()
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {records->
            assertNull(records.state());records.state(JSONObject().put("state",1))
            records.operation("op",JSONObject().put("operation",2));records.history("history",JSONObject().put("history",3));records.removeHistory("history")
        }
        assertEquals(listOf(4),VeilMatrixSourcePublicNative.beginKinds)
        assertEquals(3,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(1,VeilMatrixSourcePublicNative.recordRemoveAttempts)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {records->
            assertEquals(1,records.state()!!.getInt("state"));assertEquals(2,records.operation("op")!!.getInt("operation"));assertNull(records.history("history"))
        }
        assertEquals(listOf(4,3),VeilMatrixSourcePublicNative.beginKinds);assertEquals(3,VeilMatrixSourcePublicNative.currentRecordKind)
    }
    @Test fun readScopeCannotUpgradeOrNestAWriteTransaction() {
        val s=source()
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {records->
            assertThrows(IllegalStateException::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {it.state(JSONObject())}}
            assertNull(records.state())
        }
        assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds);assertEquals(0,VeilMatrixSourcePublicNative.recordWriteAttempts)
    }
    @Test fun uncertainWriteFinishKeepsItsOriginalModeAndNeverRepeatsFinishBeforeActualEnd() {
        val s=source();VeilMatrixSourcePublicNative.finishStatus=16
        assertThrows(VeilNativeMatrixSource.Refused::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {it.state(JSONObject().put("v",1))}}
        val first=s.retainedFailure();assertNotNull(first)
        assertThrows(IllegalStateException::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {it.state()}}
        assertEquals(listOf(4),VeilMatrixSourcePublicNative.beginKinds);assertEquals(1,VeilMatrixSourcePublicNative.finishCalls)
        VeilMatrixSourcePublicNative.transactionOutcome=2;VeilMatrixSourcePublicNative.finishStatus=0
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {assertNull(it.state())}
        assertEquals(listOf(4,3),VeilMatrixSourcePublicNative.beginKinds);assertSame(first,s.retainedFailure())
        assertEquals(2,VeilMatrixSourcePublicNative.finishCalls);assertEquals(0,VeilMatrixSourcePublicNative.rollbackCalls)
    }
    @Test fun partialNativeBeginKeepsTheSameDeclaredReadScopeUntilAnActualTerminalObservation() {
        val s=source();VeilMatrixSourcePublicNative.beginStatus=16
        assertThrows(VeilNativeMatrixSource.Refused::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {it.state()}}
        val first=s.retainedFailure();assertNotNull(first);assertTrue(s.hasRetainedWork())
        assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds);assertEquals(0,VeilMatrixSourcePublicNative.finishCalls)
        assertThrows(IllegalStateException::class.java) {s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {it.state(JSONObject())}}
        assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds)
        VeilMatrixSourcePublicNative.transactionOutcome=2;VeilMatrixSourcePublicNative.beginStatus=0
        assertFalse(s.hasRetainedWork())
        assertSame(first,s.retainedFailure());assertEquals(0,VeilMatrixSourcePublicNative.finishCalls)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {assertNull(it.state())}
        assertSame(first,s.retainedFailure());assertEquals(listOf(3,3),VeilMatrixSourcePublicNative.beginKinds)
        assertEquals(1,VeilMatrixSourcePublicNative.finishCalls)
    }

    @Test fun readOnlyOutcomeCannotReenterItselfAndRollbackCannotProbeWhileStillExecuting() {
        val s=source();val primary=IllegalArgumentException("PUBLIC callback failure")
        VeilMatrixSourcePublicNative.finishStatus=16
        VeilMatrixSourcePublicNative.finishHook={assertThrows(IllegalStateException::class.java){s.checkCurrent()};assertEquals(0,VeilMatrixSourcePublicNative.outcomeQueries)}
        assertSame(primary,assertThrows(IllegalArgumentException::class.java){s.recordStore.transaction<Unit>(VeilMatrixProductBinding.RecordAccess.WRITE){throw primary}})
        VeilMatrixSourcePublicNative.finishHook=null;VeilMatrixSourcePublicNative.finishStatus=0;VeilMatrixSourcePublicNative.transactionOutcome=2
        VeilMatrixSourcePublicNative.outcomeHook={assertThrows(IllegalStateException::class.java){s.checkCurrent()};assertEquals(1,VeilMatrixSourcePublicNative.outcomeQueries)}
        s.checkCurrent();assertEquals(1,VeilMatrixSourcePublicNative.outcomeQueries);assertSame(primary,s.retainedFailure())
    }
}
