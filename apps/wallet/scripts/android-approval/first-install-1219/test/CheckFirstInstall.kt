package com.ynxweb4.wallet

// Public controls only. The RFC 6979 signature belongs to "sample", never
// this snapshot. No key generation, signing, enrollment or protected role.
fun main(args: Array<String>) {
    fun reject(block: () -> Unit) = check(runCatching(block).isFailure)
    val spki = ("3059301306072a8648ce3d020106082a8648ce3d03010703420004" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val reviewer = IssuerChallenge.read("YNX2-ISSUER 2 ${spki.hex()}\n".byteInputStream())
    val signature = "3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    reviewer.verifySignature("sample".toByteArray(), signature.unhex())
    fun hash(text: String) = fingerprint(text.toByteArray())
    val signer = hash("signer")
    val issuer = hash("issuer")
    val deployment = hash("deployment")
    val apk = hash("apk")
    val root = hash("root")
    val status = hash("status")
    val snapshot = "YNX2-ATTESTATION-SNAPSHOT $deployment $root $status 1900000000 1900000300 $apk\n$signature\n"
    val scope = "YNX2-RELEASE 2 60 $signer $issuer ${reviewer.keyHash} $deployment\n00\n$apk\n" +
        "YNX2-SNAPSHOT-INPUT $root $status 1900000000 1900000400 1900000000 1900000300\n" +
        "${hash(snapshot)}\nYNX2-PUBLIC-SCOPE ${hash("cert")} 1899999900 1900000500\n"
    val display = "YNX2-DISPLAY 60 $apk $signer $issuer 2\n"
    fun input(raw: String, installed: Boolean = false) = FirstInstallInput(raw.toByteArray(), installed)
    val selected = input(scope)
    input(scope + display, true).compareDisplay()
    for ((before, after) in listOf("60 " to "61 ", apk to hash("other"), signer to issuer,
        issuer to signer, " 2\n" to " 3\n", " 2\n" to " 2 \n")) {
        reject { input(scope + display.replace(before, after), true).compareDisplay() }
    }
    reject { input(scope, true) }
    reject { input(scope + display) }
    reject { input(scope.replace("\n", "\r\n")) }
    reject { input(scope.replace(reviewer.keyHash, issuer)) }
    reject { input(scope.replace("1899999900","1900000001")) }
    reject { input(scope.replace("1900000500","1900000299")) }
    reject { input(scope.replace("1900000400","1900000299")) }
    reject { input(scope.replace(hash("cert"),"0".repeat(64))) }
    println("PASS display fields, separate reviewer, deployment and freshness limits")
    check(selected.plan.body(deployment,1899999900,1900000500).contentEquals(
        snapshot.substringBefore(signature).toByteArray()))
    reject { selected.checkSnapshot(snapshot.toByteArray(), reviewer) }
    reject { selected.checkSnapshot(snapshot.replace(apk, root).toByteArray(), reviewer) }
    reject { input(scope.replace(deployment,root)).checkSnapshot(snapshot.toByteArray(), reviewer) }
    reject { input(scope.replace(apk,status)).checkSnapshot(snapshot.toByteArray(), reviewer) }
    println("PASS original snapshot bytes, unrelated signature and mismatched scope rejected")
    require(args.size % 4 == 0)
    for (group in args.toList().chunked(4)) {
        require(group.last() in setOf("ISSUER_MISSING", "LAB_PACKAGE", "LEGACY_OR_MIXED"))
        var stage = "ENTRY"
        reject { compareInstall(group.take(3).toTypedArray(), byteArrayOf().inputStream()) { stage = it } }
        check(stage == group.last()) { "Expected ${group.last()} but blocked at $stage" }
        println("PASS build=${group[2]} apkSha256=${group[1]} blocked=$stage")
    }
}
