package com.ynx.social.matrix

import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.Timeout
import okio.buffer
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.net.InetAddress
import java.net.UnknownHostException
import java.security.MessageDigest
import java.util.ArrayDeque

/** Real normal Client HTTP, PUBLIC owner/HTTP fixtures only; no Native/Root/network. */
internal object VeilRuntimeCoreHttpTest {
    private const val UNKNOWN = "ENROLLMENT_UNKNOWN_RETAINED"
    private const val PENDING = "NATIVE_PROOF_AUTHORIZATION_REQUIRED"
    private lateinit var newOriginal: (VeilFirstDeviceChallengeWire.Request) -> VeilCryptoEngineOwner.FirstDeviceIntent
    fun run(factory: (VeilFirstDeviceChallengeWire.Request) -> VeilCryptoEngineOwner.FirstDeviceIntent, statusOnly: Boolean = false) {
        newOriginal=factory
        var passed=0
        fun case(name:String, action:()->Unit){if(statusOnly && !name.startsWith("core_"))return;action();passed++;println("PASS $name")}
        fun ready(f:Flow){f.select();f.current();f.client.borrowAccountChannel(f.original,f.prepared).retainNativeFactsUnadmitted();f.current()}
        fun fetch(f:Flow, nonce:ByteArray=f.nonce)=f.client.fetchRuntimeCoreOriginals(f.original,f.prepared,nonce)
        fun plan(f:Flow, body:String="{\"public\":\"opaque-original\"}", code:Int=200, mime:String=VeilSocialLoginClient.RUNTIME_CORE_MIME,
            close:()->Unit={})=f.calls.plan("native-core/startup",body,code=code,mime=mime,closeAction=close)
        case("opaque_exact_original_route_cookie_nonce_and_copy") {flow {f->
            ready(f);val previous=f.calls.requests.last();val body="{\"unknownToJava\":[1,2,3]}";val step=plan(f,body)
            val result=fetch(f) as VeilSocialLoginClient.Outcome.RuntimeCoreOriginals
            val request=f.calls.requests.last();expect(step.closeCount==1,"physical close missing")
            expect(request.url.encodedPath=="/m1qa/v4/first-device/native-core/startup","wrong route")
            expect(request.header("Accept")==VeilSocialLoginClient.RUNTIME_CORE_MIME,"wrong accept")
            expect(request.header("Cookie")==previous.header("Cookie")&&requestBytes(request).contentEquals(requestBytes(previous)),"body/nonce/cookie changed")
            expect(result.original===f.original&&result.prepared===f.prepared&&result.originalCopy().contentEquals(body.toByteArray()),"opaque original changed")
            result.originalCopy().fill(0);expect(result.originalCopy().contentEquals(body.toByteArray()),"copy changed retained original")
            val count=f.calls.requests.size;expect(fetch(f) is VeilSocialLoginClient.Outcome.ChallengeState&&f.calls.requests.size==count,"duplicate dispatch")
        }}
        case("requires_second_closed_source_refresh") {flow {f->
            f.select();f.current();val count=f.calls.requests.size
            expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused&&f.calls.requests.size==count,"premature Core dispatch")
        }}
        case("rejects_foreign_source_nonce_without_dispatch") {flow {f->
            ready(f);val count=f.calls.requests.size;val other=f.nonce.copyOf();other[0]=(other[0].toInt() xor 1).toByte()
            expect(fetch(f,other) is VeilSocialLoginClient.Outcome.Refused&&f.calls.requests.size==count,"foreign nonce")
        }}
        for(code in listOf(404,409,503))case("http_${code}_retains_unknown_without_replay") {flow {f->
            ready(f);plan(f,code=code);val result=fetch(f) as VeilSocialLoginClient.Outcome.Refused
            expect(result.httpStatus==code&&result.remoteOutcomeUnknown,"HTTP result replaced")
            val count=f.calls.requests.size;fetch(f);expect(f.calls.requests.size==count,"HTTP replay")
        }}
        for(mime in listOf("application/json",VeilSocialLoginClient.RUNTIME_CORE_MIME+"; charset=utf-8"))case("reject_mime_$mime") {flow {f->
            ready(f);plan(f,mime=mime);val result=fetch(f) as VeilSocialLoginClient.Outcome.Refused
            expect(result.reason==VeilSocialLoginClient.Failure.INVALID_RESPONSE,"MIME accepted")
        }}
        for(n in listOf(0,VeilSocialLoginClient.RUNTIME_CORE_LIMIT+1))case("reject_size_$n") {flow {f->
            ready(f);plan(f,"x".repeat(n));expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused,"bad size accepted")
        }}
        case("exact_maximum_opaque_transport") {flow {f->
            ready(f);plan(f,"x".repeat(VeilSocialLoginClient.RUNTIME_CORE_LIMIT));val result=fetch(f) as VeilSocialLoginClient.Outcome.RuntimeCoreOriginals
            expect(result.originalCopy().size==VeilSocialLoginClient.RUNTIME_CORE_LIMIT,"maximum rejected")
        }}
        case("late_close_failure_retains_observation_never_publishes_or_replays") {flow {f->
            ready(f);plan(f,close={throw IOException("PUBLIC_CLOSE_FAILURE")})
            expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused,"close failure published")
            expect(field("runtimeCoreOriginalsObserved").get(f.client)!=null,"observed bytes lost")
            val count=f.calls.requests.size;fetch(f);expect(f.calls.requests.size==count,"close failure replay")
        }}
        case("cancel_during_physical_close_rejects_publication") {flow {f->
            ready(f);plan(f,close={f.client.cancelLocal()});expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused,"late cancel published")
            val count=f.calls.requests.size;fetch(f);expect(f.calls.requests.size==count,"cancel replay")
        }}
        case("failed_second_source_close_cannot_enter_core_route") {flow {f->
            f.select();f.current();f.client.borrowAccountChannel(f.original,f.prepared).retainNativeFactsUnadmitted()
            f.planSource(true,close={throw IOException("PUBLIC_SOURCE_CLOSE")})
            expect(f.source(true) is VeilSocialLoginClient.Outcome.Refused,"source close accepted")
            val count=f.calls.requests.size;expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused&&f.calls.requests.size==count,"failed refresh admitted Core HTTP")
        }}
        case("timeout_keeps_original_attempt_without_replay") {flow {f->
            ready(f);f.calls.plan("native-core/startup","",executeFailure=java.io.InterruptedIOException("PUBLIC_TIMEOUT"),mime=VeilSocialLoginClient.RUNTIME_CORE_MIME)
            val result=fetch(f) as VeilSocialLoginClient.Outcome.Refused
            expect(result.reason==VeilSocialLoginClient.Failure.TIMEOUT&&result.remoteOutcomeUnknown,"timeout outcome lost")
            val count=f.calls.requests.size;fetch(f);expect(f.calls.requests.size==count,"timeout replay")
        }}
        case("cancel_before_dispatch_cannot_enter_core_route") {flow {f->
            ready(f);f.client.cancelLocal();val count=f.calls.requests.size
            expect(fetch(f) is VeilSocialLoginClient.Outcome.Refused&&f.calls.requests.size==count,"cancel entered Core route")
        }}
        case("core_zero_is_unadmitted_not_chat_grant") {
            expect(VeilNativeAccountChannel.runtimeCoreStatus(0)=="CORE_STARTUP_CURRENT_UNADMITTED","zero granted device")
            for(code in listOf(8,16,43,-1))expect(VeilNativeAccountChannel.runtimeCoreStatus(code)=="CORE_STARTUP_UNKNOWN_RETAINED","unknown lost")
            val exact=mapOf(1 to "CORE_STARTUP_RESOURCE_REQUIRED",2 to "CORE_STARTUP_BOUNDARY_REFUSED",4 to "CORE_STARTUP_THREAD_REFUSED",5 to "CORE_STARTUP_WINDOW_REFUSED",6 to "CORE_STARTUP_BUSY_RETAINED",7 to "CORE_STARTUP_BINDING_REFUSED")
            for((code,status) in exact)expect(VeilNativeAccountChannel.runtimeCoreStatus(code)==status,"Core status $code changed meaning")
        }
        println("PUBLIC Core HTTP normal-client controls: $passed passed; no actual Native/Root/network")
    }
    private fun field(name: String) = VeilSocialLoginClient::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun phase(client: VeilSocialLoginClient) = field("challengeState").get(client) as String
    private fun expect(value: Boolean, label: String) { if (!value) throw AssertionError(label) }
    private fun requestBytes(request: Request): ByteArray = Buffer().run { checkNotNull(request.body).writeTo(this); readByteArray() }
    private fun flow(ttlMs: Long = 30000, action: (Flow) -> Unit) {
        val fixture = Flow(ttlMs)
        try { action(fixture) } finally { fixture.client.close() }
    }

    private class Step(val path: String, val body: String, val code: Int, val cookies: List<String>,
        val executeFailure: IOException?, val closeAction: () -> Unit, val mime: String) { var closeCount = 0 }
    private class ScriptedCalls : Call.Factory {
        val requests = mutableListOf<Request>()
        private val steps = ArrayDeque<Step>()
        fun plan(operation: String, body: String, code: Int = 200, cookies: List<String> = emptyList(),
            executeFailure: IOException? = null, closeAction: () -> Unit = {}, mime: String = "application/json"): Step {
            val path = if (operation.startsWith("login/")) "/m1qa/v4/$operation" else "/m1qa/v4/first-device/$operation"
            return Step(path, body, code, cookies, executeFailure, closeAction, mime).also { steps.addLast(it) }
        }
        override fun newCall(request: Request): Call {
            val step = steps.pollFirst() ?: throw AssertionError("UNPLANNED_PUBLIC_CALL")
            expect(request.method == "POST" && request.url.encodedPath == step.path, "unexpected request route")
            requests.add(request)
            return object : Call {
                private var executed = false
                private var cancelled = false
                private val bounded = Timeout()
                override fun request() = request
                override fun execute(): Response {
                    expect(!executed, "same call executed twice"); executed = true
                    step.executeFailure?.let { throw it }
                    val stream = object : ForwardingSource(Buffer().writeUtf8(step.body)) {
                        override fun close() { step.closeCount++; step.closeAction(); super.close() }
                    }.buffer()
                    val body = object : ResponseBody() {
                        override fun contentType() = step.mime.toMediaType()
                        override fun contentLength() = -1L
                        override fun source(): BufferedSource = stream
                    }
                    return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(step.code)
                        .message("PUBLIC_FIXTURE").header("Content-Type", step.mime).body(body)
                        .apply { step.cookies.forEach { addHeader("Set-Cookie", it) } }.build()
                }
                override fun enqueue(responseCallback: Callback) { throw AssertionError("UNEXPECTED_ASYNC_CALL") }
                override fun cancel() { cancelled = true }
                override fun isExecuted() = executed
                override fun isCanceled() = cancelled
                override fun timeout() = bounded
                override fun clone(): Call = throw AssertionError("UNEXPECTED_CALL_CLONE")
            }
        }
    }

    private class Flow(ttlMs: Long) {
        val calls = ScriptedCalls()
        val client = VeilSocialLoginClient.publicFixture(calls, VeilSocialLoginProfile.M1_QA)
        private val pair = ByteArray(2657) { (it % 251 + 1).toByte() }.also { it[0] = 5 }
        private val proposal = ByteArray(2737).also {
            "YNXFDP02".toByteArray(Charsets.US_ASCII).copyInto(it)
            pair.copyOfRange(2625,2657).copyInto(it,8)
            ByteBuffer.wrap(it).putInt(40,1).putInt(44,1)
            pair.copyInto(it,48)
            MessageDigest.getInstance("SHA-256").digest(pair).copyInto(it,2705)
        }
        val request = VeilFirstDeviceChallengeWire.Request.fromProjection(proposal)
        val original = newOriginal(request)
        private val issued = System.currentTimeMillis() - 1000
        private val expires = System.currentTimeMillis() + ttlMs
        val nonce = ByteArray(32) { 9 }
        private val challengeBody = "{\"state\":\"CHALLENGE_ISSUED\",\"deviceAuthorization\":\"REQUIRED\",\"challenge\":" +
            json(linkedMapOf("operation" to request.operation, "nonce" to b64(nonce), "requestDigest" to request.digest,
                "issuedAtMs" to issued.toString(), "expiresMs" to expires.toString())) + "}"
        val challenge = VeilFirstDeviceChallengeWire.Challenge.decode(challengeBody, request)
        private val identity = "PUBLIC-FIXTURE-IDENTITY"
        private val device = "PUBLIC-FIXTURE-DEVICE"
        val preparedBody = makePrepared()
        val prepared: VeilFirstDeviceEnrollmentWire.Prepared
        val selectionBody = json(linkedMapOf("state" to "UNTRUSTED_SOURCE_SELECTION", "deviceAuthorization" to "REQUIRED",
            "scope" to b64(byteArrayOf(1)), "head" to "0".repeat(64), "catalog" to "1".repeat(64)))
        val evidenceBody = json(linkedMapOf("state" to "SOURCE_EVIDENCE_UNADMITTED", "deviceAuthorization" to "REQUIRED",
            "operation" to request.operation, "revision" to "1", "sourceEvidence" to b64(byteArrayOf(1, 2, 3))))

        init {
            val profile = VeilSocialLoginProfile.M1_QA
            val token = "A".repeat(43)
            val authorize = "https://wallet-auth.ynxweb4.com/v2/browser-sessions/authorize".toHttpUrl().newBuilder()
                .addQueryParameter("clientId", profile.clientId).addQueryParameter("origin", "https://social.ynxweb4.com")
                .addQueryParameter("redirectUri", profile.callback).addQueryParameter("state", token)
                .addQueryParameter("codeChallenge", token).addQueryParameter("codeChallengeMethod", "S256").build()
            calls.plan("login/start", "{\"authorizeUrl\":\"$authorize\"}", cookies = listOf(profile.cookieIdName, profile.cookieBindingName)
                .map { "$it=$token; Path=/; Secure; HttpOnly; SameSite=Lax" })
            expect(client.start(VeilSocialLoginClient.Intent.A) is VeilSocialLoginClient.Outcome.Authorization, "public login fixture start")
            calls.plan("login/account", "{\"status\":\"ACCOUNT_OBSERVED\",\"subject\":\"PUBLIC-FIXTURE\",\"generation\":1,\"deviceAuthorization\":\"REQUIRED\"}")
            expect(client.observeAccount() is VeilSocialLoginClient.Outcome.AccountObserved, "public account fixture")
            calls.plan("challenge", challengeBody)
            expect((client.issueFirstDevice(original) as? VeilSocialLoginClient.Outcome.ChallengeState)?.status == "CHALLENGE_ISSUED_UNVERIFIED", "public challenge fixture")
            calls.plan("prepare", preparedBody)
            expect((client.prepareFirstDevice(original) as? VeilSocialLoginClient.Outcome.ChallengeState)?.status == PENDING, "public prepare fixture")
            prepared = checkNotNull(client.retainedPreparation(original))
        }

        fun planSource(evidence: Boolean, close: () -> Unit = {}): Step = calls.plan(
            if (evidence) "source-current" else "source-selection", if (evidence) evidenceBody else selectionBody,
            closeAction = { expect(phase(client) == UNKNOWN, "phase restored before physical close"); close() })
        fun source(evidence: Boolean): VeilSocialLoginClient.Outcome = if (evidence)
            client.fetchFirstDeviceSource(original, prepared, nonce) else client.selectFirstDeviceSource(original, prepared)
        fun select() {
            val step = planSource(false)
            expect(source(false) is VeilSocialLoginClient.Outcome.SourceSelection, "selection fixture failed")
            expect(step.closeCount == 1, "selection response not closed exactly once")
            // Public registration fixture only; no Native trust is manufactured.
            val packet = ByteArray(4116)
            "YNXCSB01".toByteArray(Charsets.US_ASCII).copyInto(packet)
            ByteBuffer.wrap(packet).putLong(8, 1L).putInt(16, 1); packet[20] = 1
            val association = VeilFirstDeviceStorageWire.Association.decode(packet)
            calls.plan("storage-register", "{\"version\":1,\"state\":\"STORAGE_REGISTERED_UNADMITTED\",\"operation\":\"${request.operation}\",\"recordOriginal\":\"AQ\",\"keyEpoch\":\"1\",\"registrationRevision\":\"1\"}")
            expect(client.registerFirstDeviceStorage(original, prepared, nonce, association) is VeilSocialLoginClient.Outcome.StorageRegistered,
                "public storage-registration fixture failed")
        }
        fun current() {
            val step = planSource(true)
            val result = source(true)
            expect(result is VeilSocialLoginClient.Outcome.SourceEvidence, "evidence fixture failed")
            (result as VeilSocialLoginClient.Outcome.SourceEvidence).bytes.fill(0)
            expect(step.closeCount == 1, "evidence response not closed exactly once")
        }
        fun refused(result: VeilSocialLoginClient.Outcome, reason: VeilSocialLoginClient.Failure? = null) {
            expect(result is VeilSocialLoginClient.Outcome.Refused, "unexpected definitive success")
            if (reason != null) expect((result as VeilSocialLoginClient.Outcome.Refused).reason == reason, "wrong primary refusal")
            expect(phase(client) == UNKNOWN, "failure restored pending proof")
        }
        private fun finalizePublicFixture() = client.finalizeFirstDevice(original, prepared,
            ByteArray(64), ByteArray(4627), ByteArray(64), ByteArray(4627))
        fun noFinalize() {
            val count = calls.requests.size
            finalizePublicFixture()
            expect(calls.requests.size == count, "failed source permitted finalize IO")
        }
        fun finalizeOnce() {
            calls.plan("finalize", json(linkedMapOf("revision" to "1", "state" to "committed", "operation" to request.operation,
                "identity" to identity, "device" to device, "deviceAuthorization" to "REQUIRED")))
            val result = finalizePublicFixture()
            expect((result as? VeilSocialLoginClient.Outcome.ChallengeState)?.status == "ENROLLMENT_COMMITTED_UNVERIFIED", "normal finalize blocked after source success")
            val count = calls.requests.size
            finalizePublicFixture()
            expect(calls.requests.size == count, "finalize replayed")
            expect(calls.requests.none { it.url.encodedPath.endsWith("/observe") }, "extra observe disguised missing transition")
        }
        private fun makePrepared(): String {
            val classic = pair.copyOfRange(0, 33)
            val pq = pair.copyOfRange(33, 2625)
            val service = ascii("https://public.invalid")
            val reg=VeilInitialRegistrationProposalData.decode(proposal)
            val bound=directoryFrame("YNX/SOCIAL/FIRST-DEVICE-INITIAL-PREKEYS-BINDING/V2",reg.originalIds(),reg.registrationBytes(),reg.deviceBytes(),reg.bundleDigest(),reg.proposalDigest())
            val leaf = directoryFrame("YNX/SOCIAL/FIRST-LEAF/V2", ascii(identity), ascii(device), classic, pq, number(1), number(1), service,bound)
            val oldHead = ByteArray(32) { 3 }; val newHead = ByteArray(32) { 4 }
            val principal = frame(1, listOf(ascii(identity), ascii(device), ascii("LIBSIGNAL-0.104.0-XEDDSA-CANDIDATE"), classic,
                ascii("ML-DSA-87"), pq, number(1), number(1), number(2), newHead,
                MessageDigest.getInstance("SHA-256").digest(directoryFrame("YNX/SOCIAL/FIRST-DEVICE-REFERENCE/V2", leaf)), service))
            val transcript = frame(3, listOf(ascii("YNX-SOCIAL"), ascii("PUBLIC-QA"), number(2), ascii("enroll-initial-prekeys"), principal, principal,
                oldHead, newHead, number(1), number(2), nonce, number(issued), number(expires), nonce,
                directoryFrame("YNX/SOCIAL/FIRST-ACTIVE-DEVICE/V2", leaf), bound))
            fun signing(purpose: String, role: String) = b64(frame(4, listOf(ascii("YNX/SOCIAL/PQ-AUTH/SIGN/V1"), ascii(purpose), ascii(role), transcript)))
            return json(linkedMapOf("revision" to "1", "state" to "prepared", "operation" to request.operation,
                "identity" to identity, "device" to device, "deviceAuthorization" to "REQUIRED",
                "issuerMessage" to signing("authorization", "issuer"), "targetMessage" to signing("possession", "target")))
        }
    }

    private fun ascii(value: String) = value.toByteArray(Charsets.US_ASCII)
    private fun number(value: Long) = ByteBuffer.allocate(8).putLong(value).array()
    private fun b64(bytes: ByteArray) = VeilFirstDeviceEnrollmentWire.b64(bytes)
    private fun json(fields: Map<String, String>) = VeilFirstDeviceEnrollmentWire.json(fields).toString(Charsets.UTF_8)
    private fun directoryFrame(domain: String, vararg fields: ByteArray) = ByteArrayOutputStream().run {
        write(ascii(domain)); write(0)
        fields.forEach { write(ByteBuffer.allocate(4).putInt(it.size).array()); write(it) }
        toByteArray()
    }
    private fun frame(type: Int, fields: List<ByteArray>) = ByteArrayOutputStream().run {
        write(ByteBuffer.allocate(8).putInt(0x59504131).put(type.toByte()).put(1.toByte()).putShort(fields.size.toShort()).array())
        fields.forEachIndexed { index, bytes ->
            write(ByteBuffer.allocate(6).putShort((index + 1).toShort()).putInt(bytes.size).array()); write(bytes)
        }
        toByteArray()
    }
}
