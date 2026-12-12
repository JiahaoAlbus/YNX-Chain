package com.ynx.social.matrix
import org.junit.Assert.*
import org.junit.Test
/** Normal cold read with PUBLIC original Source/Native boundaries only. */
class VeilColdSavedOriginalReadTest {
 @Test fun coldSavedUnknownPublishesReviewBeforeAnyIncomingWork(){
  val f=CourierHistoryFixture();VeilMatrixSourcePublicNative.terminalObservation=3
  val result=f.business.read(mapOf("callId" to 3,"epoch" to 1,"action" to "readSnapshot","accountViewRef" to "public-account","viewRevision" to "5"))
  assertEquals("AUTHORIZED",result["kind"])
  val rows=result["recoveries"] as List<*>;assertEquals(1,rows.size);assertEquals(f.reference,(rows.single() as Map<*,*>)["originalOperationRef"])
  assertTrue((result["actions"] as List<*>).contains("reviewRecovery"));assertFalse((result["actions"] as List<*>).contains("sendMessage"))
  assertTrue(f.requests.isEmpty());assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals("UNKNOWN",f.row().getString("status"))
 }
}
