package com.ynxweb4.wallet

import java.nio.file.Path
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Security
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.interfaces.ECPrivateKey
import java.util.concurrent.TimeUnit

internal fun asciiLines(bytes: ByteArray, count: Int): List<String> {
    require(bytes.all { it.toInt() == 10 || it.toInt() in 32..126 })
    val lines = bytes.toString(Charsets.US_ASCII).split('\n')
    require(lines.size == count + 1 && lines.last().isEmpty() && lines.take(count).none { it.isEmpty() })
    return lines.take(count)
}

internal fun decimal(token: String) = token.toLong().also { require(it > 0 && it.toString() == token) }

internal class IssueWindow(private val start: Long, private val end: Long) {
    private val initial = System.currentTimeMillis()
    private val monotonic = System.nanoTime()
    fun checkLive() {
        val wall = System.currentTimeMillis()
        val elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - monotonic)
        require(elapsed >= 0 && initial / 1000 in start until end && wall / 1000 in start until end)
        require((initial + elapsed) / 1000 < end && wall >= initial)
    }
}

// Same signed two-line record consumed by commissioning/Snapshot.read.
// Keep the standalone issuer free of APK parsers, Android and token probes.
// Only read() can construct a witness for issue(); parsed fields alone are
// never accepted and callers cannot supply a registry path or public key.
internal class IssueSnapshot private constructor(private val body: Body, private val digest: String) {
    internal class Body(line: String, deployment: String, from: Long, until: Long) {
        private val fields = line.split(' ').also {
            require(it.size == 7 && it[0] == "YNX2-ATTESTATION-SNAPSHOT")
            require(it[1] == originalHash(deployment))
            originalHash(it[2]) // independently pinned Android root
            originalHash(it[6]) // exact release APK
        }
        private val status = originalHash(fields[3])
        private val start = decimal(fields[4])
        private val end = decimal(fields[5])
        init { require(from <= start && start < end && end <= until) }

        fun checkStatus(bytes: ByteArray) {
            require(bytes.isNotEmpty() && fingerprint(bytes) == status)
        }

        fun checkLive() = IssueWindow(start, end).checkLive()

        fun window(reviewStart: Long, reviewEnd: Long) =
            IssueWindow(maxOf(start, reviewStart), minOf(end, reviewEnd))
    }

    companion object {
        fun read(deployment: ReviewedIssuer): IssueSnapshot {
            val home = ReviewedIssuer.registry()
            val bytes = originalFile(home.resolve("attestation-snapshot.v1"), 0, "r--r-----", 1024)
            val (line, signature) = asciiLines(bytes, 2)
            deployment.reviewKey.verifySignature((line + "\n").toByteArray(Charsets.US_ASCII), signature.unhex())
            val body = Body(line, deployment.fingerprint, deployment.validFrom, deployment.validTo)
            body.checkStatus(originalFile(home.resolve("attestation-status.json"), 0, "r--r-----", 8 * 1024 * 1024))
            body.checkLive()
            return IssueSnapshot(body, fingerprint(bytes))
        }
    }

    fun window(review: OriginalReview) = body.window(review.start, review.end)
    fun recheck(deployment: ReviewedIssuer) {
        // A fresh, separately signed replacement is still another snapshot.
        require(read(deployment).digest == digest)
    }
}

internal class UnavailableIssueSnapshot(cause: Exception) : Exception(cause)

private inline fun <T> snapshotStep(step: () -> T): T = try {
    step()
} catch (e: Exception) {
    throw UnavailableIssueSnapshot(e)
}

internal class OriginalReview private constructor(
    val ledgerKey: OriginalLedger.Binding,
    val request: ByteArray,
    val body: ByteArray,
    val account: String,
    val start: Long,
    val end: Long,
    val level: Int
) {
    companion object {
        fun verified(op: String, archive: ByteArray, deployment: ReviewedIssuer): OriginalReview {
            val (first, second, third, signature) = asciiLines(archive, 4)
            val request = (first + "\n").toByteArray(Charsets.US_ASCII)
            val scope = second.split(" ")
            require(scope.size == 4 && scope[0] == "YNX2-APPROVE" && scope[1] == originalHash(op))
            val account = originalHash(scope[2])
            require(scope[3] == deployment.fingerprint)
            val fields = third.split(" ")
            require(fields.size == 6 && fields[0] == "YNX2-CHALLENGE")
            val level = decimal(fields[2]).toInt()
            val start = decimal(fields[3])
            val end = decimal(fields[4])
            val reservation = originalHash(fields[5]).unhex()
            require(start >= deployment.validFrom && end <= deployment.validTo)
            val issuer = deployment.issuer
            issuer.checkRequest(request, deployment.version, deployment.signer)
            val body = issuer.signingInput(request, level, start, end, reservation)
            require(body.contentEquals((third + "\n").toByteArray(Charsets.US_ASCII)))
            val signed = (second + "\n").toByteArray(Charsets.US_ASCII) + body
            deployment.reviewKey.verifySignature(signed, signature.unhex())
            return OriginalReview(OriginalLedger.Binding(op, fingerprint(request), fingerprint(reservation), archive),
                request, body, account, start, end, level)
        }
    }
}

