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
    val ticket = DeviceChallenge(challenge, 2, 1, 2)
    val app = seq(binary("com.ynxweb4.wallet".toByteArray()), num(42))
    val application = tag(709, binary(seq(DERSet(app), DERSet(binary(signer))).encoded))
    fun boot(locked: Boolean = true, state: Int = 0) = tag(704, seq(
        binary(challenge), ASN1Boolean.getInstance(locked), ASN1Enumerated(state), binary(signer)))
    val hardware = listOf(tag(1, DERSet(num(2))), tag(2, num(3)), tag(3, num(256)),
        tag(5, DERSet(num(4))), tag(10, num(1)), tag(508, DERNull.INSTANCE), tag(702, num(0)), boot())
    fun extension(hw: List<ASN1TaggedObject> = hardware, sw: List<ASN1TaggedObject> = listOf(application),
                  level: Int = 1) = binary(seq(num(100), ASN1Enumerated(level), num(100),
        ASN1Enumerated(level), binary(challenge), binary(byteArrayOf()), seq(*sw.toTypedArray()),
        seq(*hw.toTypedArray())).encoded).encoded
    fun checkBody(ext: ByteArray) = hardwareDescription(ext, ticket, 42, signer.hex())
    checkBody(extension())
    val strong = DeviceChallenge(challenge, 3, 1, 2)
    hardwareDescription(extension(level = 2), strong, 42, signer.hex())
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
