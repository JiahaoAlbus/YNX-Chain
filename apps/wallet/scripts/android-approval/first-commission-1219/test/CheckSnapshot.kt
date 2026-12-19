package com.ynxweb4.wallet

import java.nio.file.Path

// Public verification material only, never an enrollment or accepted row.
fun main(args: Array<String>) {
    fun reject(block: () -> Unit) = check(runCatching(block).isFailure)
    val prefix = "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
    val review = (prefix + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299").unhex()
    val key = IssuerChallenge.read("YNX2-ISSUER 2 ${review.hex()}\n".byteInputStream())
    val signer = "71".repeat(32)
    val issuer = "78".repeat(32)
    val deployment = "1c".repeat(32)
    val pins = ReleasePins("YNX2-RELEASE 2 60 $signer $issuer ${key.keyHash} $deployment")
    val root = "11".repeat(32)
    val apk = "22".repeat(32)
    val status = """{"entries":{"ff":{"status":"REVOKED"},"aa":{"status":"SUSPENDED"}}}""".toByteArray()
    val hash = fingerprint(status)
    val input = "YNX2-SNAPSHOT-INPUT $root $hash 1900000000 1900000900 1900000001 1900000500"
    val plan = SnapshotPlan(input, pins, apk)
    val body = plan.body(deployment, 1900000001, 1900000500)
    check(body.contentEquals("YNX2-ATTESTATION-SNAPSHOT $deployment $root $hash 1900000001 1900000500 $apk\n".toByteArray()))
    reject { plan.body(signer, 1900000001, 1900000500) }
    reject { plan.body(deployment, 1900000002, 1900000500) }
    reject { plan.body(deployment, 1900000001, 1900000499) }
    for (bad in listOf(input+" ", input.replace(root, "0".repeat(64)), input.replace(hash, hash.uppercase()),
        input.replace("1900000000", "1900000002"), input.replace("1900000900", "1900000499"),
        input.replace("1900000001", "1900000500"), input.replace("1900000500", "01900000500"))) {
        reject { SnapshotPlan(bad,pins,apk) }
    }
    println("PASS same release, canonical snapshot with LF, deployment and independent cache windows")
    plan.checkList(status,"ac")
    for (serial in listOf("aa","ff")) reject { plan.checkList(status,serial) }
    reject { plan.checkList(status+32,"ac") }
    reject { plan.checkRoot(review,status) }
    reject { SnapshotPlan(input.replace(root,key.keyHash),pins,apk).checkRoot(review,status) }
    println("PASS suspended and revoked serials, changed status, non-certificate and unpinned root refusal")

    // Reuse the public RFC 6979 verification example from CheckHardwareReview.
    // It signs the unrelated message 'sample', never this candidate.
    val signature = "3046022100efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716" +
        "022100f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    key.verifySignature("sample".toByteArray(),signature.unhex())
    reject { plan.attach(body,key,fingerprint(body),signature) }
    reject { plan.attach(body,key,fingerprint(body),"3006020100020100") }
    reject { plan.attach(body,key,hash,signature) }
    reject { plan.attach("sample".toByteArray(),key,fingerprint("sample".toByteArray()),signature) }
    println("PASS detached signature for another message cannot be used as a snapshot")

    if (args.isNotEmpty()) {
        require(args.size == 3)
        val release = ApprovalApk.read(Path.of(args[0]))
        require(release.hash == originalHash(args[1]) && release.version == decimal(args[2]))
        require(release.asset == null && !release.lab && !release.legacy)
        reject { release.checkCandidate() }
        println("PASS actual signed Wallet ${release.version} ${release.hash} has no V2 issuer and remains blocked")
    }
}
