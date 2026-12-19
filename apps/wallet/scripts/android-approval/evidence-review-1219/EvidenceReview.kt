package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import kotlin.system.exitProcess

// Comparisons only. The independent review channel supplies the pins, including
// account and proposed row fields. None is derived from the evidence under test.
internal class EvidenceInputs(bytes: ByteArray, val historical: Boolean, status: Boolean = false) {
    private val lines = asciiLines(bytes, if (status) 6 else if (historical) 5 else 4)
    private fun fields(line: Int, domain: String, count: Int) = lines[line].split(' ').also {
        require(it.size == count && it.first() == domain)
    }
    val release = ReleasePins(lines.first())
    private val scope = fields(1, "YNX2-ORIGINAL", 4)
    val operation = originalHash(scope[1])
    val account = originalHash(scope[2])
    val request = originalHash(scope[3])
    private val evidence = fields(2, "YNX2-EVIDENCE", 6)
    val review = originalHash(evidence[1])
    val apk = originalHash(evidence[2])
    val snapshot = originalHash(evidence[3])
    private val reply = originalHash(evidence[4])
    private val pem = originalHash(evidence[5])
    private val row = fields(3, "YNX2-AUTH-COMPARE", 3)
    private val spki = originalHash(row[1]).also { require(it !in setOf(release.issuer, release.reviewer)) }
    // AndroidSelectedOriginal::confirm uses max(2, row.minimumProtection).
    private val floor = maxOf(2, row[2].also { require(it in listOf("1", "2", "3")) }.toInt())
    // Unkeyed correlation ONLY. A digest is never an issuer decision.
    val reference = fingerprint(("YNX2-EVIDENCE-COMPARISON/v1\n" +
        lines.take(4).joinToString("\n", postfix = "\n")).toByteArray(Charsets.US_ASCII))
    val statusSnapshot = if (status) originalHash(fields(5, "YNX2-STATUS-SNAPSHOT", 2)[1]) else null

    init {
        require(!status || historical)
        if (historical) require(originalHash(lines[4]) == reference)
    }

    fun checkSnapshot(statement: String, signedApk: String) {
        require(!historical || statusSnapshot != null)
        require(statement == (statusSnapshot ?: snapshot) && signedApk == apk)
    }

    // Only the list lookup can outlive the challenge. The normal comparison
    // still requires the intersection of the two signed intervals.
    fun reviewWindow(ticket: DeviceChallenge, start: Long, end: Long): IssueWindow {
        require(!historical || statusSnapshot != null)
        return if (historical) IssueWindow(start, end)
        else IssueWindow(maxOf(ticket.issued, start), minOf(ticket.expires, end))
    }

    fun checkFiles(exported: ByteArray, delivered: ByteArray, chain: ByteArray) {
        require(request == fingerprint(exported) && reply == fingerprint(delivered) && pem == fingerprint(chain))
    }

    fun checkOriginal(op: String, approvedAccount: String, reviewHash: String, challengeLevel: Int) {
        require(op == operation && account == approvedAccount && reviewHash == review)
        require(challengeLevel in maxOf(release.minimum.toInt(), floor)..3)
    }

    fun checkHardware(challengeLevel: Int, observation: DeviceEvidence) {
        require(!historical && observation.spkiHash == spki)
        val minimum = maxOf(release.minimum.toInt(), floor)
        require(challengeLevel in minimum..3 && observation.levels.attestation in challengeLevel..3 &&
            observation.levels.keyMint in challengeLevel..3)
    }

    fun checkArchivedLeaf(leafSpki: String) {
        require(historical && spki == leafSpki)
    }
}

private class Exports(args: Array<String>, pins: EvidenceInputs) {
    private val uid = com.sun.security.auth.module.UnixSystem().uid
    private fun file(path: String, limit: Int): ByteArray {
        val original = Path.of(path)
        require(original.isAbsolute && original.toRealPath() == original)
        return originalFile(original, uid, "rw-------", limit)
    }
    val request = file(args[2], 320)
    val reply = file(args[3], 384)
    val pem = file(args[4], 256 * 1024)
    init { pins.checkFiles(request, reply, pem) }

    fun same(after: Exports) {
        require(request.contentEquals(after.request) && reply.contentEquals(after.reply) && pem.contentEquals(after.pem))
    }
}

private class Observation(
    val signed: OriginalReview,
    val ticket: DeviceChallenge,
    val state: String,
    val snapshot: Snapshot?
)

