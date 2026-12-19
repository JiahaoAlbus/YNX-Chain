package com.ynxweb4.wallet

// Public correlation only. An older installation request remains readable
// after an upgrade, but it cannot be used for a new challenge or key.
internal class EnrollmentRequest private constructor(
    val version: Long, val hash: String, val current: Boolean, val size: Int
) {
    // Local comparison only, not signed by the issuer. The checksum detects
    // stale or incomplete records, not authenticity. No request wire changes.
    private fun encodeApk(apk: ByteArray): ByteArray {
        require(apk.size == 32 && apk.any { it != 0.toByte() })
        val domain = "YNX2-LOCAL-APK $version $hash\n".toByteArray(Charsets.US_ASCII)
        return apk + digest(domain + apk)
    }

    fun apkRecord(apkHash: String): ByteArray {
        require(current && apkHash.length == 64)
        return encodeApk(apkHash.unhex())
    }

    // A locator for the issuer's protected status query. Never show the
    // nonce or claim that the retained challenge proves a live permission.
    fun inquiry(apkRecord: ByteArray? = null): String {
        val apk = apkRecord?.takeIf { it.size == APK_BYTES }?.copyOf(32)
        val evidence = if (apk != null && apk.any { it != 0.toByte() } &&
            encodeApk(apk).contentEquals(apkRecord)) {
            "申请时的安装包 SHA-256（仅供本机比对）\nOriginal APK SHA-256 (local comparison only)\n" + apk.hex()
        } else {
            "申请时的安装包摘要未知。旧版可能未记录，或记录不完整。请勿用当前安装包替代。\n" +
                "Original APK digest unknown. Earlier versions may not have recorded it. Do not substitute the current APK."
        }
        return "原设备请求摘要 / Original request SHA-256 · Build $version\n" + hash +
            "\n\n" + evidence + "\n\n请通过受信渠道向原签发方核对批准是否仍有效或已撤销。此摘要不授予权限。\n" +
            "Ask the original issuer to check approval and revocation. These digests grant no permission."
    }

    fun requireCurrent(expected: String) {
        require(current && expected == hash)
    }

    // Compare a copy of this exact device request, even after a same-signer
    // upgrade. No selected bytes become an installation request or a ticket.
    fun compareCopy(currentScreen: () -> Boolean, original: () -> ByteArray,
                    first: () -> ByteArray, second: () -> ByteArray) {
        check(size in 1..MAX_REQUEST && currentScreen())
        val retained = original()
        check(retained.size == size && fingerprint(retained) == hash && currentScreen())
        check(retained.contentEquals(first()) && currentScreen())
        check(retained.contentEquals(second()) && currentScreen())
        check(retained.contentEquals(original()) && currentScreen())
    }

    companion object {
        const val APK_BYTES = 64
        const val MAX_REQUEST = 320

        fun read(issuer: IssuerChallenge, version: Long, signer: String, bytes: ByteArray): EnrollmentRequest {
            issuer.checkRequest(bytes, version, signer, original = true)
            val recorded = bytes.toString(Charsets.US_ASCII).split(' ')[2].toLong()
            return EnrollmentRequest(recorded, fingerprint(bytes), recorded == version, bytes.size)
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
// Fresh OS observations only. This check neither authenticates the user nor
// establishes key protection or issuer approval. Retained inquiries do not call it.
internal fun requireNewRequestDevice(api: Int, deviceSecure: Boolean, strongEnrolled: Boolean,
                                     level: Int, protectedConfirmation: Boolean, strongBox: Boolean) {
    check(api >= 30 && deviceSecure && strongEnrolled &&
        supportsRequest(level, api, protectedConfirmation, strongBox))
}

// The issuer's "inspect" command hashes the signed body. Its separate
// ChallengeHandoff verifier also prints the hash of the attestation challenge.
// Keep the two distinct when comparing with the operator's public evidence.
internal fun challengeComparison(ticket: DeviceChallenge): String =
    "签发输入摘要 / Challenge input\n" + ticket.value.hex() +
        "\n\n挑战摘要 / Challenge fingerprint\n" + fingerprint(ticket.value)

// The issuer compares the literal signed reply and PEM bytes, not the
// challenge body or the leaf public key. Only the already checked device
// chain may supply this snapshot. A picked document is never imported.
internal class EnrollmentProof(ticket: DeviceChallenge, val replyHash: String?,
                               private val spki: String, pem: ByteArray) {
    private val challenge = ticket.value.copyOf()
    private val level = ticket.level
    private val issued = ticket.issued
    private val expires = ticket.expires
    private val bytes = pem.copyOf()
    val fileHash = fingerprint(bytes)
    val size get() = bytes.size
    fun ticket() = DeviceChallenge(challenge.copyOf(), level, issued, expires)
    fun exportBytes() = bytes.copyOf()

    fun summary(): String =
        "审批公钥 / Approval SPKI SHA-256\n$spki" +
            (replyHash?.let { "\n\n签发回复全文 / Signed reply SHA-256\n$it" } ?: "") +
            "\n\n证书文件 / PEM SHA-256\n$fileHash"

    // Only a read-back comparison, including after the challenge window.
    // Check foreground generation at each external read and before accepting.
    fun compare(currentScreen: () -> Boolean, first: () -> ByteArray,
                original: () -> EnrollmentProof, second: () -> ByteArray) {
        check(replyHash != null && size in 1..MAX_PEM && currentScreen())
        check(bytes.contentEquals(first()) && currentScreen())
        val current = original()
        check(currentScreen() && replyHash == current.replyHash && spki == current.spki)
        check(level == current.level && issued == current.issued && expires == current.expires &&
            challenge.contentEquals(current.challenge) && bytes.contentEquals(current.bytes))
        check(bytes.contentEquals(second()) && currentScreen())
    }

    companion object {
        const val MAX_PEM = 256 * 1024 // EvidenceReview.file limit

        fun requirePrimaryDocument(id: String) {
            require(id.startsWith("primary:") && id.length <= 4096)
            val path = id.removePrefix("primary:")
            require(path.none { it == '\\' || it == ':' || it.isISOControl() } &&
                path.split('/').all { it.isNotEmpty() && it != "." && it != ".." })
        }
    }
}

// A historical reply returns only display text. No ticket, key-generation
// handle or mutable state leaves this read-only path, even inside its window.
internal fun historicalReply(
    issuer: IssuerChallenge, version: Long, signer: String,
    request: ByteArray, expectedHash: String, envelope: ByteArray, at: Long
): String {
    val original = EnrollmentRequest.read(issuer, version, signer, request)
    require(!original.current && original.hash == expectedHash)
    val ticket = issuer.verify(request, envelope)
    val time = when {
        at < ticket.issued -> "尚未生效 / Not yet active"
        !ticket.live(at) -> "已过期 / Expired"
        else -> "核对时位于原有效期内 / Within the original window when checked"
    }
    return "签发方签名与升级前的申请匹配 · Build ${original.version}\n" +
        "Issuer signature matches the earlier request.\n\n" +
        "仅供核对，不能用于当前版本登记。请与原签发方核对进度，勿重新申请。\n" +
        "Read only. No enrollment on this build. Check with the issuer. Do not reapply.\n\n" +
        "$time\n" + java.time.Instant.ofEpochSecond(ticket.issued) + " – " +
        java.time.Instant.ofEpochSecond(ticket.expires) + "\n\n" +
        "原请求摘要 / Original request SHA-256\n${original.hash}\n\n" +
        "签发公钥摘要 / Issuer SPKI\n${issuer.keyHash}\n\n" +
        challengeComparison(ticket)
}

// A retained challenge can only supply evidence. Only a new explicit
// selection of the same bytes for this signed installation may proceed to
// the separate key creation prompt. An existing claim is checked by the store.
internal fun checkedReply(issuer: IssuerChallenge, version: Long, signer: String,
                          request: ByteArray, saved: ByteArray,
                          selected: ByteArray? = null, at: Long? = null): DeviceChallenge {
    val original = EnrollmentRequest.read(issuer, version, signer, request)
    require((selected == null) == (at == null))
    if (selected != null) require(original.current && saved.contentEquals(selected))
    val ticket = issuer.verify(request, saved)
    if (at != null) require(ticket.live(at))
    return ticket
}

// Fixed local artifacts only. Presence never establishes a valid request,
// durable result, registered key or authorization. Inspect every entry: an
// unreadable sibling must not be hidden by an earlier observed file.
internal enum class EnrollmentArtifact(val suffix: String) {
    CLAIM(".claim"), REQUEST(".request.v2"), REPLY(".reply.v2"), CHALLENGE(".challenge.v2"),
    APK(".request-apk.v2")
}

internal fun enrollmentRecordsPresence(exists: (EnrollmentArtifact) -> Boolean): String = try {
    val observed = EnrollmentArtifact.entries.map(exists)
    if (observed.any { it }) "present" else "not-observed"
} catch (_: Exception) { "unknown" }
