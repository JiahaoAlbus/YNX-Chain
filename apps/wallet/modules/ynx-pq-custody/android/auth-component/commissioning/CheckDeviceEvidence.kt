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

internal fun protectionRequirement(level: Int): String = when (level) {
    2 -> "2 (TEE or StrongBox)"
    3 -> "3 (StrongBox)"
    else -> error("Unknown level")
}

// Read the actual installation's independent export. A matching version,
// signer and issuer alone would accept a different installation nonce.
internal fun matchRequest(issuer: IssuerChallenge, version: Long, signer: String,
                          approved: ByteArray, exported: ByteArray) {
    issuer.checkRequest(exported, version, signer)
    require(exported.contentEquals(approved))
}

private fun inspect(op: String, expectedReview: String, apk: ApprovalApk,
                    input: ByteArray, preissue: Boolean, stage: (String) -> Unit): List<String> {
    stage("REVIEWED_DEPLOYMENT")
    val deployment = ReviewedIssuer.open()
    stage("DEPLOYMENT_APK_BINDING")
    require(apk.version == deployment.version && apk.signer == deployment.signer)
    val asset = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
    require(asset.contentEquals(apk.asset))
    stage("ORIGINAL_APPROVAL")
    val current = deployment.approved(op)
    require(current.ledgerKey.reference.hex() == expectedReview)
    stage("REVIEWED_APK_AND_STATUS_SNAPSHOT")
    val snapshot = Snapshot.read(deployment)
    require(snapshot.apkHash == apk.hash)
    stage("CURRENT_REVIEW_WINDOW")
    val window = IssueWindow(maxOf(current.start, snapshot.start), minOf(current.end, snapshot.end))
    window.checkLive()
    val common = listOf(
        "REVIEW ONLY. Enrollment, account authority and transaction permission NOT GRANTED.",
        "Operation $op", "Independent review SHA256 $expectedReview",
        "APK SHA256 ${apk.hash}",
        "Deployment SHA256 ${deployment.fingerprint}", "Account binding ${current.account}",
        "Release com.ynxweb4.wallet ${deployment.version} ${deployment.signer}",
        "Request SHA256 ${fingerprint(current.request)}",
        "Issuer minimum ${protectionRequirement(deployment.issuer.minimum)}",
        "Reviewed challenge minimum ${protectionRequirement(current.level)}",
        "Reviewed root SHA256 ${snapshot.root}", "Status SHA256 ${snapshot.statusHash}",
        "Status snapshot SHA256 ${snapshot.digest}"
    )
    // Check current signed deployment, approval and revocation snapshot
    // again after processing the applicant's untrusted bytes.
    fun checkCurrent(after: ReviewedIssuer) {
        require(after.fingerprint == deployment.fingerprint)
        require(after.approved(op).ledgerKey.original.contentEquals(current.ledgerKey.original))
        require(Snapshot.read(after).digest == snapshot.digest)
    }
    if (preissue) {
        stage("ORIGINAL_INSTALLATION_REQUEST")
        matchRequest(deployment.issuer, apk.version, apk.signer, current.request, input)
        // Advisory only. Never consume a nonce or claim on the issuer's behalf.
        stage("ORIGINAL_LEDGER_CHECK_OR_LOOKUP_REQUIRED")
        require(deployment.ledger.conflict(current.ledgerKey) == null)
        val after = ReviewedIssuer.open()
        require(after.ledger.conflict(current.ledgerKey) == null)
        stage("CURRENT_REVIEW_WINDOW")
        checkCurrent(after)
        window.checkLive()
        return common + "Pre-issuance comparison only. No reservation, challenge or hardware proof."
    }
    stage("ORIGINAL_ISSUANCE_LOOKUP")
    val (original, envelope) = deployment.lookup(op)
    require(original.ledgerKey.original.contentEquals(current.ledgerKey.original))
    val ticket = deployment.issuer.verify(original.request, envelope)
    require(ticket.value.contentEquals(digest(original.body)) && ticket.level == current.level)
    require(ticket.issued == current.start && ticket.expires == current.end)
    stage("DEVICE_PROOF")
    val evidence = checkChain(input, snapshot.root, snapshot.bytes, ticket,
                              deployment.version, deployment.signer)
    require(evidence.spkiHash != deployment.issuer.keyHash && evidence.spkiHash != deployment.reviewKey.keyHash)
    stage("ORIGINAL_ISSUANCE_RECHECK")
    val after = ReviewedIssuer.open()
    val (held, result) = after.lookup(op)
    require(held.ledgerKey.original.contentEquals(original.ledgerKey.original) && result.contentEquals(envelope))
    checkCurrent(after)
    window.checkLive()
    return common + listOf(
        "Challenge envelope SHA256 ${fingerprint(envelope)}", "Evidence PEM SHA256 ${fingerprint(input)}",
        "Attestation level ${evidence.levels.attestation}", "KeyMint level ${evidence.levels.keyMint}",
        "Observed approval key SPKI SHA256 ${evidence.spkiHash}"
    )
}

fun main(args: Array<String>) {
    var stage = "APK_SIGNATURE_AND_STRUCTURE"
    try {
        val apkOnly = args.size == 2 && args.first() == "apk"
        val preissue = args.size == 4 && args.first() == "preissue"
        require(apkOnly || preissue || (args.size == 4 && args.first() == "inspect"))
        val apk = ApprovalApk.read(Path.of(args[1]))
        if (apkOnly) {
            println("APK SHA256 ${apk.hash}")
            println("Version ${apk.version} Signer SHA256 ${apk.signer}")
            println("Lab runtime=${apk.lab} Issuer asset=${apk.asset != null} Legacy challenge=${apk.legacy}")
        }
        stage = "RELEASE_AND_ISSUER_ASSET"
        if (apkOnly && apk.asset == null) println("Issuer minimum unavailable (no V2 issuer asset)")
        val issuer = apk.checkCandidate()
        if (apkOnly) {
            println("Issuer SPKI SHA256 ${issuer.keyHash}")
            println("Issuer minimum ${protectionRequirement(issuer.minimum)}")
            println("Candidate only. No independent registry, device proof or authorization checked.")
            return
        }
        stage = if (preissue) "REVIEWED_APK_AND_ORIGINAL_REQUEST" else "REVIEWED_DEVICE_EVIDENCE"
        val op = originalHash(args[2])
        val review = originalHash(args[3])
        val input = System.`in`.bounded(if (preissue) 384 else 256 * 1024)
        require(input.isNotEmpty())
        val report = inspect(op, review, apk, input, preissue) { stage = it }
        System.out.println(report.joinToString("\n"))
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=$stage. Device evidence unverified. Preserve originals and UNKNOWN. No registration or issuance.")
        exitProcess(1)
    }
}