// Read the existing fixed registry and sealed journal. Do not issue, deliver,
// create another reservation, or infer a decision from a missing approval.
private fun observe(pins: EvidenceInputs, apk: ApprovalApk, data: Exports, probe: ReviewedIssuer.Progress): Observation {
    val issuer = ReviewedIssuer.open(probe)
    probe.stage = "RELEASE_DEPLOYMENT"
    val home = ReviewedIssuer.registry()
    val asset = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
    val reviewer = originalFile(home.resolve("approval-reviewer.v2"), 0, "r--r-----", 256)
    pins.release.verifyAssets(asset, reviewer)
    pins.release.verifyPackage(apk, asset, pins.apk)
    require(issuer.fingerprint == pins.release.deployment && issuer.version == apk.version &&
        issuer.signer == apk.signer && issuer.issuer.keyHash == pins.release.issuer &&
        issuer.reviewKey.keyHash == pins.release.reviewer)
    probe.stage = "REQUEST_TO_SEALED_OPERATION"
    val op = issuer.ledger.claimForRequest(pins.request)
    require(op == pins.operation)
    val (signed, reply) = issuer.lookup(op)
    probe.stage = "ORIGINAL_SCOPE"
    pins.checkOriginal(signed.ledgerKey.operation, signed.account, signed.ledgerKey.reference.hex(), signed.level)
    matchRequest(issuer.issuer, apk.version, apk.signer, signed.request, data.request)
    require(data.reply.contentEquals(reply))
    val ticket = issuer.issuer.verify(data.request, data.reply)
    require(ticket.value.contentEquals(digest(signed.body)) && ticket.level == signed.level &&
        ticket.issued == signed.start && ticket.expires == signed.end)
    probe.stage = "ORIGINAL_APPROVAL_STATE"
    val path = issuer.approvalDirectory().resolve(op)
    val approval = if (Files.notExists(path, NOFOLLOW_LINKS)) null else issuer.approved(op).ledgerKey.original
    val state = approvalState(approval, signed.ledgerKey.original, signed.start, signed.end, System.currentTimeMillis()/1000)
    if (pins.historical && pins.statusSnapshot == null) return Observation(signed, ticket, state, null)
    if (!pins.historical) require(state == "ENTRY_MATCHED_IN_WINDOW")
    probe.stage = "CURRENT_SIGNED_SNAPSHOT"
    val snapshot = Snapshot.read(issuer)
    pins.checkSnapshot(snapshot.digest, snapshot.apkHash)
    return Observation(signed, ticket, state, snapshot)
}

private fun runReview(args: Array<String>, probe: ReviewedIssuer.Progress): String {
    require(args.size == 5 && args[0] in listOf("compare", "reopen", "status"))
    probe.stage = "INDEPENDENT_PINS"
    ReviewedIssuer.requireSoftwareVerification()
    val pins = EvidenceInputs(System.`in`.bounded(2048), args[0] != "compare", args[0] == "status")
    fun readApk(): ApprovalApk {
        probe.stage = "APK_SIGNATURE_AND_DIGEST"
        val path = Path.of(args[1])
        require(path.isAbsolute && path.toRealPath() == path)
        val apk = ApprovalApk.read(path)
        require(apk.hash == pins.apk)
        probe.stage = when {
            apk.lab -> "LAB_BUILD_EXCLUDED"
            apk.legacy -> "LEGACY_CHALLENGE_EXCLUDED"
            apk.asset == null -> "RELEASE_V2_ISSUER_REQUIRED"
            else -> "RELEASE_V2_ISSUER_FORMAT"
        }
        apk.checkCandidate()
        return apk
    }
    val apk = readApk()
    probe.stage = "EXACT_PRIVATE_EXPORTS"
    val data = Exports(args, pins)
    val before = observe(pins, apk, data, probe)
    val window = before.snapshot?.let { pins.reviewWindow(before.ticket, it.start, it.end) }?.also { it.checkLive() }
    var listing: SerialListing? = null
    if (pins.historical) {
        // No simulated earlier clock, no expired certificate acceptance and
        // no stale snapshot substituted for a current hardware check.
        probe.stage = "ARCHIVED_LEAF_BYTES_ONLY"
        val chain = exportedChain(data.pem)
        pins.checkArchivedLeaf(fingerprint(chain.first().publicKey.encoded))
        if (pins.statusSnapshot != null) {
            probe.stage = "ARCHIVED_SERIAL_LIST"
            listing = archivedListing(chain, before.ticket, checkNotNull(before.snapshot))
        }
    } else {
        probe.stage = "DEVICE_CHAIN_AND_REVOCATION"
        val snapshot = checkNotNull(before.snapshot)
        val observed = checkChain(data.pem, snapshot.root, snapshot.bytes, before.ticket, apk.version, apk.signer)
        probe.stage = "EXPECTED_AUTH_APPROVAL_PIN_AND_FLOOR"
        pins.checkHardware(before.ticket.level, observed)
    }
    val second = readApk()
    probe.stage = "ORIGINAL_EXPORTS_RECHECK"
    val again = Exports(args, pins)
    data.same(again)
    val after = observe(pins, second, again, probe)
    probe.stage = "RECHECK"
    require(before.state == after.state && before.signed.ledgerKey.original.contentEquals(after.signed.ledgerKey.original))
    if (pins.historical) {
        if (pins.statusSnapshot != null) {
            require(after.snapshot?.digest == pins.statusSnapshot)
            checkNotNull(window).checkLive()
            return "SERIAL_LOOKUP_ONLY SERIAL_LIST=${checkNotNull(listing)} REGISTRY=${after.state} HARDWARE=NOT_RECHECKED ENROLLMENT=UNKNOWN"
        }
        require(window == null && after.snapshot == null)
        return "HISTORICAL_BYTES_ONLY REGISTRY=${after.state} HARDWARE=NOT_RECHECKED ENROLLMENT=UNKNOWN"
    }
    // Catch a certificate expiring during the second APK and journal read.
    exportedChain(data.pem).forEach { it.checkValidity() }
    checkNotNull(window).checkLive()
    return "COMPARISON_ONLY SHA256=${pins.reference} ENROLLMENT=UNKNOWN"
}

fun main(args: Array<String>) {
    val probe = ReviewedIssuer.Progress("ARGUMENTS")
    try {
        val report = runReview(args, probe)
        probe.stage = "OUTPUT"
        println("$report NO_AUTHORITY_NO_ISSUANCE")
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=${probe.stage} ENROLLMENT=UNKNOWN PRESERVE_ORIGINALS NO_RETRY")
        exitProcess(2)
    }
}
