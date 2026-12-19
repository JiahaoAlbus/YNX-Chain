package com.ynxweb4.wallet

import java.nio.file.Path
import java.util.concurrent.TimeUnit

// Public comparisons and explicit rejection controls only. No private keys,
// generated credentials, valid challenge, hardware chain or registry is needed.
fun main(args: Array<String>) {
    if (args.contentEquals(arrayOf("cold-fields"))) {
        val reopened = EvidenceInputs(System.`in`.bounded(2048), true)
        require(reopened.historical)
        println(reopened.reference)
        return
    }
    fun child(input: String, vararg command: String): Pair<Int, String> {
        val process = ProcessBuilder(
            Path.of(System.getProperty("java.home"), "bin", "java").toString(),
            "-Djava.io.tmpdir=" + System.getProperty("java.io.tmpdir"), "-Xmx400m",
            "-XX:+UseSerialGC", "-XX:ActiveProcessorCount=1", "-XX:TieredStopAtLevel=1",
            "-cp", System.getProperty("java.class.path"), *command
        ).redirectErrorStream(true).start()
        process.outputStream.use { it.write(input.toByteArray()) }
        check(process.waitFor(30,TimeUnit.SECONDS))
        return process.exitValue() to process.inputStream.bufferedReader().use { it.readText() }
    }
    var rejected = 0
    fun refuse(action: () -> Unit) {
        check(runCatching(action).isFailure)
        rejected++
    }
    fun data(id: String) = "PUBLIC $id".toByteArray()
    fun pin(id: String) = fingerprint(data(id))
    val op = pin("op")
    val account = pin("account")
    val review = pin("review")
    val point = pin("approval")
    val missing = pin("different")
    val record = listOf(
        "YNX2-RELEASE 2 60 ${pin("signer")} ${pin("issuer")} ${pin("reviewer")} ${pin("deployment")}",
        "YNX2-ORIGINAL $op $account ${pin("request")}",
        "YNX2-EVIDENCE $review ${pin("apk")} ${pin("snapshot")} ${pin("reply")} ${pin("pem")}",
        "YNX2-AUTH-COMPARE $point 3"
    ).joinToString("\n", postfix = "\n")
    fun read(text: String, historical: Boolean = false) = EvidenceInputs(text.toByteArray(), historical)
    val candidate = read(record)
    val reference = candidate.reference
    val reopened = read(record + reference + "\n", true)
    check(reopened.reference == reference)
    val nowPin = pin("current signed list")
    val currentLine = "YNX2-STATUS-SNAPSHOT $nowPin\n"
    fun statusInput(text: String) = EvidenceInputs(text.toByteArray(), true, true)
    val original = record + reference + "\n"
    val status = statusInput(original + currentLine)
    check(status.historical && status.reference == reference)
    candidate.checkSnapshot(pin("snapshot"), pin("apk"))
    status.checkSnapshot(nowPin, pin("apk"))
    refuse { status.checkSnapshot(pin("snapshot"), pin("apk")) }
    refuse { status.checkSnapshot(nowPin, missing) }
    refuse { candidate.checkSnapshot(nowPin, pin("apk")) }
    refuse { reopened.checkSnapshot(nowPin, pin("apk")) }
    refuse { statusInput(original) }
    refuse { statusInput(original + currentLine + currentLine) }
    refuse { statusInput(original.replace(reference, missing) + currentLine) }
    refuse { statusInput(original + currentLine.replace(nowPin, "0".repeat(64))) }
    refuse { read(original + currentLine, true) }
    refuse { EvidenceInputs((original + currentLine).toByteArray(), false, true) }
    val now = System.currentTimeMillis() / 1000
    val expired = DeviceChallenge(ByteArray(32), 3, 1, 2)
    status.reviewWindow(expired, now - 60, now + 60).checkLive()
    refuse { candidate.reviewWindow(expired, now - 60, now + 60).checkLive() }
    refuse { reopened.reviewWindow(expired, now - 60, now + 60).checkLive() }
    refuse { status.reviewWindow(expired, 1, 2).checkLive() }
    refuse { status.reviewWindow(expired, now + 60, now + 120).checkLive() }
    check(approvalState(data("old"), data("old"), 1, 2, now) == "EXPIRED")
    check(approvalState(null, data("old"), 1, 2, now) == "ENTRY_ABSENT")
    val serials = setOf("a", "f", "ef")
    fun listBytes(entries: String) = """{"entries":{$entries}}""".toByteArray()
    val suspended = """"f":{"status":"SUSPENDED","expires":"2000-01-01"}"""
    val revoked = """"ef":{"status":"REVOKED"}"""
    for ((entries, expected) in listOf(
        suspended to SerialListing.SUSPENDED, revoked to SerialListing.REVOKED,
        "$suspended,$revoked" to SerialListing.REVOKED_AND_SUSPENDED,
        "$revoked,$suspended" to SerialListing.REVOKED_AND_SUSPENDED
    )) {
        check(observeStatus(listBytes(entries), serials) == expected)
        refuse { checkStatus(listBytes(entries), serials) }
    }
    val unrelated = listBytes(""""ff":{"status":"REVOKED"}""")
    check(observeStatus(unrelated, serials) == SerialListing.NO_LIST_MATCH)
    checkStatus(unrelated, serials)
    refuse { observeStatus(unrelated, emptySet()) }
    refuse { observeStatus(listBytes("""$revoked,"b":{"status":"ACTIVE"}"""), serials) }
    refuse { observeStatus(listBytes("$suspended,$suspended"), serials) }
    refuse { observeStatus(listBytes(revoked) + 1, serials) }
    println("PASS historical status only, independent snapshot, expired challenge, live comparison still blocks listed serials")
    val cold = child(record + reference + "\n", "com.ynxweb4.wallet.CheckEvidenceReviewKt", "cold-fields")
    check(cold == (0 to "$reference\n"))
    println("PASS public comparison bytes across two JVMs, no issuer or enrollment")
    for (id in listOf("op", "account", "review", "request", "signer", "issuer", "reviewer", "deployment",
            "apk", "snapshot", "reply", "pem", "approval")) {
        val changed = record.replace(pin(id), missing)
        refuse { read(changed + reference + "\n", true) }
        refuse { read(record.replace(pin(id), "0".repeat(64))) }
    }
    refuse { read(record, true) }
    refuse { read(record + reference + "\n") }
    refuse { read(record.replace("\n","\r\n")) }
    refuse { read(record.replace(point,pin("issuer"))) }
    refuse { read(record.replace(point,pin("reviewer"))) }
    refuse { read(record.replace(" 3\n", " 03\n")) }
    refuse { read(record.replace(" 3\n", " 0\n")) }
    refuse { read(record.replace(" 3\n", " 4\n")) }
    refuse { read(record.replace(" 3\n", " 2\n") + reference + "\n", true) }
    for (case in listOf(candidate, reopened, status)) {
        case.checkFiles(data("request"), data("reply"), data("pem"))
        case.checkOriginal(op, account, review, 3)
        refuse { case.checkOriginal(missing, account, review, 3) }
        refuse { case.checkOriginal(op, missing, review, 3) }
        refuse { case.checkOriginal(op, account, missing, 3) }
        refuse { case.checkOriginal(op, account, review, 2) }
        refuse { case.checkFiles(data("request") + 10, data("reply"), data("pem")) }
        refuse { case.checkFiles(data("request"), data("other"), data("pem")) }
        refuse { case.checkFiles(data("request"), data("reply"), data("pem") + 0) }
    }
    // Pure comparison of the two independently checked hardware level fields.
    // These values are not passed to a registry, signed review or live flow.
    val fields = DeviceEvidence(point, HardwareLevels(3,3))
    candidate.checkHardware(3, fields)
    refuse { candidate.checkHardware(3, fields.copy(spkiHash = missing)) }
    refuse { candidate.checkHardware(3, fields.copy(levels = HardwareLevels(2,3))) }
    refuse { candidate.checkHardware(3, fields.copy(levels = HardwareLevels(3,2))) }
    refuse { candidate.checkHardware(2, fields) }
    refuse { reopened.checkHardware(3, fields) }
    refuse { status.checkHardware(3, fields) }
    refuse { status.checkArchivedLeaf(missing) }
    refuse { candidate.checkArchivedLeaf(point) }
    refuse { reopened.checkArchivedLeaf(missing) }
    reopened.checkArchivedLeaf(point)
    val low = read(record.replace(" 3\n"," 1\n"))
    low.checkOriginal(op, account, review, 2)
    refuse { low.checkOriginal(op, account, review, 1) }
    refuse { low.checkHardware(2, fields.copy(levels = HardwareLevels(1,3))) }
    refuse { low.checkHardware(3, fields.copy(levels = HardwareLevels(3,2))) }
    val higherIssuer = read(record.replace("RELEASE 2", "RELEASE 3").replace(" 3\n"," 1\n"))
    refuse { higherIssuer.checkHardware(2, fields) }
    refuse { exportedChain(data("pem")) }
    println("PASS comparison only: original files, release, account, hardware thresholds, historical separation, $rejected refusals")
    require(args.size % 4 == 0)
    for ((path, hash, version, mode) in args.toList().chunked(4)) {
        val apk = ApprovalApk.read(Path.of(path))
        require(apk.hash == originalHash(hash) && apk.version == decimal(version))
        require(mode in listOf("unconfigured", "lab") && apk.lab == (mode == "lab"))
        require(apk.asset == null && !apk.legacy)
        refuse { apk.checkCandidate() }
        // This negative test cannot reach the registry: the APK above
        // was already checked and found to have no issuer. No real exports.
        val input = record.replace(pin("apk"), hash)
        val lookup = if (apk.lab) "reopen" else "compare"
        val body = if (apk.lab) input + read(input).reference + "\n" else input
        val (exit, text) = child(body, "com.ynxweb4.wallet.EvidenceReviewKt", lookup,
            path, "NO_REQUEST", "NO_REPLY", "NO_CHAIN")
        val block = if (apk.lab) "LAB_BUILD_EXCLUDED" else "RELEASE_V2_ISSUER_REQUIRED"
        require(exit == 2 && text == "BLOCKED=$block ENROLLMENT=UNKNOWN PRESERVE_ORIGINALS NO_RETRY\n")
        println("PASS CLI $lookup $block before files and registry, ENROLLMENT=UNKNOWN")
        val statusBody = input + read(input).reference + "\n" + currentLine
        val result = child(statusBody, "com.ynxweb4.wallet.EvidenceReviewKt", "status",
            path, "NO_REQUEST", "NO_REPLY", "NO_CHAIN")
        require(result == (exit to text))
        println("PASS CLI status $block before files and registry, ENROLLMENT=UNKNOWN")
        println("PASS signed APK ${apk.version} lab=${apk.lab} issuerAsset=absent candidate=REJECTED sha256=${apk.hash}")
    }
}
