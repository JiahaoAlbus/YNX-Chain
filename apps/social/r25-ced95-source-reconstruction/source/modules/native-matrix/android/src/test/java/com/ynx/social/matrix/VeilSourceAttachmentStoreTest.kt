package com.ynx.social.matrix

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

/** Actual new recordStore + attachment owner + courier paths with the existing
 * PUBLIC JNI/interceptor controls. No real grants, AEAD success, OS or restart
 * proof. These tests inspect ordering, byte identity and UNKNOWN non-replay. */
class VeilSourceAttachmentStoreTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    private class Fixture {
        val id = "e34107ba-47f3-4788-9a82-8d030c29238c"
        val wire = ByteArray(96) { (it * 17).toByte() }
        val context = mapOf<String, Any?>("callId" to 1, "epoch" to 3, "action" to "sendAttachment", "accountViewRef" to "public-account", "viewRevision" to "5")
        val command = mapOf<String, Any?>("type" to "sendAttachment", "viewRevision" to "5", "conversationId" to "room-a", "selectionReference" to id, "caption" to "PUBLIC caption")
        val source: VeilNativeMatrixSource
        val route: VeilMatrixProductBinding.Route
        val courier: VeilMatrixCiphertextHttpTransport
        val owner: VeilSourceAttachmentStore
        val requests = mutableListOf<String>()
        var responseLost = false
        var failGetClose = false
        var getCloses = 0
        var beforeNetwork: (() -> Unit)? = null
        val phases = mutableListOf<String>()
        init {
            VeilMatrixSourcePublicNative.reset()
            val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), true)
            source = VeilNativeMatrixSource.capture(ports) {}
            route = source.routes().single()
            courier = VeilMatrixCiphertextHttpTransport.control("https://qa.invalid/", "PUBLIC-token".toCharArray(),
                OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
                    .addInterceptor(Interceptor { chain ->
                        val request = chain.request(); requests.add(request.method); beforeNetwork?.invoke()
                        assertNull(request.url.query)
                        val response = if (request.method == "POST") {
                            assertEquals("UPLOAD_ATTEMPTED", meta().getString("phase"))
                            assertTrue(checkNotNull(request.body).isOneShot())
                            val sent = Buffer(); request.body!!.writeTo(sent); assertArrayEquals(wire, sent.readByteArray())
                            if (responseLost) throw IOException("PUBLIC response lost")
                            "{\"content_uri\":\"mxc://qa.invalid/PUBLIC_media\"}".toByteArray()
                        } else wire
                        val responseBody = if (request.method == "GET" && failGetClose) {
                            val source = object : okio.ForwardingSource(Buffer().write(response)) {
                                override fun close() { getCloses++; super.close(); throw IOException("PUBLIC attachment close") }
                            }.buffer()
                            object : okhttp3.ResponseBody() { override fun contentType(): okhttp3.MediaType? = null; override fun contentLength()=response.size.toLong(); override fun source()=source }
                        } else response.toResponseBody()
                        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC")
                            .body(responseBody).build()
                    }).build())
            owner = VeilSourceAttachmentStore(source, source.recordStore, courier, null)
            VeilSourceAttachmentContent.Descriptor(id, route.roomId, route.localSender, route.remoteSender,
                "PUBLIC-file.bin", "application/octet-stream", "", 40, wire.size, "2".repeat(64), VeilSourceAttachmentContent.hash(wire), ByteArray(32) { 7 }).use { descriptor ->
                source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                    records.state(JSONObject().put("version", 1).put("account", "public-account").put("revision", 5).put("active", route.id))
                    records.history(key("meta"), JSONObject().put("version", 1).put("id", id).put("account", "public-account")
                        .put("conversation", route.id).put("view", "5").put("epoch", 3).put("phase", "SELECTED")
                        .put("descriptor", descriptor.encoded(false)).put("chunks", 1))
                    records.history(key("0"), JSONObject().put("bytes", VeilSourceAttachmentContent.base64(wire)))
                }
            }
        }
        fun key(part: String) = "attachment-v5:$id:$part"
        fun meta(): JSONObject = source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { checkNotNull(it.history(key("meta"))) }
        fun edit(block: (JSONObject) -> Unit) = source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val value = checkNotNull(records.history(key("meta"))); block(value); records.history(key("meta"), value)
        }
        fun prepare(command: Map<String, Any?> = this.command, context: Map<String, Any?> = this.context) = owner.prepare(command, context, route)
        fun upload(prepared: VeilSourceAttachmentStore.Prepared, capture: (VeilMatrixCiphertextHttpTransport.AttachmentOriginal) -> Unit = {}) =
            owner.upload(prepared, "public-account", route, { phases.add(it.phase.name) }, capture)
    }
    private fun fails(block: () -> Unit): Throwable {
        try { block() } catch (failure: Throwable) { return failure }
        throw AssertionError("Expected refusal")
    }
    @Test fun prepareReadsExactSealedBytesWithoutNetworkAndErasesBorrowOnClose() {
        val f = Fixture(); val prepared = f.prepare()
        assertArrayEquals(f.wire, prepared.wire); assertEquals(f.id, prepared.descriptor.id); assertTrue(f.requests.isEmpty())
        prepared.close(); assertArrayEquals(ByteArray(f.wire.size), prepared.wire)
        assertEquals("SELECTED", f.meta().getString("phase"))
    }
    @Test fun wrongAccountEpochViewOrSelectionCannotClaimOrUpload() {
        val f = Fixture()
        for (context in listOf(f.context + ("accountViewRef" to "OTHER"), f.context + ("epoch" to 4), f.context + ("viewRevision" to "6")))
            fails { f.prepare(context = context) }
        fails { f.prepare(command = f.command + ("selectionReference" to "e34107ba-47f3-4788-9a82-8d030c29238d")) }
        assertTrue(f.requests.isEmpty()); assertEquals("SELECTED", f.meta().getString("phase"))
    }
    @Test fun chunkTamperIsRejectedBeforeCaptureOrNetwork() {
        val f = Fixture()
        f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { it.history(f.key("0"), JSONObject().put("bytes", VeilSourceAttachmentContent.base64(ByteArray(96)))) }
        fails { f.prepare() }; assertTrue(f.requests.isEmpty()); assertEquals("SELECTED", f.meta().getString("phase"))
    }
    @Test fun uploadPersistsBeforePostAndReadbackUsesSameCiphertextOriginal() {
        val f = Fixture(); var original: VeilMatrixCiphertextHttpTransport.AttachmentOriginal? = null
        f.prepare().use { prepared ->
            f.upload(prepared) { original = it }.use { descriptor -> assertEquals("mxc://qa.invalid/PUBLIC_media", descriptor.media) }
        }
        assertEquals(listOf("POST", "GET"), f.requests)
        assertEquals(listOf("UPLOAD_ATTEMPTED", "MEDIA_OBSERVED", "MEDIA_OBSERVED"), f.phases)
        fails { original!!.upload() }; fails { f.prepare() }
        assertEquals(listOf("POST", "GET"), f.requests)
        // PUBLIC callback control only, never proof of Native commit.
        original!!.retireAfterNativeCommit {}; f.courier.close()
    }
    @Test fun responseLossRetainsUnknownAndNewConsumerCannotRepeatPost() {
        val f = Fixture(); f.responseLost = true
        f.prepare().use { prepared ->
            var original: VeilMatrixCiphertextHttpTransport.AttachmentOriginal? = null
            fails { f.upload(prepared) { original = it } }
            assertEquals("UNKNOWN", f.meta().getString("phase")); fails { original!!.upload() }
            fails { f.upload(prepared) }
        }
        val reconstructed = VeilSourceAttachmentStore(f.source, f.source.recordStore, f.courier, null)
        fails { reconstructed.prepare(f.command, f.context, f.route) }
        assertEquals(listOf("POST"), f.requests); assertTrue(f.courier.hasRetainedWork())
    }
    @Test fun changedSelectionAfterPrepareRefusesClaimBeforeNetwork() {
        val f = Fixture(); f.prepare().use { prepared ->
            f.edit { it.put("view", "OTHER") }; fails { f.upload(prepared) }
        }
        assertTrue(f.requests.isEmpty()); assertEquals("SELECTED", f.meta().getString("phase"))
    }
    @Test fun uncertainProtectedClaimNeverPostsOrFinishesAgain() {
        val f = Fixture(); val prepared = f.prepare(); VeilMatrixSourcePublicNative.finishStatus = 16
        fails { f.upload(prepared) }; val finishes = VeilMatrixSourcePublicNative.finishCalls
        fails { f.upload(prepared) }; assertEquals(finishes, VeilMatrixSourcePublicNative.finishCalls)
        assertTrue(f.requests.isEmpty()); assertNotNull(f.source.retainedFailure()); prepared.close()
    }
    private fun messageFrame(f: Fixture, caption: String = "PUBLIC caption", room: String = f.route.roomId): ByteArray {
        val id = java.util.UUID.fromString(f.id)
        val logical = java.nio.ByteBuffer.allocate(16).putLong(id.mostSignificantBits).putLong(id.leastSignificantBits).array()
        VeilSourceAttachmentContent.Descriptor(f.id, room, f.route.localSender, f.route.remoteSender,
            "PUBLIC-file.bin", "application/octet-stream", "mxc://qa.invalid/PUBLIC_media", 40, f.wire.size,
            "2".repeat(64), VeilSourceAttachmentContent.hash(f.wire), ByteArray(32) { 7 }).use { descriptor ->
            val content = VeilSourceAttachmentContent.message(caption, descriptor)
            try { return com.ynx.social.veil.VeilMessageFrame.send(logical, content) }
            finally { content.fill(0); logical.fill(0) }
        }
    }
    @Test fun normalSourcePreservesAttachmentCommandInsteadOfConvertingItToText() {
        val f = Fixture(); val frame = messageFrame(f)
        var authority: VeilMatrixProductBinding.MessageAuthority? = null
        f.source.prepareMessage(f.command, f.context, f.id, frame) { authority = it }
        assertNotNull(authority); assertEquals(1, VeilMatrixSourcePublicNative.prepareCalls)
        // JNI borrowed command buffers are deliberately erased on return.
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.lastCommand).all { it == 0.toByte() })
        authority!!.requireRequest(f.command, f.context)
        fails { authority!!.requireRequest(f.command + ("type" to "sendMessage"), f.context) }
        frame.fill(0)
    }
    @Test fun captionOrRoomSwapIsRejectedByRealNormalSourceBeforeNativeCapture() {
        for (other in listOf(false, true)) {
            val f = Fixture(); val frame = if (other) messageFrame(f, room = "!OTHER:relay") else messageFrame(f, caption = "OTHER caption")
            fails { f.source.prepareMessage(f.command, f.context, f.id, frame) { fail("Not captured") } }
            assertEquals(0, VeilMatrixSourcePublicNative.prepareCalls); frame.fill(0)
        }
    }

    @Test fun incomingOpenCloseFailureDoesNotCacheOrReachViewer() {
        val f=Fixture();val id="e34107ba-47f3-4788-9a82-8d030c29239a";f.failGetClose=true
        val descriptor=VeilSourceAttachmentContent.Descriptor(id,f.route.roomId,f.route.remoteSender,f.route.localSender,"PUBLIC-file.bin","application/octet-stream","mxc://qa.invalid/PUBLIC_media",40,f.wire.size,"2".repeat(64),VeilSourceAttachmentContent.hash(f.wire),ByteArray(32){7})
        descriptor.use {
            val saved=JSONObject().put("account","public-account").put("conversationId",f.route.id).put("type","message").put("status","CLOSED").put("logicalId",id).put("direction","incoming").put("attachmentDescriptor",it.encoded())
            val error=fails {f.owner.open(saved,"public-account",f.route,id)}
            assertEquals("PUBLIC attachment close",error.cause?.message);assertEquals(listOf("GET"),f.requests);assertEquals(1,f.getCloses)
            val cached=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){records->records.history("attachment-v5:$id:meta")};assertNull(cached)
        }
    }
    @Test fun sameSourceCourierDebtAppearsInLocalCleanupAndParentRemainsBlocked() {
        val f=Fixture();val original=f.source.originalCourier();var calls=0;var closes=0
        val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).addInterceptor(Interceptor{chain->
            calls++;val request=chain.request();val bytes=f.wire;val source=object:okio.ForwardingSource(Buffer().write(bytes)){override fun close(){closes++;throw IOException("PUBLIC exact source close")}}.buffer()
            val body=object:okhttp3.ResponseBody(){override fun contentType():okhttp3.MediaType?=null;override fun contentLength()=bytes.size.toLong();override fun source()=source};Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build()
        }).build()
        // Test-only interceptor injection: keep the Source's SAME courier object.
        original.javaClass.getDeclaredField("http").apply{isAccessible=true}.set(original,client)
        val nativeBefore=VeilMatrixSourcePublicNative.closeCalls
        val error=fails{original.downloadAttachment("mxc://qa.invalid/PUBLIC_media",VeilSourceAttachmentContent.hash(f.wire),f.wire.size,{f.source.checkCurrent()})};assertEquals("PUBLIC exact source close",error.cause?.message)
        val retained=original.hasRetainedWork();val localWork=f.source.javaClass.getDeclaredMethod("localCleanupWork").apply{isAccessible=true}.invoke(f.source) as Boolean
        val blocked=f.source.hasWorkBlockingOwnerClose();val close=runCatching{f.source.closeForOwner()};val nativeAfter=VeilMatrixSourcePublicNative.closeCalls
        println("PUBLIC sameSource retained=$retained localWork=$localWork blocked=$blocked parentCloseSucceeded=${close.isSuccess} nativeCloseDelta=${nativeAfter-nativeBefore}")
        assertTrue(retained);assertTrue(localWork);assertTrue(blocked);assertTrue(close.isFailure);assertEquals(nativeBefore,nativeAfter)
        fails{original.downloadAttachment("mxc://qa.invalid/PUBLIC_media",VeilSourceAttachmentContent.hash(f.wire),f.wire.size,{f.source.checkCurrent()})};assertEquals(1,calls);assertEquals(1,closes)
    }
    @Test fun androidMalformedStoredCursorDoesNotEnterSyncOnPublicJniSource() {
        for(value in listOf<Any>(7,true,JSONObject.NULL)) {
            val f=Fixture();f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE){r->val state=checkNotNull(r.state());state.put("syncCursor",value);r.state(state)}
            val before=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){r->checkNotNull(r.state()).toString()};val courier=f.source.originalCourier();var requests=0
            val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).addInterceptor(Interceptor{chain->requests++;Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body("{}".toByteArray().toResponseBody()).build()}).build();courier.javaClass.getDeclaredField("http").apply{isAccessible=true}.set(courier,client)
            val binding=VeilMatrixProductBinding.owned(f.source,courier);runCatching{binding.nextIncoming{fail("no Native operation")}};val after=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){r->checkNotNull(r.state()).toString()}
            println("PUBLIC_JNI stored cursor=$value requests=$requests stateSame=${before==after}");assertEquals(0,requests);assertEquals(before,after)
        }
    }

    @Test fun androidMalformedSyncEventTypeKeepsPublicJniSourceState() {
        for(value in listOf<Any>(7,true,JSONObject.NULL)) {
            val f=Fixture();val before=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){r->checkNotNull(r.state()).toString()};val courier=f.source.originalCourier();var requests=0;var captures=0
            val payload=JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject().put("join",JSONObject().put(f.route.roomId,JSONObject().put("timeline",JSONObject().put("events",org.json.JSONArray().put(JSONObject().put("type",value))))))).toString()
            val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).addInterceptor(Interceptor{chain->requests++;Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(payload.toByteArray().toResponseBody()).build()}).build();courier.javaClass.getDeclaredField("http").apply{isAccessible=true}.set(courier,client)
            val binding=VeilMatrixProductBinding.owned(f.source,courier);val error=runCatching{binding.nextIncoming{captures++}}.exceptionOrNull();val after=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){r->checkNotNull(r.state()).toString()};assertNotNull(error);assertEquals(1,requests);assertEquals(0,captures);assertEquals(before,after);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls);println("PUBLIC_JNI event type=$value requests=$requests stateSame=${before==after}")
        }
    }

    @Test fun publicJniGapSelectedDuringSyncIsNotOverwritten() {
        val f=Fixture();val courier=f.source.originalCourier();var requests=0;var selected=""
        val client=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).addInterceptor(Interceptor{chain->requests++;f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE){r->val state=checkNotNull(r.state());val rooms=org.json.JSONArray().put(JSONObject().put("room",f.route.roomId).put("previous","PUBLIC-previous").put("from","PUBLIC-previous").put("anchor",JSONObject.NULL).put("head",JSONObject.NULL).put("connected",false));state.put("syncGap",JSONObject().put("id","PUBLIC-other").put("since",JSONObject.NULL).put("next","PUBLIC-other-next").put("tail",org.json.JSONArray()).put("rooms",rooms).put("segments",0));selected=state.toString();r.state(state)};val response=JSONObject().put("next_batch","PUBLIC-new").put("rooms",JSONObject()).toString();Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(response.toByteArray().toResponseBody()).build()}).build();courier.javaClass.getDeclaredField("http").apply{isAccessible=true}.set(courier,client)
        val binding=VeilMatrixProductBinding.owned(f.source,courier);val failure=runCatching{binding.nextIncoming{fail("no Native operation")}}.exceptionOrNull();val after=f.source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ){r->checkNotNull(r.state()).toString()};println("PUBLIC_JNI_GAP_RACE requests=$requests selectedSame=${selected==after} failure=${failure?.message}");assertNotNull(failure);assertEquals(selected,after);assertFalse(JSONObject(after).has("syncCursor"));assertEquals(1,requests);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

}
