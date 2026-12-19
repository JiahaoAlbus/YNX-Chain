package com.ynxweb4.wallet

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.RouteInfo
import android.os.Build
import android.os.SystemClock
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory

// Compiled instead of secure/java for deviceLab only. No production endpoint,
// emulator address, runtime routing argument, discovery or network fallback.
internal object LabTransport {
    const val variant = "deviceLab"
    private val admitted = BuildConfig.APPLICATION_ID == "com.ynxweb4.wallet" &&
        BuildConfig.BUILD_TYPE == variant && !BuildConfig.DEBUG &&
        BuildConfig.VERSION_CODE == 87 && BuildConfig.VERSION_NAME == "1.0.81-testnet-preview-device-lab" &&
        Build.HARDWARE !in setOf("ranchu", "goldfish")
    val presentation get() = if (admitted) "tlsPhoneLab" else "tlsUnavailable"
    private external fun hasRuntime(): Boolean

    private class Deployment(val pins: DevicePins, val factory: SSLSocketFactory) {
        private val loadedAt = System.currentTimeMillis()
        private val elapsed = SystemClock.elapsedRealtime()
        fun current() {
            val now = System.currentTimeMillis()
            pins.validTime(now)
            if (now < loadedAt || SystemClock.elapsedRealtime() - elapsed >= pins.expires - loadedAt)
                throw SSLPeerUnverifiedException("Device lab interval changed")
        }
    }
    @Volatile private var target: Deployment? = null
    val httpHost get() = checkNotNull(target).pins.authority
    private val timer = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }

    @Synchronized private fun load(context: Context): Deployment {
        check(admitted && context.packageName == BuildConfig.APPLICATION_ID)
        target?.let { return it }
        fun asset(name: String, limit: Int): ByteArray = context.assets.open(name).use {
            val count = it.available()
            check(count in 1..limit)
            ByteArray(count).also { data -> java.io.DataInputStream(it).readFully(data); check(it.read() == -1) }
        }
        val pins = DevicePins(DeviceDeployment.RECORD, asset("isolated-ledger.txt", 512),
            asset("isolated-leaf.sha256", 64))
        val leaf = pins.verifyLeaf(asset("isolated-leaf.der", 4096), System.currentTimeMillis())
        // Empty in-memory trust store, one reviewed public leaf. No KeyChain
        // operation, trust-store mutation, hostname override or user anchor.
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("isolated", leaf)
        }
        val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        val factory = SSLContext.getInstance("TLS").apply { init(null, managers.trustManagers, null) }.socketFactory
        LabRuntime.verify(context, pins.core, ::hasRuntime)
        return Deployment(pins, factory).also { target = it }
    }

    private data class Link(val network: Network, val iface: String, val local: Inet4Address)

    private fun link(manager: ConnectivityManager, pins: DevicePins, server: InetAddress): Link {
        fun unavailable(): Nothing = throw IOException("Device lab Wi-Fi unavailable")
        val net = manager.activeNetwork ?: unavailable()
        val caps = manager.getNetworkCapabilities(net) ?: unavailable()
        if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
            !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) unavailable()
        val props = manager.getLinkProperties(net) ?: unavailable()
        val iface = props.interfaceName?.takeIf { it.isNotEmpty() } ?: unavailable()
        val local = props.linkAddresses.singleOrNull {
            it.address is Inet4Address && pins.sameLink(it.address.address, it.prefixLength)
        }?.address as? Inet4Address ?: unavailable()
        // No gateway or more-specific policy route may carry this request.
        val route = props.routes.singleOrNull {
            it.destination.prefixLength >= pins.prefix && it.matches(server)
        } ?: unavailable()
        if (route.destination.prefixLength != pins.prefix || route.getInterface() != iface ||
            route.gateway?.isAnyLocalAddress == false ||
            Build.VERSION.SDK_INT >= 33 && route.type != RouteInfo.RTN_UNICAST ||
            manager.activeNetwork != net) unavailable()
        return Link(net,iface,local)
    }

    fun <T> use(context: Context, deadline: Long, exchange: LabExchange<T>): T {
        val row = load(context)
        val pins = row.pins
        val server = InetAddress.getByAddress(pins.address)
        val manager = checkNotNull(context.getSystemService(ConnectivityManager::class.java))
        row.current()
        val original = link(manager, pins, server)
        return Socket(Proxy.NO_PROXY).use { raw ->
            val expiry = timer.schedule({ try { raw.close() } catch (_: IOException) {} },
                timeLeft(deadline).toLong(), TimeUnit.MILLISECONDS)
            try {
                original.network.bindSocket(raw)
                raw.bind(InetSocketAddress(original.local,0))
                fun current() {
                    if (raw.localAddress != original.local || original != link(manager,pins,server))
                        throw IOException("Device lab link changed")
                    row.current()
                    raw.soTimeout = timeLeft(deadline)
                }
                current()
                raw.connect(InetSocketAddress(server,pins.port), timeLeft(deadline))
                current()
                (row.factory.createSocket(raw,pins.host,pins.port,true) as SSLSocket).use { tls ->
                    tls.enabledProtocols = tls.supportedProtocols.filter { it == "TLSv1.2" || it == "TLSv1.3" }.toTypedArray()
                    tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                    tls.soTimeout = timeLeft(deadline)
                    tls.startHandshake()
                    val leaf = tls.session.peerCertificates.singleOrNull() as? X509Certificate
                        ?: throw SSLPeerUnverifiedException("Expected one device lab leaf")
                    pins.verifyLeaf(leaf.encoded, System.currentTimeMillis())
                    current()
                    val output = pins.oneGet(tls.outputStream, ::current)
                    val result = exchange(pins.pins, tls.inputStream.buffered(), output) {
                        tls.soTimeout = timeLeft(deadline)
                    }
                    current()
                    result
                }
            } finally {
                expiry.cancel(false)
            }
        }
    }
}
