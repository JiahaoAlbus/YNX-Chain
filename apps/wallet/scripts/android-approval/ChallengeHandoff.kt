package com.ynxweb4.wallet

import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption

// Issuer-side input and verification only. No private keys, random generation,
// signing, approval, attestation acceptance or changes to an issuer registry.
internal fun handoff(args: Array<String>, now: Long): ByteArray {
    require(args.size in 9..10)
    val mode = args[0]
    require((mode == "input" && args.size == 9) || (mode in setOf("attach", "verify") && args.size == 10))
    fun bytes(i: Int, max: Int): ByteArray {
        val file = File(args[i])
        require(Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS))
        return file.inputStream().use { it.bounded(max) }
    }
    val issuer = IssuerChallenge.read(bytes(1, 256).inputStream())
    val request = bytes(2, 320)
    issuer.checkRequest(request, args[3].toLong(), args[4])
    val start = args[6].toLong()
    val end = args[7].toLong()
    val body = issuer.signingInput(request, args[5].toInt(), start, end, bytes(8, 32))
    require(now in start until end)
    if (mode == "input") return body
    val envelope = if (mode == "attach") {
        body + (bytes(9, 72).hex() + "\n").toByteArray(Charsets.US_ASCII)
    } else bytes(9, 384)
    val ticket = issuer.verify(request, envelope)
    require(ticket.live(now) && ticket.value.contentEquals(digest(body)))
    if (mode == "attach") return envelope
    return ("Request SHA256 " + fingerprint(request) + "\n" +
        "Issuer SPKI SHA256 " + issuer.keyHash + "\n" +
        "Challenge fingerprint " + fingerprint(ticket.value) + "\n" +
        "Expected attestation challenge " + ticket.value.hex() + "\n" +
        "Signature and request matched. Attestation and enrollment not verified.\n").toByteArray(Charsets.US_ASCII)
}

fun main(args: Array<String>) {
    try {
        val output = handoff(args, System.currentTimeMillis() / 1000L)
        System.out.write(output)
        check(!System.out.checkError())
    } catch (_: Exception) {
        System.err.println("Rejected. Check the release, original request, reservation, time window and issuer signature.")
        kotlin.system.exitProcess(1)
    }
}
