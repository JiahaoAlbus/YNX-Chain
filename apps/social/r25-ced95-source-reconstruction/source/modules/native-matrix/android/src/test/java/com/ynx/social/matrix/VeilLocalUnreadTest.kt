package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
/** Actual Kotlin product/store/current paths with explicit PUBLIC host JNI
 * callbacks. Seeded rows are test data, never enrolled production messages. */
class VeilLocalUnreadTest {
 companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
 private lateinit var source:VeilNativeMatrixSource
 @Before fun reset()=VeilMatrixSourcePublicNative.reset()
 private fun context(action:String,version:String="10")=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to action,"accountViewRef" to "public-account","viewRevision" to version)
 private fun fixture():VeilNativeMessageBusiness {
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  source=VeilNativeMatrixSource.capture(ports) {}
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records->
   records.state(JSONObject().put("version",1).put("account","public-account").put("revision",10).put("active","room-a"))
   fun row(id:String,room:String,direction:String,status:String,seq:Int,body:String) {
    records.operation(id,JSONObject().put("version",1).put("reference",id).put("logicalId",id).put("account","public-account")
     .put("type","message").put("conversationId",room).put("direction",direction).put("status",status).put("sequence",seq)
     .put("body",body).put("replyToMessageId",JSONObject.NULL)
     .put("originalCommand",if(direction=="incoming") JSONObject() else JSONObject().put("type","sendMessage").put("viewRevision","10")
      .put("conversationId",room).put("body",body).put("replyToMessageId",JSONObject.NULL))
     .put("originalContext",if(direction=="incoming") JSONObject() else JSONObject(context("sendMessage"))))
   }
   row("incoming-a1","room-a","incoming","COMMITTED",1,"Unread one")
   row("incoming-a2","room-a","incoming","CLOSED",2,"Unread two")
   row("incoming-unknown","room-a","incoming","UNKNOWN",3,"Not authenticated for display")
   row("outgoing-a4","room-a","outgoing","COMMITTED",4,"Sent text")
   row("incoming-other","room-b","incoming","CLOSED",5,"Other room")
  }
  val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
  return VeilNativeMessageBusiness.owned(ports,binding).also {it.requireStartupProjection()}
 }
 private fun unread(view:Map<String,Any?>):Int = (((view["conversations"] as List<*>).single() as Map<*,*>)["unreadCount"] as Number).toInt()
 private fun mark(business:VeilNativeMessageBusiness,id:String,version:String="10")=business.execute(
  mapOf("type" to "markConversationRead","viewRevision" to version,"conversationId" to "room-a","throughMessageId" to id),context("markConversationRead",version))
 @Test fun historicalUndefinedWatermarkCountsOnlyRealCommittedIncomingAndShowsConfirmedPreview() {
  val business=fixture()
  val view=business.read(context("readSnapshot"))
  assertEquals(2,unread(view))
  System.getProperty("ynx.public.unread.projection")?.let {file:String->java.io.FileOutputStream(file).use {it.write(VeilSocialMessagingCoordinator.json(view).toByteArray(Charsets.UTF_8))}}
  assertEquals("Sent text",((view["conversations"] as List<*>).single() as Map<*,*>)["preview"])
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
 @Test fun openingOrRefreshingAConversationDoesNotPretendItWasRead() {
  val business=fixture()
  val open=business.execute(mapOf("type" to "openConversation","viewRevision" to "10","conversationId" to "room-a"),context("openConversation"))
  assertEquals("snapshot",open["kind"])
  assertEquals(2,unread(open["snapshot"] as Map<String,Any?>))
 }
 @Test fun explicitVisibleThroughWatermarkIsLocalDurableMonotonicAndHasNoNativeOriginal() {
  val business=fixture();val first=mark(business,"incoming-a1")
  assertEquals("snapshot",first["kind"]);assertEquals("read",first["completion"]);assertNull(first["originalOperationRef"])
  assertEquals(1,unread(first["snapshot"] as Map<String,Any?>))
  val second=mark(business,"incoming-a2","11")
  assertEquals(0,unread(second["snapshot"] as Map<String,Any?>))
  assertEquals("12",(second["snapshot"] as Map<*,*>)["viewRevision"])
  val older=mark(business,"incoming-a1","12")
  assertEquals("12",(older["snapshot"] as Map<*,*>)["viewRevision"])
  assertEquals(0,unread(older["snapshot"] as Map<String,Any?>))
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val restoredSource=VeilNativeMatrixSource.capture(ports) {}
  val restoredBinding=VeilMatrixProductBinding.owned(restoredSource,restoredSource.originalCourier())
  val restored=VeilNativeMessageBusiness.owned(ports,restoredBinding)
  restored.requireStartupProjection()
  assertEquals(0,unread(restoredBinding.projection()))
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun normalCoordinatorAcceptsOnlyTheExactNewReadCommandShape() {
  val raw=JSONObject().put("type","markConversationRead").put("viewRevision","10").put("conversationId","room-a").put("throughMessageId","incoming-a2")
  val contextJson=JSONObject(context("markConversationRead")).toString()
  val request=VeilSocialMessagingCoordinator.Request.decode(contextJson,raw.toString())
  assertEquals("markConversationRead",request.command?.get("type"))
  assertThrows(IllegalArgumentException::class.java) {VeilSocialMessagingCoordinator.Request.decode(contextJson,raw.put("extra",true).toString())}
 }

 @Test fun unseenUnknownForeignRoomAndStaleViewCannotAdvanceTheWatermark() {
  val business=fixture();val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  for(id in listOf("missing","incoming-unknown","incoming-other")) assertEquals("STALE_VIEW",mark(business,id)["code"])
  assertEquals("STALE_VIEW",mark(business,"incoming-a2","9")["code"])
  val foreign=business.execute(mapOf("type" to "markConversationRead","viewRevision" to "10","conversationId" to "room-a","throughMessageId" to "incoming-a2"),context("markConversationRead")+("accountViewRef" to "foreign-account"))
  assertEquals("STALE_VIEW",foreign["code"])
  before.forEach {(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
  assertNull(business.retainedFailure());assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
 }
 @Test fun backgroundReadRefreshLeavesThePersistedWatermarkUndefined() {
  val business=fixture();val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  repeat(3) {assertEquals(2,unread(business.read(context("readSnapshot"))))}
  before.forEach {(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
  assertFalse(JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8)).has("readThrough"))
 }
 @Test fun malformedWatermarkIsRefusedRatherThanInventingAReadOrZeroUnread() {
  val business=fixture();val key="1:normal-product-v1"
  val state=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8))
  state.put("readThrough",JSONObject().put("room-a",JSONObject().put("sequence",-1).put("messageId","incoming-a2")))
  VeilMatrixSourcePublicNative.rows[key]=state.toString().toByteArray()
  assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
 }
 @Test fun localReadUnknownFinishNeedsActualEndProofAndNeverRepeatsTheWrite() {
  for(committed in listOf(false,true)) {
   VeilMatrixSourcePublicNative.reset();val business=fixture()
   VeilMatrixSourcePublicNative.failWatermarkFinish=true
   VeilMatrixSourcePublicNative.commitWatermarkBeforeFailure=committed
   val result=mark(business,"incoming-a2")
   assertEquals("error",result["kind"]);assertEquals("OUTCOME_UNKNOWN",result["code"])
   val first=business.retainedFailure();assertNotNull(first)
   val finishes=VeilMatrixSourcePublicNative.finishCalls;val writes=VeilMatrixSourcePublicNative.recordWriteCalls
   assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
   assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls)
   VeilMatrixSourcePublicNative.transactionOutcome=if(committed) 1 else 2
   val actual=business.read(context("readSnapshot"))
   assertEquals("AUTHORIZED",actual["kind"]);assertEquals(if(committed) 0 else 2,unread(actual))
   assertSame(first,business.retainedFailure());assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
   assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
   assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls);assertEquals(0,VeilMatrixSourcePublicNative.rollbackCalls)
  }
 }
 @Test fun previewNeverCutsASurrogateAndPublicProjectionStaysInsideExistingTextBudget() {
  val business=fixture()
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records->
   val target=checkNotNull(records.operation("outgoing-a4"));target.put("body","x".repeat(511)+"\uD83D\uDE00"+"tail");records.operation("outgoing-a4",target)
  }
  val preview=((business.read(context("readSnapshot"))["conversations"] as List<*>).single() as Map<*,*>)["preview"] as String
  assertEquals(511,preview.length);assertFalse(preview.last().isHighSurrogate())
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {records->
   repeat(280) {n->
    val id="bulk-$n";records.operation(id,JSONObject().put("version",1).put("reference",id).put("logicalId",id).put("account","public-account")
     .put("type","message").put("conversationId","room-a").put("direction","incoming").put("status","CLOSED").put("sequence",100+n)
     .put("body","b".repeat(16000)).put("replyToMessageId",JSONObject.NULL).put("originalCommand",JSONObject()).put("originalContext",JSONObject()))
   }
   val state=checkNotNull(records.state());state.put("revision",500);records.state(state)
  }
  val view=business.read(context("readSnapshot"));val messages=view["messages"] as List<*>
  assertTrue(messages.size<250);assertTrue(messages.isNotEmpty())
  assertEquals("bulk-279",(messages.last() as Map<*,*>)["id"])
  val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(business)
  val reply=coordinator.process(VeilSocialMessagingCoordinator.Request.decode(JSONObject(context("readSnapshot","500")).toString()))
  assertEquals("AUTHORIZED",(reply["snapshot"] as Map<*,*>)["kind"])
 }

 @Test fun restoredCursorMustNameTheExactStoredMessageSequenceInItsOwnConversation() {
  for((reference,sequence) in listOf("incoming-other" to 5,"incoming-a1" to 2,"missing-original" to 2)) {
   VeilMatrixSourcePublicNative.reset();val business=fixture()
   val key="1:normal-product-v1"
   val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8))
    .put("readThrough",JSONObject().put("room-a",JSONObject().put("sequence",sequence).put("messageId",reference))).toString().toByteArray()
   VeilMatrixSourcePublicNative.rows[key]=changed
   assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
   assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key]);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
  }
 }
 @Test fun restoredFutureSequenceCannotDeclareCurrentlyUnseenIncomingMessagesRead() {
  val business=fixture();val key="1:normal-product-v1"
  val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8))
   .put("readThrough",JSONObject().put("room-a",JSONObject().put("sequence",9999).put("messageId","incoming-a2"))).toString().toByteArray()
  VeilMatrixSourcePublicNative.rows[key]=changed
  assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
  assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key])
  assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
 @Test fun restoredCursorCannotPointToHiddenUnconfirmedIncomingContent() {
  val business=fixture();val key="1:normal-product-v1"
  val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8))
   .put("readThrough",JSONObject().put("room-a",JSONObject().put("sequence",3).put("messageId","incoming-unknown"))).toString().toByteArray()
  VeilMatrixSourcePublicNative.rows[key]=changed
  assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
  assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key])
 }

 @Test fun visibleUnsentOutgoingCanBeAReadBoundaryWithoutClaimingItWasSent() {
  val business=fixture();val key="2:outgoing-a4"
  val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).put("status","ABORTED").toString().toByteArray()
  VeilMatrixSourcePublicNative.rows[key]=changed
  val marked=mark(business,"outgoing-a4")
  assertEquals("read",marked["completion"]);assertNull(marked["originalOperationRef"])
  assertEquals(0,unread(marked["snapshot"] as Map<String,Any?>))
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val restoredSource=VeilNativeMatrixSource.capture(ports) {}
  val restoredBinding=VeilMatrixProductBinding.owned(restoredSource,restoredSource.originalCourier())
  assertEquals(0,unread(restoredBinding.projection()))
  assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key]);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
 @Test fun futureTargetCannotBePersistedAsANewWatermark() {
  val business=fixture();val key="2:incoming-a1"
  val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).put("sequence",20).toString().toByteArray()
  VeilMatrixSourcePublicNative.rows[key]=changed
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  assertEquals("STALE_VIEW",mark(business,"incoming-a1")["code"])
  before.forEach {(id,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[id])}
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }

 private fun search(business:VeilNativeMessageBusiness,query:String="Unread",cursor:String?=null,version:String="10")=business.execute(
  mapOf("type" to "searchLocalMessages","viewRevision" to version,"query" to query,"beforeMessageId" to cursor),context("searchLocalMessages",version))
 @Test fun searchReadsProtectedMessagesOutsideTheCurrentProjectionWithoutEffects() {
  val business=fixture()
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records->
   val prototype=checkNotNull(records.operation("incoming-a1"))
   repeat(280) {n->
    val id="historical-$n";val saved=JSONObject(prototype.toString()).put("reference",id).put("logicalId",id)
     .put("status","CLOSED").put("sequence",100+n).put("body",if(n==0) "Unique historical needle" else "ordinary text")
    records.operation(id,saved)
   }
   records.state(checkNotNull(records.state()).put("revision",500))
  }
  assertFalse((business.read(context("readSnapshot","500"))["messages"] as List<*>).any {(it as Map<*,*>)["id"]=="historical-0"})
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  val found=search(business,"historical needle",version="500")
  assertEquals("messageSearch",found["kind"]);assertEquals("read",found["completion"]);assertNull(found["originalOperationRef"])
  assertEquals("historical-0",((found["matches"] as List<*>).single() as Map<*,*>)["messageId"])
  assertNull(found["nextBeforeMessageId"])
  System.getProperty("ynx.public.history.fixtures")?.let {prefix->java.io.File(prefix+"SEARCH.json").writeText(VeilSocialMessagingCoordinator.json(mapOf(
   "context" to context("searchLocalMessages","500"),"command" to mapOf("type" to "searchLocalMessages","viewRevision" to "500","query" to "historical needle","beforeMessageId" to null),
   "result" to found)))}
  before.forEach {(id,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[id])}
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun searchExcludesHiddenIncomingAndUnroutedRecordsAndRejectsStaleOrForgedCursor() {
  val business=fixture()
  assertEquals(emptyList<Any>(),search(business,"authenticated")["matches"])
  assertEquals(emptyList<Any>(),search(business,"Other room")["matches"])
  assertEquals("STALE_VIEW",search(business,"Unread",version="9")["code"])
  for(cursor in listOf("missing","incoming-unknown","incoming-other","outgoing-a4"))
   assertEquals("STALE_VIEW",search(business,"Unread",cursor)["code"])
  val command=mapOf("type" to "searchLocalMessages","viewRevision" to "10","query" to "Unread","beforeMessageId" to null)
  assertEquals("STALE_VIEW",business.execute(command,context("searchLocalMessages")+("accountViewRef" to "foreign-account"))["code"])
 }
 @Test fun normalSearchCoordinatorAcceptsAnExactBoundedQueryAndNullableOriginalCursor() {
  val raw=JSONObject().put("type","searchLocalMessages").put("viewRevision","10").put("query","Unread").put("beforeMessageId",JSONObject.NULL)
  val ctx=JSONObject(context("searchLocalMessages")).toString()
  assertEquals("searchLocalMessages",VeilSocialMessagingCoordinator.Request.decode(ctx,raw.toString()).command?.get("type"))
  for(query in listOf(" ","x".repeat(257),"x\nline","\uD800")) {
   assertThrows(IllegalArgumentException::class.java){VeilSocialMessagingCoordinator.Request.decode(ctx,JSONObject(raw.toString()).put("query",query).toString())}
  }
  assertThrows(IllegalArgumentException::class.java){VeilSocialMessagingCoordinator.Request.decode(ctx,JSONObject(raw.toString()).put("extra","x").toString())}
 }

 @Test fun protectedSearchPagesAreBoundedStableAndDoNotSkipEqualSequenceMatches() {
  val business=fixture()
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {records->
   val prototype=checkNotNull(records.operation("incoming-a1"))
   repeat(121) {n->
    val id="page-%03d".format(java.util.Locale.ROOT,n)
    records.operation(id,JSONObject(prototype.toString()).put("reference",id).put("logicalId",id).put("sequence",100+n/2)
     .put("status","CLOSED").put("body","Match "+"x".repeat(505)+"\uD83D\uDE00"+"tail"))
   }
   records.state(checkNotNull(records.state()).put("revision",500))
  }
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  var cursor:String?=null;val ids=mutableListOf<String>();var pages=0
  do {
   val page=search(business,"match",cursor,"500");assertEquals("messageSearch",page["kind"])
   val found=page["matches"] as List<*>;assertTrue(found.size<=50)
   found.forEach {row->val value=row as Map<*,*>;ids.add(value["messageId"] as String)
    val excerpt=value["excerpt"] as String;assertTrue(excerpt.length<=512);assertFalse(excerpt.last().isHighSurrogate())}
   System.getProperty("ynx.public.history.fixtures")?.let {prefix->
    if(pages==0||page["nextBeforeMessageId"]==null)java.io.File(prefix+if(pages==0)"PAGE_FIRST.json" else "PAGE_LAST.json").writeText(VeilSocialMessagingCoordinator.json(mapOf(
     "context" to context("searchLocalMessages","500"),"command" to mapOf("type" to "searchLocalMessages","viewRevision" to "500","query" to "match","beforeMessageId" to cursor),"result" to page)))
   }
   cursor=page["nextBeforeMessageId"] as String?;pages++
   assertTrue(pages<=3)
  } while(cursor!=null)
  assertEquals(3,pages);assertEquals(121,ids.size);assertEquals(121,ids.distinct().size)
  assertEquals("page-120",ids.first());assertEquals(listOf("page-000","page-001"),ids.takeLast(2))
  before.forEach {(id,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[id])}
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
 }
 @Test fun nativeSearchReplyPassesTheRealNormalCoordinatorOutputBoundary() {
  val business=fixture();val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(business)
  val raw=JSONObject().put("type","searchLocalMessages").put("viewRevision","10").put("query","Unread").put("beforeMessageId",JSONObject.NULL)
  val result=coordinator.process(VeilSocialMessagingCoordinator.Request.decode(JSONObject(context("searchLocalMessages")).toString(),raw.toString()))
  val payload=result["result"] as Map<*,*>
  assertEquals("messageSearch",payload["kind"]);assertEquals(2,(payload["matches"] as List<*>).size)
  assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
 @Test fun restoredSearchUsesProtectedRecordsWithoutMarkingReadAndCurrentRefusalCannotLeakThem() {
  fixture()
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val restoredSource=VeilNativeMatrixSource.capture(ports) {}
  val binding=VeilMatrixProductBinding.owned(restoredSource,restoredSource.originalCourier())
  val restored=VeilNativeMessageBusiness.owned(ports,binding);restored.requireStartupProjection()
  assertEquals(2,(search(restored)["matches"] as List<*>).size)
  assertFalse(JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8)).has("readThrough"))
  VeilMatrixSourcePublicNative.sourceStatus=16
  assertEquals("error",search(restored)["kind"])
  assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }

 private fun stored(business:VeilNativeMessageBusiness,id:String="incoming-a1",version:String="10",room:String="room-a")=business.execute(
  mapOf("type" to "viewStoredMessage","viewRevision" to version,"conversationId" to room,"messageId" to id),context("viewStoredMessage",version))
 private fun history(business:VeilNativeMessageBusiness,body:String="ordinary text") {
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records->
   val prototype=checkNotNull(records.operation("incoming-a1"))
   repeat(280) {n->
    val id="older-$n";records.operation(id,JSONObject(prototype.toString()).put("reference",id).put("logicalId",id)
     .put("status","CLOSED").put("sequence",100+n).put("body",if(n==0) "Located original" else body))
   }
   records.state(checkNotNull(records.state()).put("revision",500))
  }
 }
 @Test fun storedOriginalOutsideTheNewestProjectionCanBeOpenedWithoutMarkingRead() {
  val business=fixture();history(business)
  val opened=stored(business,"older-0","500")
  assertEquals("snapshot",opened["kind"]);assertEquals("read",opened["completion"]);assertNull(opened["originalOperationRef"])
  val view=opened["snapshot"] as Map<String,Any?>
  System.getProperty("ynx.public.history.fixtures")?.let {prefix->java.io.File(prefix+"WINDOW.json").writeText(VeilSocialMessagingCoordinator.json(mapOf(
   "context" to context("viewStoredMessage","500"),"command" to mapOf("type" to "viewStoredMessage","viewRevision" to "500","conversationId" to "room-a","messageId" to "older-0"),
   "result" to opened)))}
  assertEquals("older-0",((view["messages"] as List<*>).last() as Map<*,*>)["id"])
  val window=view["messageWindow"] as Map<*,*>;assertEquals("anchored",window["mode"]);assertEquals("older-0",window["anchorMessageId"])
  assertEquals(282,unread(view));assertEquals("STALE_VIEW",mark(business,"incoming-a2","501")["code"])
  assertFalse(JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8)).has("readThrough"))
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
 @Test fun historyWindowSurvivesRestoringTheSourceAndExplicitOpenReturnsToLatest() {
  val business=fixture();history(business);assertEquals("snapshot",stored(business,"older-0","500")["kind"])
  val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  val restoredSource=VeilNativeMatrixSource.capture(ports) {};val restoredBinding=VeilMatrixProductBinding.owned(restoredSource,restoredSource.originalCourier())
  val restored=VeilNativeMessageBusiness.owned(ports,restoredBinding);restored.requireStartupProjection()
  val restoredView=restored.read(context("readSnapshot","501"))
  assertEquals("anchored",(restoredView["messageWindow"] as Map<*,*>)["mode"])
  assertEquals("older-0",((restoredView["messages"] as List<*>).last() as Map<*,*>)["id"])
  val opened=restored.execute(mapOf("type" to "openConversation","viewRevision" to "501","conversationId" to "room-a"),context("openConversation","501"))
  val latest=opened["snapshot"] as Map<*,*>;val window=latest["messageWindow"] as Map<*,*>
  assertEquals("latest",window["mode"]);assertNull(window["anchorMessageId"]);assertEquals(true,window["hasEarlier"])
  assertEquals("older-279",((latest["messages"] as List<*>).last() as Map<*,*>)["id"])
 }
 @Test fun storedMessageRequestUsesTheNormalExactCommandShapeAndRefusesHiddenForeignOrFutureTargets() {
  val business=fixture();val raw=JSONObject().put("type","viewStoredMessage").put("viewRevision","10").put("conversationId","room-a").put("messageId","incoming-a1")
  val ctx=JSONObject(context("viewStoredMessage")).toString()
  assertEquals("viewStoredMessage",VeilSocialMessagingCoordinator.Request.decode(ctx,raw.toString()).command?.get("type"))
  assertThrows(IllegalArgumentException::class.java){VeilSocialMessagingCoordinator.Request.decode(ctx,raw.put("extra","x").toString())}
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  for(id in listOf("missing","incoming-unknown","incoming-other"))assertEquals("STALE_VIEW",stored(business,id)["code"])
  assertEquals("STALE_VIEW",stored(business,version="9")["code"])
  before.forEach {(key,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[key])}
 }

 @Test fun largeAnchoredHistoryRespectsThePublicBudgetAndStillIncludesTheExactTarget() {
  val business=fixture();history(business,"x".repeat(16000))
  val opened=stored(business,"older-200","500");assertEquals("snapshot",opened["kind"])
  val view=opened["snapshot"] as Map<*,*>;val messages=view["messages"] as List<*>
  assertTrue(messages.size<200);assertTrue(messages.isNotEmpty());assertEquals("older-200",(messages.last() as Map<*,*>)["id"])
  assertEquals(true,(view["messageWindow"] as Map<*,*>)["hasEarlier"])
  val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(business)
  assertEquals("AUTHORIZED",(coordinator.process(VeilSocialMessagingCoordinator.Request.decode(JSONObject(context("readSnapshot","501")).toString()))["snapshot"] as Map<*,*>)["kind"])
 }
 @Test fun restoredAnchorMustBindTheSameAccountConversationVisibleOriginalAndSequence() {
  for(id in listOf("missing","incoming-other","incoming-unknown")) {
   VeilMatrixSourcePublicNative.reset();val business=fixture();val key="1:normal-product-v1"
   val changed=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows[key]),Charsets.UTF_8)).put("messageAnchor",id).toString().toByteArray()
   VeilMatrixSourcePublicNative.rows[key]=changed
   assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
   assertArrayEquals(changed,VeilMatrixSourcePublicNative.rows[key])
   assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
  }
 }
 @Test fun futureOriginalAndForeignAccountCannotBeSelectedAndSameAnchorIsIdempotent() {
  val business=fixture();val key="2:incoming-a1"
  val saved=checkNotNull(VeilMatrixSourcePublicNative.rows[key]);VeilMatrixSourcePublicNative.rows[key]=JSONObject(String(saved,Charsets.UTF_8)).put("sequence",20).toString().toByteArray()
  val before=VeilMatrixSourcePublicNative.rows.mapValues {it.value.copyOf()}
  assertEquals("STALE_VIEW",stored(business)["code"])
  val command=mapOf("type" to "viewStoredMessage","viewRevision" to "10","conversationId" to "room-a","messageId" to "incoming-a2")
  assertEquals("STALE_VIEW",business.execute(command,context("viewStoredMessage")+("accountViewRef" to "foreign-account"))["code"])
  before.forEach {(id,value)->assertArrayEquals(value,VeilMatrixSourcePublicNative.rows[id])}
  VeilMatrixSourcePublicNative.rows[key]=saved
  val opened=stored(business);assertEquals("11",(opened["snapshot"] as Map<*,*>)["viewRevision"])
  val writes=VeilMatrixSourcePublicNative.recordWriteCalls
  val again=stored(business,version="11");assertEquals("11",(again["snapshot"] as Map<*,*>)["viewRevision"])
  assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
 }
 @Test fun navigationUnknownFinishUsesOnlyTheActualOriginalTransactionEndAndNeverWritesAgain() {
  for(committed in listOf(false,true)) {
   VeilMatrixSourcePublicNative.reset();val business=fixture();VeilMatrixSourcePublicNative.failNavigationFinish=true
   VeilMatrixSourcePublicNative.commitWatermarkBeforeFailure=committed
   assertEquals("OUTCOME_UNKNOWN",stored(business)["code"])
   val first=business.retainedFailure();assertNotNull(first)
   val writes=VeilMatrixSourcePublicNative.recordWriteCalls;val finishes=VeilMatrixSourcePublicNative.finishCalls
   assertNotEquals("AUTHORIZED",business.read(context("readSnapshot"))["kind"])
   assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls)
   VeilMatrixSourcePublicNative.transactionOutcome=if(committed) 1 else 2
   val restored=business.read(context("readSnapshot"));assertEquals("AUTHORIZED",restored["kind"])
   assertEquals(if(committed) "anchored" else "latest",(restored["messageWindow"] as Map<*,*>)["mode"])
   assertSame(first,business.retainedFailure());assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
   assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
   assertEquals(0,VeilMatrixSourcePublicNative.rollbackCalls)
  }
 }
 @Test fun initialNormalReadKeepsNullableContextAndNoActiveConversationInMapAndJson() {
  val business=fixture();source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {records->records.state(checkNotNull(records.state()).put("active",JSONObject.NULL))}
  val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(business)
  val context=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "readSnapshot","accountViewRef" to null,"viewRevision" to null)
  val reply=coordinator.process(VeilSocialMessagingCoordinator.Request.decode(VeilSocialMessagingCoordinator.json(context)))
  val nativeContext=reply["context"] as Map<*,*>;assertTrue(nativeContext.containsKey("accountViewRef"));assertNull(nativeContext["accountViewRef"])
  val view=reply["snapshot"] as Map<*,*>;assertTrue(view.containsKey("activeConversationId"));assertNull(view["activeConversationId"])
  val wire=JSONObject(VeilSocialMessagingCoordinator.json(reply));assertTrue(wire.getJSONObject("context").has("viewRevision"));assertTrue(wire.getJSONObject("context").isNull("viewRevision"))
  assertTrue(wire.getJSONObject("snapshot").has("activeConversationId"));assertTrue(wire.getJSONObject("snapshot").isNull("activeConversationId"))
  System.getProperty("ynx.public.nullable.snapshot")?.let {path->java.io.File(path).writeText(wire.toString())}
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.nativeExecuteCalls)
 }
}
