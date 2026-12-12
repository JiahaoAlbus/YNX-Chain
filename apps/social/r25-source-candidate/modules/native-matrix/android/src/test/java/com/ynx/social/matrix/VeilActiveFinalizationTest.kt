package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
/** Actual Kotlin normal consumer with explicit PUBLIC host JNI callbacks;
 * not an enrolled Native/Android source or installed/service acceptance. */
class VeilActiveFinalizationTest {
 companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
 @Before fun reset() = VeilMatrixSourcePublicNative.reset()
 private fun context(action:String, version:String="0") = mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to action,"accountViewRef" to "public-account","viewRevision" to version)
 private lateinit var lastPorts:VeilNativeProductPorts
 private lateinit var lastSource:VeilNativeMatrixSource
 private lateinit var lastBinding:VeilMatrixProductBinding
 private fun active():VeilNativeMessageBusiness {
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val source=VeilNativeMatrixSource.capture(ports) {}
  val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
  lastPorts=ports;lastSource=source;lastBinding=binding
  return VeilNativeMessageBusiness.owned(ports,binding).also { it.requireStartupProjection() }
 }
 @Test fun sameLiveContactCanRecoverOnlyAfterActualSafeFinalAbortWithoutAnotherExecuteOrClose() {
  val business=active()
  VeilMatrixSourcePublicNative.executeStatus=16
  val attempted=business.execute(mapOf("type" to "requestContact","viewRevision" to "0","identifier" to "public-peer"),context("requestContact"))
  assertEquals("pending",attempted["kind"])
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  VeilMatrixSourcePublicNative.terminalObservation=2
  val result=business.read(context("readSnapshot"))
  assertEquals("AUTHORIZED",result["kind"])
  assertTrue((result["actions"] as List<*>).contains("requestContact"))
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  assertEquals(1,VeilMatrixSourcePublicNative.prepareCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  val original=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:public-contact-original"]),Charsets.UTF_8))
  assertEquals("ABORTED",original.getString("status"))
 }

 private fun failContact(business:VeilNativeMessageBusiness) {
  VeilMatrixSourcePublicNative.executeStatus=16
  assertEquals("pending",business.execute(mapOf("type" to "requestContact","viewRevision" to "0","identifier" to "public-peer"),context("requestContact"))["kind"])
 }
 @Test fun finalizedAbortEndsOnlyLiveHoldAndPreservesEveryFirstCauseBeforeExplicitNextRequest() {
  val business=active();failContact(business)
  val first=business.retainedFailure();assertNotNull(first)
  val sourceCause=lastSource.retainedFailure();val bindingCause=lastBinding.retainedCloseFailure()
  VeilMatrixSourcePublicNative.terminalObservation=2
  val restored=business.read(context("readSnapshot"))
  assertEquals("AUTHORIZED",restored["kind"])
  assertSame(first,business.retainedFailure());assertSame(sourceCause,lastSource.retainedFailure());assertSame(bindingCause,lastBinding.retainedCloseFailure())
  assertFalse(lastSource.hasRetainedWork());assertFalse(lastBinding.hasRetainedWork());assertFalse(business.hasRetainedWork())
  VeilMatrixSourcePublicNative.executeStatus=0;VeilMatrixSourcePublicNative.pendingReference="public-next-contact"
  val version=restored["viewRevision"] as String
  val result=business.execute(mapOf("type" to "requestContact","viewRevision" to version,"identifier" to "new-public-peer"),context("requestContact",version))
  assertEquals("confirmed",result["completion"])
  assertEquals("public-next-contact",result["originalOperationRef"])
  assertSame(first,business.retainedFailure())
 }
 @Test fun pendingUnknownOrRefusedTerminalNeverReleasesOrReexecutesActiveOriginal() {
  val business=active();failContact(business);val first=business.retainedFailure()
  for(observation in listOf(0,3,-16)) {
   VeilMatrixSourcePublicNative.terminalObservation=observation
   assertEquals("RECOVERY_REQUIRED",business.read(context("readSnapshot"))["kind"])
   assertSame(first,business.retainedFailure());assertTrue(lastSource.hasRetainedWork())
  }
  assertEquals(1,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun finalizedCommitCanReleaseAnActivePostCommitFailureWithoutClosingNativeAgain() {
  val business=active();VeilMatrixSourcePublicNative.blockCurrentWhenCommitted=true
  assertEquals("pending",business.execute(mapOf("type" to "requestContact","viewRevision" to "0","identifier" to "public-peer"),context("requestContact"))["kind"])
  val first=business.retainedFailure();assertNotNull(first)
  val key="2:public-contact-original"
  assertEquals("COMMITTED",JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).getString("status"))
  VeilMatrixSourcePublicNative.blockCurrentWhenCommitted=false;VeilMatrixSourcePublicNative.terminalObservation=1
  assertEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
  assertEquals("CLOSED",JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).getString("status"))
  assertSame(first,business.retainedFailure());assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
 }
 @Test fun uncertainLocalBookkeepingFinishDoesNotDropActiveCustodyOrFinishAgain() {
  val business=active();failContact(business);val first=business.retainedFailure()
  VeilMatrixSourcePublicNative.terminalObservation=2
  VeilMatrixSourcePublicNative.terminalHook={VeilMatrixSourcePublicNative.finishStatus=16}
  assertEquals("RECOVERY_REQUIRED",business.read(context("readSnapshot"))["kind"])
  val finishes=VeilMatrixSourcePublicNative.finishCalls
  business.read(context("readSnapshot"))
  assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls);assertTrue(lastSource.hasRetainedWork())
  assertSame(first,business.retainedFailure());assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun nativePortsAckCannotRunOutsideThePrivateSourceFinalizationScope() {
  active()
  assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,null,0,"public-account","public-ref",1)}
  assertEquals(0,VeilMatrixSourcePublicNative.terminalQueries)
  assertEquals(0,VeilMatrixSourcePublicNative.nativeRetireCalls)
 }
 @Test fun normalMessageNativeHoldIsLocallyReleasedAfterSafeFinalAbortWithNoSecondNativeEffect() {
  val business=active()
  val result=business.execute(mapOf("type" to "sendMessage","viewRevision" to "0","conversationId" to "room-a","body" to "Unsent active text","replyToMessageId" to null),context("sendMessage"))
  assertEquals("pending",result["kind"])
  val reference=result["originalOperationRef"] as String
  assertTrue(lastPorts.hasRetainedMessages());val first=business.retainedFailure();assertNotNull(first)
  val calls=VeilMatrixSourcePublicNative.nativeExecuteCalls;assertEquals(2,calls)
  val frame=checkNotNull(VeilMatrixSourcePublicNative.lastNativeFrame)
  assertTrue(frame.any {it!=0.toByte()})
  VeilMatrixSourcePublicNative.terminalObservation=2
  val restored=business.read(context("readSnapshot"))
  assertEquals("AUTHORIZED",restored["kind"])
  assertFalse(lastPorts.hasRetainedMessages());assertFalse(lastSource.hasRetainedWork())
  assertSame(first,business.retainedFailure());assertTrue(frame.all {it==0.toByte()})
  assertEquals(calls,VeilMatrixSourcePublicNative.nativeExecuteCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeRetireCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  assertEquals("ABORTED",JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:$reference"]),Charsets.UTF_8)).getString("status"))
 }

 private fun messageAuthority(id:java.util.UUID):Pair<VeilMatrixProductBinding.MessageAuthority,ByteArray> {
  val logical=java.nio.ByteBuffer.allocate(16).putLong(id.mostSignificantBits).putLong(id.leastSignificantBits).array()
  val frame=com.ynx.social.veil.VeilMessageFrame.send(logical,VeilProductMessageContent.encode("Public source text",null))
  var result:VeilMatrixProductBinding.MessageAuthority?=null
  lastSource.prepareMessage(mapOf("type" to "sendMessage","viewRevision" to "0","conversationId" to "room-a","body" to "Public source text","replyToMessageId" to null),context("sendMessage"),id.toString(),frame) {result=it}
  return Pair(checkNotNull(result),frame)
 }
 @Test fun localNativeAckRequiresExactSourcePortsEpochReferenceDirectionAndAccount() {
  active();val id=java.util.UUID.randomUUID();val(authority,frame)=messageAuthority(id)
  lastPorts.openMessageSession(byteArrayOf(7,8));val epoch=lastPorts.currentMessageEpoch()
  val operation=lastPorts.acquire(epoch,frame);val input=checkNotNull(operation.input)
  assertTrue(lastPorts.hasRetainedMessages())
  val foreign=VeilNativeProductPorts();foreign.acceptDeviceRecords(byteArrayOf(1),true)
  foreign.openMessageSession(byteArrayOf(7,8));val foreignEpoch=foreign.currentMessageEpoch()
  val foreignOriginal=foreign.acquire(foreignEpoch,frame)
  VeilMatrixSourcePublicNative.terminalObservation=2
  val calls=VeilMatrixSourcePublicNative.nativeExecuteCalls
  assertTrue(lastSource.withFinalizedLocalOriginal(authority,"public-account",id.toString()) {
   assertThrows(IllegalStateException::class.java) {lastSource.withFinalizedLocalOriginal(authority,"public-account",id.toString()) {true}}
   assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"foreign-account",id.toString(),1)}
   assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"public-account","foreign-ref",1)}
   assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"public-account",id.toString(),2)}
   assertThrows(IllegalArgumentException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch+1,"public-account",id.toString(),1)}
   assertThrows(IllegalStateException::class.java) {foreign.acknowledgeFinalizedLocal(lastSource,foreignOriginal,epoch,"public-account",id.toString(),1)}
   assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,foreignOriginal,epoch,"public-account",id.toString(),1)}
   assertTrue(lastPorts.hasRetainedMessages());assertTrue(foreign.hasRetainedMessages());assertTrue(input.any {it!=0.toByte()})
   lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"public-account",id.toString(),1)
   lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"public-account",id.toString(),1)
   true
  })
  assertFalse(lastPorts.hasRetainedMessages());assertTrue(foreign.hasRetainedMessages())
  assertTrue(input.all {it==0.toByte()});assertTrue(checkNotNull(foreignOriginal.input).any {it!=0.toByte()})
  assertEquals(calls,VeilMatrixSourcePublicNative.nativeExecuteCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeRetireCalls)
  assertThrows(IllegalStateException::class.java) {lastPorts.acknowledgeFinalizedLocal(lastSource,operation,epoch,"public-account",id.toString(),1)}
 }
 @Test fun courierPreparedOrUnknownCannotBeDroppedByEvenACommittedFinalizationScope() {
  active();val id=java.util.UUID.randomUUID();val(authority,_)=messageAuthority(id)
  val logical=java.nio.ByteBuffer.allocate(16).putLong(id.mostSignificantBits).putLong(id.leastSignificantBits).array()
  val raw=java.nio.ByteBuffer.allocate(29).put(byteArrayOf(89,78,88,79,1,1,2,0)).put(logical).putInt(1).put(64).array()
  val output=VeilNativeMessageOutput.decode(raw,raw.size.toLong(),logical,1)
  val courier=lastSource.originalCourier()
  val guard=object:VeilMatrixCiphertextHttpTransport.Guard {
   override fun checkCurrent()=lastSource.checkCurrent()
   override fun persistOriginal(snapshot:VeilMatrixCiphertextHttpTransport.Snapshot) {}
  }
  val original=courier.capture(output,"!public:example.invalid","@public:example.invalid",id.toString(),guard)
  output.close()
  assertThrows(IllegalStateException::class.java) {original.acknowledgeFinalizedLocal(lastSource,"public-account",id.toString())}
  VeilMatrixSourcePublicNative.terminalObservation=1
  assertFalse(lastSource.withFinalizedLocalOriginal(authority,"public-account",id.toString()) {
   assertThrows(IllegalStateException::class.java) {original.acknowledgeFinalizedLocal(lastSource,"public-account",id.toString())}
   false
  })
  assertTrue(courier.hasRetainedWork());assertTrue(lastSource.hasRetainedWork())
  assertEquals(0,VeilMatrixSourcePublicNative.nativeRetireCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun revokedOrForeignAccountSourceCannotReadAFinalProofOrReleaseActiveOriginal() {
  val business=active();failContact(business);val first=business.retainedFailure()
  VeilMatrixSourcePublicNative.terminalObservation=2
  VeilMatrixSourcePublicNative.account="foreign-account"
  val queried=VeilMatrixSourcePublicNative.terminalQueries
  assertEquals("RECOVERY_REQUIRED",business.read(context("readSnapshot"))["kind"])
  assertEquals(queried,VeilMatrixSourcePublicNative.terminalQueries)
  assertSame(first,business.retainedFailure());assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }

 @Test fun normalReviewCanRequestTheRequiredFreshReadWhileKeepingAllOriginalCustodyReadonly() {
  val business=active();failContact(business);val first=business.retainedFailure()
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  VeilMatrixSourcePublicNative.terminalObservation=2
  val reviewed=business.execute(mapOf("type" to "reviewRecovery","originalOperationRef" to "public-contact-original"),context("reviewRecovery"))
  assertEquals("originalReview",reviewed["kind"]);assertEquals("aborted",reviewed["resolution"]);assertEquals("new-draft",reviewed["nextStep"])
  assertTrue(lastSource.hasRetainedWork());assertTrue(business.hasRetainedWork())
  before.forEach {(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
  assertSame(first,business.retainedFailure());assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  assertEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
  assertFalse(business.hasRetainedWork());assertSame(first,business.retainedFailure())
 }

 @Test fun savedMessageBodyMismatchCannotReleaseTheActualFrameOrOriginal() {
  val business=active()
  val result=business.execute(mapOf("type" to "sendMessage","viewRevision" to "0","conversationId" to "room-a","body" to "Original body","replyToMessageId" to null),context("sendMessage"))
  val reference=result["originalOperationRef"] as String
  val key="2:$reference"
  val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).put("body","Changed saved body").toString().toByteArray()
  VeilMatrixSourcePublicNative.rows[key]=changed
  VeilMatrixSourcePublicNative.terminalObservation=2
  assertEquals("RECOVERY_REQUIRED",business.read(context("readSnapshot"))["kind"])
  assertTrue(lastPorts.hasRetainedMessages());assertTrue(lastSource.hasRetainedWork())
  assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key])
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeRetireCalls)
 }

 @Test fun exactSavedRecordChangedDuringFinalQueryCannotBeAcknowledgedLocally() {
  val business=active();failContact(business);val first=business.retainedFailure()
  val key="2:public-contact-original"
  VeilMatrixSourcePublicNative.terminalObservation=2
  VeilMatrixSourcePublicNative.terminalHook={
   val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).put("originalFirstCause","concurrent preserved cause")
   VeilMatrixSourcePublicNative.rows[key]=changed.toString().toByteArray()
  }
  assertEquals("RECOVERY_REQUIRED",business.read(context("readSnapshot"))["kind"])
  assertTrue(lastSource.hasRetainedWork());assertTrue(business.hasRetainedWork());assertSame(first,business.retainedFailure())
  val saved=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8))
  assertEquals("UNKNOWN",saved.getString("status"));assertEquals("concurrent preserved cause",saved.getString("originalFirstCause"))
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
}
