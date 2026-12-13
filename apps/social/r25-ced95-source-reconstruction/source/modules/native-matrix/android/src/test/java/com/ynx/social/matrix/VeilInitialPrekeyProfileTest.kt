package com.ynx.social.matrix

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.TlsVersion
import okio.BufferedSink
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Actual fixed transport construction/TLS guards. No Native signing or Source grant. */
class VeilInitialPrekeyProfileTest {
    @Test fun qaSignedTransportAndRequestUseSameLoginOriginAndPaths() {
        val p = VeilInitialPrekeyHttp.Profile.QA
        for (operation in listOf("publish", "claim", "authorize", "authorize/query")) {
            val body = object : RequestBody() {
                override fun contentType() = null
                override fun isOneShot() = true
                override fun writeTo(sink: BufferedSink) = Unit
            }
            val request = VeilInitialPrekeyHttp.requestBuilder(p, operation, body).build()
            val url = request.url
            val raw = VeilInitialPrekeyHttp.transportData(p, operation)
            val data = JSONObject(String(raw, Charsets.UTF_8))
            assertEquals(VeilSocialLoginProfile.M1_QA.apiOrigin, "https://${p.authority}")
            assertEquals("127.0.0.1", url.host); assertEquals(18443, url.port)
            assertEquals("127.0.0.1:18443", data.getString("authority"))
            assertEquals("/m1qa/v4/prekeys/$operation", url.encodedPath)
            assertEquals(url.encodedPath, data.getString("path"))
            assertEquals("POST", data.getString("method"))
            assertEquals("https://social.ynxweb4.com", data.getString("origin"))
            assertEquals(data.getString("method"), request.method)
            assertEquals(data.getString("origin"), request.header("Origin"))
            assertEquals(listOf("close"), request.headers.values("Connection"))
            assertSame(body, request.body)
            assertTrue(request.body!!.isOneShot())
        }
    }
    @Test fun productionTransportKeepsItsExactAuthorityAndMount() {
        val p = VeilInitialPrekeyHttp.Profile.PRODUCTION
        assertEquals("https://social.ynxweb4.com/v4/prekeys/claim",
            VeilInitialPrekeyHttp.targetData(p, "claim").toString())
        assertEquals("{\"method\":\"POST\",\"authority\":\"social.ynxweb4.com\",\"origin\":\"https://social.ynxweb4.com\",\"path\":\"/v4/prekeys/claim\"}",
            String(VeilInitialPrekeyHttp.transportData(p, "claim"), Charsets.UTF_8))
    }
    @Test fun closedOperationsRejectQueryFragmentAndPathInjection() {
        for (p in VeilInitialPrekeyHttp.Profile.values())
            for (operation in listOf("", "../claim", "claim?x=1", "claim#x", "/claim", "claim/", "claim%3fx=1"))
                assertThrows(IllegalArgumentException::class.java) { VeilInitialPrekeyHttp.targetData(p, operation) }
    }
    @Test fun qaUsesExistingExactTls13PinAndNormalHostnameVerifier() {
        val actual = VeilInitialPrekeyHttp.configuredClient(VeilInitialPrekeyHttp.Profile.SG_QA)
        val expected = VeilSocialQaLoginTransport.configure(VeilSocialLoginProfile.M1_QA).build()
        assertSame(OkHttpClient().hostnameVerifier, actual.hostnameVerifier)
        assertEquals(expected.certificatePinner, actual.certificatePinner)
        assertEquals(listOf(TlsVersion.TLS_1_3), actual.connectionSpecs.single().tlsVersions)
        assertEquals(java.net.Proxy.NO_PROXY, actual.proxy)
        assertFalse(actual.followRedirects); assertFalse(actual.followSslRedirects)
        assertFalse(actual.retryOnConnectionFailure)
        assertEquals(listOf(Protocol.HTTP_1_1), actual.protocols)
    }
    @Test fun productionKeepsSystemTrustAndHostnameVerifier() {
        val profile = VeilInitialPrekeyHttp.Profile.PRODUCTION
        val actual = VeilInitialPrekeyHttp.configuredClient(profile)
        val baseline = OkHttpClient()
        assertSame(baseline.hostnameVerifier, actual.hostnameVerifier)
        assertEquals(baseline.certificatePinner, actual.certificatePinner)
        assertEquals(baseline.connectionSpecs, actual.connectionSpecs)
        assertEquals(listOf(Protocol.HTTP_1_1), actual.protocols)
        for (operation in listOf("publish", "claim", "authorize", "authorize/query")) {
            val request = VeilInitialPrekeyHttp.requestBuilder(profile, operation, byteArrayOf(1).toRequestBody()).build()
            assertEquals("social.ynxweb4.com", request.url.host)
            assertEquals("/v4/prekeys/$operation", request.url.encodedPath)
            assertEquals(listOf("close"), request.headers.values("Connection"))
        }
        assertEquals(baseline.x509TrustManager!!.acceptedIssuers.toList(), actual.x509TrustManager!!.acceptedIssuers.toList())
    }
    @Test fun qaRejectsMissingOrAmbiguousConnectionCloseBeforeIo() {
        val profile = VeilInitialPrekeyHttp.Profile.SG_QA
        val client = VeilInitialPrekeyHttp.configuredClient(profile)
        val original = VeilInitialPrekeyHttp.requestBuilder(profile, "claim", byteArrayOf(1).toRequestBody())
        for (invalid in listOf(original.build().newBuilder().removeHeader("Connection"),
            original.build().newBuilder().addHeader("Connection", "keep-alive"))) {
            val error = assertThrows(IllegalStateException::class.java) {
                client.newCall(invalid.build()).execute().close()
            }
            assertEquals("VEIL_PREKEY_TRANSPORT_PROFILE_MISMATCH", error.message)
        }
    }
    @Test fun wrongAuthoritySchemePortPathAndOriginAreRefusedBeforeIo() {
        val actual = VeilInitialPrekeyHttp.configuredClient(VeilInitialPrekeyHttp.Profile.SG_QA)
        for (url in listOf("https://social-qa.ynxweb4.com:18443/m1qa/v4/prekeys/claim",
            "https://localhost:18443/m1qa/v4/prekeys/claim", "http://127.0.0.1:18443/m1qa/v4/prekeys/claim",
            "https://127.0.0.1:443/m1qa/v4/prekeys/claim", "https://127.0.0.1:18443/v4/prekeys/claim",
            "https://127.0.0.1:18443/m1qa/v4/prekeys/claim?x=1")) {
            val failure = assertThrows(IllegalStateException::class.java) {
                actual.newCall(Request.Builder().url(url).header("Origin", "https://social.ynxweb4.com")
                    .post(byteArrayOf(1).toRequestBody()).build()).execute().close()
            }
            assertEquals("VEIL_PREKEY_TRANSPORT_PROFILE_MISMATCH", failure.message)
        }
        for (origin in listOf("https://other.invalid", "https://127.0.0.1:18443")) {
            assertThrows(IllegalStateException::class.java) {
                actual.newCall(Request.Builder().url(VeilInitialPrekeyHttp.targetData(VeilInitialPrekeyHttp.Profile.SG_QA, "claim"))
                    .header("Origin", origin).post(byteArrayOf(1).toRequestBody()).build()).execute().close()
            }
        }
    }
    @Test fun signedDeviceAuthorityAndActualHttpTargetMoveTogetherOnlyForNewQaOperations() {
        val qa = VeilInitialPrekeyHttp.profileForPackage("com.ynx.social.m1qa")
        assertEquals(VeilInitialPrekeyHttp.Profile.SG_QA, qa)
        assertEquals(VeilInitialPrekeyHttp.Profile.PRODUCTION,
            VeilInitialPrekeyHttp.profileForPackage("com.ynx.social"))
        assertThrows(IllegalStateException::class.java) { VeilInitialPrekeyHttp.profileForPackage("unknown") }
        for (op in listOf("publish", "claim", "authorize", "authorize/query")) {
            val raw = VeilInitialPrekeyHttp.transportData(qa, op)
            val target = VeilInitialPrekeyHttp.requestBuilder(qa, op, byteArrayOf(1).toRequestBody()).build()
            val signed = JSONObject(String(raw, Charsets.UTF_8))
            assertEquals("social.ynxweb4.com:19443", signed.getString("authority"))
            assertEquals("https://social.ynxweb4.com:19443/m1qa/v4/prekeys/$op", target.url.toString())
            assertEquals(target.url.encodedPath, signed.getString("path"))
            assertEquals(target.header("Origin"), signed.getString("origin"))
            assertEquals(target.method, signed.getString("method"))
            if (op == "publish" || op == "claim") {
                VeilInitialPrekeyHttp.requireOriginalTransport(qa, op, raw)
                val legacy = VeilInitialPrekeyHttp.transportData(VeilInitialPrekeyHttp.Profile.QA, op)
                val copy = legacy.copyOf()
                assertThrows(IllegalStateException::class.java) {
                    VeilInitialPrekeyHttp.requireOriginalTransport(qa, op, legacy)
                }
                assertArrayEquals(copy, legacy)
            }
        }
    }
    @Test fun onlyThePrivateRelayAndUnambiguousHeadersAreAllowed() {
        val qa = VeilInitialPrekeyHttp.Profile.SG_QA
        val client = VeilInitialPrekeyHttp.configuredClient(qa)
        assertEquals("127.0.0.1", client.dns.lookup("social.ynxweb4.com").single().hostAddress)
        assertThrows(java.net.UnknownHostException::class.java) { client.dns.lookup("other.invalid") }
        val req = VeilInitialPrekeyHttp.requestBuilder(qa, "publish", byteArrayOf(1).toRequestBody()).build()
        for (bad in listOf(req.newBuilder().addHeader("Host", "other.invalid"),
            req.newBuilder().addHeader("Origin", VeilSocialQaLoginTransport.ORIGIN),
            req.newBuilder().url("https://social.ynxweb4.com/m1qa/v4/prekeys/publish"),
            req.newBuilder().url("https://127.0.0.1:18443/m1qa/v4/prekeys/publish"),
            req.newBuilder().url("https://social.ynxweb4.com:19443/m1qa/v4/prekeys/publish?x=1"))) {
            val error = assertThrows(IllegalStateException::class.java) {
                client.newCall(bad.build()).execute().close()
            }
            assertEquals("VEIL_PREKEY_TRANSPORT_PROFILE_MISMATCH", error.message)
        }
    }
}
