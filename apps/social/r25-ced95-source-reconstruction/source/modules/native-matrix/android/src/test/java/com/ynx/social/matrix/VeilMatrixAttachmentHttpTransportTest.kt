package com.ynx.social.matrix

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.security.MessageDigest

/** PUBLIC interceptor controls of the real courier. Not an AEAD, Native
 * authorization, real upload/download or two-client acceptance claim. */
class VeilMatrixAttachmentHttpTransportTest {
    private val wire = ByteArray(97) { (it * 7).toByte() }
    private val id = "00000000-0000-4000-8000-000000000091"
    private val locator = "mxc://peer.invalid/attachment91"
    private class Guard : VeilMatrixCiphertextHttpTransport.AttachmentGuard {
        val saved = mutableListOf<VeilMatrixCiphertextHttpTransport.AttachmentSnapshot>()
        var stopped = false
        var cause: Throwable? = null
        override fun checkCurrent() { check(!stopped) { "PUBLIC source stopped" } }
        override fun persistOriginal(snapshot: VeilMatrixCiphertextHttpTransport.AttachmentSnapshot) {
            saved.add(snapshot)
            cause?.let { throw it }
        }
    }
    private fun digest(value: ByteArray) = MessageDigest.getInstance("SHA-256").digest(value)
        .joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun transport(block: (Request) -> Response) = VeilMatrixCiphertextHttpTransport.control(
        "https://qa.invalid/", "PUBLIC-token".toCharArray(), OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .addInterceptor(Interceptor { chain -> block(chain.request()) }).build())
    private fun response(request: Request, bytes: ByteArray, code: Int = 200): Response = Response.Builder()
        .request(request).protocol(Protocol.HTTP_1_1).code(code).message("PUBLIC")
        .body(bytes.toResponseBody("application/octet-stream".toMediaType())).build()
    private fun uploaded(request: Request) = response(request,
        ("{\"content_uri\":\"" + locator + "\"}").toByteArray())
    private fun failure(block: () -> Unit): Throwable {
        try { block() } catch (value: Throwable) { return value }
        throw AssertionError("expected refusal")
    }
    @Test fun attachmentRequestContainsOnlySealedBytesAndNoDescriptor() {
        val requests = mutableListOf<Request>()
        val sent = Buffer()
        val t = transport { r ->
            requests.add(r)
            checkNotNull(r.body).writeTo(sent)
            uploaded(r)
        }
        val original = t.captureAttachment(id, wire, digest(wire), Guard())
        val saved = original.upload()
        val r = requests.single()
        assertEquals("POST", r.method)
        assertEquals("https://qa.invalid/_matrix/media/v3/upload", r.url.toString())
        assertEquals(setOf("Authorization", "Accept-Encoding", "Cache-Control"), r.headers.names())
        assertEquals(listOf("Bearer PUBLIC-token"), r.headers.values("Authorization"))
        assertEquals("no-store", r.header("Cache-Control"))
        assertEquals("application/octet-stream", r.body?.contentType().toString())
        assertArrayEquals(wire, sent.readByteArray())
        assertEquals(locator, saved.media)
        val printed = saved.toString()
        assertFalse(printed.contains(id) || printed.contains(locator) || printed.contains(digest(wire)))
    }

