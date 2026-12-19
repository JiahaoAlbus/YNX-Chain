package com.ynxweb4.wallet

import java.nio.file.Path

// Public P-256 points only. Never create a trusted row or a private key.
fun main(args: Array<String>) {
    val prefix = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
    val issuer = (prefix + "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
        "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5").unhex()
    val reviewer = (prefix + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val issuerPin = fingerprint(issuer)
    val reviewerPin = fingerprint(reviewer)
    val pair = reviewPins("3",issuer,issuerPin,reviewer,reviewerPin)
    val public = pair.getValue(IssuerChallenge.ASSET)
    val review = pair.getValue("approval-reviewer.v2")
    val signer = "9a".repeat(32)
    val deployment = "1a".repeat(32)
    fun reject(block: () -> Unit) = check(runCatching(block).isFailure)
    val line = "YNX2-RELEASE 3 52 $signer $issuerPin $reviewerPin $deployment"
    val pins = ReleasePins(line)
    pins.verifyAssets(public,review)
    reject { pins.verifyAssets(review,public) }
    reject { pins.verifyAssets(public,review+0) }
    reject { ReleasePins(line.replace(" 3 "," 2 ")).verifyAssets(public,review) }
    reject { ReleasePins(line.replace(reviewerPin,issuerPin)) }
    reject { ReleasePins(line.replace(" 52 "," 052 ")) }
    reject { ReleasePins(line+" ") }

    val key = IssuerChallenge.read(public.inputStream())
    val request = key.request(52,signer,ByteArray(32){3})
    val prompt = key.signingInput(request,3,1800000001,1800000011,ByteArray(32){4})
    val op = "51".repeat(32)
    val account = "7a".repeat(32)
    val scope = "YNX2-ORIGINAL $op $account ${fingerprint(request)}"
    fun input(p: ReleasePins = pins, s: String = scope, r: ByteArray = request,
              c: ByteArray = prompt, first: Long = 1800000001, last: Long = 1800000011) =
        PendingReview(p,key,s,r,c,first,last)
    val expected = "YNX2-APPROVE $op $account $deployment\n".toByteArray() + prompt
    check(input().body.contentEquals(expected))
    reject { input(ReleasePins(line.replace(" 52 "," 53 "))) }
    reject { input(ReleasePins(line.replace(signer,account))) }
    reject { input(s = scope.replace(fingerprint(request),account)) }
    reject { input(s = scope.replace(op,"00".repeat(32))) }
    reject { input(s = scope.replace(account,"00".repeat(32))) }
    reject { input(r = request+0) }
    reject { input(c = prompt+0) }
    reject { input(c = prompt.toString(Charsets.US_ASCII).replace(" 3 "," 2 ").toByteArray()) }
    reject { input(c = prompt.toString(Charsets.US_ASCII).replace(" 3 "," 4294967299 ").toByteArray()) }
    reject { input(first = 1800000002) }
    reject { input(last = 1800000010) }
    println("PASS public pins, original request, exact review signing bytes, level and window restrictions")

    // Byte equality is additional to, never a substitute for, both
    // production signature verifications. No test approvals are minted.
    val publicBytes = request + expected
    requireCurrentArchive(publicBytes,publicBytes.copyOf(),publicBytes.copyOf())
    reject { requireCurrentArchive(publicBytes,byteArrayOf(),publicBytes) }
    reject { requireCurrentArchive(publicBytes,publicBytes+0,publicBytes) }
    reject { requireCurrentArchive(publicBytes,publicBytes,publicBytes+0) }
    reject { requireCurrentArchive(publicBytes+0,publicBytes,publicBytes) }
    reject { requireCurrentArchive(byteArrayOf(),byteArrayOf(),byteArrayOf()) }
    println("PASS independent archive comparison rejects absent, withdrawn or changed bytes")

    if (args.isNotEmpty()) {
        require(args.size == 1 || args.size == 3)
        val expectedVersion = if (args.size == 3) decimal(args[1]) else 52L
        val expectedHash = if (args.size == 3) originalHash(args[2]) else
            "de18d715595c1f10538c64fb865a10ced5b00d58e427bbe1917201669d49b234"
        val apk = ApprovalApk.read(Path.of(args.first()))
        require(apk.hash == expectedHash)
        check(apk.version == expectedVersion && apk.asset == null)
        val sameIdentity = ReleasePins(line.replace(signer,apk.signer).replace(" 52 "," $expectedVersion "))
        reject { sameIdentity.verifyPackage(apk,public,expectedHash) }
        println("PASS actual Build $expectedVersion rejected with matching signer/version/hash and absent issuer asset")
    }
}
