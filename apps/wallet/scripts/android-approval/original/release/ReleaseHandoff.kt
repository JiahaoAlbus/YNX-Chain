package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import kotlin.system.exitProcess

// Only accept the release operator's independent pins. In particular no
// release, applicant, issuer or review key is selected by the phone.
internal class ReleasePins(line: String) {
    private val parts = line.split(' ').also {
        require(it.size == 7 && it.first() == "YNX2-RELEASE" && it[1] in listOf("2","3"))
    }
    val minimum = parts[1]
    val version = decimal(parts[2])
    val signer = originalHash(parts[3])
    val issuer = originalHash(parts[4])
    val reviewer = originalHash(parts[5]).also { require(it != issuer) }
    val deployment = originalHash(parts[6])

    fun verifyAssets(public: ByteArray, review: ByteArray) {
        fun spki(bytes: ByteArray) = asciiLines(bytes,1).single().substringAfterLast(' ').unhex()
        val pair = reviewPins(minimum, spki(public), issuer, spki(review), reviewer)
        require(pair.getValue(IssuerChallenge.ASSET).contentEquals(public))
        require(pair.getValue("approval-reviewer.v2").contentEquals(review))
    }

    fun verifyPackage(apk: ApprovalApk, asset: ByteArray, hash: String) {
        require(apk.hash == originalHash(hash) && apk.version == version && apk.signer == signer)
        val key = apk.checkCandidate()
        require(key.keyHash == issuer && key.minimum.toString() == minimum && apk.asset.contentEquals(asset))
    }
}

// Lines two and three are the only bytes an independent approval reviewer
// signs. The original operation, reservation and challenge input must already
// exist. No operation, applicant binding, nonce, key or date is minted here.
internal class PendingReview(pins: ReleasePins, issuer: IssuerChallenge, scope: String,
                            val request: ByteArray, challenge: ByteArray, startLimit: Long, endLimit: Long) {
    private val fields = scope.split(' ').also {
        require(it.size == 4 && it.first() == "YNX2-ORIGINAL")
    }
    val op = originalHash(fields[1])
    private val account = originalHash(fields[2])
    private val challengeFields = asciiLines(challenge,1).single().split(' ').also {
        require(it.size == 6 && it[0] == "YNX2-CHALLENGE")
    }
    val start = decimal(challengeFields[3])
    val end = decimal(challengeFields[4])
    private val reservation = originalHash(challengeFields[5])
    val body: ByteArray
    val binding: OriginalLedger.Binding

    init {
        require(fingerprint(request) == originalHash(fields[3]))
        require(issuer.keyHash == pins.issuer && issuer.minimum.toString() == pins.minimum)
        issuer.checkRequest(request, pins.version, pins.signer)
        require(start >= startLimit && end <= endLimit)
        val exact = issuer.signingInput(request, decimal(challengeFields[2]).toInt(), start, end,
            reservation.unhex())
        require(exact.contentEquals(challenge))
        body = "YNX2-APPROVE $op $account ${pins.deployment}\n".toByteArray(Charsets.US_ASCII) + exact
        binding = OriginalLedger.Binding(op, fingerprint(request), fingerprint(reservation.unhex()), request + body)
    }

    fun unused(issuer: ReviewedIssuer) {
        require(Files.notExists(issuer.approvalDirectory().resolve(op), NOFOLLOW_LINKS))
        require(issuer.ledger.conflict(binding) == null)
    }

    fun attach(issuer: ReviewedIssuer, digest: String, signature: String): ByteArray {
        require(originalHash(digest) == fingerprint(body))
        val archive = request + body + (signature + "\n").toByteArray(Charsets.US_ASCII)
        require(archive.size <= 1536)
        // Use the production parser including its detached reviewer-signature
        // check and exact issuer/deployment binding, before emitting any bytes.
        OriginalReview.verified(op, archive, issuer)
        return archive
    }
}

// Lookup alone is historical. For hand-off require the exact signed
// approval that the reviewer supplied for this request, a still-present
// approval and the same bytes in the sealed ledger. No private key access.
internal fun requireCurrentArchive(attached: ByteArray, current: ByteArray, original: ByteArray) {
    require(attached.isNotEmpty() && attached.contentEquals(current) && attached.contentEquals(original))
}

private class OriginalDelivery(val pending: PendingReview, val attached: ByteArray) {
    fun read(issuer: ReviewedIssuer, probe: ReviewedIssuer.Progress): ByteArray {
        probe.stage = "ORIGINAL_LEDGER"
        val (original, envelope) = issuer.lookup(pending.op)
        probe.stage = "ORIGINAL_AUTHORIZATION"
        val live = issuer.approved(pending.op)
        requireCurrentArchive(attached, live.ledgerKey.original, original.ledgerKey.original)
        probe.stage = "OPERATION_WINDOW"
        IssueWindow(pending.start,pending.end).checkLive()
        return envelope
    }
}

