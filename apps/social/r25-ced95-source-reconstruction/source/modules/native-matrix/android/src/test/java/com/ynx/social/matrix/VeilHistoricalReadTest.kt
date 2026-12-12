package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
/** PUBLIC JNI doubles only. Actual normal Kotlin review caller, no native grant. */
class VeilHistoricalReadTest {
 companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
 private val ref="public-saved-original"
 private fun setup(status:String):Triple<VeilNativeMessageBusiness,VeilNativeMatrixSource,VeilMatrixProductBinding> {
  VeilMatrixSourcePublicNative.reset();VeilMatrixSourcePublicNative.historicalReads=0
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val source=VeilNativeMatrixSource.capture(ports) {}
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE){records ->
   records.state(JSONObject().put("version",1).put("account","public-account").put("revision",5).put("active",JSONObject.NULL))
   records.operation(ref,JSONObject().put("version",1).put("reference",ref).put("account","public-account").put("type","contact").put("status",status).put("sequence",1)
    .put("originalCommand",JSONObject().put("type","requestContact").put("viewRevision","1").put("identifier","public-peer"))
    .put("originalContext",JSONObject().put("callId",1).put("epoch",1).put("action","requestContact").put("accountViewRef","public-account").put("viewRevision","1")))
  }
  val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
  val business=VeilNativeMessageBusiness.owned(ports,binding);business.requireStartupProjection()
  return Triple(business,source,binding)
 }
 private fun review(business:VeilNativeMessageBusiness,account:String="public-account")=business.execute(
  mapOf("type" to "reviewRecovery","originalOperationRef" to ref),
  mapOf("callId" to 2,"epoch" to 2,"action" to "reviewRecovery","accountViewRef" to account,"viewRevision" to "5"))
 @Test fun stickyCurrentDoesNotHideTerminalOrClearFirstOrUnlockSending(){
  val(business,source,_)=setup("COMMITTED")
  VeilMatrixSourcePublicNative.sourceStatus=16
  val first=try{source.checkCurrent();error("must refuse")}catch(t:Throwable){t}
  VeilMatrixSourcePublicNative.terminalObservation=1
  val oldCurrent=VeilMatrixSourcePublicNative.currentCalls;val oldFinish=VeilMatrixSourcePublicNative.finishCalls
  val rows=VeilMatrixSourcePublicNative.rows.mapValues{it.value.copyOf()}
  assertEquals("confirmed",review(business)["resolution"])
  assertEquals(1,VeilMatrixSourcePublicNative.historicalReads);assertEquals(1,VeilMatrixSourcePublicNative.terminalQueries)
  assertSame(first,source.retainedFailure());assertEquals(oldCurrent,VeilMatrixSourcePublicNative.currentCalls)
  assertEquals(oldFinish,VeilMatrixSourcePublicNative.finishCalls)
  rows.forEach{(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
  assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastRead).all{it==0.toByte()})
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.executeCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  try{source.checkCurrent();fail("ordinary gate changed")}catch(_:VeilNativeMatrixSource.Refused){}
  val send=business.execute(mapOf("type" to "requestContact","viewRevision" to "5","identifier" to "public-peer"),
    mapOf("callId" to 3,"epoch" to 2,"action" to "requestContact","accountViewRef" to "public-account","viewRevision" to "5"))
  assertEquals("OUTCOME_UNKNOWN",send["code"]);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
 }
 @Test fun nativeCommitWithoutBusinessCommitStaysUnknown(){
  val(business,_,_)=setup("UNKNOWN");VeilMatrixSourcePublicNative.sourceStatus=16;VeilMatrixSourcePublicNative.terminalObservation=1
  assertEquals("unresolved",review(business)["resolution"])
 }
 @Test fun actualReadOrTerminalRefusalDoesNotBecomeSuccess(){
  val(business,_,_)=setup("COMMITTED");VeilMatrixSourcePublicNative.sourceStatus=16;VeilMatrixSourcePublicNative.terminalObservation=-16
  assertEquals("unresolved",review(business)["resolution"])
  VeilMatrixSourcePublicNative.readStatus=21
  assertEquals("REVIEW_REQUIRED",review(business)["code"])
  assertEquals(1,VeilMatrixSourcePublicNative.terminalQueries)
 }
 @Test fun foreignAccountNeverQueriesNativeTerminal(){
  val(business,_,_)=setup("COMMITTED");VeilMatrixSourcePublicNative.terminalObservation=1
  assertEquals("STALE_VIEW",review(business,"foreign")["code"])
  assertEquals(0,VeilMatrixSourcePublicNative.terminalQueries)
 }
}
