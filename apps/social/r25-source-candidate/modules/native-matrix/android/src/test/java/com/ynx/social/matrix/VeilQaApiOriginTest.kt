package com.ynx.social.matrix

import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import java.net.InetAddress
import java.net.UnknownHostException
import org.junit.Assert.*
import org.junit.Test

/** Actual Client routing/validation with local HTTP interceptor responses.
 * No DNS/network/TLS handshake, Native admission, account or device is created. */
class VeilQaApiOriginTest {
    private val qa = VeilSocialLoginProfile.M1_QA
    private val canonical = "https://social.ynxweb4.com"
    private val api = "https://127.0.0.1:18443"
    private val token = "A".repeat(43)
    private class Flow(val client: VeilSocialLoginClient, val requests: MutableList<Request>)
    private fun flow(profile: VeilSocialLoginProfile, authorizationOrigin: String = canonical, redirect: Boolean = false): Flow {
        val requests = mutableListOf<Request>()
        val authorize = "https://wallet-auth.ynxweb4.com/v2/browser-sessions/authorize".toHttpUrl().newBuilder()
            .addQueryParameter("clientId", profile.clientId).addQueryParameter("origin", authorizationOrigin)
            .addQueryParameter("redirectUri", profile.callback).addQueryParameter("state", token)
            .addQueryParameter("codeChallenge", token).addQueryParameter("codeChallengeMethod", "S256").build()
        val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .cookieJar(CookieJar.NO_COOKIES).addInterceptor { chain ->
                val request = chain.request(); requests.add(request)
                val body = if (request.url.encodedPath.endsWith("/account"))
                    """{"status":"ACCOUNT_OBSERVED","subject":"PUBLIC_ACCOUNT","generation":1,"deviceAuthorization":"REQUIRED"}"""
                else """{"authorizeUrl":"$authorize"}"""
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (redirect) 302 else if (request.url.encodedPath == profile.callback.toHttpUrl().encodedPath) 303 else 200)
                    .message("PUBLIC_ROUTING_CONTROL").header("Content-Type", "application/json")
                    .header("Location", if (redirect) "https://unrelated.invalid/" else "/#login")
                    .apply { if (request.url.encodedPath.endsWith("/login/start")) {
                        addHeader("Set-Cookie", "${profile.cookieIdName}=$token; Path=/; Secure; HttpOnly; SameSite=Lax")
                        addHeader("Set-Cookie", "${profile.cookieBindingName}=$token; Path=/; Secure; HttpOnly; SameSite=Lax")
                    } }
                    .body(body.toResponseBody("application/json".toMediaType())).build()
            }.build()
        return Flow(VeilSocialLoginClient.publicFixture(http, profile), requests)
    }
    @Test fun qaStartUsesNewEndpointAndRetainsExistingSignedIdentity() {
        val f = flow(qa)
        f.client.use { client ->
            assertTrue(client.start(VeilSocialLoginClient.Intent.A) is VeilSocialLoginClient.Outcome.Authorization)
            val request = f.requests.single()
            assertEquals("127.0.0.1", request.url.host); assertEquals(18443, request.url.port)
            assertEquals("https", request.url.scheme); assertEquals("/m1qa/v4/login/start", request.url.encodedPath)
            assertEquals(canonical, request.header("Origin")); assertNull(request.header("Cookie"))
            val again = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
            assertEquals(VeilSocialLoginClient.Failure.ORIGINAL_START_UNKNOWN, again.reason)
            assertEquals(1, f.requests.size)
        }
    }
    @Test fun subsequentQaRequestsKeepSameEndpointAndPrivateCookieCustody() {
        val f = flow(qa)
        f.client.use { client ->
            assertTrue(client.start(VeilSocialLoginClient.Intent.A) is VeilSocialLoginClient.Outcome.Authorization)
            assertTrue(client.observeAccount() is VeilSocialLoginClient.Outcome.AccountObserved)
            assertTrue(client.resume() is VeilSocialLoginClient.Outcome.Authorization)
            assertEquals(listOf("/m1qa/v4/login/start", "/m1qa/v4/login/account", "/m1qa/v4/login/resume"), f.requests.map { it.url.encodedPath })
            for (request in f.requests) {
                assertEquals("127.0.0.1", request.url.host); assertEquals(18443, request.url.port)
                assertEquals(canonical, request.header("Origin"))
            }
            assertEquals("${qa.cookieIdName}=$token; ${qa.cookieBindingName}=$token", f.requests[1].header("Cookie"))
            assertEquals(f.requests[1].header("Cookie"), f.requests[2].header("Cookie"))
        }
    }
    @Test fun productionAndParallelKeepTheirExistingNormalRoutes() {
        for (profile in listOf(VeilSocialLoginProfile.PRODUCTION, VeilSocialLoginProfile.PARALLEL_QA)) {
            val f = flow(profile)
            f.client.use { client ->
                assertTrue(client.start(VeilSocialLoginClient.Intent.A) is VeilSocialLoginClient.Outcome.Authorization)
                val request = f.requests.single()
                assertEquals("social.ynxweb4.com", request.url.host); assertEquals(443, request.url.port)
                assertEquals(profile.apiMount + "/v4/login/start", request.url.encodedPath)
                assertEquals(canonical, request.header("Origin"))
            }
        }
    }
    @Test fun apiOriginCannotReplaceSignedWalletAuthorizationOrigin() {
        val f = flow(qa, authorizationOrigin = api)
        f.client.use { client ->
            val result = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
            assertEquals(VeilSocialLoginClient.Failure.INVALID_RESPONSE, result.reason)
            assertEquals(1, f.requests.size)
        }
    }
    @Test fun newApiHostCannotReplaceExistingExactCallback() {
        val f = flow(qa)
        f.client.use { client ->
            val start = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Authorization
            val result = client.bindCallback(start.browser, "$api/sso/m1qa/callback?state=$token&code=$token") as VeilSocialLoginClient.Outcome.Refused
            assertEquals(VeilSocialLoginClient.Failure.CALLBACK_REFUSED, result.reason)
            assertEquals(1, f.requests.size)
        }
    }
    @Test fun validatedSignedCallbackUsesSameQaSessionEndpointExactlyOnce() {
        val f = flow(qa)
        f.client.use { client ->
            val start = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Authorization
            val callback = "${qa.callback}?state=$token&code=$token"
            assertSame(VeilSocialLoginClient.Outcome.CallbackBound, client.bindCallback(start.browser, callback))
            val request = f.requests.last()
            assertEquals(2, f.requests.size); assertEquals("GET", request.method)
            assertEquals("127.0.0.1", request.url.host); assertEquals(18443, request.url.port)
            assertEquals("/sso/m1qa/callback", request.url.encodedPath)
            assertEquals("state=$token&code=$token", request.url.encodedQuery)
            assertEquals(canonical, request.header("Origin")); assertNull(request.header("Host"))
            assertEquals(f.requests.first().url.host, request.url.host)
            assertEquals("${qa.cookieIdName}=$token; ${qa.cookieBindingName}=$token", request.header("Cookie"))
        }
    }
    @Test fun redirectDoesNotForwardCookiesOrCreateAnotherRequest() {
        val f = flow(qa, redirect = true)
        f.client.use { client ->
            val result = client.start(VeilSocialLoginClient.Intent.A) as VeilSocialLoginClient.Outcome.Refused
            assertEquals(VeilSocialLoginClient.Failure.REDIRECT_REFUSED, result.reason)
            assertEquals(1, f.requests.size)
        }
    }
    @Test fun normalApiResolverIsUnmodifiedAndNeverRetriesFailure() {
        val calls = mutableListOf<String>(); val failure = UnknownHostException("PUBLIC_DNS_FAILURE")
        val peer = listOf(InetAddress.getByAddress(byteArrayOf(127,0,0,1)))
        val dns = object : Dns { override fun lookup(hostname: String): List<InetAddress> {
            calls.add(hostname); if (hostname == "missing.invalid") throw failure; return peer
        } }
        for (profile in VeilSocialLoginProfile.entries) {
            val selected = profile.transportDns(dns); assertSame(dns, selected)
            for (host in listOf("social-qa.ynxweb4.com", "social.ynxweb4.com", "wallet-auth.ynxweb4.com")) assertSame(peer, selected.lookup(host))
            assertSame(failure, assertThrows(UnknownHostException::class.java) { selected.lookup("missing.invalid") })
        }
        assertEquals(3, calls.count { it == "missing.invalid" })
    }
    @Test fun normalFactoryKeepsPlatformTlsAndDisablesReplay() {
        val baseline = OkHttpClient(); val field = VeilSocialLoginClient::class.java.getDeclaredField("factory").also { it.isAccessible = true }
        for (profile in VeilSocialLoginProfile.entries) VeilSocialLoginClient(profile).use { client ->
            val factory = field.get(client) as OkHttpClient
            assertSame(Dns.SYSTEM, factory.dns); assertSame(baseline.hostnameVerifier, factory.hostnameVerifier)
            if (profile == VeilSocialLoginProfile.M1_QA) {
                assertEquals(listOf(okhttp3.TlsVersion.TLS_1_3), factory.connectionSpecs.single().tlsVersions)
                assertEquals(java.net.Proxy.NO_PROXY, factory.proxy)
            } else assertEquals(baseline.connectionSpecs, factory.connectionSpecs)
            assertSame(CookieJar.NO_COOKIES, factory.cookieJar); assertNull(factory.cache)
            assertFalse(factory.followRedirects); assertFalse(factory.followSslRedirects); assertFalse(factory.retryOnConnectionFailure)
            assertEquals(15000, factory.connectTimeoutMillis); assertEquals(15000, factory.readTimeoutMillis)
            assertEquals(15000, factory.writeTimeoutMillis); assertEquals(15000, factory.callTimeoutMillis)
        }
    }
}
