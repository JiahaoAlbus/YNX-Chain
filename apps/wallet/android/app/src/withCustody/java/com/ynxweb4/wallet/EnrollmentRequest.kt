package com.ynxweb4.wallet

// Public correlation only. An older installation request remains readable
// after an upgrade, but it cannot be used for a new challenge or key.
internal class EnrollmentRequest private constructor(
    val version: Long, val hash: String, val current: Boolean
) {
    fun requireCurrent(expected: String) {
        require(current && expected == hash)
    }

    companion object {
        fun read(issuer: IssuerChallenge, version: Long, signer: String, bytes: ByteArray): EnrollmentRequest {
            issuer.checkRequest(bytes, version, signer, original = true)
            val recorded = bytes.toString(Charsets.US_ASCII).split(' ')[2].toLong()
            return EnrollmentRequest(recorded, fingerprint(bytes), recorded == version)
        }
    }
}

// Keep feature detection separate from actual Keystore / attestation checks.
// A missing StrongBox feature never blocks a TEE request at level two.
internal fun supportsRequest(level: Int, api: Int, protectedConfirmation: Boolean, strongBox: Boolean): Boolean =
    protectedConfirmation && when (level) {
        2 -> api >= 28
        3 -> api >= 31 && strongBox
        else -> false
    }
