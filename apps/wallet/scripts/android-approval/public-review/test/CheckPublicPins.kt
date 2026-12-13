package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions

fun main() {
    // Public RFC 6979 A.2.5 and NIST P-256 generator, never deployment keys.
    val prefix = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
    val a = (prefix + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val b = (prefix + "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
        "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5").unhex()
    fun reject(f: () -> Unit) = check(runCatching(f).isFailure)
    for (level in listOf("2","3")) {
        val files = reviewPins(level,a,fingerprint(a),b,fingerprint(b))
        val one = IssuerChallenge.read(files.getValue(IssuerChallenge.ASSET).inputStream())
        val two = IssuerChallenge.read(files.getValue("approval-reviewer.v2").inputStream())
        check(one.keyHash == fingerprint(a) && two.keyHash == fingerprint(b) && one.minimum.toString() == level)
    }
    val invalid = (prefix + "0".repeat(128)).unhex()
    reject { reviewPins("2",a,fingerprint(a),invalid,fingerprint(invalid)) }
    reject { reviewPins("1",a,fingerprint(a),b,fingerprint(b)) }
    reject { reviewPins("2",b,fingerprint(a),a,fingerprint(b)) }
    reject { reviewPins("2",a,fingerprint(a),a,fingerprint(a)) }
    val dir = Files.createTempDirectory("public-vectors-").toRealPath()
    Files.setPosixFilePermissions(dir,PosixFilePermissions.fromString("rwx------"))
    val output = dir.resolve("review")
    val args = arrayOf("3",Files.write(dir.resolve("a"),a).toString(),fingerprint(a),
        Files.write(dir.resolve("b"),b).toString(),fingerprint(b),output.toString())
    check(preparePins(args).startsWith("UNAPPROVED"))
    val manifest = Files.readString(output.resolve("REVIEW.txt"))
    reject { preparePins(args) }
    check(Files.readString(output.resolve("REVIEW.txt")) == manifest)
    check(!Files.exists(output.resolve(IssuerChallenge.ASSET)))
    println("PASS: public wire levels 2/3, wrong point, level, pins, shared role, exclusive output")
}
