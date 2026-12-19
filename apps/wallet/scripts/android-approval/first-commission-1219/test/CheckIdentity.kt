package com.ynxweb4.wallet

// Verify data binding without issuing a certificate or signing a record.
fun main() {
    fun reject(block: () -> Unit) = check(runCatching(block).isFailure)
    val prefix = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
    val a = (prefix + "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
        "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5").unhex()
    val b = (prefix + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val pins = reviewPins("2",a,fingerprint(a),b,fingerprint(b))
    val proof = "PUBLIC CONTROL".toByteArray()
    val header = "YNX2-HARDWARE-INPUT 2 ${fingerprint(a)} ${fingerprint(b)} ${"99".repeat(32)} " +
        "${fingerprint(proof)} 60 ${"87".repeat(32)} SunPKCS11-TEST public 1900000000 1900000900"
    val bytes = "$header\nAQID\n${b.hex()}\n".toByteArray()
    val parsed = IdentityInput(bytes)
    reject { parsed.checkedPublicPair() }
    reject { IdentityInput(bytes + 10) }
    reject { IdentityInput(bytes.toString(Charsets.US_ASCII).replace(fingerprint(b),fingerprint(a)).toByteArray()) }
    val id = FileIdentity(1,2,3)
    fun body(label: String = header, who: FileIdentity = id) = PendingHardware.parse(label)
        .statement(pins.getValue(IssuerChallenge.ASSET),pins.getValue("approval-reviewer.v2"),proof,who)
    val row = body() + "UNSIGNED PUBLIC COMPARISON ONLY\n".toByteArray()
    // Byte comparison after verification is tested separately. No parser,
    // endorsement or deployment will accept this as a signed hardware row.
    val pin = fingerprint(row)
    matchEndorsement(row,pin,body())
    for (changed in listOf(id.copy(uid=4),id.copy(device=4),id.copy(inode=4)))
        reject { matchEndorsement(row,pin,body(who=changed)) }
    for (field in listOf("SunPKCS11-TEST" to "SunPKCS11-OTHER", " public " to " other ",
        "99".repeat(32) to "98".repeat(32), " 60 " to " 61 ", "1900000900" to "1900000901"))
        reject { matchEndorsement(row,pin,body(header.replace(field.first,field.second))) }
    reject { matchEndorsement(row+10,pin,body()) }
    reject { matchEndorsement(row,fingerprint(proof),body()) }
    println("PASS unverified leaf and role collision refused, original service, alias, certificate, release and journal binding")
}
