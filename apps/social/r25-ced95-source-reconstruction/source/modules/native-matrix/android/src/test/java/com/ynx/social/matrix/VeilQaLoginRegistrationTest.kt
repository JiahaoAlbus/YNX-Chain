package com.ynx.social.matrix

import android.app.Activity
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.CopyOnWriteArrayList

/** Uses the real QA request guard and intercepts public data before the network.
 * The journal and browser below are controls, never sources of authority. */
class VeilQaLoginRegistrationTest {
    private val qa = VeilSocialLoginProfile.M1_QA
    private val artifact = "a".repeat(64)
    private val cert = "b".repeat(64)
    private val other = "c".repeat(64)
    private val app = VeilQaLoginRegistration.Installation(18, artifact, cert)
    private val body = """{"version":1,"versionCode":18,"targetArtifactDigest":"$artifact","certificateDigest":"$cert","callbackManifestDigest":"$other","registryDigest":"$other","profileDigest":"$other","validFromMs":101,"validUntilMs":200}"""
    private fun gate(data: String = body, status: Int = 200, now: Long = 150,
        change: (Response.Builder) -> Unit = {}, onRead: () -> Unit = {}): VeilQaLoginRegistration {
        val fixture = VeilSocialQaLoginTransport.configure(qa).addInterceptor { c ->
            val req = c.request()
            assertEquals("https://social.ynxweb4.com/m1qa/v4/login/registration", req.url.toString())
            assertEquals("GET", req.method)
            assertTrue(req.cacheControl.noStore)
            assertEquals(setOf("Origin","Accept","Accept-Encoding","Cache-Control"), req.headers.names())
            onRead()
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(status).message("CONTROL")
                .header("Content-Type", "application/json").header("Cache-Control", "no-store")
                .body(data.toResponseBody(null)).apply(change).build()
        }.build()
        return VeilQaLoginRegistration({ app }, { fixture }, { now })
    }

    @Test fun exactInstalledReleaseAndWindow() {
        for (at in listOf(101L,199L)) assertEquals("MATCH",gate(now=at).checkBeforeStart().name)
        for (at in listOf(100L,200L)) assertEquals("SIGN_IN_SERVICE_EXPIRED",gate(now=at).checkBeforeStart().name)
        for (data in listOf(body.replace("18,","17,"),body.replace(artifact,other),body.replace(cert,other))) {
            assertEquals("INSTALLATION_NOT_REGISTERED",gate(data).checkBeforeStart().name)
        }
    }
    @Test fun unavailableOrMalformedCannotPublishMatch() {
        for (status in listOf(302,400,404,409,503)) assertEquals("SIGN_IN_CHECK_UNAVAILABLE",gate(status=status).checkBeforeStart().name)
        for (changed in listOf(body+" ",body.replaceFirst("{","""{"version":1,"""),body.replace("101","201"),
            body.replace("18,", "\"18\","),body.replace(other,"?"),"A".repeat(1537),body+body)) {
            assertEquals("SIGN_IN_CHECK_UNAVAILABLE",gate(changed).checkBeforeStart().name)
        }
        for (header in listOf("Cache-Control","Set-Cookie","Content-Encoding","Content-Type")) {
            assertEquals("SIGN_IN_CHECK_UNAVAILABLE",gate(change={ it.header(header,"invalid") }).checkBeforeStart().name)
        }
    }
    @Test fun guardRejectsCarryingSecretsAndRequestsWithQuery() {
        val b = Request.Builder().url(VeilSocialQaLoginTransport.ORIGIN+VeilQaLoginRegistration.PATH)
            .header("Cache-Control","no-store").header("Origin",VeilSocialQaLoginTransport.ORIGIN)
        VeilSocialQaLoginTransport.requireRequest(b.build())
        for (name in listOf("Cookie", "Authorization", "X-YNX-Social-Login-Original", "X-YNX-Social-Login-Progress")) {
            assertTrue(runCatching { VeilSocialQaLoginTransport.requireRequest(b.build().newBuilder().header(name, "CONTROL").build()) }.isFailure)
        }
        assertTrue(runCatching { VeilSocialQaLoginTransport.requireRequest(b.url(VeilSocialQaLoginTransport.ORIGIN+VeilQaLoginRegistration.PATH+"?x=1").build()) }.isFailure)
    }