// This is a consumer of a separately administered, signed release registry.
// There is no command to create, select, import or edit a provider or policy.
internal class ReviewedIssuer private constructor(
    val issuer: IssuerChallenge, val reviewKey: IssuerChallenge,
    val fingerprint: String, val version: Long, val signer: String,
    private val providerName: String, private val alias: String, private val certificate: String,
    val validFrom: Long, val validTo: Long, val ledger: OriginalLedger
) {
    internal class Progress(var stage: String = "JDK_MODULE")

    companion object {
        private val home = Path.of("/opt/ynx/android-approval/v2")

        fun registry(): Path {
            var directory = Path.of("/")
            for (child in home) {
                directory = directory.resolve(child)
                val permissions = if (directory == home) "rwxr-x---" else "rwxr-xr-x"
                check(FileIdentity.checkPath(directory, true, permissions).uid == 0L)
            }
            return home
        }

        const val HARDWARE_SCOPE = "YNX2-HARDWARE-LOCAL-ALWAYS-SENSITIVE-NEVER-EXTRACTABLE"

        fun checkTokenNames(provider: String, alias: String) {
            require(provider.matches(Regex("SunPKCS11-[A-Za-z0-9_.-]{1,80}")))
            require(alias.matches(Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,95}")))
        }

        fun checkCertificate(cert: X509Certificate, certificate: String, keyHash: String) {
            cert.checkValidity()
            require(fingerprint(cert.encoded) == certificate && fingerprint(cert.publicKey.encoded) == keyHash)
            require(cert.keyUsage?.firstOrNull() == true && cert.basicConstraints < 0)
        }

        fun requireSoftwareVerification() {
            for (p in listOf(java.security.KeyFactory.getInstance("EC").provider,
                Signature.getInstance("SHA256withECDSA").provider)) {
                require(p.name == "SunEC" && p.javaClass.module.name == "jdk.crypto.ec")
            }
            require(java.security.MessageDigest.getInstance("SHA-256").provider.name == "SUN")
        }

        fun open(): ReviewedIssuer = open(null)

        fun open(probe: Progress?): ReviewedIssuer {
            probe?.stage = "REGISTRY_PATH"
            registry()
            // Keep lookup and all public verification on the JDK software
            // providers. Only the explicit issue path selects the token.
            probe?.stage = "PUBLIC_CRYPTO_PROVIDERS"
            requireSoftwareVerification()
            probe?.stage = "APK_ISSUER_ASSET"
            val public = originalFile(home.resolve(IssuerChallenge.ASSET), 0, "r--r-----", 256)
            probe?.stage = "APPROVER_ASSET"
            val reviewer = originalFile(home.resolve("approval-reviewer.v2"), 0, "r--r-----", 256)
            probe?.stage = "APK_ISSUER_KEY"
            val issuer = IssuerChallenge.read(public.inputStream())
            probe?.stage = "APPROVER_KEY"
            val reviewKey = IssuerChallenge.read(reviewer.inputStream())
            check(issuer.keyHash != reviewKey.keyHash)
            probe?.stage = "HARDWARE_ENDORSEMENT"
            val row = originalFile(home.resolve("approved-hardware.v2"), 0, "r--r-----", 1536)
            val (statement, signature) = asciiLines(row, 2)
            reviewKey.verifySignature((statement + "\n").toByteArray(Charsets.US_ASCII), signature.unhex())
            val f = statement.split(" ")
            require(f.size == 15 && f[0] == HARDWARE_SCOPE)
            require(f[1] == fingerprint(public) && f[2] == fingerprint(reviewer))
            checkTokenNames(f[3], f[4])
            val cert = originalHash(f[5])
            probe?.stage = "HARDWARE_EVIDENCE"
            val evidence = originalFile(home.resolve("hardware-review"), 0, "r--r-----", 1048576)
            require(f[6] == fingerprint(evidence))
            probe?.stage = "RELEASE_IDENTITY"
            val version = decimal(f[7])
            val signer = originalHash(f[8])
            val uid = decimal(f[9])
            probe?.stage = "SERVICE_UID"
            require(com.sun.security.auth.module.UnixSystem().uid == uid)
            probe?.stage = "JOURNAL_IDENTITY"
            val id = FileIdentity(decimal(f[10]), decimal(f[11]), uid)
            probe?.stage = "DEPLOYMENT_SCOPE"
            val start = decimal(f[12])
            val end = decimal(f[13])
            require(start < end && end <= 9999999999L)
            require(f[14] == "com.ynxweb4.wallet")
            return ReviewedIssuer(issuer, reviewKey, fingerprint(row), version, signer, f[3], f[4], cert,
                start, end, OriginalLedger(home.resolve("journal"), id))
        }
    }

    fun approvalDirectory(): Path {
        val approvals = home.resolve("approved")
        require(FileIdentity.checkPath(approvals, true, "rwxr-x---").uid == 0L)
        require(java.nio.file.Files.isReadable(approvals) && java.nio.file.Files.isExecutable(approvals))
        return approvals
    }

    fun approved(op: String): OriginalReview {
        val approvals = approvalDirectory()
        val archive = originalFile(approvals.resolve(originalHash(op)), 0, "r--r-----", 1536)
        return OriginalReview.verified(op, archive, this)
    }

    private fun current(review: OriginalReview, window: IssueWindow, snapshot: IssueSnapshot) {
        val actual = open()
        require(actual.fingerprint == fingerprint)
        snapshotStep { snapshot.recheck(actual) }
        val original = actual.approved(review.ledgerKey.operation)
        require(original.ledgerKey.original.contentEquals(review.ledgerKey.original))
        window.checkLive()
    }

    fun matchCertificate(cert: X509Certificate) {
        checkCertificate(cert, certificate, issuer.keyHash)
    }

    fun issue(review: OriginalReview, expectedReview: String) {
        val binding = review.ledgerKey
        require(binding.reference.hex() == originalHash(expectedReview))
        check(ledger.conflict(binding) == null)
        val snapshot = snapshotStep { IssueSnapshot.read(this) }
        val window = snapshot.window(review)
        current(review, window, snapshot)

        // This is the only path touching a preconfigured token. No password,
        // keystore path, provider class, DLL or private bytes are accepted.
        val provider = checkNotNull(Security.getProvider(providerName))
        require(provider.javaClass.name == "sun.security.pkcs11.SunPKCS11" &&
            provider.javaClass.module.name == "jdk.crypto.cryptoki")
        val token = KeyStore.getInstance("PKCS11", provider)
        token.load(null, null)
        require(token.isKeyEntry(alias))
        val cert = token.getCertificate(alias) as X509Certificate
        matchCertificate(cert)
        val key = token.getKey(alias, null) as PrivateKey
        // An opaque key alone cannot prove hardware protection. Its exact
        // provider/alias/certificate also need the qualified independent row.
        require(key.algorithm == "EC" && key.format == null && key !is ECPrivateKey)
        require(key.javaClass.module === provider.javaClass.module)
        val signing = Signature.getInstance("SHA256withECDSA", provider)
        current(review, window, snapshot)
        ledger.claim(binding)
        current(review, window, snapshot)
        signing.initSign(key)
        signing.update(review.body)
        current(review, window, snapshot)
        require(Security.getProvider(providerName) === provider)
        cert.checkValidity()
        require(cert.encoded.contentEquals(token.getCertificate(alias).encoded))
        ledger.checkClaim(binding)
        window.checkLive()
        val signature = signing.sign() // exactly one attempt, never retry
        val envelope = review.body + (signature.hex() + "\n").toByteArray(Charsets.US_ASCII)
        verifyOriginal(review, envelope)
        // Retain even late results for historical reconciliation. Never sign
        // again on timeout, I/O ambiguity, revocation or failed output.
        ledger.retain(binding, envelope)
        current(review, window, snapshot)
    }

    private fun verifyOriginal(review: OriginalReview, bytes: ByteArray) {
        val parsed = issuer.verify(review.request, bytes)
        require(parsed.value.contentEquals(digest(review.body)))
    }

    fun lookup(op: String): Pair<OriginalReview, ByteArray> {
        val review = OriginalReview.verified(op, ledger.archive(op), this)
        val bytes = ledger.original(review.ledgerKey)
        verifyOriginal(review, bytes)
        return review to bytes
    }
}
