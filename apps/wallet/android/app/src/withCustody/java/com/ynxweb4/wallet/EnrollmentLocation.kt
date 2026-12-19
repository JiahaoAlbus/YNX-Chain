package com.ynxweb4.wallet

// A correlation for the independently held application directory. Never
// accepts a path, credential, operation, account, issuer decision or fd.
// A same-signer app update retains the original request (including its build)
// but the caller must always measure the live credential-encrypted root.
internal data class EnrollmentLocation(
    val device: Long, val inode: Long, val directoryUid: Int, val directoryGid: Int,
    val processUid: Int, val processGid: Int
) {
    fun binding(originalHash: String): String {
        require(device != 0L && inode != 0L && directoryUid == processUid && directoryGid >= 0)
        require(processUid > 0 && processGid > 0 && originalHash.matches(Regex("[0-9a-f]{64}")) &&
            originalHash.any { it != '0' })
        val dev = java.lang.Long.toUnsignedString(device)
        val ino = java.lang.Long.toUnsignedString(inode)
        val input = "YNX-ANDROID-REQUEST-LOCATION/v1\ncom.ynxweb4.wallet\n$originalHash\n" +
            "$processUid $processGid $dev $ino $directoryGid\n"
        return fingerprint(input.toByteArray(Charsets.US_ASCII))
    }
}
