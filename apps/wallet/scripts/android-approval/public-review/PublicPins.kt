package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.attribute.PosixFilePermissions
import java.security.KeyFactory
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.X509EncodedKeySpec

// Offline operator preparation. The two independent pins are required inputs,
// never derived from an applicant request, APK or certificate supplied by it.
internal fun reviewPins(level: String, issuer: ByteArray, issuerPin: String,
                        reviewer: ByteArray, reviewerPin: String): Map<String, ByteArray> {
    require(level == "2" || level == "3")
    require(issuerPin != reviewerPin)
    fun asset(spki: ByteArray, pin: String): ByteArray {
        require(spki.size == 91 && fingerprint(spki) == pin)
        val bytes = "YNX2-ISSUER $level ${spki.hex()}\n".toByteArray(Charsets.US_ASCII)
        val parsed = IssuerChallenge.read(bytes.inputStream())
        check(parsed.keyHash == pin && parsed.minimum.toString() == level)
        // Some EC decoders accept a raw point without checking curve membership.
        val key = KeyFactory.getInstance("EC", "SunEC")
            .generatePublic(X509EncodedKeySpec(spki)) as ECPublicKey
        val curve = key.params.curve
        val p = (curve.field as ECFieldFp).p
        val x = key.w.affineX
        val y = key.w.affineY
        require(x.signum() >= 0 && x < p && y.signum() >= 0 && y < p)
        require(y.pow(2).mod(p) == (x.pow(3) + curve.a * x + curve.b).mod(p))
        return bytes
    }
    return linkedMapOf(IssuerChallenge.ASSET to asset(issuer, issuerPin),
        "approval-reviewer.v2" to asset(reviewer, reviewerPin))
}

internal fun preparePins(args: Array<String>): String {
    require(args.size == 6)
    fun publicDer(name: String): ByteArray {
        val path = Path.of(name)
        require(path.isAbsolute && path.toRealPath() == path && Files.isRegularFile(path, NOFOLLOW_LINKS))
        require(Files.size(path) == 91L)
        return Files.newInputStream(path, NOFOLLOW_LINKS).use { it.bounded(91) }
    }
    val files = reviewPins(args[0], publicDer(args[1]), args[2], publicDer(args[3]), args[4])
    val out = Path.of(args[5])
    require(out.isAbsolute && out.normalize() == out && out.parent.toRealPath() == out.parent)
    val privateMode = PosixFilePermissions.fromString("rwx------")
    require(Files.getPosixFilePermissions(out.parent) == privateMode &&
        Files.getOwner(out.parent).name == System.getProperty("user.name"))
    Files.createDirectory(out, PosixFilePermissions.asFileAttribute(privateMode))
    val summary = StringBuilder("UNAPPROVED PUBLIC INPUTS ONLY\nLEVEL=${args[0]}\n")
    for ((name, bytes) in files) {
        val path = out.resolve("$name.candidate")
        Files.write(path, bytes, CREATE_NEW, NOFOLLOW_LINKS)
        check(Files.readAllBytes(path).contentEquals(bytes))
        summary.append("$name SHA256=${fingerprint(bytes)}\n")
    }
    // No private references or automatically installable registration.
    Files.writeString(out.resolve("REVIEW.txt"), summary.toString(), CREATE_NEW, NOFOLLOW_LINKS)
    return summary.toString()
}

fun main(args: Array<String>) {
    try { print(preparePins(args)) }
    catch (_: Exception) {
        System.err.println("PUBLIC_INPUT_REVIEW_FAILED. Ignore partial output. No registration or issuance.")
        kotlin.system.exitProcess(1)
    }
}
