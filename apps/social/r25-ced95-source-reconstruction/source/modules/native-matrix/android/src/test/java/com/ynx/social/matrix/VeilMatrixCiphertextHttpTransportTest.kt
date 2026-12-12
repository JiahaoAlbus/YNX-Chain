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
import okio.ForwardingSource
import okio.buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.UUID

/** PUBLIC HTTP interceptors: zero network/accounts/private signing. Real
 * transport implementation is exercised; this is not courier or chat acceptance. */
class VeilMatrixCiphertextHttpTransportTest {
    private val clearCipher = "PUBLIC opaque ciphertext".toByteArray()
    private val id = UUID.fromString("00000000-0000-4000-8000-000000000001")
    private fun output(): VeilNativeMessageOutput {
        val logical = ByteBuffer.allocate(16).putLong(id.mostSignificantBits).putLong(id.leastSignificantBits).array()
        val wire = ByteBuffer.allocate(28 + clearCipher.size).put("YNXO".toByteArray())
            .put(1).put(1).put(2).put(0).put(logical).putInt(clearCipher.size).put(clearCipher).array()
        return VeilNativeMessageOutput.decode(wire, wire.size.toLong(), logical, 1)
    }
    private class Guard : VeilMatrixCiphertextHttpTransport.Guard {
        val saved = mutableListOf<VeilMatrixCiphertextHttpTransport.Snapshot>()
        var stopped = false
        var persistenceError: Throwable? = null
        var callback: (() -> Unit)? = null
        override fun checkCurrent() { callback?.invoke(); check(!stopped) { "PUBLIC source stopped" } }
        override fun persistOriginal(snapshot: VeilMatrixCiphertextHttpTransport.Snapshot) {
            saved.add(snapshot)
            persistenceError?.let { throw it }
        }
    }
    private fun client(block: (Request) -> Response) = OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .addInterceptor(Interceptor { chain -> block(chain.request()) }).build()
    private fun response(request: Request, value: String, code: Int = 200): Response =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("PUBLIC")
            .body(value.toResponseBody("application/json".toMediaType())).build()
    private fun content() = JSONObject().put("version", 2)
        .put("suite", VeilMatrixCiphertextHttpTransport.SUITE).put("ciphertext_type", 2)
        .put("sender_message_id", id.toString()).put("ciphertext", JSONObject()
            .put("url", "mxc://qa.invalid/opaque").put("sha256", digest(clearCipher)).put("size", clearCipher.size))
    private fun event(content: JSONObject = content(), sender: String = "@alice:qa.invalid") =
        JSONObject().put("type", VeilMatrixCiphertextHttpTransport.EVENT).put("event_id", "$" + "PUBLIC")
            .put("room_id", "!room:qa.invalid").put("sender", sender).put("content", content).toString()
    private fun transport(http: OkHttpClient) = VeilMatrixCiphertextHttpTransport.control(
        "https://qa.invalid/", "PUBLIC-test-token".toCharArray(), http)
    private fun capture(t: VeilMatrixCiphertextHttpTransport, guard: Guard) = output().use {
        t.capture(it, "!room:qa.invalid", "@alice:qa.invalid", "PUBLIC-transaction", guard)
    }
    private fun failure(body: () -> Unit): Throwable {
        try { body() } catch (value: Throwable) { return value }
        throw AssertionError("expected rejection")
    }
    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it.toInt() and 255) }

    @Test fun outboundHasOnlyOpaqueBytesAndClosedEventMetadata() {
        val requests = mutableListOf<Request>()
        val bodies = mutableListOf<ByteArray>()
        val t = transport(client { r ->
            requests.add(r)
            r.body?.let { body -> bodies.add(Buffer().also { body.writeTo(it) }.readByteArray()) }
            when (r.method) {
                "POST" -> response(r, """{"content_uri":"mxc:\/\/qa.invalid\/opaque"}""")
                "PUT" -> response(r, "{\"event_id\":\"\$PUBLIC\"}")
                else -> response(r, event())
            }
        })
        val original = capture(t, Guard())
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.OBSERVED, original.send().phase)
        assertEquals(listOf("POST", "PUT", "GET"), requests.map { it.method })
        for (r in requests) {
            assertTrue(r.url.isHttps && r.url.host == "qa.invalid" && r.url.query == null && r.url.fragment == null)
            assertEquals(setOf("Authorization", "Accept-Encoding", "Cache-Control"), r.headers.names())
            assertEquals(listOf("Bearer PUBLIC-test-token"), r.headers.values("Authorization"))
            assertEquals("no-store", r.header("Cache-Control"))
        }
        assertEquals("/_matrix/media/v3/upload", requests[0].url.encodedPath)
        assertEquals("/_matrix/client/v3/rooms/!room:qa.invalid/send/" +
            VeilMatrixCiphertextHttpTransport.EVENT + "/PUBLIC-transaction", requests[1].url.encodedPath)
        assertEquals(2, bodies.size)
        assertTrue(requests.take(2).all { it.body?.isOneShot() == true })
        assertEquals("application/octet-stream", requests[0].body?.contentType().toString())
        assertArrayEquals(clearCipher, bodies[0])
        assertEquals("application/json", requests[1].body?.contentType().toString())
        val json = JSONObject(String(bodies[1], Charsets.UTF_8))
        assertEquals(setOf("version", "suite", "ciphertext_type", "sender_message_id", "ciphertext"),
            json.keys().asSequence().toSet())
        assertEquals(setOf("url", "sha256", "size"), json.getJSONObject("ciphertext").keys().asSequence().toSet())
        assertEquals(VeilMatrixCiphertextHttpTransport.parseContent(content().toString()),
            VeilMatrixCiphertextHttpTransport.parseContent(json.toString()))
    }

    @Test fun outboundFailureDoesNotPrintOriginalOrSuppressedDetails() {
        val marker = "PUBLIC-only-diagnostic-canary"
        val dropped = IOException(marker, IOException("PUBLIC-only-body"))
        dropped.addSuppressed(IOException("PUBLIC-only-secondary"))
        val methods = mutableListOf<String>()
        val t = transport(client { r ->
            methods.add(r.method)
            if (r.method == "POST") response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
            else throw dropped
        })
        val guard = Guard()
        val original = capture(t, guard)
        val error = failure { original.send() }
        assertTrue(error is VeilMatrixCiphertextHttpTransport.Failure && error.original === original)
        assertSame(dropped, original.retainedFailure())
        assertEquals("VEIL_MATRIX_ORIGINAL_UNKNOWN", error.message)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, guard.saved.last().phase)
        failure { original.send() }
        assertEquals(listOf("POST", "PUT"), methods)
        assertFalse(error.stackTraceToString().contains("PUBLIC-only-"))
        assertTrue(error.cause == null && error.suppressed.isEmpty())
    }

    @Test fun malformedOutboundReceiptsNeverEchoResponseInThrowable() {
        for (stage in listOf("POST", "PUT")) {
            val methods = mutableListOf<String>()
            val t = transport(client { r ->
                methods.add(r.method)
                response(r, if (r.method == stage) "{\"error\":\"PUBLIC-untrusted-echo\""
                    else """{"content_uri":"mxc://qa.invalid/opaque"}""")
            })
            val original = capture(t, Guard())
            val error = failure { original.send() }
            assertTrue(error is VeilMatrixCiphertextHttpTransport.Failure)
            assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
            failure { original.send() }
            assertEquals(if (stage == "POST") listOf("POST") else listOf("POST", "PUT"), methods)
            assertFalse(error.stackTraceToString().contains("PUBLIC-untrusted-echo"))
        }
    }

    @Test fun ambiguousWriteReceiptsNeverSelectALocatorOrEvent() {
        for (stage in listOf("POST", "PUT")) {
            val methods = mutableListOf<String>()
            val t = transport(client { r ->
                methods.add(r.method)
                when (r.method) {
                    "POST" -> response(r, if (stage == "POST")
                        """{"content_uri":"mxc://qa.invalid/other","\u0063ontent_uri":"mxc://qa.invalid/opaque"}"""
                        else """{"content_uri":"mxc://qa.invalid/opaque"}""")
                    "PUT" -> response(r, "{\"event_id\":\"\$other\",\"event_id\":\"\$PUBLIC\"}")
                    else -> response(r, event())
                }
            })
            val original = capture(t, Guard())
            val error = runCatching { original.send() }.exceptionOrNull()
            failure { original.send() }
            assertEquals(if (stage == "POST") listOf("POST") else listOf("POST", "PUT"), methods)
            assertTrue(error is VeilMatrixCiphertextHttpTransport.Failure)
            assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
            if (stage == "POST") assertNull(original.snapshot().media)
            assertNull(original.snapshot().eventId)
        }
    }

    @Test fun outboundSnapshotLoggingOmitsBusinessIdentifiers() {
        val t = transport(client { r ->
            when (r.method) {
                "POST" -> response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
                "PUT" -> response(r, "{\"event_id\":\"\$PUBLIC\"}")
                else -> response(r, event())
            }
        })
        val saved = capture(t, Guard()).send()
        val printed = saved.toString() + VeilMatrixCiphertextHttpTransport.parseContent(content().toString())
        for (value in listOf(saved.logicalId, saved.roomId, saved.sender, saved.transactionId,
                saved.ciphertextSha256, checkNotNull(saved.media), checkNotNull(saved.eventId))) {
            assertFalse(printed.contains(value))
        }
    }

    @Test fun malformedEndpointDoesNotEchoConfiguration() {
        val error = failure {
            VeilMatrixCiphertextHttpTransport.create("https://PUBLIC-config-canary invalid/", "PUBLIC".toCharArray())
        }
        assertTrue(error is IllegalArgumentException)
        assertFalse(error.stackTraceToString().contains("PUBLIC-config-canary"))
    }

    @Test fun redirectedWritesRemainUnknownWithoutFollowingLocation() {
        for (stage in listOf("POST", "PUT")) for (code in listOf(301, 302, 303, 307, 308, 408, 429, 503)) {
            val methods = mutableListOf<String>()
            val t = transport(client { r ->
                methods.add(r.method)
                if (r.method == stage) response(r, "PUBLIC-ignored-error", code).newBuilder()
                    .header("Location", "https://redirect.invalid/elsewhere").header("Retry-After", "0").build()
                else response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
            })
            val original = capture(t, Guard())
            val error = failure { original.send() }
            assertTrue(error is VeilMatrixCiphertextHttpTransport.Failure)
            assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
            failure { original.send() }
            assertEquals(if (stage == "POST") listOf("POST") else listOf("POST", "PUT"), methods)
            assertFalse(error.stackTraceToString().contains("PUBLIC-ignored-error"))
        }
    }

    @Test fun oneShotBodyCannotBeWrittenAgainAfterASinkFailure() {
        val requests = mutableListOf<Request>()
        val t = transport(client { r ->
            requests.add(r)
            val sink = object : okio.ForwardingSink(Buffer()) {
                override fun write(source: Buffer, byteCount: Long) = throw IOException("PUBLIC sink failure")
            }.buffer()
            checkNotNull(r.body).writeTo(sink)
            sink.flush()
            error("expected failed sink")
        })
        val original = capture(t, Guard())
        failure { original.send() }
        assertTrue(original.retainedFailure() is IOException)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
        failure { original.send() }
        val retry = Buffer()
        val second = runCatching { checkNotNull(requests.single().body).writeTo(retry) }
        assertTrue(second.exceptionOrNull() is IllegalStateException)
        assertEquals(0L, retry.size)
    }

    @Test fun productionClientDisablesRedirectsAndAutomaticFollowUps() {
        // An application interceptor returning a response does not exercise
        // OkHttp's follow-up policy. Check the normal factory separately, offline.
        val t = VeilMatrixCiphertextHttpTransport.create("https://qa.invalid/", "PUBLIC".toCharArray())
        try {
            val http = t.javaClass.getDeclaredField("http").apply { isAccessible = true }.get(t) as OkHttpClient
            assertFalse(http.followRedirects)
            assertFalse(http.followSslRedirects)
            assertFalse(http.retryOnConnectionFailure)
            assertSame(okhttp3.Authenticator.NONE, http.authenticator)
            assertSame(okhttp3.Authenticator.NONE, http.proxyAuthenticator)
            assertTrue(http.interceptors.isEmpty())
        } finally { t.close() }
    }

    @Test fun originalCiphertextUsesUploadPutAndExactEventReadback() {
        val guard = Guard()
        val requests = mutableListOf<Request>()
        var sentContent: JSONObject? = null
        val t = transport(client { r ->
            requests.add(r)
            assertEquals("qa.invalid", r.url.host)
            assertEquals("Bearer PUBLIC-test-token", r.header("Authorization"))
            when (r.method) {
                "POST" -> {
                    assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UPLOAD_ATTEMPTED, guard.saved.last().phase)
                    val body = checkNotNull(r.body); assertTrue(body.isOneShot())
                    val out = Buffer(); body.writeTo(out); assertArrayEquals(clearCipher, out.readByteArray())
                    response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
                }
                "PUT" -> {
                    assertEquals(VeilMatrixCiphertextHttpTransport.Phase.EVENT_ATTEMPTED, guard.saved.last().phase)
                    assertEquals("PUBLIC-transaction", r.url.pathSegments.last())
                    val out = Buffer(); checkNotNull(r.body).writeTo(out)
                    sentContent = JSONObject(out.readUtf8())
                    assertFalse(checkNotNull(sentContent).has("body"))
                    response(r, """{"event_id":"${'$'}PUBLIC"}""")
                }
                else -> response(r, event(checkNotNull(sentContent)))
            }
        })
        val original = capture(t, guard)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.OBSERVED, original.send().phase)
        assertEquals(listOf("POST", "PUT", "GET"), requests.map { it.method })
        assertTrue(t.hasRetainedWork())
        var verified = 0
        original.retireAfterNativeCommit { verified++ }
        assertEquals(1, verified); assertFalse(t.hasRetainedWork()); t.close()
    }
    @Test fun badEffectfulReceiptKeepsOriginalUnknownWithoutRepeatingWrite() {
        for(target in listOf("POST","PUT")) {
            val methods=mutableListOf<String>();val guard=Guard();val t=transport(client{r->methods.add(r.method);when(r.method){"POST"->response(r,if(target=="POST")"{}" else """{"content_uri":"mxc://qa.invalid/opaque"}""");"PUT"->response(r,"{}");else->response(r,event())}})
            val original=capture(t,guard);failure{original.send()};val first=checkNotNull(original.retainedFailure());assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertTrue(t.hasRetainedWork());assertNull(t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t));val expected=if(target=="POST")listOf("POST") else listOf("POST","PUT");assertEquals(expected,methods);failure{original.send()};assertSame(first,original.retainedFailure());assertEquals(expected,methods)
        }
    }
    @Test fun postPutAndEventFinalCurrentKeepExactSelectedResponse() {
        for(target in listOf("POST","PUT","GET")) {
            val guard=Guard();var after=0;var closed=false;var closes=0;val cause=IOException("PUBLIC final current "+target);val methods=mutableListOf<String>();var selected:Response?=null;var selectedSource:BufferedSource?=null
            guard.callback={if(closed && ++after==2)throw cause}
            val t=transport(client {r->methods.add(r.method);val payload=when(r.method){"POST"->"""{"content_uri":"mxc://qa.invalid/opaque"}""";"PUT"->"""{"event_id":"${'$'}PUBLIC"}""";else->event()}
                if(r.method!=target)response(r,payload) else {val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();closed=true}}.buffer();selectedSource=source;val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source};response(r,payload).newBuilder().body(body).build().also{selected=it}} })
            val original=capture(t,guard);failure{original.send()};assertEquals(target,VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertEquals(target,1,closes);assertTrue(target,t.hasRetainedWork());val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertNotNull(target,debt);assertSame(target,selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(target,selectedSource,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(target,cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(target,true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt));val count=methods.size;failure{original.send()};failure{t.close()};assertEquals(target,count,methods.size);assertEquals(target,1,closes)
        }
    }
    @Test fun unknownUploadDoesNotRepeatPostOrCreateNewOriginal() {
        var calls = 0
        val dropped = IOException("PUBLIC lost response")
        val t = transport(client { calls++; throw dropped })
        val guard = Guard(); val original = capture(t, guard)
        val err = failure { original.send() }
        assertTrue(err is VeilMatrixCiphertextHttpTransport.Failure)
        assertSame(dropped, original.retainedFailure())
        failure { original.send() }
        failure { capture(t, guard) }
        failure { t.close() }
        assertEquals(1, calls)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
    }
    @Test fun journalFailureStopsBeforeNetworkAndKeepsCause() {
        var calls = 0
        val t = transport(client { calls++; response(it, "{}") })
        val expected = IOException("PUBLIC durable marker failed")
        val guard = Guard().also { it.persistenceError = expected }
        val original = capture(t, guard)
        failure { original.send() }
        assertEquals(0, calls); assertSame(expected, original.retainedFailure()); assertTrue(t.hasRetainedWork())
    }
    @Test fun cancellationDuringResponseCloseCannotPublishMediaOrSendEvent() {
        val guard = Guard()
        var calls = 0
        val t = transport(client { r ->
            calls++
            val bytes = """{"content_uri":"mxc://qa.invalid/opaque"}""".toByteArray()
            val input = object : ForwardingSource(Buffer().write(bytes)) {
                override fun close() { super.close(); guard.stopped = true }
            }.buffer()
            val body = object : ResponseBody() {
                override fun contentType() = "application/json".toMediaType()
                override fun contentLength() = bytes.size.toLong()
                override fun source(): BufferedSource = input
            }
            Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build()
        })
        val original = capture(t, guard)
        failure { original.send() }
        assertEquals(1, calls); assertNull(original.snapshot().media)
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
    }
    @Test fun uncertainEventReadbackOnlyGetsAndNeverRepeatsPut() {
        val methods = mutableListOf<String>()
        var firstGet = true
        val t = transport(client { r ->
            methods.add(r.method)
            when(r.method) {
                "POST" -> response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
                "PUT" -> response(r, """{"event_id":"${'$'}PUBLIC"}""")
                else -> {
                    if (firstGet) { firstGet = false; throw IOException("PUBLIC lost readback") }
                    response(r, event())
                }
            }
        })
        val original = capture(t, Guard())
        failure { original.send() }
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.OBSERVED, original.readback().phase)
        assertEquals(listOf("POST","PUT","GET","GET"), methods)
        assertNotNull(original.retainedFailure()) // Historical first cause retained.
    }
    @Test fun mismatchedEventSenderIsNotObserved() {
        val t = transport(client { r ->
            when(r.method) {
                "POST" -> response(r, """{"content_uri":"mxc://qa.invalid/opaque"}""")
                "PUT" -> response(r, """{"event_id":"${'$'}PUBLIC"}""")
                else -> response(r, event(sender="@mallory:qa.invalid"))
            }
        })
        val original = capture(t, Guard()); failure { original.send() }
        assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN, original.snapshot().phase)
        failure { original.retireAfterNativeCommit {} }; assertTrue(t.hasRetainedWork())
    }
    @Test fun remoteMediaUsesOwnHomeserverAndMustMatchHash() {
        val paths = mutableListOf<List<String>>()
        val t = transport(client { r ->
            assertEquals("qa.invalid", r.url.host)
            assertNull(r.url.queryParameter("access_token"))
            paths.add(r.url.pathSegments)
            Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC")
                .body(clearCipher.toResponseBody("application/octet-stream".toMediaType())).build()
        })
        val content = VeilMatrixCiphertextHttpTransport.Content(id.toString(),2,"mxc://remote.invalid/opaque",digest(clearCipher),clearCipher.size)
        assertArrayEquals(clearCipher, t.download(content,Guard()))
        assertEquals(listOf("_matrix","client","v1","media","download","remote.invalid","opaque"), paths.single())
        failure { t.download(content.copy(sha256="0".repeat(64)),Guard()) }
    }
    @Test fun oversizedJsonAndRedirectNeverBecomeUploadSuccess() {
        for (code in listOf(200, 307)) {
            var calls=0
            val t=transport(client { r ->
                calls++
                response(r,if(code==200)" ".repeat(8193) else """{"content_uri":"mxc://qa.invalid/opaque"}""",code)
            })
            val original=capture(t,Guard());failure { original.send() }
            assertEquals(1,calls);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase)
        }
    }
    private fun initialContent() = content().put("version", 3).put("ciphertext_type", 3)
        .put("purpose", VeilMatrixCiphertextHttpTransport.INITIAL_SESSION_PURPOSE)
        .put("recipient_bundle_sha256", "b".repeat(64))

    @Test fun explicitV3MetadataSelectsInitialButOrdinaryPreKeyDoesNot() {
        val initial = VeilMatrixCiphertextHttpTransport.parseContent(initialContent().toString())
        assertTrue(initial.initialSession); assertEquals("b".repeat(64), initial.recipientBundleSha256)
        val ordinary = VeilMatrixCiphertextHttpTransport.parseContent(content().put("ciphertext_type", 3).toString())
        assertFalse(ordinary.initialSession); assertNull(ordinary.purpose); assertNull(ordinary.recipientBundleSha256)
    }
    @Test fun initialMetadataCannotBeSmuggledIntoOrdinaryV2() {
        failure { VeilMatrixCiphertextHttpTransport.parseContent(initialContent().put("version", 2).toString()) }
        failure { VeilMatrixCiphertextHttpTransport.parseContent(content().put("purpose", VeilMatrixCiphertextHttpTransport.INITIAL_SESSION_PURPOSE).toString()) }
    }
    @Test fun closedInitialKeysAndTypesAreMandatory() {
        for (key in listOf("purpose", "recipient_bundle_sha256", "ciphertext"))
            failure { VeilMatrixCiphertextHttpTransport.parseContent(initialContent().also { it.remove(key) }.toString()) }
        for (value in listOf(initialContent().put("extra", true), initialContent().put("version", "3"),
            initialContent().put("version", 4), initialContent().put("ciphertext_type", 2),
            initialContent().put("purpose", "SOCIAL_OTHER")))
            failure { VeilMatrixCiphertextHttpTransport.parseContent(value.toString()) }
    }
    @Test fun initialDigestAndLogicalRemainCanonical() {
        for (bad in listOf("B".repeat(64), "b".repeat(63), "b".repeat(65), "z".repeat(64)))
            failure { VeilMatrixCiphertextHttpTransport.parseContent(initialContent().put("recipient_bundle_sha256", bad).toString()) }
        failure { VeilMatrixCiphertextHttpTransport.parseContent(initialContent().put("sender_message_id", "00000000-0000-1000-8000-000000000001").toString()) }
        failure { VeilMatrixCiphertextHttpTransport.parseContent(initialContent().put("sender_message_id", "00000000-0000-4000-8000-00000000000A").toString()) }
    }
    @Test fun duplicateInitialKeysAndTrailingJsonAreRejected() {
        val raw = initialContent().toString()
        failure { VeilMatrixCiphertextHttpTransport.parseContent(raw.dropLast(1) + ",\"purpose\":\"SOCIAL_OTHER\"}") }
        failure { VeilMatrixCiphertextHttpTransport.parseContent(raw + "{}") }
    }

    @Test fun strictExistingEnvelopeDoesNotAcceptNumericStringsOrTrailingData() {
        for (value in listOf(
            content().put("ciphertext_type","2").toString(),
            content().also { it.getJSONObject("ciphertext").put("size",clearCipher.size.toString()) }.toString(),
            content().toString()+"{}"
        )) failure { VeilMatrixCiphertextHttpTransport.parseContent(value) }
    }
    @Test fun transportObservationDoesNotBypassNativeCommitOrSecureConfig() {
        failure { VeilMatrixCiphertextHttpTransport.create("http://qa.invalid/","PUBLIC".toCharArray()) }
        failure { VeilMatrixCiphertextHttpTransport.create("https://qa.invalid/?token=x","PUBLIC".toCharArray()) }
        failure { VeilMatrixCiphertextHttpTransport.create("https://qa.invalid/","bad\nvalue".toCharArray()) }
        val t=transport(client { r ->
            when(r.method) {
                "POST"->response(r,"""{"content_uri":"mxc://qa.invalid/opaque"}""")
                "PUT"->response(r,"""{"event_id":"${'$'}PUBLIC"}""")
                else->response(r,event())
            }
        })
        val original=capture(t,Guard());original.send()
        val refused=IllegalStateException("PUBLIC native commit refused")
        assertSame(refused,failure { original.retireAfterNativeCommit { throw refused } })
        assertTrue(t.hasRetainedWork())
    }
    @Test fun public503OnEffectfulUploadRetainsOriginalAndDoesNotResend() {
        val methods=mutableListOf<String>(); val t=transport(client { request -> methods.add(request.method); response(request,"{}",503) }); val original=capture(t,Guard())
        failure { original.send() }; assertNotNull(original.retainedFailure()); assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase)
        failure { original.send() }; assertEquals(listOf("POST"),methods)
    }

    @Test fun originalEventReadbackCloseFailureRetainsOriginalWithoutRepeatingWrites() {
        val methods=mutableListOf<String>();var closes=0
        val t=transport(client { r -> methods.add(r.method);when(r.method){
            "POST" -> response(r,"""{"content_uri":"mxc://qa.invalid/opaque"}""")
            "PUT" -> response(r,"""{"event_id":"${'$'}PUBLIC"}""")
            else -> { val source=object:okio.ForwardingSource(Buffer().writeUtf8(event())){override fun close(){closes++;super.close();throw IOException("PUBLIC event close")}}.buffer()
                val body=object:okhttp3.ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};response(r,event()).newBuilder().body(body).build() }
        } })
        val guard=Guard();val original=capture(t,guard);val observed=failure{original.send()};assertTrue(observed is VeilMatrixCiphertextHttpTransport.Failure)
        val first=checkNotNull(original.retainedFailure());assertEquals("PUBLIC event close",first.cause?.message);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase)
        failure{original.send()};failure{original.retireAfterNativeCommit{}};failure{t.close()};assertSame(first,original.retainedFailure());assertEquals(listOf("POST","PUT","GET"),methods);assertEquals(1,closes);assertTrue(t.hasRetainedWork())
    }
    @Test fun savedEventMismatchRejectsWithoutBlockingLaterRead() {
        var bad=false;val methods=mutableListOf<String>();var closes=0
        val t=transport(client{r->methods.add(r.method);when(r.method){"POST"->response(r,"""{"content_uri":"mxc://qa.invalid/opaque"}""");"PUT"->response(r,"""{"event_id":"${'$'}PUBLIC"}""");else->{val payload=if(bad)event().replace("PUBLIC\"","OTHER\"") else event();val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close()}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source};response(r,payload).newBuilder().body(body).build()}}})
        val original=output().use{t.capture(it,"!room:qa.invalid","@alice:qa.invalid",id.toString(),Guard())};val saved=original.send();original.retireAfterNativeCommit{};bad=true;val error=failure{t.observeSavedEvent(saved,{})};assertTrue(error is IllegalArgumentException);assertFalse(t.hasRetainedWork());bad=false;t.observeSavedEvent(saved,{});assertEquals(listOf("POST","PUT","GET","GET","GET"),methods);assertEquals(3,closes);t.close()
    }
    @Test fun messageCiphertextHashRejectsWithoutBlockingLaterRead() {
        var calls=0;val payload=clearCipher;val t=transport(client{r->calls++;Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(payload.toResponseBody("application/octet-stream".toMediaType())).build()});val c=VeilMatrixCiphertextHttpTransport.parseContent(content().toString());val wrong=c.copy(sha256="0".repeat(64));val error=failure{t.download(wrong,Guard())};assertTrue(error is IllegalArgumentException);assertFalse(t.hasRetainedWork());assertArrayEquals(payload,t.download(c,Guard()));assertEquals(2,calls);t.close()
    }
    @Test fun savedEventCloseFailureNeverReturnsObserved() {
        val methods=mutableListOf<String>();var closes=0;var failClose=false
        val t=transport(client { r -> methods.add(r.method);when(r.method){
            "POST" -> response(r,"""{"content_uri":"mxc://qa.invalid/opaque"}""")
            "PUT" -> response(r,"""{"event_id":"${'$'}PUBLIC"}""")
            else -> {val source=object:okio.ForwardingSource(Buffer().writeUtf8(event())){override fun close(){closes++;super.close();if(failClose)throw IOException("PUBLIC saved event close")}}.buffer();val body=object:okhttp3.ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};response(r,event()).newBuilder().body(body).build()}
        } })
        val original=output().use { t.capture(it,"!room:qa.invalid","@alice:qa.invalid",id.toString(),Guard()) };val saved=original.send();failClose=true
        val observed=failure{t.observeSavedEvent(saved,{})};assertEquals("PUBLIC saved event close",observed.cause?.message);assertEquals(2,closes);assertEquals(listOf("POST","PUT","GET","GET"),methods);assertTrue(t.hasRetainedWork())
    }    private fun effectfulResponseCloseFailureMustRemainUnknown(failingMethod:String) {
        val methods=mutableListOf<String>();var closes=0
        val t=transport(client { r -> methods.add(r.method);val payload=when(r.method){"POST"->"""{"content_uri":"mxc://qa.invalid/opaque"}""";"PUT"->"""{"event_id":"${'$'}PUBLIC"}""";else->event()}
            if(r.method!=failingMethod)response(r,payload) else {
                val source=object:okio.ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();throw IOException("PUBLIC effectful close")}}.buffer()
                val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source}
                response(r,payload).newBuilder().body(body).build()
            }
        })
        val original=capture(t,Guard());val observed=failure{original.send()};assertTrue(observed is VeilMatrixCiphertextHttpTransport.Failure)
        assertNotNull(original.retainedFailure());assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertTrue(t.hasRetainedWork());assertEquals(1,closes)
        assertNull(original.snapshot().eventId);if(failingMethod=="POST")assertNull(original.snapshot().media) else assertEquals("mxc://qa.invalid/opaque",original.snapshot().media)
        val expected=if(failingMethod=="POST")listOf("POST") else listOf("POST","PUT");assertEquals(expected,methods)
        failure{original.send()};failure{t.close()};assertEquals(expected,methods)
    }
    @Test fun postCloseFailureMustNotContinueOrReplay(){effectfulResponseCloseFailureMustRemainUnknown("POST")}
    @Test fun putCloseFailureMustNotContinueOrReplay(){effectfulResponseCloseFailureMustRemainUnknown("PUT")}
    @Test fun effectfulCurrentFailureRetainsFirstAndLateCloseWithoutReplay() {
        val methods=mutableListOf<String>();var closes=0;val guard=Guard()
        val t=transport(client { r -> methods.add(r.method);guard.stopped=true;val source=object:okio.ForwardingSource(Buffer().writeUtf8("""{"content_uri":"mxc://qa.invalid/opaque"}""")){override fun close(){closes++;super.close();throw IOException("PUBLIC effectful late close")}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};response(r,"{}").newBuilder().body(body).build() })
        val original=capture(t,guard);failure{original.send()};val first=checkNotNull(original.retainedFailure());assertEquals("PUBLIC source stopped",first.message);assertEquals("PUBLIC effectful late close",first.suppressed.single().message);assertEquals(VeilMatrixCiphertextHttpTransport.Phase.UNKNOWN,original.snapshot().phase);assertEquals(1,closes)
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t)
        assertSame(first,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertSame(first.suppressed.single(),debt.javaClass.getDeclaredField("closeFailure").apply{isAccessible=true}.get(debt))
        guard.stopped=false;failure{original.send()};assertSame(first,original.retainedFailure());assertEquals(listOf("POST"),methods);assertTrue(t.hasRetainedWork())
    }
    private fun savedEventCloseDebt(afterPhysicalClose:Boolean) {
        var failClose=false;var closes=0;val methods=mutableListOf<String>();var weak:java.lang.ref.WeakReference<BufferedSource>?=null;val cause=IOException("PUBLIC saved close debt")
        val t=transport(client {r->methods.add(r.method);when(r.method){"POST"->response(r,"""{"content_uri":"mxc://qa.invalid/opaque"}""");"PUT"->response(r,"""{"event_id":"${'$'}PUBLIC"}""");else->{val source=object:ForwardingSource(Buffer().writeUtf8(event())){override fun close(){closes++;if(!failClose || afterPhysicalClose)super.close();if(failClose)throw cause}}.buffer();if(failClose)weak=java.lang.ref.WeakReference(source);val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};response(r,event()).newBuilder().body(body).build()}}})
        val original=output().use{t.capture(it,"!room:qa.invalid","@alice:qa.invalid",id.toString(),Guard())};val saved=original.send();original.retireAfterNativeCommit{};assertFalse(t.hasRetainedWork());failClose=true
        val error=failure{t.observeSavedEvent(saved,{})};assertSame(cause,error.cause);assertTrue(t.hasRetainedWork());failure{t.close()};System.gc();assertNotNull(weak?.get());assertEquals(2,closes)
        val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(weak?.get(),debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt))
        failure{t.observeSavedEvent(saved,{})};val newGuard=Guard();failure{capture(t,newGuard)};assertTrue(newGuard.saved.isEmpty());assertEquals(listOf("POST","PUT","GET","GET"),methods);assertEquals(2,closes)
    }
    @Test fun savedEventCloseBeforePhysicalFailureRetainsResponse(){savedEventCloseDebt(false)}
    @Test fun savedEventCloseAfterPhysicalFailureRetainsResponse(){savedEventCloseDebt(true)}
    @Test fun selectedEventAndEffectfulResponsesUseOnlyTheirFirstSource() {
        data class Track(var calls:Int=0,var firstClosed:Int=0,var secondClosed:Int=0)
        val methods=mutableListOf<String>();val tracks=mutableListOf<Track>()
        val t=transport(client{r->methods.add(r.method);val payload=when(r.method){"POST"->"""{"content_uri":"mxc://qa.invalid/opaque"}""";"PUT"->"""{"event_id":"${'$'}PUBLIC"}""";else->event()};val track=Track();tracks.add(track)
            val a=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){track.firstClosed++;super.close()}}.buffer()
            val b=object:ForwardingSource(Buffer()){override fun close(){track.secondClosed++;super.close()}}.buffer()
            val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source():BufferedSource{track.calls++;return if(track.calls==1)a else b}};response(r,payload).newBuilder().body(body).build()})
        val original=output().use{t.capture(it,"!room:qa.invalid","@alice:qa.invalid",id.toString(),Guard())};val saved=original.send();t.observeSavedEvent(saved,{})
        assertEquals(listOf("POST","PUT","GET","GET"),methods);assertEquals(4,tracks.size);tracks.forEach{assertEquals(1,it.calls);assertEquals(1,it.firstClosed);assertEquals(0,it.secondClosed)}
    }
    @Test fun incomingCiphertextReadUsesAndClosesTheSameSelectedSource() {
        var calls=0;var firstCloses=0;var secondCloses=0
        val a=object:ForwardingSource(Buffer().write(clearCipher)){override fun close(){firstCloses++;super.close()}}.buffer()
        val b=object:ForwardingSource(Buffer()){override fun close(){secondCloses++;super.close()}}.buffer()
        val t=transport(client{r->val body=object:ResponseBody(){override fun contentType()="application/octet-stream".toMediaType();override fun contentLength()=clearCipher.size.toLong();override fun source():BufferedSource{calls++;return if(calls==1)a else b}};Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build()})
        val content=VeilMatrixCiphertextHttpTransport.Content(id.toString(),2,"mxc://remote.invalid/opaque",digest(clearCipher),clearCipher.size);val read=t.download(content,Guard());assertArrayEquals(clearCipher,read);read.fill(0)
        assertEquals(1,calls);assertEquals(1,firstCloses);assertEquals(0,secondCloses)
    }

}


