package com.ynxweb4.wallet

import java.nio.file.Path
import kotlin.system.exitProcess

// Issuer-side inspection only. No signing provider, no challenge creation and
// no accepted row output. Never put this tool or its inputs in the APK.
private val home = Path.of("/opt/ynx/android-approval/v2")

internal class Snapshot private constructor(
    val bytes: ByteArray, val digest: String, val apkHash: String,
    val root: String, val statusHash: String, val start: Long, val end: Long
) {
    companion object {
        fun read(deployment: ReviewedIssuer): Snapshot {
            // ReviewedIssuer.open() checked the fixed root-owned ancestors.
            val statement = originalFile(home.resolve("attestation-snapshot.v1"), 0, "r--r-----", 1024)
            val (line, sig) = asciiLines(statement, 2)
            deployment.reviewKey.verifySignature((line + "\n").toByteArray(Charsets.US_ASCII), sig.unhex())
            val f = line.split(' ')
            require(f.size == 7 && f[0] == "YNX2-ATTESTATION-SNAPSHOT" && f[1] == deployment.fingerprint)
            val start = decimal(f[4])
            val end = decimal(f[5])
            require(start >= deployment.validFrom && end <= deployment.validTo && start < end)
            val bytes = originalFile(home.resolve("attestation-status.json"), 0, "r--r-----", 8 * 1024 * 1024)
            require(fingerprint(bytes) == originalHash(f[3]))
            return Snapshot(bytes, fingerprint(statement), originalHash(f[6]), originalHash(f[2]), f[3], start, end)
        }
    }
}

private fun inspect(op: String, expectedReview: String, apk: ApprovalApk, pem: ByteArray): List<String> {
    val deployment = ReviewedIssuer.open()
    require(apk.version == deployment.version && apk.signer == deployment.signer)
    val asset = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
    require(asset.contentEquals(apk.asset))
    val current = deployment.approved(op)
    require(current.ledgerKey.reference.hex() == expectedReview)
    val (original, envelope) = deployment.lookup(op)
    require(original.ledgerKey.original.contentEquals(current.ledgerKey.original))
    val ticket = deployment.issuer.verify(original.request, envelope)
    require(ticket.value.contentEquals(digest(original.body)) && ticket.level == current.level)
    require(ticket.issued == current.start && ticket.expires == current.end)
    val snapshot = Snapshot.read(deployment)
    require(snapshot.apkHash == apk.hash)
    val window = IssueWindow(maxOf(current.start, snapshot.start), minOf(current.end, snapshot.end))
    window.checkLive()
    val observed = checkChain(pem, snapshot.root, snapshot.bytes, ticket,
                              deployment.version, deployment.signer)
    require(observed != deployment.issuer.keyHash && observed != deployment.reviewKey.keyHash)
    // Re-open current deployment and the exact original after parsing the
    // untrusted evidence. A stale historical envelope cannot authorize setup.
    val after = ReviewedIssuer.open()
    require(after.fingerprint == deployment.fingerprint)
    val (held, result) = after.lookup(op)
    require(held.ledgerKey.original.contentEquals(original.ledgerKey.original) && result.contentEquals(envelope))
    require(after.approved(op).ledgerKey.original.contentEquals(original.ledgerKey.original))
    require(Snapshot.read(after).digest == snapshot.digest)
    window.checkLive()
    return listOf(
        "REVIEW ONLY. Enrollment, account authority and transaction permission NOT GRANTED.",
        "Operation $op", "Independent review SHA256 $expectedReview",
        "APK SHA256 ${apk.hash}",
        "Deployment SHA256 ${deployment.fingerprint}", "Account binding ${original.account}",
        "Release com.ynxweb4.wallet ${deployment.version} ${deployment.signer}",
        "Request SHA256 ${fingerprint(original.request)}", "Challenge envelope SHA256 ${fingerprint(envelope)}",
        "Evidence PEM SHA256 ${fingerprint(pem)}", "Minimum level ${ticket.level}",
        "Reviewed root SHA256 ${snapshot.root}", "Status SHA256 ${snapshot.statusHash}",
        "Status snapshot SHA256 ${snapshot.digest}", "Observed approval key SPKI SHA256 $observed"
    )
}

fun main(args: Array<String>) {
    var stage = "APK_SIGNATURE_AND_STRUCTURE"
    try {
        val apkOnly = args.size == 2 && args.first() == "apk"
        require(apkOnly || (args.size == 4 && args.first() == "inspect"))
        val apk = ApprovalApk.read(Path.of(args[1]))
        if (apkOnly) {
            println("APK SHA256 ${apk.hash}")
            println("Version ${apk.version} Signer SHA256 ${apk.signer}")
            println("Lab runtime=${apk.lab} Issuer asset=${apk.asset != null} Legacy challenge=${apk.legacy}")
        }
        stage = "RELEASE_AND_ISSUER_ASSET"
        apk.checkCandidate()
        if (apkOnly) {
            println("Candidate only. No independent registry, device proof or authorization checked.")
            return
        }
        stage = "REVIEWED_DEVICE_EVIDENCE"
        val op = originalHash(args[2])
        val review = originalHash(args[3])
        val pem = System.`in`.bounded(256 * 1024)
        require(pem.isNotEmpty())
        val report = inspect(op, review, apk, pem)
        System.out.println(report.joinToString("\n"))
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=$stage. Device evidence unverified. Preserve originals and UNKNOWN. No registration or issuance.")
        exitProcess(1)
    }
}
