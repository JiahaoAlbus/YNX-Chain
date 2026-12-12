package com.ynxweb4.wallet

import java.io.InputStream

// One externally issued challenge in a dedicated signed commissioning APK.
// This never creates a reviewed identity, an approval pin or an authorization.
internal class DeviceChallenge internal constructor(val value: ByteArray, val level: Int,
    val issued: Long, val expires: Long) {
    fun live(now: Long) = now in issued until expires

    companion object {
        const val ASSET = "ynx-approval-challenge.v1"
        fun read(stream: InputStream): DeviceChallenge {
            val bytes = ByteArray(128)
            var count = 0
            while (count < bytes.size) {
                val n = stream.read(bytes, count, bytes.size - count)
                if (n < 0) break
                require(n > 0)
                count += n
            }
            val match = Regex("""YNX1 ([23]) ([1-9][0-9]{9}) ([1-9][0-9]{9}) ([0-9a-f]{64})\n""")
                .matchEntire(String(bytes, 0, count, Charsets.US_ASCII)) ?: error("challenge")
            val (level, start, end, hex) = match.destructured
            require(end.toLong() - start.toLong() in 1L..86400L)
            val value = ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
            require(value.any { it != 0.toByte() })
            return DeviceChallenge(value, level.toInt(), start.toLong(), end.toLong())
        }
    }
}
