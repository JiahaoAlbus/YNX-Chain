package com.ynxweb4.wallet

import java.nio.file.Files

// Public P-256 / SHA-256 "sample" verification vector, RFC 6979 A.2.5.
// Never an issuer, a usable enrollment challenge or an Android asset.
fun main() {
    fun reject(block: () -> Unit) { check(runCatching(block).isFailure) }
    val x = "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6"
    val y = "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    val signature = ("3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8").unhex()
    val spki = "3059301306072a8648ce3d020106082a8648ce3d03010703420004$x$y"
    val config = "YNX2-ISSUER 3 $spki\n"
    val issuer = IssuerChallenge.read(config.byteInputStream())
    val sample = "sample".toByteArray()
    issuer.verifySignature(sample, signature)
    reject { issuer.verifySignature(sample + 0, signature) }
    reject { issuer.verifySignature(sample, signature + 0) }
    reject { issuer.verifySignature(sample, "3006020100020100".unhex()) }
    check(useLegacy(arrayOf(DeviceChallenge.ASSET)))
    check(!useLegacy(arrayOf(IssuerChallenge.ASSET)))
    reject { useLegacy(arrayOf(DeviceChallenge.ASSET, IssuerChallenge.ASSET)) }
    reject { useLegacy(emptyArray()) }
    for (bad in listOf(config + config, config.replace(" 3 ", " 1 "), config.trim(), config.replace("3059", "3159"))) {
        reject { IssuerChallenge.read(bad.byteInputStream()) }
    }
    println("PASS public P-256 signature vector, invalid signatures and exclusive issuer selection")

    val signer = "ac".repeat(32)
    val request = issuer.request(39, signer, ByteArray(32) { 1 })
    val other = issuer.request(39, signer, ByteArray(32) { 2 })
    issuer.checkRequest(request, 39, signer)
    issuer.checkRequest(request, 40, signer, original = true)
    reject { issuer.checkRequest(request, 38, signer, original = true) }
    reject { issuer.checkRequest(request, 40, signer) }
    reject { issuer.checkRequest(request, 39, "bc".repeat(32)) }
    reject { issuer.checkRequest(request + 0, 39, signer) }
    reject { issuer.request(39, signer, ByteArray(32)) }
    val issued = 1800000000L
    val reserved = ByteArray(32) { 3 }
    fun body(bytes: ByteArray, level: Int = 3, duration: Long = 300) =
        issuer.signingInput(bytes, level, issued, issued + duration, reserved)
    check(!body(request).contentEquals(body(other)))
    reject { body(request, 2) }
    reject { body(request, 3, 86401) }
    reject { body(request, 3, 0) }
    val envelope = body(request) + (signature.hex()+"\n").toByteArray()
    reject { issuer.verify(other, envelope) }
    reject { issuer.verify(request, envelope) } // sample is not a challenge
    reject { issuer.verify(request, envelope + 10) }
    reject { issuer.verify(request, body(request)) }
    reject { (ByteArray(385)).inputStream().bounded(384) }
    println("PASS exact signer, release, installation, protection and signed challenge boundaries")

    val ticket = DeviceChallenge.read(("YNX1 3 1800000000 1800000300 " + reserved.hex() + "\n").byteInputStream())
    // KeyDescription prefix only. Independent issuer verifies the full attestation.
    val extension = "0430302e0201030a01010201040a01010420".unhex() + reserved
    check(matchesAttestation(extension, ticket))
    check(!matchesAttestation(extension.copyOf().also { it[it.lastIndex] = 4 }, ticket))
    reject { matchesAttestation(extension + 0, ticket) }
    reject { matchesAttestation(extension.copyOf(20), ticket) }
    println("PASS pre-existing key correlation and rejection of a different challenge")

    val directory = Files.createTempDirectory("ynx-public-issuer-control").toFile()
    try {
        fun file(name: String, bytes: ByteArray) = directory.resolve(name).apply { writeBytes(bytes) }.path
        val fields = arrayOf(file("public",config.toByteArray()), file("request",request),"39",signer,"3",
            issued.toString(), (issued+300).toString(), file("reservation",reserved))
        val input = arrayOf("input",*fields)
        check(handoff(input,issued).contentEquals(body(request)))
        reject { handoff(input,issued-1) }
        reject { handoff(input,issued+300) }
        reject { handoff(arrayOf("attach",*fields,file("wrong",signature)),issued) }
        reject { handoff(arrayOf("verify",*fields,file("wrong-envelope",envelope)),issued) }
        println("PASS offline signing input, freshness and refusal to package an unrelated signature")
    } finally {
        directory.deleteRecursively()
    }
}
