package com.ynx.social.matrix

import android.app.Activity
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/** Synthetic login refusals only. The application interceptor never calls proceed. */
class VeilLoginBusinessErrorTest {
    private val qa = VeilSocialLoginProfile.M1_QA
    private val json = "application/json; charset=utf-8"
    private fun wire(status: String) = """{"status":"$status","deviceAuthorization":"REQUIRED"}""" + "\n"
    private fun stub(code: Int, body: ResponseBody, mime: String = json, edit: Response.Builder.() -> Unit = {}): Call.Factory =
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .addInterceptor { chain ->
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                    .code(code).message("CONTROL").header("Content-Type", mime)
                    .body(body).apply(edit).build()
            }.build()

    private fun start(code: Int, body: String, mime: String = json, edit: Response.Builder.() -> Unit = {}): Map<String, Any> {
        val failure = VeilSocialLoginClient.publicFixture(stub(code, body.toResponseBody(), mime, edit), qa).use {
            it.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
        }
        val diag = VeilLoginFailureDiagnostic()
        diag.refused(failure, VeilLoginFailureDiagnostic.Operation.START)
        val first = diag.snapshot()
        assertEquals("HTTP_REFUSED", first["reason"])
        assertEquals(code, first["httpStatus"])
        assertEquals(true, first["remoteOutcomeUnknown"])
        diag.exception(IllegalStateException("ignored"))
        assertSame(first, diag.snapshot())
        return first
    }

    @Test fun startPublishesOnlyKnownStatusAndKeepsFirstHttpFailure() {
        val error = "INVALID_LOGIN_INTENT"
        val first = start(400, wire(error)) { header("X-Private-Control", "untrusted") }
        assertEquals(mapOf("state" to "CLIENT_REFUSED", "operation" to "START",
            "reason" to "HTTP_REFUSED", "httpStatus" to 400, "remoteOutcomeUnknown" to true,
            "exception" to "NONE", "businessError" to error), first)
        for ((code, expected) in listOf(403 to "LOGIN_ORIGIN_NOT_VERIFIED",
            409 to "LOGIN_ATTEMPT_REQUIRES_RESOLUTION", 503 to "LOGIN_BACKEND_NOT_CONFIGURED",
            503 to "M1QA_BOUND_CONSUMER_REQUIRED", 400 to "REQUEST_REJECTED")) {
            assertEquals(expected, start(code, wire(expected))["businessError"])
        }
    }

    @Test fun unrecognizedOrAmbiguousReplyCannotReplaceHttpFailure() {
        val valid = wire("INVALID_LOGIN_INTENT")
        val baseline = start(400, "")
        assertEquals(6, baseline.size)
        for (body in listOf(wire("untrusted"), wire("ACCOUNT_OBSERVED"), wire("INVALID_LOGIN_INTENT_SUFFIX"),
            valid.replace("REQUIRED", "OTHER"), valid.replace("{", """{"status":"INVALID_LOGIN_INTENT","""),
            valid.replace("}", ""","extra":"untrusted"}"""), valid + "other", valid + " ".repeat(8192),
            valid.dropLast(2), "<html>untrusted</html>")) {
            assertEquals(baseline, start(400, body))
        }
        assertEquals(baseline, start(400, valid, "text/html"))
        assertEquals(baseline, start(400, valid) { addHeader("Content-Type", json) })
        assertEquals(baseline, start(400, valid) { header("Content-Encoding", "gzip") })
        assertFalse(start(409, valid).containsKey("businessError"))
        assertFalse(start(409, wire("LOGIN_CALLBACK_NOT_ACCEPTED")).containsKey("businessError"))
        assertFalse(start(503, wire("LOGIN_ATTEMPT_REQUIRES_RESOLUTION")).containsKey("businessError"))
    }