private fun process(mode: String, apkPath: String?, probe: ReviewedIssuer.Progress): ByteArray {
    val deployment = ReviewedIssuer.open(probe)
    probe.stage = "DEPLOYMENT"
    val window = IssueWindow(deployment.validFrom, deployment.validTo)
    window.checkLive()
    deployment.approvalDirectory()
    deployment.ledger.checkDeployment()
    probe.stage = "RELEASE_INPUT"
    val input = asciiLines(System.`in`.bounded(40000), when(mode) {
        "asset" -> 2
        "verify" -> 3
        "review-input" -> 6
        else -> 8
    })
    fun line(n: Int) = (input[n] + "\n").toByteArray(Charsets.US_ASCII)
    val pins = ReleasePins(input[0])
    require(pins.deployment == deployment.fingerprint && pins.version == deployment.version)
    require(pins.signer == deployment.signer && pins.issuer == deployment.issuer.keyHash)
    require(pins.reviewer == deployment.reviewKey.keyHash)
    probe.stage = "PUBLIC_LEAF"
    val leaf = IssuerPreflight.publicLeaf(input[1].unhex())
    deployment.matchCertificate(leaf)
    fun asset(): ByteArray {
        val home = ReviewedIssuer.registry()
        val public = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
        val reviewer = originalFile(home.resolve("approval-reviewer.v2"), 0, "r--r-----", 256)
        pins.verifyAssets(public, reviewer)
        return public
    }
    probe.stage = "PUBLIC_ASSETS"
    val public = asset()
    var snapshot: Snapshot? = null
    var pending: PendingReview? = null
    var delivery: OriginalDelivery? = null
    var output = public
    if (apkPath != null) {
        probe.stage = "SIGNED_APK"
        val path = Path.of(apkPath)
        require(path.isAbsolute && path.toRealPath() == path)
        val apk = ApprovalApk.read(path)
        pins.verifyPackage(apk, public, input[2])
        probe.stage = "ATTESTATION_SNAPSHOT"
        snapshot = Snapshot.read(deployment)
        require(snapshot.apkHash == apk.hash)
        IssueWindow(snapshot.start,snapshot.end).checkLive()
        output = "PACKAGE_MATCH ${apk.hash}\n".toByteArray(Charsets.US_ASCII)
        if (mode != "verify") {
            probe.stage = "ORIGINAL_REQUEST"
            pending = PendingReview(pins, deployment.issuer, input[3], line(4), line(5),
                deployment.validFrom, deployment.validTo)
            IssueWindow(pending.start,pending.end).checkLive()
            if (mode == "deliver") {
                probe.stage = "REVIEWER_SIGNATURE"
                delivery = OriginalDelivery(pending, pending.attach(deployment,input[6],input[7]))
                output = delivery.read(deployment, probe)
            } else {
                probe.stage = "ORIGINAL_OCCUPIED_OR_UNKNOWN_LOOKUP_ONLY"
                pending.unused(deployment)
                probe.stage = "REVIEWER_SIGNATURE"
                output = if (mode == "review-input") pending.body else pending.attach(deployment,input[6],input[7])
            }
        }
    }
    probe.stage = "RECHECK"
    val current = ReviewedIssuer.open()
    require(current.fingerprint == deployment.fingerprint)
    current.matchCertificate(leaf)
    current.ledger.checkDeployment()
    current.approvalDirectory()
    require(asset().contentEquals(public))
    if (snapshot != null) {
        require(Snapshot.read(current).digest == snapshot.digest)
        IssueWindow(snapshot.start,snapshot.end).checkLive()
    }
    if (delivery != null) {
        probe.stage = "APK_RECHECK"
        val path = Path.of(checkNotNull(apkPath))
        require(path.toRealPath() == path)
        pins.verifyPackage(ApprovalApk.read(path), public, input[2])
        probe.stage = "SNAPSHOT_RECHECK"
        val renewed = Snapshot.read(current)
        require(renewed.digest == checkNotNull(snapshot).digest)
        require(delivery.read(current, probe).contentEquals(output))
        probe.stage = "SNAPSHOT_WINDOW"
        IssueWindow(renewed.start,renewed.end).checkLive()
    } else if (pending != null) {
        probe.stage = "ORIGINAL_OCCUPIED_OR_UNKNOWN_LOOKUP_ONLY"
        pending.unused(current)
        probe.stage = "OPERATION_WINDOW"
        IssueWindow(pending.start,pending.end).checkLive()
    }
    probe.stage = "DEPLOYMENT_WINDOW"
    window.checkLive()
    return output
}

fun main(args: Array<String>) {
    val probe = ReviewedIssuer.Progress("ARGUMENTS")
    try {
        val mode = args.first()
        require((mode == "asset" && args.size == 1) ||
            (mode in listOf("verify", "review-input", "attach", "deliver") && args.size == 2))
        val output = process(mode, args.getOrNull(1), probe)
        probe.stage = "OUTPUT"
        System.out.write(output)
        check(!System.out.checkError())
        System.err.println("OUTPUT_SHA256=${fingerprint(output)} TOKEN=NOT_PROBED ISSUANCE=NOT_ATTEMPTED")
    } catch (_: Exception) {
        System.err.println("BLOCKED=${probe.stage} TOKEN=NOT_PROBED ISSUANCE=NOT_ATTEMPTED")
        exitProcess(2)
    }
}
