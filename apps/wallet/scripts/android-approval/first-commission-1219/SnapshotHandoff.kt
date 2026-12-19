package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.util.Date
import kotlin.system.exitProcess

// The reviewer supplies both pins and the externally verified cache bounds.
// Nothing is selected from the applicant's request or certificate chain.
internal class SnapshotPlan(line: String, val pins: ReleasePins, apkHash: String) {
    private val fields = line.split(' ').also {
        require(it.size == 7 && it.first() == "YNX2-SNAPSHOT-INPUT")
    }
    val apk = originalHash(apkHash)
    val root = originalHash(fields[1])
    val status = originalHash(fields[2])
    private val freshFrom = decimal(fields[3])
    private val freshUntil = decimal(fields[4])
    val start = decimal(fields[5])
    val end = decimal(fields[6])

    init {
        require(freshFrom <= start && start < end && end <= freshUntil)
        require(end <= 9999999999L)
    }

    private fun canonicalBody() =
        "YNX2-ATTESTATION-SNAPSHOT ${pins.deployment} $root $status $start $end $apk\n"
            .toByteArray(Charsets.US_ASCII)

    fun body(deployment: String, validFrom: Long, validTo: Long): ByteArray {
        require(deployment == pins.deployment && validFrom <= start && end <= validTo)
        return canonicalBody()
    }

    fun checkList(bytes: ByteArray, rootSerial: String) {
        require(bytes.isNotEmpty() && fingerprint(bytes) == status)
        checkStatus(bytes, setOf(rootSerial))
    }

    fun checkRoot(der: ByteArray, bytes: ByteArray) {
        require(fingerprint(der) == root)
        val ca = IssuerPreflight.publicLeaf(der)
        require(ca.basicConstraints >= 0 && ca.issuerX500Principal == ca.subjectX500Principal)
        ca.verify(ca.publicKey)
        ca.checkValidity(Date(start * 1000))
        ca.checkValidity(Date(end * 1000 - 1))
        checkList(bytes, ca.serialNumber.toString(16))
    }

    fun attach(body: ByteArray, reviewer: IssuerChallenge, expected: String, signature: String): ByteArray {
        require(body.contentEquals(canonicalBody()))
        require(reviewer.keyHash == pins.reviewer && reviewer.minimum.toString() == pins.minimum)
        require(fingerprint(body) == originalHash(expected) && signature.length in 16..144)
        reviewer.verifySignature(body, signature.unhex())
        return body + (signature + "\n").toByteArray(Charsets.US_ASCII)
    }
}

private fun canonical(path: String): Path = Path.of(path).also {
    require(it.isAbsolute && it == it.toRealPath() && Files.isRegularFile(it, NOFOLLOW_LINKS))
}

private fun process(args: Array<String>, probe: ReviewedIssuer.Progress): ByteArray {
    require(args.size == 3 && args[0] in setOf("input", "attach", "original"))
    val mode = args[0]
    probe.stage = "APK_SIGNATURE"
    val apk = ApprovalApk.read(canonical(args[1]))
    probe.stage = "APK_V2_ISSUER"
    apk.checkCandidate()

    val issuer = ReviewedIssuer.open(probe)
    probe.stage = "PUBLIC_INPUT"
    val fields = asciiLines(System.`in`.bounded(40000), when (mode) {
        "input" -> 4
        "attach" -> 6
        else -> 5
    })
    val plan = SnapshotPlan(fields[3], ReleasePins(fields[0]), fields[2])
    val pins = plan.pins
    val leaf = IssuerPreflight.publicLeaf(fields[1].unhex())
    val window = IssueWindow(plan.start, plan.end)

    fun inspect(deployment: ReviewedIssuer, candidate: ApprovalApk): ByteArray {
        probe.stage = "RELEASE_BINDING"
        window.checkLive()
        require(deployment.version == pins.version && deployment.signer == pins.signer)
        require(deployment.issuer.keyHash == pins.issuer && deployment.reviewKey.keyHash == pins.reviewer)
        val body = plan.body(deployment.fingerprint, deployment.validFrom, deployment.validTo)
        deployment.matchCertificate(leaf)
        deployment.ledger.current()
        val home = ReviewedIssuer.registry()
        val asset = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
        pins.verifyAssets(asset, originalFile(home.resolve("approval-reviewer.v2"), 0, "r--r-----", 256))
        pins.verifyPackage(candidate, asset, plan.apk)

        probe.stage = "ROOT_AND_STATUS"
        val root = Files.newInputStream(canonical(args[2]), NOFOLLOW_LINKS).use { it.bounded(16384) }
        val status = originalFile(home.resolve("attestation-status.json"), 0, "r--r-----", 8 * 1024 * 1024)
        plan.checkRoot(root, status)

        val path = home.resolve("attestation-snapshot.v1")
        if (mode == "original") {
            probe.stage = "ORIGINAL_SNAPSHOT"
            val expected = originalHash(fields[4])
            val current = Snapshot.read(deployment)
            require(current.digest == expected && current.apkHash == plan.apk && current.root == plan.root)
            require(current.statusHash == plan.status && current.bytes.contentEquals(status))
            require(current.start == plan.start && current.end == plan.end)
            val saved = originalFile(path, 0, "r--r-----", 1024)
            require(fingerprint(saved) == expected)
            val signed = asciiLines(saved, 2)
            require((signed[0] + "\n").toByteArray(Charsets.US_ASCII).contentEquals(body))
            return "SNAPSHOT_MATCH $expected\n".toByteArray(Charsets.US_ASCII)
        }

        probe.stage = "FIRST_SNAPSHOT_ONLY"
        // Never replace an existing snapshot. An absent file alone proves
        // neither a first installation nor authority to create a new one.
        require(Files.notExists(path, NOFOLLOW_LINKS))
        if (mode == "input") return body
        probe.stage = "INDEPENDENT_SIGNATURE"
        return plan.attach(body, deployment.reviewKey, fields[4], fields[5])
    }

    val result = inspect(issuer, apk)
    probe.stage = "APK_RECHECK"
    val after = ApprovalApk.read(canonical(args[1]))
    require(inspect(ReviewedIssuer.open(probe), after).contentEquals(result))
    probe.stage = "VALIDITY_WINDOW"
    window.checkLive()
    return result
}

fun main(args: Array<String>) {
    val probe = ReviewedIssuer.Progress("ARGUMENTS")
    try {
        val output = process(args, probe)
        System.err.println("MODE=${args[0]} OUTPUT_SHA256=${fingerprint(output)} NO_INSTALLATION NO_AUTHORITY")
        System.out.write(output)
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=${probe.stage} PRESERVE_ORIGINALS NO_ISSUANCE")
        exitProcess(1)
    }
}
