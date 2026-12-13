package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.util.Base64
import kotlin.system.exitProcess

// A pending first endorsement is not a ReviewedIssuer. Only the protected
// existing deployment loader may return one. No signing or file output here.
internal class PendingHardware private constructor(
    private val level: String, private val issuerPin: String, private val reviewerPin: String,
    private val certificate: String, private val evidence: String, private val version: Long,
    private val signer: String, private val provider: String, private val alias: String,
    private val start: Long, private val end: Long
) {
    companion object {
        fun parse(line: String): PendingHardware {
            val f = line.split(" ")
            require(f.size == 12 && f[0] == "YNX2-HARDWARE-INPUT")
            return PendingHardware(f[1], originalHash(f[2]), originalHash(f[3]), originalHash(f[4]),
                originalHash(f[5]), decimal(f[6]), originalHash(f[7]), f[8], f[9], decimal(f[10]), decimal(f[11]))
        }
    }

    init {
        require(level in setOf("2","3") && issuerPin != reviewerPin)
        ReviewedIssuer.checkTokenNames(provider, alias)
        require(start < end && end <= 9999999999L)
    }

    fun checkLeaf(leaf: String) {
        val der = Base64.getDecoder().decode(leaf)
        require(Base64.getEncoder().encodeToString(der) == leaf)
        ReviewedIssuer.checkCertificate(IssuerPreflight.publicLeaf(der), certificate, issuerPin)
    }

    fun statement(public: ByteArray, reviewer: ByteArray, proof: ByteArray, id: FileIdentity): ByteArray {
        fun spki(bytes: ByteArray): ByteArray {
            val fields = asciiLines(bytes, 1).single().split(" ")
            require(fields.size == 3 && fields[0] == "YNX2-ISSUER" && fields[1] == level)
            return fields[2].unhex()
        }
        // Reuse the independent pin and curve checks on the exact originals.
        val checked = reviewPins(level, spki(public), issuerPin, spki(reviewer), reviewerPin)
        require(checked.getValue(IssuerChallenge.ASSET).contentEquals(public))
        require(checked.getValue("approval-reviewer.v2").contentEquals(reviewer))
        require(proof.isNotEmpty() && fingerprint(proof) == evidence)
        require(id.uid > 0 && id.device > 0 && id.inode > 0)
        return listOf(ReviewedIssuer.HARDWARE_SCOPE, fingerprint(public), fingerprint(reviewer), provider, alias,
            certificate, evidence, version, signer, id.uid, id.device, id.inode, start, end,
            "com.ynxweb4.wallet").joinToString(" ", postfix = "\n").toByteArray(Charsets.US_ASCII)
    }

    fun window(): IssueWindow = IssueWindow(start, end)
}

internal fun checkFirstUse(home: Path) {
    // Unknown and inaccessible paths are not interpreted as empty.
    check(Files.notExists(home.resolve("approved-hardware.v2"), NOFOLLOW_LINKS))
    for (name in listOf("journal", "approved")) {
        val path = home.resolve(name)
        check(Files.isDirectory(path, NOFOLLOW_LINKS))
        Files.newDirectoryStream(path).use { check(!it.iterator().hasNext()) }
    }
}

private fun pending(spec: PendingHardware, leaf: String): Pair<ByteArray, IssuerChallenge> {
    val home = ReviewedIssuer.registry()
    val id = FileIdentity.checkPath(home.resolve("journal"), true, "rwx------")
    require(id.uid == com.sun.security.auth.module.UnixSystem().uid)
    val journal = OriginalLedger(home.resolve("journal"), id)
    journal.checkDeployment()
    require(FileIdentity.checkPath(home.resolve("approved"), true, "rwxr-x---").uid == 0L)
    checkFirstUse(home)
    fun record(name: String, limit: Int) = originalFile(home.resolve(name), 0, "r--r-----", limit)
    val public = record(IssuerChallenge.ASSET, 256)
    val reviewer = record("approval-reviewer.v2", 256)
    val evidence = record("hardware-review", 1048576)
    spec.checkLeaf(leaf)
    val body = spec.statement(public, reviewer, evidence, id)
    journal.current()
    checkFirstUse(home)
    return body to IssuerChallenge.read(reviewer.inputStream())
}

internal fun verifiedCandidate(body: ByteArray, reviewer: IssuerChallenge, expected: String,
                              signatureHex: String): ByteArray {
    require(fingerprint(body) == originalHash(expected))
    require(signatureHex.length in 16..144)
    reviewer.verifySignature(body, signatureHex.unhex())
    return body + (signatureHex + "\n").toByteArray(Charsets.US_ASCII)
}

private fun original(expected: String): ByteArray {
    val deployment = ReviewedIssuer.open()
    require(deployment.fingerprint == originalHash(expected))
    deployment.ledger.current()
    val now = System.currentTimeMillis() / 1000L
    val current = now in deployment.validFrom until deployment.validTo
    return ("ORIGINAL_SHA256=${deployment.fingerprint}\n" +
        "VERSION=${deployment.version} WITHIN_WINDOW=$current\n" +
        "TOKEN=NOT_PROBED ISSUANCE=NOT_AUTHORIZED\n").toByteArray(Charsets.US_ASCII)
}

fun main(args: Array<String>) {
    try {
        val mode = args.first()
        require((mode == "input" && args.size == 1) ||
            (mode in setOf("verify", "original") && args.size == 2))
        val result = if (mode == "original") original(args[1]) else {
            // Fail before reading stdin if this host has no original registry.
            checkFirstUse(ReviewedIssuer.registry())
            ReviewedIssuer.requireSoftwareVerification()
            val verify = mode == "verify"
            val lines = asciiLines(System.`in`.bounded(24576), if (verify) 3 else 2)
            val spec = PendingHardware.parse(lines[0])
            val window = spec.window()
            window.checkLive()
            val (body, reviewer) = pending(spec, lines[1])
            val out = if (verify) verifiedCandidate(body, reviewer, args[1], lines[2]) else body
            // Reject changes during verification. The independent operator
            // remains responsible for exclusive activation and final review.
            require(pending(spec, lines[1]).first.contentEquals(body))
            window.checkLive()
            System.err.println("PENDING_REVIEW ONLY. SHA256=${fingerprint(out)} NO_INSTALLATION")
            out
        }
        System.out.write(result)
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("Unavailable or mismatched original inputs. Preserve existing records. No activation.")
        exitProcess(1)
    }
}
