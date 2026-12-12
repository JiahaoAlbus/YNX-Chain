package com.ynx.wallet.pq

// Only the CBOR equality predicate. No system callback, signing key, approval,
// transaction or registered release is ever constructed or injected.
fun main() {
    val prompt = "Amount 2 YNXT"
    val binding = ByteArray(64) { it.toByte() }
    val display = byteArrayOf(0x66) + "prompt".toByteArray() +
        byteArrayOf(0x6d) + prompt.toByteArray()
    val context = byteArrayOf(0x65) + "extra".toByteArray() + byteArrayOf(0x58,64) + binding
    val header = byteArrayOf(0xa2.toByte())
    val raw = header + display + context
    fun matches(payload: ByteArray) = OriginalConfirmationPayload.matches(payload,prompt,binding)
    check(matches(raw) && matches(header + context + display))
    check(!matches(header + context + context))
    check(!matches(header + display + display))
    check(!matches(raw + 0.toByte()))
    check(!OriginalConfirmationPayload.matches(raw,"Amount 3 YNXT",binding))
    check(!OriginalConfirmationPayload.matches(raw,prompt,binding.copyOf().apply { this[63] = 0 }))
    for (i in raw.indices) {
        check(!matches(raw.copyOf(i)))
        check(!matches(raw.copyOf().apply { this[i] = (this[i].toInt() xor 1).toByte() }))
    }
    println("PASS Android confirmation payload comparison and malformed data refusal only")
}
