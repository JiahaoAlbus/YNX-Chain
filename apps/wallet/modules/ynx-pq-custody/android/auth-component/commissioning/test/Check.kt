package com.ynxweb4.wallet

import org.bouncycastle.asn1.*

// Public DER layout controls only. No certificate, hardware claim, issuer,
// transaction, accepted row or successful registration is constructed here.
private fun denied(block: () -> Unit) = check(runCatching(block).isFailure)
private fun seq(vararg v: ASN1Encodable) = DERSequence(v)
private fun tag(n: Int, v: ASN1Encodable) = DERTaggedObject(true, n, v)
private fun num(n: Int) = ASN1Integer(n.toLong())
private fun binary(bytes: ByteArray) = DEROctetString(bytes)

fun main() {
    val challenge = ByteArray(32) { 1 }
    val signer = ByteArray(32) { 2 }
    // RFC 6979 A.2.5 public key. Request bytes only, no issuer signature.
    val spki = "3059301306072a8648ce3d020106082a8648ce3d03010703420004" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    fun policy(minimum: Int) = IssuerChallenge.read("YNX2-ISSUER $minimum $spki\n".byteInputStream())
    for (level in 2..3) {
        val issuer = policy(level)
        val expected = issuer.request(42, signer.hex(), challenge)
        fun compare(input: ByteArray) = matchRequest(issuer, 42, signer.hex(), expected, input)
        compare(expected.copyOf())
        denied { compare(issuer.request(42, signer.hex(), signer)) }
        denied { compare(issuer.request(41, signer.hex(), challenge)) }
        denied { compare(issuer.request(42, challenge.hex(), challenge)) }
        denied { compare(policy(5 - level).request(42, signer.hex(), challenge)) }
        denied { compare(expected + 10) }
        denied { matchRequest(policy(5 - level), 42, signer.hex(), expected, expected) }
        denied { matchRequest(issuer, 43, signer.hex(), expected, expected) }
        denied { matchRequest(issuer, 42, challenge.hex(), expected, expected) }
    }
    denied { protectionRequirement(1) }
    check(protectionRequirement(2) == "2 (TEE or StrongBox)")
    check(protectionRequirement(3) == "3 (StrongBox)")
    println("PASS exact installation request, version, signer, issuer floor and nonce boundaries")
    val ticket = DeviceChallenge(challenge, 2, 1, 2)
    val app = seq(binary("com.ynxweb4.wallet".toByteArray()), num(42))
    val application = tag(709, binary(seq(DERSet(app), DERSet(binary(signer))).encoded))
    fun boot(locked: Boolean = true, state: Int = 0) = tag(704, seq(
        binary(challenge), ASN1Boolean.getInstance(locked), ASN1Enumerated(state), binary(signer)))
    val hardware = listOf(tag(1, DERSet(num(2))), tag(2, num(3)), tag(3, num(256)),
        tag(5, DERSet(num(4))), tag(10, num(1)), tag(508, DERNull.INSTANCE), tag(702, num(0)), boot())
    fun extension(hw: List<ASN1TaggedObject> = hardware, sw: List<ASN1TaggedObject> = listOf(application),
                  level: Int = 1, key: Int = level) = binary(seq(num(100), ASN1Enumerated(level), num(100),
        ASN1Enumerated(key), binary(challenge), binary(byteArrayOf()), seq(*sw.toTypedArray()),
        seq(*hw.toTypedArray())).encoded).encoded
    fun checkBody(ext: ByteArray) = hardwareDescription(ext, ticket, 42, signer.hex())
    check(checkBody(extension()) == HardwareLevels(2, 2))
    check(checkBody(extension(key = 2)) == HardwareLevels(2, 3))
    check(checkBody(extension(level = 2, key = 1)) == HardwareLevels(3, 2))
    val strong = DeviceChallenge(challenge, 3, 1, 2)
    check(hardwareDescription(extension(level = 2), strong, 42, signer.hex()) == HardwareLevels(3, 3))
    denied { hardwareDescription(extension(key = 2), strong, 42, signer.hex()) }
    denied { hardwareDescription(extension(level = 2, key = 1), strong, 42, signer.hex()) }
    denied { checkBody(extension(key = 0)) }
    denied { checkBody(extension(key = 3)) }
    denied { hardwareDescription(extension(), strong, 42, signer.hex()) }
    denied { checkBody(extension(level = 0)) }
    denied { hardwareDescription(extension(), DeviceChallenge(signer, 2, 1, 2), 42, signer.hex()) }
    denied { hardwareDescription(extension(), ticket, 43, signer.hex()) }
    denied { hardwareDescription(extension(), ticket, 42, challenge.hex()) }
    for (field in hardware) denied { checkBody(extension(hardware - field)) }
    denied { checkBody(extension(hardware.dropLast(1) + boot(false))) }
    denied { checkBody(extension(hardware.dropLast(1) + boot(state = 2))) }
    val confirmation = hardware[5]
    denied { checkBody(extension(hardware - confirmation, listOf(confirmation, application))) }
    denied { checkBody(extension(hardware + confirmation)) }
    denied { checkBody(extension(sw = listOf(application, application))) }
    denied { checkBody(extension() + 0) }
    denied { checkBody(extension().dropLast(1).toByteArray()) }
    denied { exportedChain(byteArrayOf()) }
    denied { exportedChain("-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n".toByteArray()) }
    println("PASS public KeyDescription fields, binding, assurance and malformed evidence checks")
    fun status(raw: String) = checkStatus(raw.toByteArray(), setOf("af", "ad"))
    for (state in listOf("REVOKED", "SUSPENDED")) {
        val row = """{"status":"$state"}"""
        status("""{"entries":{"ff":$row}}""")
        denied { status("""{"entries":{"ff":$row,"ad":$row}}""") }
        denied { status("""{"entries":{"af":$row,"ff":$row}}""") }
        denied { status("""{"entries":{"ff":$row,"ff":$row}}""") }
        denied { status("""{"entries":{"0ff":$row}}""") }
    }
    denied { status("""{"entries":{"ff":{}}}""") }
    denied { status("""{"entries":{},"entries":{}}""") }
    denied { status("""{"entries":{}} {}""") }
    denied { status("""{"entries":{"ff":{"status":"ACTIVE"}}}""") }
    println("PASS status list serial, suspended/revoked and malformed list controls")
}