    @Test fun attachmentFailureStackOmitsRemoteAndLocalDetailsButRetainsFirst() {
        val cause = IOException("PUBLIC-opaque-upload-error")
        val late = IOException("PUBLIC-opaque-storage-error")
        val guard = Guard()
        var calls = 0
        val t = transport { calls++; guard.cause = late; throw cause }
        val original = t.captureAttachment(id, wire, digest(wire), guard)
        val error = failure { original.upload() }
        assertTrue(error is VeilMatrixCiphertextHttpTransport.AttachmentFailure && error.original === original)
        assertEquals("VEIL_MATRIX_ATTACHMENT_UNKNOWN", error.message)
        assertSame(cause, original.retainedFailure())
        assertSame(late, cause.suppressed.single())
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, guard.saved.last().phase)
        failure { original.upload() }
        assertEquals(1, calls)
        assertFalse(error.stackTraceToString().contains("PUBLIC-opaque-"))
        assertTrue(error.cause == null && error.suppressed.isEmpty())
    }

    @Test fun ambiguousAttachmentReceiptIsUnknownAndCannotBeReplayed() {
        for (payload in listOf(
            """{"content_uri":"mxc://qa.invalid/other","content_uri":"$locator"}""",
            """{"content_uri":'$locator'}""",
            "{\"content_uri\":\"PUBLIC-attachment-response\""
        )) {
            var calls = 0
            val t = transport { r -> calls++; response(r, payload.toByteArray()) }
            val original = t.captureAttachment(id, wire, digest(wire), Guard())
            val error = runCatching { original.upload() }.exceptionOrNull()
            failure { original.upload() }
            assertEquals(1, calls)
            assertTrue(error is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
            assertFalse(checkNotNull(error).stackTraceToString().contains("PUBLIC-attachment-response"))
            assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
            assertNull(original.snapshot().media)
        }
    }

    @Test fun attachmentRedirectOrTransientResponseNeverRepostsOrPublishesMedia() {
        for (code in listOf(301, 302, 303, 307, 308, 408, 429, 503)) {
            var calls = 0
            val t = transport { r ->
                calls++
                uploaded(r).newBuilder().code(code).header("Location", "https://other.invalid/upload")
                    .header("Retry-After", "0").build()
            }
            val original = t.captureAttachment(id, wire, digest(wire), Guard())
            assertTrue(failure { original.upload() } is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
            failure { original.upload() }
            assertEquals(1, calls)
            assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
            assertNull(original.snapshot().media)
        }
    }

    @Test fun invalidAttachmentIdIsNotIncludedInDiagnostic() {
        var calls = 0
        val t = transport { r -> calls++; uploaded(r) }
        val error = failure { t.captureAttachment("PUBLIC-invalid-attachment", wire, digest(wire), Guard()) }
        assertTrue(error is IllegalArgumentException)
        assertFalse(error.stackTraceToString().contains("PUBLIC-invalid-attachment"))
        assertEquals(0, calls)
    }

    @Test fun partialAttachmentWriteCannotEmitASecondCopy() {
        val bytes = ByteArray(16384) { (it * 3).toByte() }
        val accepted = Buffer()
        val dropped = IOException("PUBLIC partial write")
        val requests = mutableListOf<Request>()
        val t = transport { request ->
            requests.add(request)
            val sink = object : okio.ForwardingSink(accepted) {
                override fun write(source: Buffer, byteCount: Long) {
                    super.write(source, 1L)
                    throw dropped
                }
            }.buffer()
            checkNotNull(request.body).writeTo(sink)
            error("expected a partial write")
        }
        val original = t.captureAttachment(id, bytes, digest(bytes), Guard())
        val error = failure { original.upload() }
        assertTrue(error is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
        assertSame(dropped, original.retainedFailure())
        assertEquals(1L, accepted.size)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
        failure { original.upload() }
        val retry = Buffer()
        val body = checkNotNull(requests.single().body)
        val refused = runCatching { body.writeTo(retry) }.exceptionOrNull()
        assertTrue(refused is IllegalStateException)
        assertEquals(0L, retry.size)
    }

    @Test fun uploadIsDurablyAttemptedOnceWithExactOwnedCiphertextAndNoMessageEvent() {
        val guard = Guard()
        val requests = mutableListOf<Request>()
        val t = transport { request ->
            requests.add(request)
            assertEquals("Bearer PUBLIC-token", request.header("Authorization"))
            if (request.method == "POST") {
                assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UPLOAD_ATTEMPTED, guard.saved.last().phase)
                assertEquals("/_matrix/media/v3/upload", request.url.encodedPath)
                val body = checkNotNull(request.body); assertTrue(body.isOneShot())
                val sent = Buffer(); body.writeTo(sent); assertArrayEquals(wire, sent.readByteArray())
                uploaded(request)
            } else {
                assertEquals("GET", request.method)
                assertEquals("qa.invalid", request.url.host)
                assertEquals("/_matrix/client/v1/media/download/peer.invalid/attachment91", request.url.encodedPath)
                response(request, wire)
            }
        }
        val borrowed = wire.copyOf()
        val original = t.captureAttachment(id, borrowed, digest(wire), guard)
        borrowed.fill(0)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.MEDIA_OBSERVED, original.upload().phase)
        assertEquals(locator, original.readback().media)
        assertEquals(listOf("POST", "GET"), requests.map { it.method })
        var committed = 0
        original.retireAfterNativeCommit { committed++ }
        assertEquals(1, committed); assertFalse(t.hasRetainedWork()); t.close()
    }
    @Test fun duplicateUploadAndCapturePreserveSuccessfulOriginal() {
        var calls = 0
        val guard = Guard(); val t = transport { calls++; uploaded(it) }
        val original = t.captureAttachment(id, wire, digest(wire), guard)
        val before = original.upload()
        val savedBefore = guard.saved.toList()
        failure { original.upload() }
        failure { t.captureAttachment(id, wire, digest(wire), guard) }
        assertEquals(before, original.snapshot()); assertEquals(savedBefore, guard.saved)
        assertNull(original.retainedFailure()); assertEquals(1, calls)
        original.retireAfterNativeCommit {}; t.close()
    }
    @Test fun persistenceFailurePreventsPostAndRetainsFirstCauseAndOwner() {
        var calls = 0
        val cause = IOException("PUBLIC protected commit rejected")
        val guard = Guard(); val t = transport { calls++; uploaded(it) }
        val original = t.captureAttachment(id, wire, digest(wire), guard)
        guard.cause = cause
        val result = failure { original.upload() }
        assertTrue(result is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
        assertSame(cause, original.retainedFailure()); assertEquals(0, calls)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
        failure { original.upload() }; failure { t.close() }
        assertEquals(0, calls); assertTrue(t.hasRetainedWork())
    }
    @Test fun responseUnknownNeverUploadsAgainOrReplacesOriginal() {
        var calls = 0
        val cause = IOException("PUBLIC response lost")
        val guard = Guard(); val t = transport { calls++; throw cause }
        val original = t.captureAttachment(id, wire, digest(wire), guard)
        failure { original.upload() }
        assertSame(cause, original.retainedFailure())
        failure { original.upload() }; failure { original.readback() }
        failure { t.captureAttachment(id, wire, digest(wire), guard) }
        assertEquals(1, calls); assertTrue(t.hasRetainedWork())
    }
    @Test fun tamperedOrTruncatedReadbackCannotRetireNativeOwner() {
        val guard = Guard()
        val t = transport { if (it.method == "POST") uploaded(it) else response(it, wire.copyOfRange(0, wire.size - 1)) }
        val original = t.captureAttachment(id, wire, digest(wire), guard)
        original.upload()
        failure { original.readback() }
        var commits = 0
        failure { original.retireAfterNativeCommit { commits++ } }
        assertEquals(0, commits); assertTrue(t.hasRetainedWork())
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
    }
    @Test fun sourceCancellationAfterResponseCloseNeverReturnsAttachmentBytes() {
        var stopped = false
        val source = object : okio.ForwardingSource(Buffer().write(wire)) {
            override fun close() { stopped = true; super.close() }
        }.buffer()
        val body = object : ResponseBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = wire.size.toLong()
            override fun source(): BufferedSource = source
        }
        val t = transport { request -> response(request, wire).newBuilder().body(body).build() }
        failure { t.downloadAttachment(locator, digest(wire), wire.size, { check(!stopped) }) }
        assertTrue(stopped); assertTrue(t.hasRetainedWork()); failure { t.close() }
    }
    @Test fun locatorAndDigestBoundsRefuseBeforeNetworkAndNeverFollowSenderHttpUrls() {
        var calls = 0
        val t = transport { calls++; response(it, wire) }
        failure { t.downloadAttachment("https://other.invalid/secret", digest(wire), wire.size, {}) }
        failure { t.downloadAttachment(locator, "not-a-digest", wire.size, {}) }
        failure { t.downloadAttachment(locator, digest(wire), VeilAttachmentNative.MAX_WIRE + 1, {}) }
        failure { t.captureAttachment(id, wire, "0".repeat(64), Guard()) }
        assertEquals(0, calls); assertFalse(t.hasRetainedWork()); t.close()
    }
    @Test fun rejectedNativeCommitKeepsMediaOwnerAndDoesNotResend() {
        var calls = 0
        val t = transport { calls++; uploaded(it) }
        val original = t.captureAttachment(id, wire, digest(wire), Guard())
        val before = original.upload()
        val cause = IOException("PUBLIC actual Native terminal absent")
        assertSame(cause, failure { original.retireAfterNativeCommit { throw cause } })
        assertEquals(before, original.snapshot()); assertTrue(t.hasRetainedWork()); assertEquals(1, calls)
        failure { t.close() }
    }
    @Test fun downloadCloseFailureMustNotReturnCiphertext() {
        var closes=0;var calls=0;var followed=false
        val t=transport { request -> calls++;val source=object:okio.ForwardingSource(Buffer().write(wire)) { override fun close(){closes++;super.close();throw IOException("PUBLIC response close")}}.let{it.buffer()}
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source}
            response(request,wire).newBuilder().body(body).build() }
        val error=failure {val bytes=t.downloadAttachment(locator,digest(wire),wire.size,{});followed=true;bytes.fill(0)}
        assertFalse(followed);assertEquals(1,calls);assertEquals(1,closes);assertEquals("PUBLIC response close",error.cause?.message)
    }
    @Test fun uploadReadbackCloseFailureKeepsOriginalAndNeverReposts() {
        var closes=0;val methods=mutableListOf<String>();val guard=Guard()
        val t=transport { request -> methods.add(request.method);if(request.method=="POST")uploaded(request) else {
            val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close();throw IOException("PUBLIC readback close")}}.let{it.buffer()}
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source}
            response(request,wire).newBuilder().body(body).build() } }
        val original=t.captureAttachment(id,wire,digest(wire),guard);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.MEDIA_OBSERVED,original.upload().phase)
        val error=failure {original.readback()};assertTrue(error is VeilMatrixCiphertextHttpTransport.AttachmentFailure);val first=checkNotNull(original.retainedFailure());assertEquals("PUBLIC readback close",first.cause?.message);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertEquals(1,closes)
        failure { original.upload() };failure {t.close()};assertEquals(listOf("POST","GET"),methods);assertTrue(t.hasRetainedWork());assertSame(first,original.retainedFailure())
    }
    @Test fun downloadCloseSuccessReturnsExactCiphertextOnce() {
        var closes=0;var calls=0
        val t=transport { request -> calls++;val source=object:okio.ForwardingSource(Buffer().write(wire)) { override fun close(){closes++;super.close()}}.buffer()
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source}
            response(request,wire).newBuilder().body(body).build() }
        val result=t.downloadAttachment(locator,digest(wire),wire.size,{});assertArrayEquals(wire,result);result.fill(0);assertEquals(1,calls);assertEquals(1,closes)
    }
    @Test fun downloadCurrentFailureKeepsFirstAndLaterCloseFailure() {
        var closes=0;var selected=false;val first=IllegalStateException("PUBLIC original current failure")
        val t=transport { request -> selected=true;val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close();throw IOException("PUBLIC late close")}}.buffer()
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source}
            response(request,wire).newBuilder().body(body).build() }
        val observed=failure {t.downloadAttachment(locator,digest(wire),wire.size,{if(selected)throw first})};assertSame(first,observed);assertEquals("PUBLIC late close",first.suppressed.single().message);assertEquals(1,closes)
    }
    @Test fun uploadResponseCloseFailureKeepsOriginalUnknownAndNeverReposts() {
        val methods=mutableListOf<String>();var closes=0;val guard=Guard()
        val t=transport { request -> methods.add(request.method);val text="""{"content_uri":"mxc://peer.invalid/attachment91"}""";val source=object:okio.ForwardingSource(Buffer().writeUtf8(text)){override fun close(){closes++;super.close();throw IOException("PUBLIC attachment upload close")}}.buffer()
            val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};response(request,wire).newBuilder().body(body).build() }
        val original=t.captureAttachment(id,wire,digest(wire),guard);val observed=failure{original.upload()};assertTrue(observed is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
        val first=checkNotNull(original.retainedFailure());assertEquals("PUBLIC attachment upload close",first.cause?.message);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertNull(original.snapshot().media);assertEquals(1,closes)
        failure{original.upload()};failure{t.close()};assertSame(first,original.retainedFailure());assertTrue(t.hasRetainedWork());assertEquals(listOf("POST"),methods)
    }
    private fun closeFailureRetainsOriginalResponse(afterPhysicalClose:Boolean) {
        var closes=0;var weak:java.lang.ref.WeakReference<okio.BufferedSource>?=null;var weakResponse:java.lang.ref.WeakReference<Response>?=null;val originalFailure=IOException("PUBLIC selected close failure")
        val t=transport {request -> val wrapped=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;if(afterPhysicalClose)super.close();throw originalFailure}}.buffer();weak=java.lang.ref.WeakReference(wrapped)
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=wrapped};val selected=response(request,wire).newBuilder().body(body).build();weakResponse=java.lang.ref.WeakReference(selected);selected}
        val thrown=failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertSame(originalFailure,thrown.cause);assertEquals(1,closes)
        val retained=t.hasRetainedWork();val closed=runCatching{t.close()};System.gc()
        println("PUBLIC close afterPhysical=$afterPhysicalClose retained=$retained parentCloseSucceeded=${closed.isSuccess} weakAlive=${weak?.get()!=null}")
        assertTrue(retained);assertTrue(closed.isFailure);assertNotNull(weak?.get());assertEquals(1,closes)
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertNotNull(debt)
        val source=debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt);val first=debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt)
        assertSame(weak?.get(),source);assertSame(originalFailure,first);assertSame(weakResponse?.get(),debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt))
        failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};val newGuard=Guard();failure{t.captureAttachment(id,wire,digest(wire),newGuard)};assertTrue(newGuard.saved.isEmpty());assertEquals(1,closes)
    }
    @Test fun incomingCloseBeforePhysicalFailureRetainsOwner(){closeFailureRetainsOriginalResponse(false)}
    @Test fun incomingCloseAfterPhysicalFailureRetainsOwner(){closeFailureRetainsOriginalResponse(true)}
    @Test fun closeReentryCannotCloseParentOrSelectAnotherRequest() {
        lateinit var t:VeilMatrixCiphertextHttpTransport;var calls=0;var closes=0;val cause=IOException("PUBLIC close reentry")
        t=transport{request->calls++;val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;assertTrue(t.hasRetainedWork());failure{t.close()};failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};throw cause}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source};response(request,wire).newBuilder().body(body).build()}
        val observed=failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertSame(cause,observed.cause);assertEquals(1,calls);assertEquals(1,closes);assertTrue(t.hasRetainedWork())
    }
    @Test fun alternatingBodyMustReadAndCloseSameAttachmentSource() {
        var sourceCalls=0;var firstCloses=0;var secondCloses=0
        val first=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){firstCloses++;super.close()}}.buffer()
        val second=object:okio.ForwardingSource(Buffer()){override fun close(){secondCloses++;super.close()}}.buffer()
        val t=transport{r->val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source():BufferedSource {sourceCalls++;return if(sourceCalls==1)first else second}};response(r,wire).newBuilder().body(body).build()}
        val result=t.downloadAttachment(locator,digest(wire),wire.size,{});assertArrayEquals(wire,result);result.fill(0)
        assertEquals(1,sourceCalls);assertEquals(1,firstCloses);assertEquals(0,secondCloses)
    }
    @Test fun sourceAcquisitionFailureRetainsResponseAndDoesNotSelectAgain() {
        var sourceCalls=0;val cause=IOException("PUBLIC source acquisition failure");var selected:Response?=null
        val t=transport{r->val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source():BufferedSource{sourceCalls++;throw cause}};response(r,wire).newBuilder().body(body).build().also{selected=it}}
        val error=failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertSame(cause,error.cause);assertTrue(t.hasRetainedWork());failure{t.close()};failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertEquals(1,sourceCalls)
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertNull(debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt))
    }
    @Test fun selectedReadFailureWithReturnedCloseRetainsSameDebt() {
        var calls=0;var closes=0;val cause=IOException("PUBLIC selected read failure")
        val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun read(sink:Buffer,count:Long):Long{throw cause};override fun close(){closes++;super.close()}}.buffer()
        val t=transport{r->val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source():BufferedSource{calls++;return source}};response(r,wire).newBuilder().body(body).build()}
        val error=failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertSame(cause,error.cause);assertEquals(1,calls);assertEquals(1,closes);assertTrue(t.hasRetainedWork());failure{t.close()}
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(source,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt))
    }
    @Test fun laterAttachmentCurrentStillRetainsSelectedResponse() {
        var closed=false; var after=0; var calls=0; var closes=0; val cause=IOException("PUBLIC final current"); var selected:Response?=null; var original:BufferedSource?=null
        val t=transport { r -> calls++; val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close();closed=true}}.buffer();original=source
            val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source};response(r,wire).newBuilder().body(body).build().also{selected=it} }
        failure { t.downloadAttachment(locator,digest(wire),wire.size,{if(closed && ++after==2)throw cause}) }
        assertEquals(2,after); assertTrue(t.hasRetainedWork()); failure{t.close()}; val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(original,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(1,calls);assertEquals(1,closes)
    }
    @Test fun badAttachmentHashAndLateCurrentKeepsBothFirstAndOriginal() {
        var closed=false;var after=0;var closes=0;val cause=IOException("PUBLIC bad hash late current");var selected:Response?=null;var original:BufferedSource?=null
        val t=transport{r->val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close();closed=true}}.buffer();original=source;val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source};response(r,wire).newBuilder().body(body).build().also{selected=it}}
        val first=failure{t.downloadAttachment(locator,"0".repeat(64),wire.size,{if(closed && ++after==2)throw cause})};assertTrue(first is IllegalArgumentException);assertSame(cause,first.suppressed.single());assertTrue(t.hasRetainedWork());val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(original,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(first,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt));failure{t.close()};assertEquals(1,closes)
    }
    @Test fun badAttachmentHashRejectsWithoutBlockingNextRead() {
        var calls=0;var closes=0
        val t=transport {r->calls++;val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close()}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source()=source};response(r,wire).newBuilder().body(body).build()}
        val bad=failure{t.downloadAttachment(locator,"0".repeat(64),wire.size,{})};assertTrue(bad is IllegalArgumentException);assertFalse(t.hasRetainedWork());assertArrayEquals(wire,t.downloadAttachment(locator,digest(wire),wire.size,{}));assertEquals(2,calls);assertEquals(2,closes);t.close()
    }
    @Test fun lateCurrentAfterCloseKeepsExactAttachmentResponseAndFirst() {
        var calls=0;var closes=0;var sourceCalls=0;var stopped=false;val cause=IOException("PUBLIC after-close current");var weak:java.lang.ref.WeakReference<BufferedSource>?=null;var responseRef:java.lang.ref.WeakReference<Response>?=null
        val t=transport{request->calls++;val source=object:okio.ForwardingSource(Buffer().write(wire)){override fun close(){closes++;super.close();stopped=true}}.buffer();weak=java.lang.ref.WeakReference(source);val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=wire.size.toLong();override fun source():BufferedSource{sourceCalls++;return source}};response(request,wire).newBuilder().body(body).build().also{responseRef=java.lang.ref.WeakReference(it)}}
        failure{t.downloadAttachment(locator,digest(wire),wire.size,{if(stopped)throw cause})};assertEquals(1,calls);assertEquals(1,closes);assertEquals(1,sourceCalls);System.gc();assertTrue(t.hasRetainedWork());failure{t.close()}
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertNotNull(debt);assertSame(weak?.get(),debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(responseRef?.get(),debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt))
        failure{t.downloadAttachment(locator,digest(wire),wire.size,{})};assertEquals(1,calls);assertEquals(1,closes)
    }

    private fun attachmentLocator(length: Int): String =
        "mxc://relay.invalid/".padEnd(length, 'a')

    @Test fun sealedDescriptorLocatorSurvivesExactDownloadAtBothWireLimits() {
        val seen = mutableListOf<String>()
        val t = transport { request ->
            assertEquals("GET", request.method)
            assertEquals("qa.invalid", request.url.host)
            seen.add(request.url.encodedPath)
            response(request, wire)
        }
        val expected = mutableListOf<String>()
        for (length in listOf(1024, 1025, 2048)) {
            val address = attachmentLocator(length)
            expected.add("/_matrix/client/v1/media/download/" + address.removePrefix("mxc://"))
            val encoded = VeilSourceAttachmentContent.Descriptor(
                id, "!room:relay.invalid", "@a:relay.invalid", "@b:relay.invalid",
                "public.txt", "text/plain", address, wire.size - 56, wire.size,
                "2".repeat(64), digest(wire), ByteArray(32)
            ).use { it.encoded() }
            VeilSourceAttachmentContent.decode(encoded).use { file ->
                val result = t.downloadAttachment(file.media, file.wireSha, file.wireSize, {})
                try { assertArrayEquals(wire, result) } finally { result.fill(0) }
            }
        }
        assertEquals(expected, seen)
        assertFalse(t.hasRetainedWork())
        t.close()
    }

    @Test fun attachmentUploadAcceptsFullDescriptorLocatorOnce() {
        var posts = 0
        val address = attachmentLocator(2048)
        val t = transport { request ->
            posts++
            assertEquals("POST", request.method)
            response(request, """{"content_uri":"$address"}""".toByteArray())
        }
        val original = t.captureAttachment(id, wire, digest(wire), Guard())
        assertEquals(address, original.upload().media)
        failure { original.upload() }
        assertEquals(1, posts)
        assertTrue(t.hasRetainedWork())
    }

    @Test fun oversizeAttachmentUploadRetainsUnknownWithoutAnotherPost() {
        var posts = 0
        val t = transport { request ->
            posts++
            response(request, """{"content_uri":"${attachmentLocator(2049)}"}""".toByteArray())
        }
        val original = t.captureAttachment(id, wire, digest(wire), Guard())
        assertTrue(failure { original.upload() } is VeilMatrixCiphertextHttpTransport.AttachmentFailure)
        val first = checkNotNull(original.retainedFailure())
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
        assertNull(original.snapshot().media)
        failure { original.upload() }
        assertSame(first, original.retainedFailure())
        assertEquals(1, posts)
        assertTrue(t.hasRetainedWork())
    }

    @Test fun invalidAttachmentLocatorsDoNotSelectAnHttpRequest() {
        var calls = 0
        val t = transport { calls++; response(it, wire) }
        for (address in listOf(attachmentLocator(2049), "mxc://./x", "mxc://../x",
                "mxc://relay.invalid/x?y", "mxc://relay.invalid/a/b", "https://relay.invalid/x")) {
            failure { t.downloadAttachment(address, digest(wire), wire.size, {}) }
        }
        assertEquals(0, calls)
        assertFalse(t.hasRetainedWork())
        t.close()
    }

    @Test fun messageCiphertextLocatorKeepsItsSeparateLimit() {
        fun envelope(length: Int) = """{"version":2,"suite":"${VeilMatrixCiphertextHttpTransport.SUITE}","ciphertext_type":2,"sender_message_id":"$id","ciphertext":{"url":"${attachmentLocator(length)}","sha256":"${digest(wire)}","size":${wire.size}}}"""
        assertEquals(attachmentLocator(1024), VeilMatrixCiphertextHttpTransport.parseContent(envelope(1024)).media)
        assertTrue(failure { VeilMatrixCiphertextHttpTransport.parseContent(envelope(1025)) } is IllegalArgumentException)
    }
}
