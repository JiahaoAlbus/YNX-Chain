package com.ynx.social.matrix

import android.app.Activity
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

// Cold process with an existing sealed START. Intercept all requests before any network.
class VeilLoginOriginalResumeTest {
    private val qa = VeilSocialLoginProfile.M1_QA
    private val capture = """{"Intent":"B","Phase":"FAMILY_RESPONSE_CAPTURED_UNVERIFIED","ExpiresAt":"2090-01-01T00:00:00Z"}"""
    private val account = """{"status":"ACCOUNT_OBSERVED","subject":"public-control","generation":2,"deviceAuthorization":"REQUIRED"}"""
    private fun exercise(body: String = capture, grant: String = account, readOnly: Boolean = false,
        failWrite: Boolean = false, cookies: Boolean = true, conflict: Boolean = false,
        originalCode: Int = 200, accountCode: Int = 200, expected: Boolean = false, checks: Int = 0) {
        val sent = java.util.concurrent.CopyOnWriteArrayList<String>()
        val key = "A".repeat(43)
        val pair = qa.cookieIdName + "=" + "E".repeat(43) + "; " + qa.cookieBindingName + "=" + "I".repeat(43)
        var saved: String? = if (conflict) pair.replace("E".repeat(43), "Q".repeat(43)) else null
        val journal = object : VeilLoginOriginalJournal {
            override fun read() = VeilLoginOriginalRecord(VeilSocialLoginClient.Intent.B, key, saved, false, true)
            override fun begin(intent: VeilSocialLoginClient.Intent): Nothing = error("no begin")
            override fun cancel(originalKey: String, intent: VeilSocialLoginClient.Intent): Nothing = error("no cancel")
            override fun retainCookie(originalKey: String, intent: VeilSocialLoginClient.Intent, cookie: String) {
                if (failWrite) throw IOException()
                check(originalKey == key && cookie == pair && intent == VeilSocialLoginClient.Intent.B)
                saved = cookie
            }
        }
        val transport = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .addInterceptor { chain ->
                val req = chain.request()
                val path = req.url.encodedPath
                sent.add(req.method + " " + path)
                val response = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("CONTROL")
                    .header("Content-Type", "application/json")
                when (path) {
                    "/m1qa/v4/login/original" -> {
                        check(req.header("X-YNX-Social-Login-Original") == key)
                        check(req.header("X-YNX-Social-Login-Progress") == "captured-v1")
                        if (cookies) pair.split("; ").forEach { response.addHeader("Set-Cookie", it + "; Path=/; Secure; HttpOnly; SameSite=Lax") }
                        response.code(originalCode).body(body.toResponseBody())
                    }
                    "/m1qa/v4/login/account" -> {
                        check(saved == pair && req.header("Cookie") == saved)
                        check(req.header("X-YNX-Social-Login-Original") == null && req.header("X-YNX-Social-Login-Progress") == null)
                        response.code(accountCode).body(grant.toResponseBody())
                    }
                    else -> error("unexpected dispatch")
                }
                response.build()
            }.build()
        val client = VeilSocialLoginClient.originalPublicFixture(transport, qa, journal)
        val port = object : VeilLoginBrowserAccess {
            override fun reserve(activity: Activity?, callback: (() -> Pair<VeilSocialLoginClient.BrowserHandoff, String>?) -> Unit) = true
            override fun open(activity: Activity?, handoff: VeilSocialLoginClient.BrowserHandoff): Boolean = error("no launch")
            override fun retire() {}
        }
        VeilSocialLoginCoordinator.publicFixture(client, port).use { owner ->
            if (readOnly) owner.observeOriginal() else owner.beginPublicControl("B")
            val end = System.nanoTime() + 3_000_000_000L
            while (owner.observeOriginalSelection()["status"] == "OBSERVATION_PENDING" && System.nanoTime() < end) Thread.sleep(2)
            val view = owner.observeOriginalSelection()
            assertEquals("B", view["originalCase"])
            assertEquals("REQUIRED", view["deviceAuthorization"])
            assertEquals(if (expected) "ACCOUNT_OBSERVED" else "REVIEW_REQUIRED", view["status"])
            assertEquals(listOf("GET /m1qa/v4/login/original") + List(checks) {"POST /m1qa/v4/login/account"}, sent.toList())
        }
    }
    @Test fun explicitResumeRechecksAccountWithoutNewStartOrRedeem() = exercise(expected=true,checks=1)
    @Test fun passiveReadDoesNotIntrospect() = exercise(readOnly=true)
    @Test fun mismatchOrUncertainNeverIntrospects() {
        exercise(cookies=false)
        exercise(conflict=true)
        exercise(failWrite=true)
        exercise(body=capture.replace("\"B\"","\"C\""))
        exercise(body=capture.replace("FAMILY_RESPONSE_CAPTURED_UNVERIFIED","CODE_BOUND"))
        exercise(body=capture.replace("FAMILY_RESPONSE_CAPTURED_UNVERIFIED","REDEMPTION_PENDING_OR_UNKNOWN"))
        exercise(body=capture.replace("2090","2010"))
        exercise(body=capture.dropLast(1)+""","extra":"field"}""")
        exercise(originalCode=409)
        exercise(originalCode=503)
    }
    @Test fun grantStillRequiresLiveIndependentVerification() {
        exercise(accountCode=409,checks=1)
        exercise(grant=account.replace("REQUIRED","APPROVED"),checks=1)
        exercise(grant=account.replace("public-control",""),checks=1)
    }
}
