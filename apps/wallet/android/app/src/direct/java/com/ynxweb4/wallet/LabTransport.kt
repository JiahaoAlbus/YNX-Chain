package com.ynxweb4.wallet

import android.content.Context
import android.os.Build
import android.security.NetworkSecurityPolicy
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.security.MessageDigest
import java.util.zip.ZipFile

/** Emulator-only laboratory. No caller-provided endpoint, address lookup,
 * proxy, redirect, mutable settings, ADB bridge, or network-provided pins. */
internal object LabTransport {
    const val variant = "direct"
    private const val LIBRARY = "lib/arm64-v8a/libynx_artifact_release.so"
    private external fun hasRuntime(): Boolean

    private data class Deployment(val port: Int, val pins: String)
    @Volatile private var deployment: Deployment? = null

    @Synchronized private fun load(context: Context): Deployment {
        deployment?.let { return it }
        check(Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted("10.0.2.2"))
        val binding = context.assets.open("isolated-ledger.txt").bufferedReader(Charsets.US_ASCII).use { it.readLines() }
        check(binding.size == 3)
        val (port, pins, hash) = binding
        check(port.toInt() in 1024..65535 && pins.matches(Regex("[0-9a-f]{192}")) && hash.matches(Regex("[0-9a-f]{64}")))
        // Check the bytes installed in this APK, not a copy in app data.
        val digest = MessageDigest.getInstance("SHA-256")
        ZipFile(context.applicationInfo.sourceDir).use { apk ->
            apk.getInputStream(checkNotNull(apk.getEntry(LIBRARY))).use { input ->
                val block = ByteArray(65536)
                while (true) {
                    val n = input.read(block)
                    if (n < 0) break
                    digest.update(block, 0, n)
                }
            }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != hash) throw LinkageError()
        System.loadLibrary("ynx_lab_runtime")
        if (!hasRuntime()) throw LinkageError()
        return Deployment(port.toInt(), pins).also { deployment = it }
    }

    fun <T> use(context: Context, deadline: Long, exchange: LabExchange<T>): T {
        val target = load(context)
        val host = InetAddress.getByAddress(byteArrayOf(10, 0, 2, 2))
        return Socket(Proxy.NO_PROXY).use { socket ->
            socket.connect(InetSocketAddress(host, target.port), timeLeft(deadline))
            exchange(target.pins, socket.getInputStream().buffered(), socket.getOutputStream()) {
                socket.soTimeout = timeLeft(deadline)
            }
        }
    }
}
