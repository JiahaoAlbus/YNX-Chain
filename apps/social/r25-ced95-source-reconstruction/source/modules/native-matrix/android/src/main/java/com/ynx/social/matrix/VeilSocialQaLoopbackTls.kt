package com.ynx.social.matrix

import okhttp3.CertificatePinner
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.TlsVersion
import java.io.ByteArrayInputStream
import java.net.Proxy
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/** One explicit temporary QA candidate; no system/default trust modification. */
internal object VeilSocialQaLoopbackTls {
    const val ORIGIN = "https://127.0.0.1:18443"
    private const val CA_SHA256 = "9ad6767821649ef43b4a0e438ed22aeb1fdf7bb4d350f708bfd32324fdcf06d6"
    private const val LEAF_PIN = "sha256/GB35yv2o7znkcGVzLR2b3mGTTOrSXpXA/uPrneq04U8="
    private val pem = """
-----BEGIN CERTIFICATE-----
MIIClDCCAhqgAwIBAgIUBKnXABsdtHIZ69HMFQNU4WUhJ10wCgYIKoZIzj0EAwMw
YjEYMBYGA1UECgwPWU5YIElzb2xhdGVkIFFBMSIwIAYDVQQLDBlOT05QUk9EVUNU
SU9OIE5PVCBSRUxFQVNFMSIwIAYDVQQDDBlZTlggU29jaWFsIExvb3BiYWNrIFFB
IENBMB4XDTI2MTExMzExMjAyMVoXDTI2MTEyMDExMjAyMVowYjEYMBYGA1UECgwP
WU5YIElzb2xhdGVkIFFBMSIwIAYDVQQLDBlOT05QUk9EVUNUSU9OIE5PVCBSRUxF
QVNFMSIwIAYDVQQDDBlZTlggU29jaWFsIExvb3BiYWNrIFFBIENBMHYwEAYHKoZI
zj0CAQYFK4EEACIDYgAENkpFD2H9wZTc8GSui3SAi9gDDBbtO/2Qz6X1g0dGDG1J
/9qR2yuANEfTl6EHfZUPJsmC6bSl51sOFgPtHWzT4YxwON584ZuuMuii9rWqAmFI
K7Lcnxumh6aBvemVuln3o4GQMIGNMBIGA1UdEwEB/wQIMAYBAf8CAQAwDgYDVR0P
AQH/BAQDAgEGMB0GA1UdDgQWBBQas2WupNpYO/JY+4k6oUymRO+qPjAfBgNVHSME
GDAWgBQas2WupNpYO/JY+4k6oUymRO+qPjAnBgNVHR4BAf8EHTAboBkwC4IJbG9j
YWxob3N0MAqHCH8AAAH/////MAoGCCqGSM49BAMDA2gAMGUCMDzFz0ynClZoE0BM
NlVEYMIVVCJYWC+Ztc8Ri/DOBqdcJjNnjuZnKbiFhZyU3GFv4AIxAKPzxNMfDEfu
UaluF4MWUnrdKprVcS3SJS1oRrJzuQTsZrBgvU18gbvXB/qQonYLjg==
-----END CERTIFICATE-----
""".trimIndent().plus("\n").toByteArray(Charsets.US_ASCII)
    internal fun trustManager(): X509TrustManager {
        val digest = MessageDigest.getInstance("SHA-256").digest(pem)
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        check(digest == CA_SHA256) { "QA_CA_ORIGINAL_CHANGED" }
        val ca = CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(pem)) as X509Certificate
        ca.checkValidity()
        check(ca.basicConstraints == 0)
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null); setCertificateEntry("social-loopback-qa-only", ca)
        }
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return factory.trustManagers.filterIsInstance<X509TrustManager>().single()
    }
    internal fun pins(): CertificatePinner = CertificatePinner.Builder().add("127.0.0.1", LEAF_PIN).build()
    fun configure(builder: OkHttpClient.Builder, profile: VeilSocialLoginProfile): OkHttpClient.Builder {
        // Inactive until the actual package's fixed QA origin is selected.
        if (profile.apiOrigin != ORIGIN) return builder
        check(profile == VeilSocialLoginProfile.M1_QA && profile.packageName == "com.ynx.social.m1qa")
        val trust = trustManager()
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        return builder.sslSocketFactory(tls.socketFactory, trust).certificatePinner(pins())
            .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS).tlsVersions(TlsVersion.TLS_1_3).build()))
            .proxy(Proxy.NO_PROXY)
            .addInterceptor { chain ->
                val url = chain.request().url
                check(url.scheme == "https" && url.host == "127.0.0.1" && url.port == 18443) { "QA_LOOPBACK_ROUTE_REQUIRED" }
                chain.proceed(chain.request())
            }
        // OkHttp's normal hostname verifier remains installed.
    }
}
