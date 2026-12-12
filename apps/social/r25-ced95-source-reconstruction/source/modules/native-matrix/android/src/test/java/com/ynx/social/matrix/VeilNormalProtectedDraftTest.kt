package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
/** Actual normal worker/Business/Binding draft methods, PUBLIC Source/JNI only.
 * No real device authorization, disk/App restart or new native provider. */
class VeilNormalProtectedDraftTest {
 companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
 private class Fixture {
  val source:VeilNativeMatrixSource
  val business:VeilNativeMessageBusiness
  val coordinator=VeilSocialMessagingCoordinator()
  var sequence=0
  init {
   VeilMatrixSourcePublicNative.reset();val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
   source=VeilNativeMatrixSource.capture(ports) {}
   source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE){it.state(JSONObject().put("version",1).put("account","public-account").put("revision",5).put("active","room-a"))}
   business=VeilNativeMessageBusiness.owned(ports,VeilMatrixProductBinding.owned(source,source.originalCourier()))
   business.requireStartupProjection();coordinator.attach(business)
  }
  fun command(save:Boolean=false,revision:String="0",body:String="PUBLIC saved draft",account:String="public-account"):Map<*,*> {
   val type=if(save)"saveDraft"else"loadDraft"
   val context=mapOf("callId" to ++sequence,"epoch" to 1,"action" to type,"accountViewRef" to account,"viewRevision" to "5")
   val command=mutableMapOf<String,Any?>("type" to type,"viewRevision" to "5","conversationId" to "room-a")
   if(save){command["draftRevision"]=revision;command["body"]=body;command["replyToMessageId"]=null}
   val request=VeilSocialMessagingCoordinator.Request.decode(VeilSocialMessagingCoordinator.json(context),VeilSocialMessagingCoordinator.json(command))
   return coordinator.process(request)["result"] as Map<*,*>
  }
 }
 @Test fun normalWorkerLoadsAndSavesExistingProtectedDraftWithoutPreparingMessage(){
  val f=Fixture();val empty=f.command();assertEquals("draft",empty["kind"]);assertEquals("0",empty["draftRevision"]);assertEquals("",empty["body"])
  val saved=f.command(true);assertEquals("stored",saved["completion"]);assertEquals("1",saved["draftRevision"]);assertEquals("PUBLIC saved draft",saved["body"]);assertNull(saved["originalOperationRef"])
  val restored=f.command();assertEquals("read",restored["completion"]);assertEquals(saved["body"],restored["body"]);assertEquals("1",restored["draftRevision"])
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.executeCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
  assertTrue(VeilMatrixSourcePublicNative.beginKinds.contains(3));assertTrue(VeilMatrixSourcePublicNative.beginKinds.contains(4))
 }
 @Test fun oldDraftRevisionCannotOverwriteNewProtectedText(){
  val f=Fixture();f.command(true);val result=f.command(true,"0","PUBLIC stale");assertEquals("STALE_VIEW",result["code"])
  assertEquals("PUBLIC saved draft",f.command()["body"]);assertEquals("1",f.command()["draftRevision"])
 }
 @Test fun emptyDraftIsStoredExplicitlyWithoutSendingOrCreatingAnOriginal(){
  val f=Fixture();val result=f.command(true,body="");assertEquals("stored",result["completion"]);assertEquals("",result["body"]);assertEquals("1",result["draftRevision"])
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertTrue(VeilMatrixSourcePublicNative.rows.keys.none{it.startsWith("2:")})
 }
 @Test fun anotherAccountCannotReadOrWriteDraft(){
  val f=Fixture();val writes=VeilMatrixSourcePublicNative.recordWriteCalls
  assertEquals("STALE_VIEW",f.command(account="public-foreign")["code"])
  assertEquals("STALE_VIEW",f.command(true,account="public-foreign")["code"]);assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
 }
 @Test fun uncertainWriteDoesNotFinishAgainOrRepeatTheSave(){
  val f=Fixture();VeilMatrixSourcePublicNative.finishStatus=16
  val result=f.command(true);assertEquals("OUTCOME_UNKNOWN",result["code"])
  val finishes=VeilMatrixSourcePublicNative.finishCalls;val writes=VeilMatrixSourcePublicNative.recordWriteCalls
  assertEquals("REVIEW_REQUIRED",f.command(true)["code"]);assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls);assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.rollbackCalls);assertNotNull(f.source.retainedFailure())
 }
}
