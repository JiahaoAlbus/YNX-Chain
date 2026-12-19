package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import kotlin.system.exitProcess

// Public, offline comparison only. The first five lines are exactly the
// independent input to SnapshotHandoffKt original. No journal, PKCS#11,
// hardware endorsement, user request or device identifier is accepted here.
internal class FirstInstallInput(bytes: ByteArray, installed: Boolean) {
    private val lines = asciiLines(bytes, if (installed) 7 else 6)
    val pins = ReleasePins(lines[0])
    val plan = SnapshotPlan(lines[3], pins, lines[2])
    private val snapshotHash = originalHash(lines[4])
    private val scope = lines[5].split(' ').also {
        require(it.size == 4 && it[0] == "YNX2-PUBLIC-SCOPE")
    }
    private val certHash = originalHash(scope[1])
    private val start = decimal(scope[2])
    private val end = decimal(scope[3])

    init {
        require(start < end && end <= 9999999999L)
        require(start <= plan.start && plan.end <= end)
    }

    fun compareDisplay() {
        // Public fields already shown by explainInstallation + explainDeviceCheck.
        // Never derive expected values, a key, or hardware status from this line.
        require(lines[6] == "YNX2-DISPLAY ${pins.version} ${plan.apk} ${pins.signer} ${pins.issuer} ${pins.minimum}")
    }

    fun checkIssuer(apk: ApprovalApk, reviewDer: ByteArray): IssuerChallenge {
        val cert = IssuerPreflight.publicLeaf(lines[1].unhex())
        ReviewedIssuer.checkCertificate(cert, certHash, pins.issuer)
        val pair = reviewPins(pins.minimum, cert.publicKey.encoded, pins.issuer, reviewDer, pins.reviewer)
        val public = pair.getValue(IssuerChallenge.ASSET)
        pins.verifyPackage(apk, public, plan.apk)
        return IssuerChallenge.read(pair.getValue("approval-reviewer.v2").inputStream())
    }

    fun checkSnapshot(snapshot: ByteArray, reviewer: IssuerChallenge) {
        require(fingerprint(snapshot) == snapshotHash)
        val (line, signature) = asciiLines(snapshot, 2)
        val body = plan.body(pins.deployment, start, end)
        require((line + "\n").toByteArray(Charsets.US_ASCII).contentEquals(body))
        require(reviewer.keyHash == pins.reviewer && reviewer.minimum.toString() == pins.minimum)
        reviewer.verifySignature(body, signature.unhex())
    }
}

private fun publicPath(value: String) = Path.of(value).also {
    require(it.isAbsolute && it.toRealPath() == it && Files.isRegularFile(it, NOFOLLOW_LINKS))
}
private fun bytes(path: String, limit: Int) =
    Files.newInputStream(publicPath(path), NOFOLLOW_LINKS).use { it.bounded(limit) }

internal fun selectedPackage(apk: ApprovalApk, expectedHash: String, build: String, stage: (String) -> Unit) {
    stage("APK_SHA256")
    require(apk.hash == originalHash(expectedHash))
    stage("BUILD")
    require(apk.version == decimal(build))
    stage("LAB_PACKAGE")
    require(!apk.lab)
    stage("LEGACY_OR_MIXED")
    require(!apk.legacy)
    stage("ISSUER_MISSING")
    require(apk.asset != null)
    stage("ISSUER_INVALID")
    apk.checkCandidate()
}

// Read the selected APK exactly once through the same apksig/verifier snapshot
// as preissue. Every comparison refers to those bytes, never a reopened path.
internal fun compareInstall(args: Array<String>, input: java.io.InputStream, stage: (String) -> Unit): String {
    require(args.size in setOf(3, 7, 8))
    val installed = args.size == 8
    if (installed) require(args.last() == "--installed")
    stage("PUBLIC_CRYPTO_PROVIDERS")
    ReviewedIssuer.requireSoftwareVerification()
    stage("APK_SIGNATURE_OR_PACKAGE")
    val apk = ApprovalApk.read(publicPath(args[0]))
    selectedPackage(apk, args[1], args[2], stage)
    stage("PUBLIC_MATERIAL_REQUIRED")
    require(args.size >= 7)
    stage("REVIEWED_RELEASE_AND_WINDOW")
    val release = FirstInstallInput(input.bounded(40000), installed)
    val plan = release.plan
    val window = IssueWindow(plan.start, plan.end)
    window.checkLive()
    stage("ISSUER_OR_RELEASE_BINDING")
    val reviewer = release.checkIssuer(apk, bytes(args[3], 91))
    stage("REVIEWER_SNAPSHOT")
    release.checkSnapshot(bytes(args[6], 1024), reviewer)
    stage("ANDROID_ROOT_OR_STATUS")
    plan.checkRoot(bytes(args[4], 16384), bytes(args[5], 8 * 1024 * 1024))
    if (installed) {
        stage("INSTALLED_DISPLAY")
        release.compareDisplay()
    }
    stage("VALIDITY_WINDOW")
    window.checkLive()
    val pins = release.pins
    val display = if (installed) "MATCH" else "NOT_COMPARED"
    return "PUBLIC_COMPARISON_ONLY package=com.ynxweb4.wallet build=${apk.version} apkSha256=${apk.hash} " +
        "appSigner=${apk.signer} issuerFingerprint=${pins.issuer} minimum=${pins.minimum} " +
        "snapshotUntilExclusive=${plan.end} display=$display NO_ENROLLMENT NO_AUTHORITY"
}

fun main(args: Array<String>) {
    var step = "ARGUMENTS"
    try {
        println(compareInstall(args, System.`in`) { step = it })
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("BLOCKED=$step NO_ENROLLMENT NO_AUTHORITY PRESERVE_ORIGINALS")
        exitProcess(1)
    }
}
