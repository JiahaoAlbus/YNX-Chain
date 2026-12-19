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
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import javax.net.SocketFactory

/**
 * The SG Social daemon owns /m1qa and terminates TLS itself. The developer
 * connection is opaque TCP from this emulator's loopback to that daemon.
 * Android verifies the canonical DNS identity and the public trust path, then
 * OkHttp checks the daemon key. No public-edge DNS or legacy QA fallback.
 * This grants neither account nor device authority.
 */
internal object VeilSocialQaLoginTransport {
    const val HOST = "social.ynxweb4.com"
    const val ORIGIN = "https://social.ynxweb4.com"
    const val PIN = "sha256/R0oHQxDUsnT0leWJXpidQcAkZFMAxnVZ2EqEKZvfgFk="
    val privateDns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            if (hostname != HOST) throw UnknownHostException("M1QA_LOGIN_HOST_REQUIRED")
            return listOf(InetAddress.getByAddress(byteArrayOf(127,0,0,1)))
        }
    }
    // ADB on a stock emulator can listen on an unprivileged developer port.
    // Only the raw dial target differs. The origin, Host header, TLS SNI,
    // platform trust, public key pin and authenticated journal stay canonical.
    internal const val RELAY_PORT = 19443
    internal object RelaySockets : SocketFactory() {
        private fun unsupported(): Nothing = throw SocketException("M1QA_EXPLICIT_ROUTE_REQUIRED")
        override fun createSocket(): Socket = object : Socket(Proxy.NO_PROXY) {
            override fun connect(endpoint: SocketAddress) = connect(endpoint, 0)
            override fun connect(endpoint: SocketAddress, timeout: Int) {
                if (endpoint !is InetSocketAddress || endpoint.port != 443 ||
                    endpoint.address != privateDns.lookup(HOST).single()) unsupported()
                super.connect(InetSocketAddress(endpoint.address, RELAY_PORT), timeout)
            }
        }
        override fun createSocket(host: String, port: Int): Socket = unsupported()
        override fun createSocket(host: InetAddress, port: Int): Socket = unsupported()
        override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int): Socket = unsupported()
        override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int): Socket = unsupported()
    }
    private val reads = setOf(VeilQaLoginRegistration.PATH, "/m1qa/v4/login/status", "/m1qa/v4/login/original")
    private val writes = setOf(
        "login/start", "login/resume", "login/account", "login/redeem", "login/cancel",
        "first-device/challenge", "first-device/challenge/cancel", "first-device/prepare",
        "first-device/observe", "first-device/finalize", "first-device/source-selection",
        "first-device/storage-register", "first-device/source-current", "first-device/native-core/startup"
    ).map { "/m1qa/v4/$it" }.toSet()
    internal fun requireRequest(r: okhttp3.Request) {
        val u = r.url
        check(u.scheme == "https" && u.host == HOST && u.port == 443 &&
            u.username.isEmpty() && u.password.isEmpty() && u.fragment == null &&
            r.headers.values("Host").isEmpty() && r.headers.values("Origin") == listOf(ORIGIN))
        if (u.encodedPath == VeilQaNativeRegistration.PATH) {
            VeilQaNativeRegistration.requireExact(r)
            return
        }
        if (u.encodedPath == VeilQaLoginRegistration.PATH) {
            check(r.body == null && r.headers.names().all {
                it.lowercase(java.util.Locale.ROOT) in setOf("origin", "accept", "accept-encoding", "cache-control")
            } && r.cacheControl.noStore)
        }
        check(when (u.encodedPath) {
            "/sso/m1qa/callback" -> r.method == "GET" && !u.encodedQuery.isNullOrEmpty()
            in reads -> r.method == "GET" && u.encodedQuery == null
            in writes -> r.method == "POST" && u.encodedQuery == null
            else -> false
        })
    }
    fun configure(profile: VeilSocialLoginProfile): OkHttpClient.Builder {
        check(profile == VeilSocialLoginProfile.M1_QA && profile.callback == "$ORIGIN/sso/m1qa/callback")
        return OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY).dns(privateDns).socketFactory(RelaySockets)
            .protocols(listOf(Protocol.HTTP_1_1))
            .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.MODERN_TLS)
                .tlsVersions(TlsVersion.TLS_1_3).build()))
            .certificatePinner(CertificatePinner.Builder().add(HOST, PIN).build())
            .addInterceptor { chain -> requireRequest(chain.request()); chain.proceed(chain.request()) }
    }
}
