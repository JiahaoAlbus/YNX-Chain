package com.ynx.social.matrix

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion
import org.junit.Assert.*
import org.junit.Test
import java.net.Proxy

/** Observes only public dial policy. No real credentials, requests or resolver calls. */
class VeilSocialQaCourierTransportTest {
    private val name = "social-qa.ynxweb4.com"
    private val base = "https://$name:18444"
    @Test fun qaClientAppliesPrivatePinnedPolicyBeforeAnyRequest() {
        for (input in listOf(base, "$base/")) {
            val product = VeilMatrixCiphertextHttpTransport.create(input,"PUBLIC".toCharArray())
            val f = product.javaClass.getDeclaredField("http").apply { isAccessible = true }
            val http = f.get(product) as OkHttpClient
            assertEquals(Proxy.NO_PROXY,http.proxy)
            assertEquals(listOf(Protocol.HTTP_1_1),http.protocols)
            assertFalse(http.followRedirects || http.followSslRedirects || http.retryOnConnectionFailure)
            assertEquals(listOf(TlsVersion.TLS_1_3),http.connectionSpecs.single().tlsVersions)
            assertNotSame(okhttp3.Dns.SYSTEM,http.dns)
            assertEquals(listOf("127.0.0.1"),http.dns.lookup(name).map { it.hostAddress })
            assertTrue(runCatching { http.dns.lookup("social.ynxweb4.com") }.isFailure)
            val pinned = OkHttpClient.Builder().certificatePinner(okhttp3.CertificatePinner.Builder()
                .add(name,"sha256/xkw3Fm2mYB13E5Dlmr8T9NS58z0vKovVSVtKCdtcDJQ=").build()).build()
            assertEquals(pinned.certificatePinner,http.certificatePinner)
            val empty = emptyList<java.security.cert.Certificate>()
            assertTrue(runCatching { http.certificatePinner.check(name,empty) }.isFailure)
            http.certificatePinner.check("other.invalid",empty)
            product.close()
        }
    }
    @Test fun signedCourierMustBelongToTheCorrectInstallation() {
        val qa = VeilSocialQaCourierTransport
        val approved = "@ynx_v2_"+"a".repeat(64)+":"+name
        for (url in listOf(base,"$base/")) qa.requireEnrolledAddress(qa.PACKAGE,url,approved)
        for (bad in listOf("https://social.ynxweb4.com", "https://127.0.0.1:18444",
            "https://$name","https://$name:19443","$base//","$base/?x=1","$base/#",
            "$base/@","http://$name:18444","https://x@$name:18444","https://$name.:18444")) {
            assertTrue(runCatching { qa.requireEnrolledAddress(qa.PACKAGE,bad,approved) }.isFailure)
        }
        for (bad in listOf(approved+"x", "@:$name","@unsafe:x:$name", "bob:$name","@x:other.invalid")) {
            assertTrue(runCatching { qa.requireEnrolledAddress(qa.PACKAGE,base,bad) }.isFailure)
        }
        assertTrue(runCatching { qa.requireEnrolledAddress("com.ynx.social",base,approved) }.isFailure)
        qa.requireEnrolledAddress("com.ynx.social","https://other.invalid/","@bob:other.invalid")
        val outside = qa.select("https://other.invalid/").build()
        assertSame(okhttp3.Dns.SYSTEM,outside.dns)
        outside.certificatePinner.check(name, emptyList<java.security.cert.Certificate>())
    }

    @Test fun cannotLeaveTheEnrolledMatrixEndpointThroughRedirectionOrHeaders() {
        val seen = mutableListOf<String>()
        val c = VeilSocialQaCourierTransport.select(base).addInterceptor { chain ->
            seen.add(chain.request().url.encodedPath)
            throw java.io.IOException("END_OF_CONTROL")
        }.build()
        val allowed = okhttp3.Request.Builder().url("$base/_matrix/client/versions").build()
        for (bad in listOf(allowed.newBuilder().header("Cookie","unexpected").build(),
            allowed.newBuilder().header("Host",name).build(),allowed.newBuilder().url("$base/m1qa/v4/login/start").build(),
            allowed.newBuilder().url("https://other.invalid/_matrix/client/versions").build())) {
            assertTrue(runCatching { c.newCall(bad).execute().close() }.isFailure)
        }
        assertTrue(seen.isEmpty())
        assertTrue(runCatching { c.newCall(allowed).execute().close() }.isFailure)
        assertEquals(listOf("/_matrix/client/versions"),seen)
    }
}
