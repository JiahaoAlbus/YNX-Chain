package com.ynxweb4.wallet

import android.content.Context
import android.os.Build
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory

/** The release-owned row is deliberately absent until the remote deployment
 * is independently reviewed. The emulator cannot enroll a device or supply
 * a public route. No caller, link or HTTP response selects these parameters. */
internal object LabTransport {
    const val variant = "secure"
    private const val deviceHost = "rpc-testnet.ynxweb4.com"
    private const val emulatorHost = "10.0.2.2"
    private data class DeviceRow(
        val ipv4: ByteArray, val spki: String, val nativeGenesisHash: String,
        val cometGenesisSHA256: String, val migrationStateHash: String, val expiresAtMillis: Long
    )
    private val reviewedDevice: DeviceRow? = null
    private val emulator = Build.HARDWARE in setOf("ranchu", "goldfish")
    val presentation get() = when {
        emulator -> "tlsLab"
        reviewedDevice != null -> "tlsDevice"
        else -> "tlsUnavailable"
    }
    private external fun hasRuntime(): Boolean

    private data class Deployment(
        val host: String, val address: InetAddress, val port: Int, val pins: String,
        val spki: String, val factory: SSLSocketFactory, val expires: Long
    )
    private var target: Deployment? = null
    val httpHost: String get() = checkNotNull(target).let {
        if (it.port == 443) it.host else it.host + ":" + it.port
    }
    private val timer = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private fun digest(s: String) = s.matches(Regex("[0-9a-f]{64}")) && s.any { it != '0' }

    private fun device(): Deployment {
        val row = checkNotNull(reviewedDevice)
        check(row.ipv4.size == 4)
        val address = InetAddress.getByAddress(row.ipv4)
        check(!address.isAnyLocalAddress && !address.isLoopbackAddress && !address.isLinkLocalAddress &&
              !address.isSiteLocalAddress && !address.isMulticastAddress)
        val pins = listOf(row.nativeGenesisHash, row.cometGenesisSHA256, row.migrationStateHash)
        check(pins.all(::digest))
        return Deployment(deviceHost, address, 443, pins.joinToString(""), row.spki,
            SSLContext.getDefault().socketFactory, row.expiresAtMillis)
    }

    private fun isolated(context: Context, binding: List<String>): Deployment {
        check(emulator)
        val gatewayPort = binding[0].toInt()
        check(gatewayPort in 1024..65534)
        val leaf = context.assets.open("isolated-leaf.der").use {
            CertificateFactory.getInstance("X.509").generateCertificate(it) as X509Certificate
        }
        check(leaf.basicConstraints < 0 && leaf.extendedKeyUsage?.contains("1.3.6.1.5.5.7.3.1") == true)
        val expected = context.assets.open("isolated-leaf.sha256").bufferedReader(Charsets.US_ASCII).use { it.readText() }
        // This short-lived non-CA leaf belongs only to the local emulator.
        // It is not put in the system trust store or used for any other host.
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("lab", leaf)
        }
        val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        val factory = SSLContext.getInstance("TLS").apply { init(null, managers.trustManagers, null) }.socketFactory
        return Deployment(emulatorHost, InetAddress.getByAddress(byteArrayOf(10, 0, 2, 2)),
            gatewayPort + 1, binding[1], expected, factory, leaf.notAfter.time)
    }

    @Synchronized private fun load(context: Context): Deployment {
        target?.let { return it }
        if (!emulator) checkNotNull(reviewedDevice)
        val binding = context.assets.open("isolated-ledger.txt").bufferedReader(Charsets.US_ASCII).use { it.readLines() }
        check(binding.size == 3 && digest(binding[2]))
        val row = if (emulator) isolated(context, binding) else device()
        check(digest(row.spki) && row.pins.length == 192 && row.pins.chunked(64).all(::digest))
        LabRuntime.verify(context, binding[2], ::hasRuntime)
        target = row
        return row
    }

    fun <T> use(context: Context, deadline: Long, exchange: LabExchange<T>): T {
        val row = load(context)
        if (System.currentTimeMillis() >= row.expires) throw SSLPeerUnverifiedException("Expired ledger deployment")
        return Socket(Proxy.NO_PROXY).use { raw ->
            // Bound handshake, write, all reads and close as one operation.
            val expiry = timer.schedule({ try { raw.close() } catch (_: IOException) {} },
                timeLeft(deadline).toLong(), TimeUnit.MILLISECONDS)
            try {
                raw.connect(InetSocketAddress(row.address, row.port), timeLeft(deadline))
                raw.soTimeout = timeLeft(deadline)
                (row.factory.createSocket(raw, row.host, row.port, true) as SSLSocket).use { tls ->
                    tls.enabledProtocols = tls.supportedProtocols.filter { it == "TLSv1.2" || it == "TLSv1.3" }.toTypedArray()
                    tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                    tls.startHandshake()
                    val leaf = tls.session.peerCertificates.first() as X509Certificate
                    leaf.checkValidity()
                    val observed = MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded)
                        .joinToString("") { "%02x".format(it) }
                    if (observed != row.spki || System.currentTimeMillis() >= row.expires)
                        throw SSLPeerUnverifiedException("Unexpected ledger certificate")
                    // Only now may the selected public address leave the device.
                    exchange(row.pins, tls.inputStream.buffered(), tls.outputStream) {
                        tls.soTimeout = timeLeft(deadline)
                    }
                }
            } finally {
                expiry.cancel(false)
            }
        }
    }
}
