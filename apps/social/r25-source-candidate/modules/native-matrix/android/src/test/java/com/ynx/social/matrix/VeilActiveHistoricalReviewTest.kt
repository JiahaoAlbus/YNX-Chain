package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
/** PUBLIC JNI doubles only. Actual normal Kotlin review caller, no native grant. */
class VeilActiveHistoricalReviewTest {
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

 @Test fun retainedUnknownUsesHistoricalReadWithoutReexecutingOrReleasingCustody(){
  val(business,source,_)=setup("CLOSED")
  VeilMatrixSourcePublicNative.executeStatus=16
  val sent=business.execute(mapOf("type" to "requestContact","viewRevision" to "5","identifier" to "public-peer"),
    mapOf("callId" to 3,"epoch" to 2,"action" to "requestContact","accountViewRef" to "public-account","viewRevision" to "5"))
  assertEquals(sent.toString(),"pending",sent["kind"]);assertEquals("unknown",sent["disposition"])
  val active=checkNotNull(sent["originalOperationRef"] as? String)
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
  VeilMatrixSourcePublicNative.sourceStatus=16;VeilMatrixSourcePublicNative.terminalObservation=1
  val before=VeilMatrixSourcePublicNative.currentCalls;val closes=VeilMatrixSourcePublicNative.originalCloseCalls
  val reviewed=business.execute(mapOf("type" to "reviewRecovery","originalOperationRef" to active),
    mapOf("callId" to 4,"epoch" to 2,"action" to "reviewRecovery","accountViewRef" to "public-account","viewRevision" to "5"))
  assertEquals("originalReview",reviewed["kind"]);assertEquals("unresolved",reviewed["resolution"])
  assertEquals(active,VeilMatrixSourcePublicNative.observedReference)
  assertEquals(before,VeilMatrixSourcePublicNative.currentCalls);assertEquals(closes,VeilMatrixSourcePublicNative.originalCloseCalls)
  assertEquals(1,VeilMatrixSourcePublicNative.executeCalls);assertTrue(business.hasRetainedWork())
  val retry=business.execute(mapOf("type" to "requestContact","viewRevision" to "5","identifier" to "public-peer"),
    mapOf("callId" to 5,"epoch" to 2,"action" to "requestContact","accountViewRef" to "public-account","viewRevision" to "5"))
  assertEquals("REVIEW_REQUIRED",retry["code"]);assertEquals(1,VeilMatrixSourcePublicNative.executeCalls)
 }
}
