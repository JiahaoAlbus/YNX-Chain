package com.ynx.wallet.pq

import java.security.MessageDigest

/** Data comparison only. Authorization additionally requires the hardware
 * signature of these exact bytes under the independently registered key. */
internal object OriginalConfirmationPayload {
    fun matches(raw: ByteArray, prompt: String, extra: ByteArray): Boolean {
        if (raw.size !in 1..2048 || prompt.isEmpty() || extra.size != 64) return false
        var at = 0
        fun byte(): Int {
            require(at < raw.size)
            return raw[at++].toInt() and 255
        }
        fun string(major: Int): ByteArray {
            val h = byte()
            require((h ushr 5) == major)
            val size = when (val length = h and 31) {
                in 0..23 -> length
                24 -> byte()
                25 -> byte() * 256 + byte()
                else -> error("confirmation length")
            }
            require(size <= raw.size - at)
            val value = raw.copyOfRange(at, at + size)
            at += size
            return value
        }
        return runCatching {
            // Android IConfirmationResultCallback: a two-element CBOR map
            // of text "prompt" and bytes "extra", in either order.
            require(byte() == 0xa2)
            var shown = false
            var bound = false
            repeat(2) {
                val key = string(3)
                when {
                    key.contentEquals("prompt".toByteArray()) && !shown ->
                        shown = string(3).contentEquals(prompt.toByteArray())
                    key.contentEquals("extra".toByteArray()) && !bound ->
                        bound = MessageDigest.isEqual(string(2), extra)
                    else -> error("confirmation map")
                }
            }
            shown && bound && at == raw.size
        }.getOrDefault(false)
    }
}