    private val events = CopyOnWriteArrayList<String>()
    private fun coordinator(check: VeilQaLoginRegistration, cold: Boolean = false): VeilSocialLoginCoordinator {
        val key = "A".repeat(43)
        val journal = object : VeilLoginOriginalJournal {
            override fun read() = if (cold) VeilLoginOriginalRecord(VeilSocialLoginClient.Intent.A,key,null,false,true) else null
            override fun begin(intent: VeilSocialLoginClient.Intent): VeilLoginOriginalRecord {
                events.add("persist")
                return VeilLoginOriginalRecord(intent,key,null,false)
            }
            override fun cancel(originalKey: String, intent: VeilSocialLoginClient.Intent) { events.add("cancel") }
            override fun retainCookie(originalKey: String, intent: VeilSocialLoginClient.Intent, cookie: String) = error("unexpected")
        }
        val transport = OkHttpClient.Builder().addInterceptor { c ->
            val req = c.request()
            events.add(req.method+" "+req.url.encodedPath)
            assertEquals(key,req.header("X-YNX-Social-Login-Original"))
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(503).message("CONTROL")
                .body("".toResponseBody(null)).build()
        }.build()
        val port = object : VeilLoginBrowserAccess {
            override fun reserve(activity: Activity?, callback: (() -> Pair<VeilSocialLoginClient.BrowserHandoff,String>?) -> Unit): Boolean {
                events.add("reserve")
                return true
            }
            override fun open(activity: Activity?, handoff: VeilSocialLoginClient.BrowserHandoff) = error("unexpected")
            override fun retire() {}
        }
        val client = VeilSocialLoginClient.originalPublicFixture(transport,qa,journal)
        return VeilSocialLoginCoordinator.registrationFixture(client,port,check)
    }
    private fun idle(owner: VeilSocialLoginCoordinator): String {
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(4)
        while (owner.observeOriginalSelection()["status"] == "OBSERVATION_PENDING" && System.nanoTime() < until) Thread.sleep(2)
        val state = owner.observeOriginalSelection()
        assertEquals("REQUIRED", state["deviceAuthorization"])
        return state["status"] as String
    }
    @Test fun noSelectionUntilExplicitRetryMatchesThenOnlyOriginalIsRead() {
        var active = false
        val wrapper = object : Call.Factory {
            override fun newCall(request: Request): Call = VeilSocialQaLoginTransport.configure(qa)
                .addInterceptor { c ->
                    val ok = active
                    events.add(if (ok) "recheck" else "first")
                    Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(if (ok) 200 else 503)
                        .message("CONTROL").header("Cache-Control","no-store").header("Content-Type","application/json")
                        .body(body.toResponseBody(null)).build()
                }.build().newCall(request)
        }
        coordinator(VeilQaLoginRegistration({app},{wrapper},{150L})).use { owner ->
            owner.beginPublicControl("A")
            assertEquals("SIGN_IN_CHECK_UNAVAILABLE",idle(owner))
            active = true
            owner.observeOriginal()
            assertEquals("REFUSED",owner.beginPublicControl("B").get()["status"])
            assertEquals(listOf("first"),events.toList())
            owner.beginPublicControl("A")
            assertEquals("REVIEW_REQUIRED",idle(owner))
            assertEquals(listOf("first","recheck","reserve","persist","POST /m1qa/v4/login/start"),events.toList())
            owner.beginPublicControl("A")
            idle(owner)
            assertEquals("GET /m1qa/v4/login/original",events.last())
            assertEquals(1,events.count { it.startsWith("POST ") })
        }
    }
    @Test fun coldOriginalIsObservedWithoutSelectingAReleaseAgain() {
        coordinator(gate(onRead={ events.add("unexpected") }),true).use { owner ->
            owner.observeOriginal()
            assertEquals("REVIEW_REQUIRED",idle(owner))
            assertEquals(listOf("GET /m1qa/v4/login/original"),events.toList())
        }
    }
    @Test fun cancelledWhileCheckingDoesNotReserveOrStart() {
        val inCheck = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val finished = CountDownLatch(1)
        coordinator(gate(onRead={
            events.add("read"); inCheck.countDown()
            try { check(resume.await(3,TimeUnit.SECONDS)) } finally { finished.countDown() }
        })).use { owner ->
            owner.beginPublicControl("A")
            assertTrue(inCheck.await(2,TimeUnit.SECONDS))
            owner.beginPublicControl("A")
            owner.cancelOriginal()
            resume.countDown()
            assertTrue(finished.await(2,TimeUnit.SECONDS))
            assertEquals("CANCELLED",idle(owner))
        }
        assertEquals(listOf("read"),events.toList())
    }
}
