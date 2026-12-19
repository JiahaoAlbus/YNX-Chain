package com.ynxweb4.wallet

import java.util.Base64
import kotlin.system.exitProcess

// Public enrollment inputs only. No PKCS#11 resolution, alias lookup or login.
// The hardware reviewer's original pins precede the certificate handoff.
internal class IdentityInput(bytes: ByteArray) {
    private val lines = asciiLines(bytes, 3)
    val spec = PendingHardware.parse(lines[0])
    private val header = lines[0].split(" ")
    private val reviewer = lines[2].unhex()
    val window = spec.window()

    fun checkedPublicPair(): Pair<ByteArray, Map<String, ByteArray>> {
        spec.checkLeaf(lines[1])
        val leaf = IssuerPreflight.publicLeaf(Base64.getDecoder().decode(lines[1]))
        val public = leaf.publicKey.encoded
        return public to reviewPins(header[1], public, header[2], reviewer, header[3])
    }

    // This is a check against the independent operator's retained metadata.
    // Caller values do not select a token, file location or service account.
    fun compareOriginal(expected: String, probe: ReviewedIssuer.Progress) {
        val deployment = ReviewedIssuer.open(probe)
        probe.stage = "DEPLOYMENT"
        require(deployment.fingerprint == originalHash(expected))
        window.checkLive()
        val home = ReviewedIssuer.registry()
        probe.stage = "PUBLIC_INPUT"
        val (_, pair) = checkedPublicPair()
        fun read(file: String, limit: Int) = originalFile(home.resolve(file), 0, "r--r-----", limit)
        val public = read(IssuerChallenge.ASSET, 256)
        val review = read("approval-reviewer.v2", 256)
        require(public.contentEquals(pair.getValue(IssuerChallenge.ASSET)))
        require(review.contentEquals(pair.getValue("approval-reviewer.v2")))
        deployment.matchCertificate(IssuerPreflight.publicLeaf(Base64.getDecoder().decode(lines[1])))

        probe.stage = "ORIGINAL_SERVICE"
        deployment.approvalDirectory()
        deployment.ledger.checkDeployment()
        val id = FileIdentity.checkPath(home.resolve("journal"), true, "rwx------")
        val body = spec.statement(public, review, read("hardware-review", 1048576), id)
        val signed = read("approved-hardware.v2", 1536)
        matchEndorsement(signed, expected, body)
        deployment.ledger.current()
        window.checkLive()
    }
}

// Called only after ReviewedIssuer.open() verifies the independent signature.
// Compare against the exact row, including service identity and original alias.
internal fun matchEndorsement(row: ByteArray, expected: String, body: ByteArray) {
    require(fingerprint(row) == originalHash(expected))
    val (statement, _) = asciiLines(row, 2)
    require(body.contentEquals((statement + "\n").toByteArray(Charsets.US_ASCII)))
}

fun main(args: Array<String>) {
    val progress = ReviewedIssuer.Progress("ARGUMENTS")
    try {
        val mode = args.first()
        require((mode == "issuer-spki" && args.size == 1) ||
                (mode == "restart-compare" && args.size == 2))
        progress.stage = "PUBLIC_CRYPTO_PROVIDERS"
        ReviewedIssuer.requireSoftwareVerification()
        progress.stage = "PUBLIC_INPUT"
        val input = IdentityInput(System.`in`.bounded(24576))
        val output = if (mode == "issuer-spki") {
            // Export the issuer public point only. Never export the review key
            // to the APK or use either point as a registration decision.
            input.checkedPublicPair().first
        } else {
            repeat(2) { input.compareOriginal(args[1], progress) }
            "ORIGINAL_IDENTITY_MATCH ${args[1]}\n".toByteArray(Charsets.US_ASCII)
        }
        System.err.println("MODE=$mode OUTPUT_SHA256=${fingerprint(output)} TOKEN=NOT_PROBED NO_AUTHORITY")
        System.out.write(output)
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=${progress.stage} PRESERVE_ORIGINALS NO_ISSUANCE")
        exitProcess(1)
    }
}
