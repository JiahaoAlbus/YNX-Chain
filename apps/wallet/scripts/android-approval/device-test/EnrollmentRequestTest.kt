package com.ynxweb4.wallet

// Installation request continuity only. No private key or signed challenge.
fun main() {
    fun denied(block: () -> Unit) = check(runCatching(block).isFailure)
    // Public P-256 test vector, RFC 6979 A.2.5.
    val public = "3059301306072a8648ce3d020106082a8648ce3d03010703420004" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    fun issuer(min: Int) = IssuerChallenge.read("YNX2-ISSUER $min $public\n".byteInputStream())
    val signer = "12".repeat(32)
    val bytes = issuer(2).request(45, signer, ByteArray(32) { 1 })
    val fresh = EnrollmentRequest.read(issuer(2), 45, signer, bytes)
    check(fresh.current && fresh.version == 45L && fresh.hash == fingerprint(bytes))
    val reopened = EnrollmentRequest.read(issuer(2), 45, signer, bytes.copyOf())
    reopened.requireCurrent(fresh.hash)
    val replaced = issuer(2).request(45, signer, ByteArray(32) { 2 })
    denied { EnrollmentRequest.read(issuer(2), 45, signer, replaced).requireCurrent(fresh.hash) }
    val upgraded = EnrollmentRequest.read(issuer(2), 46, signer, bytes)
    check(!upgraded.current && upgraded.version == 45L && upgraded.hash == fresh.hash)
    denied { upgraded.requireCurrent(fresh.hash) }
    denied { EnrollmentRequest.read(issuer(2), 44, signer, bytes) }
    denied { EnrollmentRequest.read(issuer(2), 45, "34".repeat(32), bytes) }
    denied { EnrollmentRequest.read(issuer(3), 45, signer, bytes) }
    denied { EnrollmentRequest.read(issuer(2), 45, signer, bytes.copyOf(bytes.size - 1)) }
    println("PASS exact request resume, changed installation, read-only upgrade and invalid request")
    for (api in 27..36) for (confirmation in listOf(false,true)) for (box in listOf(false,true)) {
        check(supportsRequest(2, api, confirmation, box) == (api >= 28 && confirmation))
        check(supportsRequest(3, api, confirmation, box) == (api >= 31 && confirmation && box))
        for (bad in listOf(0,1,4)) check(!supportsRequest(bad, api, confirmation, box))
    }
    println("PASS enrollment minimum and protected confirmation controls")
}
