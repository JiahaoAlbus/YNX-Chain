package com.ynx.social.matrix

import okhttp3.CertificatePinner
import okhttp3.ConnectionSpec
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException

/**
 * Client counterpart of the service's sg-qa-local-v1 Matrix transport.
 * Only TCP routing changes. HTTPS, SNI, system roots, the leaf SPKI and
 * MXC domain remain the values of the enrolled courier. No token is read
 * until the protected source's original address has passed validation.
 */
internal object VeilSocialQaCourierTransport {
    const val PACKAGE = "com.ynx.social.m1qa"
    const val HOST = "social-qa.ynxweb4.com"
    const val PORT = 18444
    const val ORIGIN = "https://$HOST:$PORT"
    const val PIN = "sha256/xkw3Fm2mYB13E5Dlmr8T9NS58z0vKovVSVtKCdtcDJQ="
    private fun matches(raw: String) = raw == ORIGIN || raw == "$ORIGIN/"

    // Rejection check only. Sender identity and access are still held and
    // rechecked by the same native worker, independent of this projection.
    fun requireEnrolledAddress(packageName: String, origin: String, sender: String) {
        if (packageName == PACKAGE) {
            require(matches(origin) && sender.startsWith("@") && sender.indexOf(':') > 1 &&
                sender.substringAfter(':') == HOST && sender.none { it.isWhitespace() || it.isISOControl() }) {
                "VEIL_QA_COURIER_BINDING_REQUIRED"
            }
        } else {
            require(packageName == "com.ynx.social" && !matches(origin)) { "VEIL_MATRIX_PROFILE_REQUIRED" }
        }
    }

    private val loopback = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            if (hostname != HOST) throw UnknownHostException("VEIL_QA_COURIER_HOST_REQUIRED")
            return listOf(InetAddress.getByAddress(byteArrayOf(127,0,0,1)))
        }
    }

    fun select(raw: String): OkHttpClient.Builder {
        val b = OkHttpClient.Builder()
        if (!matches(raw)) return b
        return b.proxy(Proxy.NO_PROXY).dns(loopback)
            .protocols(listOf(Protocol.HTTP_1_1))
            .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
                .tlsVersions(TlsVersion.TLS_1_3).build()))
            .certificatePinner(CertificatePinner.Builder().add(HOST, PIN).build())
            .addInterceptor { chain ->
                val r = chain.request()
                val u = r.url
                check(u.isHttps && u.host == HOST && u.port == PORT && u.username.isEmpty() &&
                    u.password.isEmpty() && u.fragment == null && u.encodedPath.startsWith("/_matrix/") &&
                    r.headers.values("Host").isEmpty() && r.headers.values("Cookie").isEmpty() &&
                    r.headers.values("Proxy-Authorization").isEmpty())
                chain.proceed(r)
            }
    }
}
