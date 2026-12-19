package com.ynxweb4.wallet

// Installation request continuity only. No private key or signed challenge.
fun main() {
    fun denied(block: () -> Unit) = check(runCatching(block).isFailure)
    // Public P-256 test vector, RFC 6979 A.2.5.
    val public = "3059301306072a8648ce3d020106082a8648ce3d03010703420004" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    fun issuer(min: Int) = IssuerChallenge.read("YNX2-ISSUER $min $public\n".byteInputStream())
    val signer = "12".repeat(32)
    val bytes = issuer(2).request(45, signer, ByteArray(32) { 1 })
    val fresh = EnrollmentRequest.read(issuer(2), 45, signer, bytes)
    check(fresh.current && fresh.version == 45L && fresh.hash == fingerprint(bytes))
    val reopened = EnrollmentRequest.read(issuer(2), 45, signer, bytes.copyOf())
    reopened.requireCurrent(fresh.hash)
    val replaced = issuer(2).request(45, signer, ByteArray(32) { 2 })
    denied { EnrollmentRequest.read(issuer(2), 45, signer, replaced).requireCurrent(fresh.hash) }
    val upgraded = EnrollmentRequest.read(issuer(2), 46, signer, bytes)
    check(!upgraded.current && upgraded.version == 45L && upgraded.hash == fresh.hash)
    for (item in listOf(fresh, upgraded)) {
        val reads = mutableListOf<String>()
        item.compareCopy({ true }, { reads.add("original"); bytes.copyOf() },
            { reads.add("open"); bytes.copyOf() }, { reads.add("reopen"); bytes.copyOf() })
        check(reads == listOf("original", "open", "reopen", "original"))
        for (other in listOf(replaced, bytes + 0, bytes.copyOf(bytes.size - 1), ByteArray(0),
                issuer(2).request(46, signer, ByteArray(32) { 1 }),
                issuer(2).request(45, "56".repeat(32), ByteArray(32) { 1 }))) {
            denied { item.compareCopy({ true }, { bytes }, { other }, { bytes }) }
            denied { item.compareCopy({ true }, { bytes }, { bytes }, { other }) }
            denied { item.compareCopy({ true }, { other }, { other }, { other }) }
            var n = 0
            denied { item.compareCopy({ true }, { if (n++ == 0) bytes else other }, { bytes }, { bytes }) }
        }
        for (step in 1..5) {
            var n = 0
            denied { item.compareCopy({ ++n < step }, { bytes }, { bytes }, { bytes }) }
        }
        for (step in 1..4) {
            var n = 0
            val read = { if (++n == step) throw java.io.IOException() else bytes }
            denied { item.compareCopy({ true }, read, read, read) }
        }
    }
    println("PASS exact request copy before/after upgrade, reject changed source, file, foreground and read failures")
    check(fresh.inquiry() == upgraded.inquiry())
    check(upgraded.inquiry().contains("Build 45") && upgraded.inquiry().contains(fresh.hash))
    check(!upgraded.inquiry().contains(signer) && !upgraded.inquiry().contains("01".repeat(32)))
    check(!upgraded.inquiry().contains("YNX2-REQUEST"))
    println("PASS original device request hash only, available after upgrade without enrollment data")
    val apk = fingerprint("public initial package".toByteArray())
    val marker = fresh.apkRecord(apk)
    val withApk = upgraded.inquiry(marker)
    check(withApk == reopened.inquiry(marker.copyOf()))
    check(withApk.contains(fresh.hash) && withApk.contains(apk) && withApk.contains("Build 45"))
    check(withApk.contains("local comparison only") && withApk.contains("grant no permission"))
    check(!withApk.contains(signer) && !withApk.contains("01".repeat(32)))
    denied { upgraded.apkRecord(apk) }
    denied { fresh.apkRecord("00".repeat(32)) }
    denied { fresh.apkRecord(apk.uppercase()) }
    denied { fresh.apkRecord(apk.dropLast(1)) }
    println("PASS restored local package digest follows the exact request across builds without authorizing or backfilling")

    val foreign = EnrollmentRequest.read(issuer(2), 45, signer, replaced).apkRecord(apk)
    val next = issuer(2).request(46, signer, ByteArray(32) { 1 })
    val nextApk = fingerprint("public later package".toByteArray())
    val nextMarker = EnrollmentRequest.read(issuer(2), 46, signer, next).apkRecord(nextApk)
    val unknown = upgraded.inquiry()
    check(unknown.contains("旧版可能未记录") && unknown.contains(fresh.hash) && unknown.contains("Build 45"))
    check(!unknown.contains(apk) && !unknown.contains(nextApk))
    for (length in 0 until marker.size) check(upgraded.inquiry(marker.copyOf(length)) == unknown)
    for (i in marker.indices) {
        val corrupt = marker.copyOf()
        corrupt[i] = (corrupt[i].toInt() xor 1).toByte()
        check(upgraded.inquiry(corrupt) == unknown)
    }
    for (bad in listOf(foreign, nextMarker, marker + 0, ByteArray(marker.size))) {
        check(upgraded.inquiry(bad) == unknown)
    }
    check(issuer(2).request(45, signer, ByteArray(32) { 1 }).contentEquals(bytes))
    println("PASS legacy, torn, corrupt, appended, wrong nonce and later package observations preserve the original locator only")
    denied { upgraded.requireCurrent(fresh.hash) }
    denied { EnrollmentRequest.read(issuer(2), 44, signer, bytes) }
    denied { EnrollmentRequest.read(issuer(2), 45, "34".repeat(32), bytes) }
    denied { EnrollmentRequest.read(issuer(3), 45, signer, bytes) }
    denied { EnrollmentRequest.read(issuer(2), 45, signer, bytes.copyOf(bytes.size - 1)) }
    val source = issuer(2)
    val issued = 1800000000L
    val body = source.signingInput(bytes, 2, issued, issued + 60, ByteArray(32) { 3 })
    // The RFC6979 "sample" signature cannot authenticate this challenge.
    val otherSignature = "3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    source.verifySignature("sample".toByteArray(), otherSignature.unhex())
    val unrelated = body + "$otherSignature\n".toByteArray()
    val kept = bytes.copyOf()
    for (time in listOf(issued - 1, issued, issued + 60)) {
        denied { historicalReply(source, 46, signer, bytes, fresh.hash, unrelated, time) }
        denied { historicalReply(source, 45, signer, bytes, fresh.hash, unrelated, time) }
        denied { historicalReply(source, 46, signer, replaced, fresh.hash, unrelated, time) }
        denied { historicalReply(source, 46, signer, bytes, fresh.hash, ByteArray(385), time) }
    }
    denied { checkedReply(source, 45, signer, bytes, unrelated) }
    denied { checkedReply(source, 45, signer, bytes, unrelated, unrelated.copyOf(), issued) }
    denied { checkedReply(source, 45, signer, bytes, unrelated, unrelated+0, issued) }
    denied { checkedReply(source, 46, signer, bytes, unrelated, unrelated, issued) }
    denied { checkedReply(source, 45, signer, bytes, unrelated, at=issued) }
    denied { checkedReply(source, 45, signer, bytes, unrelated, unrelated) }
    println("PASS retained reply rejects foreign signature, changed bytes, upgrade and missing selection or time")
    check(kept.contentEquals(bytes))
    val values = challengeComparison(DeviceChallenge(digest(body), 2, issued, issued + 60))
    check(values.contains("Challenge input\n" + fingerprint(body) + "\n"))
    check(values.endsWith("Challenge fingerprint\n" + fingerprint(digest(body))))
    println("PASS issuer input vs fingerprint and rejection of unrelated historical replies")
    savedCopyControls()
    println("PASS exact request resume, changed installation, read-only upgrade and invalid request")
    for (api in 27..36) for (confirmation in listOf(false,true)) for (box in listOf(false,true)) {
        check(supportsRequest(2, api, confirmation, box) == (api >= 28 && confirmation))
        check(supportsRequest(3, api, confirmation, box) == (api >= 31 && confirmation && box))
        for (bad in listOf(0,1,4)) check(!supportsRequest(bad, api, confirmation, box))
    }
    println("PASS enrollment minimum and protected confirmation controls")
    for (api in 27..36) for (secure in listOf(false, true)) for (strong in listOf(false, true))
        for (confirmation in listOf(false, true)) for (box in listOf(false, true)) for (level in 0..4) {
            val accepted = runCatching { requireNewRequestDevice(api, secure, strong, level, confirmation, box) }.isSuccess
            check(accepted == (api >= 30 && secure && strong && supportsRequest(level, api, confirmation, box)))
        }
    // Losing enrolled biometrics never makes a retained locator unavailable.
    denied { requireNewRequestDevice(36, true, false, 2, true, false) }
    check(upgraded.inquiry() == fresh.inquiry())
    println("PASS first request requires live secure lock, strong enrollment and exact hardware minimum; retained inquiry stays read-only")
    for (mask in 0 until (1 shl EnrollmentArtifact.entries.size)) {
        val seen = mutableListOf<EnrollmentArtifact>()
        val status = enrollmentRecordsPresence { artifact ->
            seen.add(artifact); mask and (1 shl artifact.ordinal) != 0
        }
        check(seen == EnrollmentArtifact.entries)
        check(status == if (mask == 0) "not-observed" else "present")
    }
    for (failed in EnrollmentArtifact.entries) {
        check(enrollmentRecordsPresence { artifact ->
            if (artifact == failed) throw java.io.IOException("isolated failure")
            true
        } == "unknown")
    }
    println("PASS fixed metadata observation checks all artifacts and retains UNKNOWN on an unreadable sibling")

}

