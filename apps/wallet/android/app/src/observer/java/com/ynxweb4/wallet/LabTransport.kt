package com.ynxweb4.wallet

import android.content.Context
import android.net.LocalSocket
import android.net.LocalSocketAddress
import java.io.IOException

/** No INTERNET permission. The shell-owned socket supplies independent lab
 * pins before the original HTTP response, just as in observer 37. */
internal object LabTransport {
    const val variant = "observer"
    const val presentation = variant
    const val httpHost = "127.0.0.1"

    fun <T> use(@Suppress("UNUSED_PARAMETER") context: Context, deadline: Long, exchange: LabExchange<T>): T =
        LocalSocket().use { socket ->
            socket.connect(LocalSocketAddress("ynx.wallet.observer.v1", LocalSocketAddress.Namespace.ABSTRACT))
            check(socket.peerCredentials.uid == 2000)
            val input = socket.inputStream.buffered()
            val pins = ByteArray(192)
            var pos = 0
            while (pos < pins.size) {
                socket.soTimeout = timeLeft(deadline)
                val n = input.read(pins, pos, pins.size - pos)
                if (n <= 0) throw IOException("Disconnected")
                pos += n
            }
            exchange(pins.toString(Charsets.US_ASCII), input, socket.outputStream) {
                socket.soTimeout = timeLeft(deadline)
            }
        }
}
