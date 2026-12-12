package com.ynx.social.matrix
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.MediaType.Companion.toMediaType
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64
/** Actual normal Kotlin callers with PUBLIC JNI and HTTP observations only.
 * No network, genuine SDK grant, private keys or two-client chat acceptance. */
internal class CourierHistoryFixture {
 companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
 val reference="00000000-0000-4000-8000-000000000001"
 val cipher="PUBLIC opaque ciphertext".toByteArray()
 val digest=MessageDigest.getInstance("SHA-256").digest(cipher).joinToString(""){"%02x".format(it.toInt() and 255)}
 val requests=mutableListOf<Request>()
 var status=200
 var onGet:(()->Unit)?=null
 var changeEvent:((JSONObject)->Unit)?=null
 val courier:VeilMatrixCiphertextHttpTransport
 val ports:VeilNativeProductPorts
 val source:VeilNativeMatrixSource
 val binding:VeilMatrixProductBinding
 val business:VeilNativeMessageBusiness
 init {
  VeilMatrixSourcePublicNative.reset()
  ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),true)
  source=VeilNativeMatrixSource.capture(ports) {}
  source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE){records ->
   records.state(JSONObject().put("version",1).put("account","public-account").put("revision",5).put("active",JSONObject.NULL))
   records.operation(reference,saved())
  }
  courier=source.originalCourier()
  val http=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
   .addInterceptor(Interceptor{chain ->
    val request=chain.request();requests.add(request)
    assertEquals("GET",request.method);assertEquals("https",request.url.scheme);assertEquals("example.invalid",request.url.host)
    assertEquals("Bearer PUBLIC_FIXTURE_ONLY",request.header("Authorization"));assertNull(request.body)
    onGet?.invoke();val value=event();changeEvent?.invoke(value)
    Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("PUBLIC")
     .body(value.toString().toResponseBody("application/json".toMediaType())).build()
   }).build()
  // Test-only transport seam: preserve the SAME Source-owned courier/token.
  courier.javaClass.getDeclaredField("http").also{it.isAccessible=true}.set(courier,http)
  binding=VeilMatrixProductBinding.owned(source,courier)
  business=VeilNativeMessageBusiness.owned(ports,binding);business.requireStartupProjection()
 }
 fun saved()=JSONObject().put("version",1).put("reference",reference).put("account","public-account")
  .put("type","message").put("status","UNKNOWN").put("sequence",1).put("logicalId",reference)
  .put("conversationId","room-a").put("roomId","!public:example.invalid").put("sender","@public:example.invalid")
  .put("direction","outgoing").put("body","PUBLIC draft").put("replyToMessageId",JSONObject.NULL)
  .put("originalCommand",JSONObject().put("type","sendMessage").put("viewRevision","5").put("conversationId","room-a").put("body","PUBLIC draft").put("replyToMessageId",JSONObject.NULL))
  .put("originalContext",JSONObject().put("callId",1).put("epoch",1).put("action","sendMessage").put("accountViewRef","public-account").put("viewRevision","5"))
  .put("ciphertext",Base64.getEncoder().encodeToString(cipher)).put("ciphertextType",2)
  .put("ciphertextSha256",digest).put("ciphertextBytes",cipher.size).put("media","mxc://example.invalid/opaque")
  .put("transportPhase","UNKNOWN").put("eventId","${'$'}PUBLIC-existing")
 fun event()=JSONObject().put("event_id","${'$'}PUBLIC-existing").put("type",VeilMatrixCiphertextHttpTransport.EVENT)
  .put("room_id","!public:example.invalid").put("sender","@public:example.invalid")
  .put("content",JSONObject().put("version",2).put("suite",VeilMatrixCiphertextHttpTransport.SUITE).put("sender_message_id",reference)
   .put("ciphertext_type",2).put("ciphertext",JSONObject().put("url","mxc://example.invalid/opaque").put("sha256",digest).put("size",cipher.size)))
 fun row()=JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["2:$reference"]),Charsets.UTF_8))
 fun mutate(block:(JSONObject)->Unit){val value=row();block(value);VeilMatrixSourcePublicNative.rows["2:$reference"]=value.toString().toByteArray()}
 fun context()=mapOf<String,Any?>("callId" to 2,"epoch" to 2,"action" to "reviewRecovery","accountViewRef" to "public-account","viewRevision" to "5")
 fun review()=business.execute(mapOf("type" to "reviewRecovery","originalOperationRef" to reference),context())
 fun finalized(){VeilMatrixSourcePublicNative.terminalObservation=1;VeilMatrixSourcePublicNative.sourceStatus=16;try{source.checkCurrent();error("must retain source failure")}catch(_:VeilNativeMatrixSource.Refused){}}
}
class VeilHistoricalEventReadTest {
 @Test fun expiredOldSendStaysExpiredWhileNewExactGETLeavesItsOwnerUnchanged(){
  val f=CourierHistoryFixture()
  val guard=object:VeilMatrixCiphertextHttpTransport.Guard{
   override fun checkCurrent()=f.source.checkCurrent()
   override fun persistOriginal(snapshot:VeilMatrixCiphertextHttpTransport.Snapshot){fail("historical GET wrote old journal")}
  }
  // PUBLIC RAM-lifetime seam only, not a Native original/provider/grant.
  val old=f.courier.Original(f.reference,"!public:example.invalid","@public:example.invalid",f.reference,2,f.cipher.copyOf(),guard,System.nanoTime()-1)
  fun set(name:String,value:Any){old.javaClass.getDeclaredField(name).also{it.isAccessible=true}.set(old,value)}
  set("phase",VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN);set("media","mxc://example.invalid/opaque");set("eventId","${'$'}PUBLIC-existing")
  val first=java.io.IOException("PUBLIC previous response lost");set("failure",first)
  @Suppress("UNCHECKED_CAST")
  val owners=f.courier.javaClass.getDeclaredField("owned").also{it.isAccessible=true}.get(f.courier) as MutableMap<VeilMatrixCiphertextHttpTransport.Original,Boolean>
  owners[old]=true
  val before=old.snapshot()
  try{old.readback();fail("old deadline was renewed")}catch(e:IllegalStateException){assertEquals("VEIL_MATRIX_ORIGINAL_DEADLINE",e.message)}
  assertTrue(f.requests.isEmpty());f.finalized();val sourceFirst=f.source.retainedFailure()
  val result=f.review();assertEquals("present",result["eventObservation"]);assertEquals("unresolved",result["resolution"])
  assertEquals(before,old.snapshot());assertSame(first,old.retainedFailure());assertSame(sourceFirst,f.source.retainedFailure())
  assertTrue(f.courier.hasRetainedWork());assertEquals(1,f.requests.size)
 }
 @Test fun coordinatorCannotTurnPresenceIntoCompletionOrPeerReceipt(){
  for(change in listOf(mapOf("resolution" to "confirmed","nextStep" to "none"),mapOf("eventObservation" to "delivered"),mapOf("eventObservation" to "read"))){
   val coordinator=VeilSocialMessagingCoordinator()
   coordinator.attach(object:VeilSocialMessagingCoordinator.Business{
    override fun read(context:Map<String,Any?>)=emptyMap<String,Any?>()
    override fun execute(command:Map<String,Any?>,context:Map<String,Any?>)=mapOf("kind" to "originalReview","originalOperationRef" to "PUBLIC-reference","resolution" to "unresolved","nextStep" to "review-only","eventObservation" to "present")+change
    override fun requireDeliveryCurrent(){fail("unexpected cached delivery")}
    override fun hasRetainedWork()=false
   })
   val context="""{"callId":1,"epoch":1,"action":"reviewRecovery","accountViewRef":"PUBLIC-account","viewRevision":"1"}"""
   val command="""{"type":"reviewRecovery","originalOperationRef":"PUBLIC-reference"}"""
   try{coordinator.process(VeilSocialMessagingCoordinator.Request.decode(context,command));fail("false settlement escaped coordinator")}catch(e:IllegalArgumentException){assertEquals("VEIL_PRODUCT_EVENT_OBSERVATION_NOT_AUTHORITY",e.message)}
  }
 }
 @Test fun actualCoordinatorSerializesPresenceAsUnresolvedData(){
  val f=CourierHistoryFixture();f.finalized();val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(f.business)
  val command=mapOf<String,Any?>("type" to "reviewRecovery","originalOperationRef" to f.reference)
  val request=VeilSocialMessagingCoordinator.Request.decode(VeilSocialMessagingCoordinator.json(f.context()),VeilSocialMessagingCoordinator.json(command))
  val reply=coordinator.process(request);val result=reply["result"] as Map<*,*>
  assertEquals("present",result["eventObservation"]);assertEquals("unresolved",result["resolution"]);assertEquals("review-only",result["nextStep"])
  assertEquals(1,f.requests.size);assertEquals("UNKNOWN",f.row().getString("status"));assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun exactSavedEventIsOnlyPresenceNeverSettlementOrAWrite(){
  val f=CourierHistoryFixture();f.finalized()
  val old=VeilMatrixSourcePublicNative.rows.mapValues{it.value.copyOf()};val writes=VeilMatrixSourcePublicNative.recordWriteCalls
  val result=f.review();assertEquals("originalReview",result["kind"]);assertEquals("present",result["eventObservation"])
  assertEquals("unresolved",result["resolution"]);assertEquals("review-only",result["nextStep"])
  assertEquals(1,f.requests.size);assertEquals("${'$'}PUBLIC-existing",f.requests.single().url.pathSegments.last())
  old.forEach{(k,v)->assertArrayEquals(v,VeilMatrixSourcePublicNative.rows[k])};assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteCalls)
  assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);assertEquals(0,VeilMatrixSourcePublicNative.executeCalls);assertEquals(0,VeilMatrixSourcePublicNative.originalCloseCalls)
 }
 @Test fun absentEventIdOrNonfinalNativeNeverSearchesOrSends(){
  for(mode in 0..2){val f=CourierHistoryFixture();f.finalized();when(mode){0->f.mutate{it.put("eventId",JSONObject.NULL)};1->VeilMatrixSourcePublicNative.terminalObservation=0;else->VeilMatrixSourcePublicNative.terminalObservation=-16}
   assertEquals("unresolved",f.review()["resolution"]);assertTrue(f.requests.isEmpty())}
 }
 @Test fun wrongSenderContentOrEventNeverProducesPresence(){
  for(mode in 0..3){val f=CourierHistoryFixture();f.finalized();f.changeEvent={event->when(mode){0->event.put("sender","@foreign:example.invalid");1->event.put("event_id","${'$'}FOREIGN");2->event.put("room_id","!foreign:example.invalid");else->event.getJSONObject("content").getJSONObject("ciphertext").put("sha256","0".repeat(64))}}
   val result=f.review();assertEquals("unresolved",result["resolution"]);assertFalse(result.containsKey("eventObservation"));assertEquals(1,f.requests.size);assertEquals("UNKNOWN",f.row().getString("status"))}
 }
 @Test fun lateNativeRefusalOrChangedProtectedRowDoesNotPublishPresence(){
  for(mode in 0..1){val f=CourierHistoryFixture();f.finalized();f.onGet={if(mode==0)VeilMatrixSourcePublicNative.terminalObservation=-16 else f.mutate{it.put("body","PUBLIC changed original")}}
   val result=f.review();assertEquals("unresolved",result["resolution"]);assertFalse(result.containsKey("eventObservation"));assertNotNull(f.binding.firstSavedReviewFailure(f.reference));assertEquals(1,f.requests.size)}
 }
 @Test fun expiredCredentialDoesNotRefreshOrRetryAndKeepsFirst(){
  val f=CourierHistoryFixture();f.finalized();f.status=401
  val result=f.review();assertEquals("unresolved",result["resolution"]);assertFalse(result.containsKey("eventObservation"));assertEquals(1,f.requests.size)
  val first=f.binding.firstSavedReviewFailure(f.reference);assertNotNull(first)
  VeilMatrixSourcePublicNative.terminalObservation=-16;f.review();assertSame(first,f.binding.firstSavedReviewFailure(f.reference));assertEquals(1,f.requests.size)
 }
 @Test fun storedCipherOrCourierRebindingRefusesBeforeHTTP(){
  for(mode in 0..1){val f=CourierHistoryFixture();f.finalized();f.mutate{if(mode==0)it.put("ciphertextSha256","0".repeat(64))else it.put("sender","@foreign:example.invalid")}
   val result=f.review();assertEquals("unresolved",result["resolution"]);assertFalse(result.containsKey("eventObservation"));assertTrue(f.requests.isEmpty())}
 }
}
