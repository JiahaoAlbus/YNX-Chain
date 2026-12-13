package com.ynxweb4.wallet

import java.nio.file.Files

// Public verification vectors used by the existing public-review tests.
// These controls do not invent a certificate, authorization or signature.
fun main() {
    fun reject(block: () -> Unit) { check(runCatching(block).isFailure) }
    val prefix = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
    val issuer = (prefix + "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
        "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5").unhex()
    val reviewer = (prefix + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val a = fingerprint(issuer)
    val b = fingerprint(reviewer)
    val pins = reviewPins("3", issuer, a, reviewer, b)
    val public = pins.getValue(IssuerChallenge.ASSET)
    val review = pins.getValue("approval-reviewer.v2")
    val proof = "PUBLIC BYTE CONTROL ONLY".toByteArray()
    val leafHash = "a1".repeat(32)
    val signer = "bc".repeat(32)
    val input = "YNX2-HARDWARE-INPUT 3 $a $b $leafHash ${fingerprint(proof)} 44 $signer SunPKCS11-TEST public 1800000000 1800000300"
    val fields = PendingHardware.parse(input)
    val id = FileIdentity(100,200,300)
    val body = fields.statement(public,review,proof,id)
    val expected = "YNX2-HARDWARE-LOCAL-ALWAYS-SENSITIVE-NEVER-EXTRACTABLE ${fingerprint(public)} " +
        "${fingerprint(review)} SunPKCS11-TEST public $leafHash ${fingerprint(proof)} " +
        "44 $signer 300 100 200 1800000000 1800000300 com.ynxweb4.wallet\n"
    check(body.contentEquals(expected.toByteArray()))
    check(!body.contentEquals(fields.statement(public,review,proof,id.copy(inode = 201))))
    reject { fields.statement(review,public,proof,id) }
    reject { fields.statement(public,review,proof+0,id) }
    reject { fields.statement(public,review,proof,id.copy(uid=0)) }
    reject { fields.checkLeaf("AQID") }
    reject { fields.checkLeaf("AQI") }
    println("PASS exact 15-field input, pin order, hardware evidence, directory identity and malformed leaf refusal")

    for (bad in listOf(input+" ",input.replace(a,b),input.replace(" 44 "," 044 "),
        input.replace("1800000300","1800000000"), input.replace("SunPKCS11-TEST","software"),
        input.replace(" public "," untrusted value "),input.replace(" 3 "," 1 "),
        input.replace(signer,"0".repeat(64)))) reject { PendingHardware.parse(bad) }
    val key = IssuerChallenge.read(review.inputStream())
    val unrelated = "3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    key.verifySignature("sample".toByteArray(),unrelated.unhex())
    reject { verifiedCandidate(body,key,fingerprint(body),unrelated) }
    reject { verifiedCandidate(body,key,fingerprint(body+0),unrelated) }
    reject { verifiedCandidate(body,key,fingerprint(body),"3006020100020100") }
    println("PASS canonical metadata and refusal of unrelated public signature, changed digest and zero signature")

    val scratch = Files.createTempDirectory("hardware-review-public-")
    try {
        reject { checkFirstUse(scratch) }
        val journal = Files.createDirectory(scratch.resolve("journal"))
        val approvals = Files.createDirectory(scratch.resolve("approved"))
        checkFirstUse(scratch)
        val marker = Files.createFile(journal.resolve("partial"))
        reject { checkFirstUse(scratch) }
        Files.move(marker, approvals.resolve("pending"))
        reject { checkFirstUse(scratch) }
        val row = scratch.resolve("approved-hardware.v2")
        Files.move(approvals.resolve("pending"), row)
        reject { checkFirstUse(scratch) }
        check(Files.size(row) == 0L)
        Files.delete(row)
        Files.createSymbolicLink(row, scratch.resolve("absent"))
        reject { checkFirstUse(scratch) }
        check(Files.isSymbolicLink(row))
        println("PASS missing layout, existing journal, pending approval, torn row and dangling link cannot initialize")
    } finally {
        scratch.toFile().deleteRecursively()
    }
}