    @Test fun loginOnlyMatchesTheExactWireStatusForTheOperationAndProfile() {
        fun check(operation: String, status: Int, name: String, profile: VeilSocialLoginProfile = qa) =
            wire(name).toResponseBody().use { VeilLoginBusinessError.match(operation, profile, status, it)?.name }
        for ((op, status, name) in listOf(
            Triple("start", 400, "INVALID_LOGIN_REQUEST"), Triple("original", 400, "INVALID_LOGIN_ORIGINAL"),
            Triple("start", 400, "INVALID_LOGIN_ASSOCIATION"), Triple("original", 404, "NOT_FOUND"),
            Triple("redeem", 403, "LOGIN_ASSOCIATION_REQUIRED"), Triple("cancel", 405, "METHOD_NOT_ALLOWED"),
            Triple("callback", 409, "LOGIN_CALLBACK_NOT_ACCEPTED"), Triple("account", 409, "LOGIN_ACCOUNT_NOT_OBSERVED")
        )) assertEquals(name, check(op, status, name))
        assertNull(check("other", 400, "INVALID_LOGIN_REQUEST"))
        assertNull(check("original", 403, "LOGIN_ASSOCIATION_REQUIRED"))
        assertNull(check("original", 400, "INVALID_LOGIN_INTENT"))
        assertNull(check("account", 409, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION"))
        assertNull(check("start", 503, "M1QA_BOUND_CONSUMER_REQUIRED", VeilSocialLoginProfile.PRODUCTION))
        assertNull(check("start", 400, "REQUEST_REJECTED", VeilSocialLoginProfile.PRODUCTION))
    }

    @Test fun unknownLengthTruncationAndReadFailurePreserveHttpCause() {
        val expected = "INVALID_LOGIN_INTENT"
        fun result(text: String, length: Long = -1, failEof: Boolean = false): VeilSocialLoginClient.Outcome.Refused {
            val stream = object : ForwardingSource(Buffer().writeUtf8(text)) {
                override fun read(sink: Buffer, byteCount: Long): Long {
                    val read = super.read(sink, byteCount)
                    if (read < 0 && failEof) throw IOException("untrusted")
                    return read
                }
            }.buffer()
            val body = object : ResponseBody() {
                override fun contentType() = null
                override fun contentLength() = length
                override fun source() = stream
            }
            return VeilSocialLoginClient.publicFixture(stub(400, body), qa).use {
                it.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
            }
        }
        val valid = wire(expected)
        assertEquals(expected, result(valid).businessError?.name)
        assertEquals(expected, result(valid.dropLast(1)).businessError?.name)
        for (failure in listOf(result(valid, failEof = true), result(valid, length = 1),
            result(valid.dropLast(2)), result(valid + "x"), result(valid + "\n"))) {
            assertEquals(VeilSocialLoginClient.Failure.HTTP_REFUSED, failure.reason)
            assertEquals(400, failure.httpStatus)
            assertTrue(failure.remoteOutcomeUnknown)
            assertNull(failure.businessError)
        }
    }

    @Test fun earlierPersistenceFailureWinsAndDiagnosisDoesNotRewriteOrRestart() {
        for (failRetention in listOf(false, true)) {
            var begins = 0
            var retentions = 0
            var requests = 0
            val journal = object : VeilLoginOriginalJournal {
                override fun read(): VeilLoginOriginalRecord? = null
                override fun begin(intent: VeilSocialLoginClient.Intent): VeilLoginOriginalRecord {
                    begins++
                    return VeilLoginOriginalRecord(intent, "A".repeat(43), null, false)
                }
                override fun cancel(originalKey: String, intent: VeilSocialLoginClient.Intent): Nothing =
                    throw AssertionError("cancel")
                override fun retainCookie(originalKey: String, intent: VeilSocialLoginClient.Intent, cookie: String) {
                    retentions++
                    if (failRetention) throw IOException("untrusted")
                }
            }
            val error = "LOGIN_ATTEMPT_REQUIRES_RESOLUTION"
            val transport = stub(409, wire(error).toResponseBody()) {
                for (name in listOf(qa.cookieIdName, qa.cookieBindingName)) {
                    addHeader("Set-Cookie", name + "=" + "A".repeat(43) + "; Path=/; Secure; HttpOnly; SameSite=Lax")
                }
            }
            val factory = Call.Factory { requests++; transport.newCall(it) }
            VeilSocialLoginClient.originalPublicFixture(factory, qa, journal).use { client ->
                val first = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
                val diag = VeilLoginFailureDiagnostic()
                diag.refused(first, VeilLoginFailureDiagnostic.Operation.START)
                val snapshot = diag.snapshot()
                assertEquals(if (failRetention) "PERSISTENCE_REFUSED" else "HTTP_REFUSED", snapshot["reason"])
                assertEquals(if (failRetention) null else error, snapshot["businessError"])
                assertEquals(true, snapshot["remoteOutcomeUnknown"])
                assertEquals(409, snapshot["httpStatus"])
                assertTrue(client.hasOriginalKey())
                val duplicate = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
                assertEquals(VeilSocialLoginClient.Failure.ORIGINAL_START_UNKNOWN, duplicate.reason)
                diag.refused(duplicate, VeilLoginFailureDiagnostic.Operation.START)
                assertSame(snapshot, diag.snapshot())
            }
            assertEquals(1, begins)
            assertEquals(1, retentions)
            assertEquals(1, requests)
        }
    }

    @Test fun originalLookupKeepsUnknownAndNeverStartsOrLaunches() {
        val requests = AtomicInteger()
        val journal = object : VeilLoginOriginalJournal {
            override fun read() = VeilLoginOriginalRecord(VeilSocialLoginClient.Intent.B, "A".repeat(43), null, false, true)
            override fun begin(intent: VeilSocialLoginClient.Intent): Nothing = throw AssertionError("new start")
            override fun cancel(originalKey: String, intent: VeilSocialLoginClient.Intent): Nothing = throw AssertionError("cancel")
            override fun retainCookie(originalKey: String, intent: VeilSocialLoginClient.Intent, cookie: String): Nothing =
                throw AssertionError("unexpected storage")
        }
        val transport = stub(409, wire("LOGIN_ATTEMPT_REQUIRES_RESOLUTION").toResponseBody())
        val factory = Call.Factory { req ->
            assertEquals("GET", req.method)
            assertEquals("/m1qa/v4/login/original", req.url.encodedPath)
            requests.incrementAndGet()
            transport.newCall(req)
        }
        val client = VeilSocialLoginClient.originalPublicFixture(factory, qa, journal)
        val port = object : VeilLoginBrowserAccess {
            override fun reserve(activity: Activity?, callback: (() -> Pair<VeilSocialLoginClient.BrowserHandoff, String>?) -> Unit): Boolean =
                throw AssertionError("reserve")
            override fun open(activity: Activity?, handoff: VeilSocialLoginClient.BrowserHandoff): Boolean = throw AssertionError("browser")
            override fun retire() {}
        }
        VeilSocialLoginCoordinator.publicFixture(client, port).use { owner ->
            owner.observeOriginal()
            val end = System.nanoTime() + 2_000_000_000L
            while (owner.observeOriginalSelection()["status"] == "OBSERVATION_PENDING" && System.nanoTime() < end) Thread.sleep(2)
            val first = owner.loginFailureDiagnostic()
            assertEquals("HTTP_REFUSED", first["reason"])
            assertEquals(409, first["httpStatus"])
            assertEquals(true, first["remoteOutcomeUnknown"])
            assertEquals("ORIGINAL", first["operation"])
            assertEquals("LOGIN_ATTEMPT_REQUIRES_RESOLUTION", first["businessError"])
            repeat(3) {
                assertSame(first, owner.loginFailureDiagnostic())
                val local = owner.observeOriginalSelection()
                assertEquals("B", local["originalCase"])
                assertEquals("REVIEW_REQUIRED", local["status"])
                assertEquals("REQUIRED", local["deviceAuthorization"])
            }
            assertEquals(1, requests.get())
        }
    }
}