/** New /sync controls only; never an actual Matrix server or authorization. */
class VeilMatrixCiphertextSyncTest {
    private class Guard : VeilMatrixCiphertextHttpTransport.Guard {
        var live = true
        var callback: (() -> Unit)? = null
        override fun checkCurrent() { callback?.invoke(); check(live) { "PUBLIC sync cancelled" } }
        override fun persistOriginal(snapshot: VeilMatrixCiphertextHttpTransport.Snapshot) =
            throw AssertionError("read-only sync cannot commit an operation")
    }
    private fun transport(block: (Request) -> Response) = VeilMatrixCiphertextHttpTransport.control(
        "https://qa.invalid/", "PUBLIC-sync-token".toCharArray(), OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .addInterceptor { block(it.request()) }.build())
    private fun response(r: Request, body: JSONObject) = Response.Builder().request(r)
        .protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC")
        .body(body.toString().toResponseBody("application/json".toMediaType())).build()
    @Test fun androidNonStringEventTypeNeverCompletesSyncOrHistory() {
        var accepted=0
        for(value in listOf<Any>(7,true,JSONObject.NULL)) for(kind in listOf("sync","history")) {
            val event=JSONObject().put("type",value).put("room_id","!room:qa.invalid");val t=transport{r->val payload=if(kind=="sync")JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject().put("join",JSONObject().put("!room:qa.invalid",JSONObject().put("timeline",JSONObject().put("events",org.json.JSONArray().put(event)))))) else JSONObject().put("start","PUBLIC-from").put("end","PUBLIC-next").put("chunk",org.json.JSONArray().put(event));response(r,payload)}
            val result=runCatching{if(kind=="sync")t.sync(null,listOf("!room:qa.invalid"),Guard()) else t.history("!room:qa.invalid","PUBLIC-from",Guard())};println("ANDROID_EVENT_TYPE kind=$kind raw=$value accepted=${result.isSuccess}");if(result.isSuccess)accepted++
        }
        assertEquals(0,accepted)
    }
    @Test fun legalUnknownStringEventTypeIsSkippedWithoutChangingCursorSemantics() {
        for(kind in listOf("sync","history")) {val event=JSONObject().put("type","PUBLIC.other").put("room_id","!room:qa.invalid");val t=transport{r->val payload=if(kind=="sync")JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject().put("join",JSONObject().put("!room:qa.invalid",JSONObject().put("timeline",JSONObject().put("events",org.json.JSONArray().put(event)))))) else JSONObject().put("start","PUBLIC-from").put("end","PUBLIC-next").put("chunk",org.json.JSONArray().put(event));response(r,payload)};if(kind=="sync"){val b=t.sync(null,listOf("!room:qa.invalid"),Guard());assertTrue(b.events.isEmpty());assertEquals("PUBLIC-next",b.next)}else{val p=t.history("!room:qa.invalid","PUBLIC-from",Guard());assertTrue(p.events.isEmpty());assertEquals("PUBLIC-next",p.end)}}
    }
    @Test fun duplicateCursorCloseOrCurrentFailureRetainsOriginalFirst() {
        for(kind in listOf("sync","history")) for(mode in listOf("close","current")) {
            val guard=Guard();var closed=false;var calls=0;var closes=0;val cause=IOException("PUBLIC duplicate "+mode);var selected:Response?=null;var held:BufferedSource?=null
            guard.callback={if(closed && mode=="current")throw cause}
            val payload=if(kind=="sync")"""{"next_batch":"OLD","next_\u0062atch":"NEW","rooms":{}}""" else """{"start":"PUBLIC-from","end":"OLD","\u0065nd":"NEW","chunk":[]}"""
            val t=transport{r->calls++;val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();closed=true;if(mode=="close")throw cause}}.buffer();held=source;val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source};Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build().also{selected=it}}
            assertNotNull(runCatching{if(kind=="sync")t.sync(null,listOf("!room:qa.invalid"),guard) else t.history("!room:qa.invalid","PUBLIC-from",guard)}.exceptionOrNull());assertTrue(t.hasRetainedWork());val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertSame(selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(held,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));runCatching{t.close()};runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())};assertEquals(1,calls);assertEquals(1,closes)
        }
    }
    @Test fun duplicateCursorNamesIncludingEscapesCannotBeAccepted() {
        var admitted=0
        for(field in listOf("next_batch","prev_batch","start","end")) for(escaped in listOf(false,true)) {
            val spelling=if(escaped) "\\u"+field[0].code.toString(16).padStart(4,'0')+field.substring(1) else field
            val payload=when(field){
                "next_batch"->"""{"next_batch":"PUBLIC-old","$spelling":"PUBLIC-new","rooms":{}}"""
                "prev_batch"->"""{"next_batch":"PUBLIC-next","rooms":{"join":{"!room:qa.invalid":{"timeline":{"limited":true,"prev_batch":"PUBLIC-old","$spelling":"PUBLIC-new","events":[]}}}}}"""
                "start"->"""{"start":"PUBLIC-old","$spelling":"PUBLIC-from","chunk":[]}"""
                else->"""{"start":"PUBLIC-from","end":"PUBLIC-old","$spelling":"PUBLIC-new","chunk":[]}"""
            }
            val t=transport{r->Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(payload.toResponseBody("application/json".toMediaType())).build()}
            val result=runCatching{if(field=="start"||field=="end")t.history("!room:qa.invalid","PUBLIC-from",Guard()) else t.sync(null,listOf("!room:qa.invalid"),Guard())};val error=result.exceptionOrNull();val accepted=result.isSuccess||error is VeilMatrixCiphertextHttpTransport.SyncWindow
            println("ANDROID_DUP field=$field escaped=$escaped accepted=$accepted outcome=${error?.javaClass?.simpleName ?: "SUCCESS"}");if(accepted)admitted++
        }
        assertEquals("ambiguous cursor keys must reject",0,admitted)
    }
    @Test fun escapedUnicodeCursorAndIgnoredContentRemainValid() {
        val raw="""{"next_\u0062atch":"PUBLIC-\u0061-\\tail","ignored":{"text":"\"quoted\" / \uD83D\uDE00"},"rooms":{}}"""
        val t=transport{r->Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(raw.toResponseBody("application/json".toMediaType())).build()}
        assertEquals("PUBLIC-a-\\tail",t.sync(null,listOf("!room:qa.invalid"),Guard()).next)
    }
    @Test fun androidNonStringTokensNeverBecomeCursors() {
        var accepted=0
        for(value in listOf<Any>(7,true,JSONObject.NULL)) for(field in listOf("next_batch","prev_batch","start","end")) {
            val guard=Guard();val t=transport{r->val payload=when(field){
                "next_batch"->JSONObject().put("next_batch",value).put("rooms",JSONObject())
                "prev_batch"->JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject().put("join",JSONObject().put("!room:qa.invalid",JSONObject().put("timeline",JSONObject().put("limited",true).put("prev_batch",value).put("events",org.json.JSONArray())))))
                "start"->JSONObject().put("start",value).put("chunk",org.json.JSONArray())
                else->JSONObject().put("start","PUBLIC-from").put("end",value).put("chunk",org.json.JSONArray())
            };response(r,payload)}
            val result=runCatching{if(field=="start")t.history("!room:qa.invalid",value.toString(),guard) else if(field=="end")t.history("!room:qa.invalid","PUBLIC-from",guard) else t.sync(null,listOf("!room:qa.invalid"),guard)}
            val observed=result.exceptionOrNull();val acceptedValue=result.isSuccess || observed is VeilMatrixCiphertextHttpTransport.SyncWindow
            println("ANDROID_JSON token=$field raw=$value accepted=$acceptedValue result=${observed?.javaClass?.simpleName ?: "SUCCESS"}");if(acceptedValue)accepted++
        }
        assertEquals("non-string cursor token must be rejected",0,accepted)
    }
    @Test fun oneSyncUsesOriginalCursorAuthorizationAndExactBoundedFilter() {
        var calls = 0
        val t = transport { r ->
            calls++
            assertEquals("GET", r.method); assertEquals("/_matrix/client/v3/sync", r.url.encodedPath)
            assertEquals("Bearer PUBLIC-sync-token", r.header("Authorization"))
            assertEquals("PUBLIC/since+token", r.url.queryParameter("since"))
            assertEquals("0", r.url.queryParameter("timeout")); assertEquals("offline", r.url.queryParameter("set_presence"))
            assertNull(r.url.queryParameter("access_token"))
            val filter = JSONObject(checkNotNull(r.url.queryParameter("filter"))).getJSONObject("room")
            assertEquals("!room:qa.invalid", filter.getJSONArray("rooms").getString(0))
            assertEquals(32, filter.getJSONObject("timeline").getInt("limit"))
            assertEquals(VeilMatrixCiphertextHttpTransport.EVENT, filter.getJSONObject("timeline").getJSONArray("types").getString(0))
            response(r, JSONObject().put("next_batch", "PUBLIC/next+token").put("rooms", JSONObject()))
        }
        val result = t.sync("PUBLIC/since+token", listOf("!room:qa.invalid"), Guard())
        assertEquals("PUBLIC/next+token", result.next); assertEquals("PUBLIC/since+token", result.since)
        assertTrue(result.events.isEmpty()); assertEquals(1, calls)
    }
    @Test fun limitedGapCarriesOriginalBoundariesWithoutAcceptedEvents() {
        val t = transport { r -> response(r, JSONObject().put("next_batch", "PUBLIC-next")
            .put("rooms", JSONObject().put("join", JSONObject().put("!room:qa.invalid",
                JSONObject().put("timeline", JSONObject().put("limited", true).put("prev_batch", "PUBLIC-prev")
                    .put("events", org.json.JSONArray())))))) }
        try { t.sync("PUBLIC-since", listOf("!room:qa.invalid"), Guard()); fail("gap accepted") }
        catch (gap: VeilMatrixCiphertextHttpTransport.SyncGap) {
            assertEquals("PUBLIC-since", gap.since); assertEquals("PUBLIC-next", gap.next)
            assertEquals("PUBLIC-prev", gap.previous); assertEquals("!room:qa.invalid", gap.room)
        }
    }
    @Test fun outOfScopeRoomAndOversizedTimelineAreRejected() {
        for (unknown in listOf(true, false)) {
            val t = transport { r ->
                val events = org.json.JSONArray()
                if (!unknown) repeat(33) { events.put(JSONObject().put("type", "PUBLIC-irrelevant")) }
                response(r, JSONObject().put("next_batch", "PUBLIC-next").put("rooms",
                    JSONObject().put("join", JSONObject().put(if (unknown) "!unknown:qa.invalid" else "!room:qa.invalid",
                        JSONObject().put("timeline", JSONObject().put("limited", false).put("events", events))))))
            }
            try { t.sync(null, listOf("!room:qa.invalid"), Guard()); fail("scope/bound bypassed") }
            catch (_: IllegalArgumentException) {}
        }
    }
    @Test fun cancelledCurrentCannotReturnAParsedBatch() {
        val guard = Guard()
        val t = transport { r -> guard.live = false; response(r, JSONObject().put("next_batch", "PUBLIC-next")) }
        try { t.sync(null, listOf("!room:qa.invalid"), guard); fail("cancelled batch returned") }
        catch (error: IllegalStateException) { assertEquals("PUBLIC sync cancelled", error.message) }
    }
    @Test fun authenticatedHistoryUsesExactBackwardCursorAndDoesNotExhaustEmptyPage() {
        var calls = 0
        var expectedHash: String? = null
        val t = transport { r ->
            calls++
            assertEquals("GET", r.method)
            assertEquals("b", r.url.queryParameter("dir"))
            assertEquals("32", r.url.queryParameter("limit"))
            assertEquals("PUBLIC-from", r.url.queryParameter("from"))
            assertNull(r.url.queryParameter("to"))
            assertEquals("Bearer PUBLIC-sync-token", r.header("Authorization"))
            val body = JSONObject().put("start", "PUBLIC-from").put("end", "PUBLIC-middle")
                .put("chunk", org.json.JSONArray())
            expectedHash = java.security.MessageDigest.getInstance("SHA-256")
                .digest(body.toString().toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }
            response(r, body)
        }
        val page = t.history("!room:qa.invalid", "PUBLIC-from", Guard())
        assertTrue(page.events.isEmpty()); assertEquals("PUBLIC-middle", page.end); assertEquals(1, calls)
        assertEquals(expectedHash, page.responseSha256)
    }
    @Test fun historyMissingEndIsExplicitAndDoesNotAttestAnOriginalBoundary() {
        val t = transport { r ->
            assertEquals("PUBLIC-from", r.url.queryParameter("from")); assertEquals("b", r.url.queryParameter("dir"))
            response(r, JSONObject().put("start", "PUBLIC-from").put("chunk", org.json.JSONArray()))
        }
        val page = t.history("!room:qa.invalid", "PUBLIC-from", Guard())
        assertNull(page.end); assertTrue(page.events.isEmpty())
    }
    @Test fun historyWrongStartOrNonadvancingEndIsRejected() {
        for (wrong in listOf(true, false)) {
            val t = transport { r -> response(r, JSONObject().put("start", if (wrong) "PUBLIC-other" else "PUBLIC-from")
                .put("end", "PUBLIC-from").put("chunk", org.json.JSONArray())) }
            try { t.history("!room:qa.invalid", "PUBLIC-from", Guard()); fail("wrong history accepted") }
            catch (_: IllegalArgumentException) { assertTrue(wrong) }
            catch (_: IllegalStateException) { assertFalse(wrong) }
        }
    }
    @Test fun rateResponseCloseFailureRetainsDebtAndBlocksRepeat() {
        for(code in listOf(429,503)) {
            var closes=0;var calls=0;val cause=IOException("PUBLIC rate close debt")
            val t=transport {r->calls++;val source=object:ForwardingSource(Buffer().writeUtf8("{}")){override fun close(){closes++;super.close();throw cause}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=-1L;override fun source()=source};Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(code).message("PUBLIC").header("Retry-After","1").body(body).build()}
            val first=runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())}.exceptionOrNull();assertNotNull(first);assertTrue(t.hasRetainedWork());assertNotNull(runCatching{t.close()}.exceptionOrNull());assertNotNull(runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())}.exceptionOrNull());assertEquals(1,calls);assertEquals(1,closes)
            val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt))
        }
    }
    @Test fun lateCurrentAfterCloseRetainsSelectedSyncHistoryAndRateResponse() {
        for (kind in listOf("sync", "history", "legacy429", "header429", "header503", "plain503")) {
            val guard=Guard(); var calls=0; var closes=0; var selected:Response?=null; var selectedSource:BufferedSource?=null
            val payload=when(kind){"sync"->JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject()).toString();"history"->JSONObject().put("start","PUBLIC-from").put("chunk",org.json.JSONArray()).toString();"legacy429"->"""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1}""";else->"{}"}
            val t=transport { r -> calls++; val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();guard.live=false}}.buffer(); selectedSource=source
                val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source}
                val code=if(kind=="legacy429"||kind=="header429")429 else if(kind=="header503"||kind=="plain503")503 else 200
                val b=Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(code).message("PUBLIC").body(body);if(kind=="header429"||kind=="header503")b.header("Retry-After","1");b.build().also{selected=it} }
            val failure=runCatching { if(kind=="history")t.history("!room:qa.invalid","PUBLIC-from",guard) else t.sync(null,listOf("!room:qa.invalid"),guard) }.exceptionOrNull()
            assertNotNull(kind,failure);assertTrue(kind,t.hasRetainedWork());assertNotNull(runCatching{t.close()}.exceptionOrNull())
            val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertNotNull(kind,debt)
            assertSame(kind,selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(kind,selectedSource,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt))
            assertEquals(kind,true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt));assertNotNull(kind,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt))
            runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())};assertEquals(kind,1,calls);assertEquals(kind,1,closes)
        }
    }
    @Test fun parsedSyncHistoryFinalCurrentRetainsOriginalResponse() {
        for(kind in listOf("sync","history")) {
            val guard=Guard();var after=0;var closed=false;var closes=0;var calls=0;val cause=IOException("PUBLIC final "+kind);var selected:Response?=null;var sourceRef:BufferedSource?=null
            guard.callback={if(closed && ++after==2)throw cause}
            val payload=if(kind=="sync")JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject()).toString() else JSONObject().put("start","PUBLIC-from").put("chunk",org.json.JSONArray()).toString()
            val t=transport {r->calls++;val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();closed=true}}.buffer();sourceRef=source;val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source};Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build().also{selected=it}}
            assertNotNull(runCatching{if(kind=="sync")t.sync(null,listOf("!room:qa.invalid"),guard) else t.history("!room:qa.invalid","PUBLIC-from",guard)}.exceptionOrNull());assertTrue(kind,t.hasRetainedWork());val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(selected,debt.javaClass.getDeclaredField("response").apply{isAccessible=true}.get(debt));assertSame(sourceRef,debt.javaClass.getDeclaredField("source").apply{isAccessible=true}.get(debt));assertSame(cause,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(true,debt.javaClass.getDeclaredField("closeReturned").apply{isAccessible=true}.get(debt));runCatching{t.close()};runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())};assertEquals(1,calls);assertEquals(1,closes)
        }
    }
    @Test fun invalidHistoryThenCurrentFailureKeepsFirstAndOriginalResponse() {
        val guard=Guard();var closed=false;var after=0;val cause=IOException("PUBLIC late current after bad response");var closes=0
        guard.callback={if(closed && ++after==2)throw cause}
        val payload=JSONObject().put("start","PUBLIC-other").put("chunk",org.json.JSONArray()).toString()
        val t=transport{r->val source=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){closes++;super.close();closed=true}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source()=source};Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("PUBLIC").body(body).build()}
        val first=runCatching{t.history("!room:qa.invalid","PUBLIC-from",guard)}.exceptionOrNull();assertTrue(first is IllegalArgumentException);assertSame(cause,first!!.suppressed.single());assertTrue(t.hasRetainedWork());val debt=t.javaClass.getDeclaredField("responseCloseDebt").apply{isAccessible=true}.get(t);assertSame(first,debt.javaClass.getDeclaredField("first").apply{isAccessible=true}.get(debt));assertEquals(1,closes)
    }
    @Test fun syncHistoryAndLegacy429UseOnlyFirstResponseSource() {
        for (kind in listOf("sync","history","legacy429","header429","header503","plain503")) {
            var sourceCalls=0;var firstCloses=0;var secondCloses=0
            val payload=when(kind){"sync"->JSONObject().put("next_batch","PUBLIC-next").put("rooms",JSONObject()).toString();"history"->JSONObject().put("start","PUBLIC-from").put("chunk",org.json.JSONArray()).toString();"legacy429"->"""{"errcode":"M_LIMIT_EXCEEDED","retry_after_ms":1}""";else->"{}"}
            val t=transport{r->val a=object:ForwardingSource(Buffer().writeUtf8(payload)){override fun close(){firstCloses++;super.close()}}.buffer();val b=object:ForwardingSource(Buffer()){override fun close(){secondCloses++;super.close()}}.buffer();val body=object:ResponseBody(){override fun contentType()="application/json".toMediaType();override fun contentLength()=payload.toByteArray().size.toLong();override fun source():BufferedSource{sourceCalls++;return if(sourceCalls==1)a else b}};val code=if(kind=="legacy429" || kind=="header429")429 else if(kind=="header503" || kind=="plain503")503 else 200;val builder=Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(code).message("PUBLIC").body(body);if(kind=="header503" || kind=="header429")builder.header("Retry-After","1");builder.build()}
            when(kind){"sync"->t.sync(null,listOf("!room:qa.invalid"),Guard());"history"->t.history("!room:qa.invalid","PUBLIC-from",Guard());else->{val observed=runCatching{t.sync(null,listOf("!room:qa.invalid"),Guard())}.exceptionOrNull();if(kind=="plain503")assertTrue(observed is VeilMatrixCiphertextHttpTransport.SyncTemporarilyUnavailable && observed !is VeilMatrixCiphertextHttpTransport.SyncRateLimited) else assertTrue(observed is VeilMatrixCiphertextHttpTransport.SyncRateLimited)}}
            assertEquals(kind,1,sourceCalls);assertEquals(kind,1,firstCloses);assertEquals(kind,0,secondCloses)
        }
    }

}

