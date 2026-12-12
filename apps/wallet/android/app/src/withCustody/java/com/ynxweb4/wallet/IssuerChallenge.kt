package com.ynxweb4.wallet

import java.io.InputStream
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

internal fun useLegacy(assets: Array<String>): Boolean {
    val old = DeviceChallenge.ASSET in assets
    val reusable = IssuerChallenge.ASSET in assets
    check(old xor reusable)
    return old
}

internal fun digest(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)
internal fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }
internal fun fingerprint(bytes: ByteArray) = digest(bytes).hex()
internal fun String.unhex(): ByteArray {
    require(length % 2 == 0 && matches(Regex("[0-9a-f]+")))
    return ByteArray(length / 2) { substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

internal fun InputStream.bounded(limit: Int): ByteArray {
    val bytes = ByteArray(limit + 1)
    var count = 0
    while (count <= limit) {
        val n = read(bytes, count, bytes.size - count)
        if (n < 0) return bytes.copyOf(count)
        require(n > 0)
        count += n
    }
    error("Oversize record")
}

private fun hashField(s: String) = s.matches(Regex("[0-9a-f]{64}")) && s.any { it != '0' }
private const val PACKAGE = "com.ynxweb4.wallet"

// P-256 authenticates only the offline enrollment challenge. No attestation
// root, Source, signing permission or transaction approval is derived here.
internal class IssuerChallenge private constructor(
    val minimum: Int, private val key: PublicKey, val keyHash: String
) {
    companion object {
        const val ASSET = "ynx-approval-issuer-p256.v2"
        private val issuer = Regex("""YNX2-ISSUER ([23]) (3059301306072a8648ce3d020106082a8648ce3d03010703420004[0-9a-f]{128})\n""")
        private val line = Regex("""YNX2-CHALLENGE ([0-9a-f]{64}) ([23]) ([1-9][0-9]{9}) ([1-9][0-9]{9}) ([0-9a-f]{64})\n""")
        fun read(stream: InputStream): IssuerChallenge {
            val (level, spki) = issuer.matchEntire(stream.bounded(256).toString(Charsets.US_ASCII))!!.destructured
            val bytes = spki.unhex()
            val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(bytes))
            require(publicKey.encoded.contentEquals(bytes))
            return IssuerChallenge(level.toInt(), publicKey, fingerprint(bytes))
        }
    }

    /** Only the release operator supplies the issuer pin. An enrollment
     * request cannot choose the app signer, package or issuer. */
    fun request(version: Long, appSigner: String, nonce: ByteArray): ByteArray {
        require(version > 0 && hashField(appSigner))
        require(nonce.size == 32 && nonce.any { it != 0.toByte() })
        return "YNX2-REQUEST $PACKAGE $version $appSigner $keyHash $minimum ${nonce.hex()}\n"
            .toByteArray(Charsets.US_ASCII)
    }

    fun checkRequest(bytes: ByteArray, version: Long, appSigner: String, original: Boolean = false) {
        val text = bytes.toString(Charsets.US_ASCII)
        val originalVersion = text.split(" ")[2].toLong()
        require(originalVersion == version || (original && originalVersion in 1L..version))
        val nonce = text.substringAfterLast(" ").removeSuffix("\n").unhex()
        require(request(originalVersion, appSigner, nonce).contentEquals(bytes))
    }

    // The issuer records the exact bytes before asking its independent
    // signing system for a DER ECDSA signature. Never generate a nonce here.
    fun signingInput(request: ByteArray, level: Int, issued: Long, expires: Long, reserved: ByteArray): ByteArray {
        require(level in minimum..3 && issued in 1000000000L..9999999999L)
        require(expires in issued + 1..minOf(issued + 86400, 9999999999L))
        require(reserved.size == 32 && reserved.any { it != 0.toByte() })
        return "YNX2-CHALLENGE ${fingerprint(request)} $level $issued $expires ${reserved.hex()}\n"
            .toByteArray(Charsets.US_ASCII)
    }

    internal fun verifySignature(bytes: ByteArray, signature: ByteArray) {
        // Enforce canonical positive, nonzero DER scalars even on providers
        // which tolerate extra bytes or zero-valued ECDSA integers.
        require(signature.size in 8..72 && signature[0].toInt() == 48 && signature[1].toInt() == signature.size - 2)
        var pos = 2
        repeat(2) {
            require(pos + 2 <= signature.size && signature[pos++].toInt() == 2)
            val len = signature[pos++].toInt()
            require(len in 1..33 && pos + len <= signature.size)
            require(signature[pos] >= 0 && (len <= 32 || signature[pos].toInt() == 0))
            if (signature[pos].toInt() == 0) require(len >= 2 && signature[pos+1] < 0)
            pos += len
        }
        require(pos == signature.size)
        require(Signature.getInstance("SHA256withECDSA").run {
            initVerify(key)
            update(bytes)
            verify(signature)
        })
    }

    fun verify(request: ByteArray, envelope: ByteArray): DeviceChallenge {
        require(envelope.size <= 384)
        val text = envelope.toString(Charsets.US_ASCII)
        val body = text.substringBefore('\n') + "\n"
        val (requestHash, level, start, end, nonce) = line.matchEntire(body)!!.destructured
        require(requestHash == fingerprint(request))
        val bytes = signingInput(request, level.toInt(), start.toLong(), end.toLong(), nonce.unhex())
        val signature = text.substringAfter('\n').removeSuffix("\n").unhex()
        require(envelope.contentEquals(bytes + (signature.hex() + "\n").toByteArray(Charsets.US_ASCII)))
        verifySignature(bytes, signature)
        // Bind the hardware challenge to the entire signed body. Signature
        // representation or alternate nonces cannot rebind a stored claim.
        return DeviceChallenge(digest(bytes), level.toInt(), start.toLong(), end.toLong())
    }
}

// Extract only KeyDescription.attestationChallenge for local correlation.
// Full attestation, revocation and device acceptance still belong to issuer.
internal fun matchesAttestation(extension: ByteArray, challenge: DeviceChallenge): Boolean {
    val input = extension.inputStream()
    fun item(tag: Int): Int {
        require(input.read() == tag)
        val first = input.read()
        val length = when (first) {
            in 0..127 -> first
            129 -> input.read().also { require(it >= 128) }
            130 -> {
                val high = input.read()
                val low = input.read()
                require(high > 0 && low >= 0)
                high * 256 + low
            }
            else -> error("Invalid length")
        }
        require(length <= input.available())
        return length
    }
    require(item(4) == input.available())
    require(item(48) == input.available())
    for (tag in intArrayOf(2, 10, 2, 10)) {
        val length = item(tag)
        require(length in 1..4 && input.skip(length.toLong()) == length.toLong())
    }
    if (item(4) != 32) return false
    val value = ByteArray(32)
    require(input.read(value) == value.size)
    return MessageDigest.isEqual(value, challenge.value)
}
