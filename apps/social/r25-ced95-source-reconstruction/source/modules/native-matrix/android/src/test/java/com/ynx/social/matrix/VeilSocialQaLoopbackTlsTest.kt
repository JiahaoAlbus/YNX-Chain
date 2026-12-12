package com.ynx.social.matrix

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.TlsVersion
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLPeerUnverifiedException

/** Actual public QA certificates; no server key, Source grant or real handshake. */
class VeilSocialQaLoopbackTlsTest {
    private fun certificate(name: String): X509Certificate = File(checkNotNull(System.getProperty("ynx.qa.tls.public")), name)
        .inputStream().use { CertificateFactory.getInstance("X.509").generateCertificate(it) as X509Certificate }
    @Test fun actualLeafChainsToDedicatedCaAndMatchesExactSpki() {
        val leaf = certificate("server.cert.pem")
        leaf.checkValidity()
        VeilSocialQaLoopbackTls.trustManager().checkServerTrusted(arrayOf(leaf), "ECDHE_ECDSA")
        VeilSocialQaLoopbackTls.pins().check("127.0.0.1", listOf(leaf))
    }
    @Test fun wrongCertificateCannotMatchLeafPin() {
        try {
            VeilSocialQaLoopbackTls.pins().check("127.0.0.1", listOf(certificate("qa-ca.cert.pem")))
            fail("wrong SPKI accepted")
        } catch (_: SSLPeerUnverifiedException) { }
    }
    @Test fun fixedM1OriginEnforcesTls13AndOrdinaryHostnameVerifier() {
        val default = OkHttpClient()
        val actual = VeilSocialQaLoopbackTls.configure(OkHttpClient.Builder(), VeilSocialLoginProfile.M1_QA).build()
        assertEquals("https://127.0.0.1:18443", VeilSocialLoginProfile.M1_QA.apiOrigin)
        assertSame(default.hostnameVerifier, actual.hostnameVerifier)
        assertEquals(listOf(TlsVersion.TLS_1_3), actual.connectionSpecs.single().tlsVersions)
        assertEquals(java.net.Proxy.NO_PROXY, actual.proxy)
    }
    @Test fun productionAndParallelProfilesKeepTheirNormalTrust() {
        for (profile in listOf(VeilSocialLoginProfile.PRODUCTION, VeilSocialLoginProfile.PARALLEL_QA)) {
            val builder = OkHttpClient.Builder(); val before = builder.build()
            assertSame(builder, VeilSocialQaLoopbackTls.configure(builder, profile))
            val after = builder.build()
            assertEquals(before.connectionSpecs, after.connectionSpecs)
            assertEquals(before.certificatePinner, after.certificatePinner)
            assertEquals(before.x509TrustManager!!.acceptedIssuers.toList(), after.x509TrustManager!!.acceptedIssuers.toList())
            assertTrue(after.interceptors.isEmpty())
        }
    }
    @Test fun routeFenceRejectsWrongHostPortOrSchemeBeforeIo() {
        val client = VeilSocialQaLoopbackTls.configure(OkHttpClient.Builder(), VeilSocialLoginProfile.M1_QA).build()
        for (url in listOf("https://localhost:18443/", "https://127.0.0.1:443/", "http://127.0.0.1:18443/", "https://social.ynxweb4.com/")) {
            try { client.newCall(Request.Builder().url(url).build()).execute().close(); fail("route allowed") }
            catch (failure: IllegalStateException) { assertEquals("QA_LOOPBACK_ROUTE_REQUIRED", failure.message) }
        }
    }
}