// Plain public bytes exercise equality only. They are not certificates,
// enrolled keys or a valid issuer reply and never enter a trust decision.
private fun savedCopyControls() {
    val marker = "public comparison only\n".toByteArray()
    val reply = fingerprint("signed envelope placeholder".toByteArray())
    val spki = fingerprint("public bytes".toByteArray())
    val value = digest("challenge bytes".toByteArray())
    fun snapshot(body: ByteArray = value, level: Int = 2, start: Long = 1000, end: Long = 1060,
                 envelope: String? = reply, leaf: String = spki, pem: ByteArray = marker) =
        EnrollmentProof(DeviceChallenge(body, level, start, end), envelope, leaf, pem)
    val initial = marker.copyOf()
    val ticket = value.copyOf()
    val expected = snapshot(body = ticket, pem = initial)
    initial.fill(0)
    ticket.fill(0)
    expected.exportBytes().fill(0)
    expected.ticket().value.fill(0)
    check(!expected.ticket().live(1060) && expected.ticket().value.contentEquals(value))
    check(expected.summary().contains("Approval SPKI SHA-256\n$spki") &&
        expected.summary().contains("Signed reply SHA-256\n$reply") &&
        expected.summary().endsWith("PEM SHA-256\n" + fingerprint(marker)) &&
        !expected.summary().contains("public comparison only"))
    check(!snapshot(envelope = null).summary().contains("Signed reply"))
    val reads = mutableListOf<String>()
    expected.compare({ true }, { reads.add("open"); marker.copyOf() },
        { reads.add("original"); snapshot() }, { reads.add("reopen"); marker.copyOf() })
    check(reads == listOf("open", "original", "reopen"))
    println("PASS immutable original, distinct exact file hashes, retained read after expiry")

    for (bad in listOf(marker + 0, marker.dropLast(1).toByteArray(), byteArrayOf(),
            "public comparison only\r\n".toByteArray(), marker.copyOf().also { it[0]++ })) {
        check(runCatching { expected.compare({ true }, { bad }, { snapshot() }, { marker }) }.isFailure)
        check(runCatching { expected.compare({ true }, { marker }, { snapshot() }, { bad }) }.isFailure)
    }
    for (different in listOf(snapshot(body = marker), snapshot(level = 3), snapshot(start = 999),
            snapshot(end = 1100), snapshot(envelope = null), snapshot(envelope = fingerprint(value)),
            snapshot(leaf = reply), snapshot(pem = marker + 0))) {
        check(runCatching { expected.compare({ true }, { marker }, { different }, { marker }) }.isFailure)
    }
    for (blocked in listOf(snapshot(envelope = null), snapshot(pem = byteArrayOf()),
            snapshot(pem = ByteArray(EnrollmentProof.MAX_PEM + 1)))) {
        var opened = false
        check(runCatching { blocked.compare({ true }, { opened = true; marker }, { blocked }, { marker }) }.isFailure)
        check(!opened)
    }
    for (stopAt in 0..3) {
        var count = 0
        check(runCatching {
            expected.compare({ count < stopAt }, { count++; marker }, { count++; snapshot() }, { count++; marker })
        }.isFailure)
        check(count == stopAt)
    }
    println("PASS changed file, key, challenge, reply, legacy, size and interrupted foreground reads rejected")
    EnrollmentProof.requirePrimaryDocument("primary:Download/我的证明 (1).pem")
    for (invalid in listOf("primary:", "primary:/a", "primary:a//b", "primary:../p", "primary:a/./b",
            "primary:a/..", "primary:dir/", "primary:a:b", "primary:a\\b", "primary:a\nb",
            "raw:/sdcard/a", "home:a", "secondary:a", "content://provider/a", "primary:" + "a".repeat(4096))) {
        check(runCatching { EnrollmentProof.requirePrimaryDocument(invalid) }.isFailure)
    }
    println("PASS primary storage document ID only, no path traversal, aliases or external IDs")
}
