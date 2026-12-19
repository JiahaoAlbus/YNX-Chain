package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.TimeUnit

// Public scratch records only. This never initializes a token, provisioned
// registry, signing service or PrivateKey. It cannot issue a challenge.
private fun refused(action: () -> Unit) { check(runCatching(action).isFailure) }
private fun ref(name: String) = fingerprint(name.toByteArray())
private fun binding(id: String, request: String = id, nonce: String = id) =
    OriginalLedger.Binding(ref(id), ref("request-$request"), ref("nonce-$nonce"), "PUBLIC $id".toByteArray())
private fun child(directory: Path, stage: String): Process = ProcessBuilder(
    Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-Xmx48m",
    "-Djava.io.tmpdir=" + System.getProperty("java.io.tmpdir"), "-cp",
    System.getProperty("java.class.path"), "com.ynxweb4.wallet.CheckOriginalLedgerKt",
    directory.toString(), stage
).inheritIO().start()
private fun Process.done(): Int {
    check(waitFor(20, TimeUnit.SECONDS))
    return exitValue()
}
private fun testId(path: Path) = FileIdentity.checkPath(path, true, "rwx------")
private fun reopen(path: Path) = OriginalLedger(path, testId(path))
private fun partial(path: Path, name: String, bytes: ByteArray) {
    val file = Files.createFile(path.resolve(name), PosixFilePermissions.asFileAttribute(
        PosixFilePermissions.fromString("rw-------")))
    Files.write(file, bytes)
}

fun main(args: Array<String>) {
    val marker = "LEDGER CONTROL ONLY".toByteArray()
    if (args.isNotEmpty()) {
        val directory = Path.of(args[0])
        require(directory.fileName.toString().startsWith("ynx-original-ledger-"))
        require(directory.parent == Path.of(System.getProperty("java.io.tmpdir")))
        val ledger = reopen(directory)
        val stage = args[1]
        val key = binding(stage)
        if (stage == "race") {
            if (runCatching { ledger.claim(key) }.isFailure) Runtime.getRuntime().halt(72)
            ledger.checkClaim(key)
            Runtime.getRuntime().halt(71)
        }
        ledger.claim(key)
        when (stage) {
            "claim" -> Unit
            "partial" -> partial(directory, "result-" + key.operation, marker)
            "retained" -> ledger.retain(key, marker)
            else -> error("stage")
        }
        Runtime.getRuntime().halt(73)
    }

    val directory = Files.createTempDirectory("ynx-original-ledger-", PosixFilePermissions.asFileAttribute(
        PosixFilePermissions.fromString("rwx------")))
    try {
        val live = System.currentTimeMillis() / 1000L
        IssueWindow(live-5, live+120).checkLive()
        refused { IssueWindow(live-5,live).checkLive() }
        refused { IssueWindow(live+120,live+130).checkLive() }
        refused { originalHash("0".repeat(64)) }
        refused { originalHash("../anything") }
        refused { asciiLines("line\r\n".toByteArray(),1) }
        refused { decimal("01") }
        println("PASS approval time boundaries, IDs and canonical records")

        // Public metadata only. Neither an IssueSnapshot witness nor a
        // signed deployment can be constructed by these field controls.
        val deployment = ref("deployment")
        val status = "PUBLIC status bytes".toByteArray()
        val fields = listOf("YNX2-ATTESTATION-SNAPSHOT", deployment, ref("root"), fingerprint(status),
            (live-5).toString(), (live+60).toString(), ref("apk"))
        fun body(parts: List<String> = fields) =
            IssueSnapshot.Body(parts.joinToString(" "), deployment, live-300, live+300)
        fun changed(i: Int, value: String) = fields.toMutableList().also { it[i] = value }
        val active = body()
        active.checkStatus(status)
        active.checkLive()
        active.window(live-120,live+120).checkLive()
        // The old issuer used only this first window. It remains live even
        // though the independently signed snapshot period has ended.
        val expired = body(changed(5, live.toString()))
        IssueWindow(live-120,live+120).checkLive()
        refused { expired.checkLive() }
        refused { expired.window(live-120,live+120).checkLive() }
        refused { body(changed(4,(live+30).toString())).window(live-120,live+120).checkLive() }
        refused { active.window(live-120,live).checkLive() }
        refused { active.window(live+30,live+50).checkLive() }
        refused { active.checkStatus(status + 10) }
        refused { active.checkStatus(byteArrayOf()) }
        refused { body(changed(4,"0" + fields[4])) }
        refused { body(changed(4,(live-301).toString())) }
        refused { body(changed(5,(live+301).toString())) }
        refused { body(changed(4,fields[5])) }
        refused { body(changed(0,"YNX2-APPROVE")) }
        refused { body(changed(1,ref("other-deployment"))) }
        for (i in listOf(1,2,3,6)) {
            refused { body(changed(i,"0".repeat(64))) }
            refused { body(changed(i,"A".repeat(64))) }
        }
        refused { body(fields.dropLast(1)) }
        refused { body(fields + "extra") }
        println("PASS live review alone missed expired snapshot; intersection, release fields, deployment and exact status bytes enforced")

        fun config(vararg entries: String) = IssuerPreflight.declaration(entries.asSequence())
        check(config("SUN", "SunEC", "wrong-SunPKCS11") == IssuerPreflight.Declaration.MISSING)
        check(config("SUN", "SunPKCS11   ") == IssuerPreflight.Declaration.TEMPLATE_ONLY)
        check(config("SunPKCS11", "sun.security.pkcs11.SunPKCS11 /public/test.cfg") ==
            IssuerPreflight.Declaration.CONFIG_ARGUMENT)
        refused { IssuerPreflight.publicLeaf(byteArrayOf(1,2,3)) }
        refused { IssuerPreflight.publicLeaf(ByteArray(16385)) }
        println("PASS static provider template, configured argument and malformed public DER checks")

        val processes = List(2) { child(directory,"race") }
        check(processes.map { it.done() }.sorted() == listOf(71,72))
        val one = reopen(directory)
        one.checkClaim(binding("race"))
        val before = directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) }
        check(one.conflict(binding("unused")) == null)
        check(one.conflict(binding("race","changed","changed")) == OriginalLedger.Conflict.OPERATION)
        check(one.conflict(binding("other",request="race")) == OriginalLedger.Conflict.REQUEST)
        check(one.conflict(binding("third",nonce="race")) == OriginalLedger.Conflict.RESERVATION)
        refused { OriginalLedger(directory,testId(directory).copy(inode=0)).checkDeployment() }
        check(before == directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) })
        println("PASS pre-token read-only operation, request, nonce and journal identity checks")
        refused { one.claim(binding("race","changed","changed")) }
        refused { one.claim(binding("other",request="race")) }
        refused { one.claim(binding("third",nonce="race")) }
        refused { one.claim(binding("other")) } // partial claim remains
        println("PASS two JVM contenders, changed input, reused request and reused reservation")

        for (stage in listOf("claim","partial","retained")) {
            check(child(directory,stage).done() == 73)
            val key = binding(stage)
            val cold = reopen(directory)
            refused { cold.claim(key) }
            val files = directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) }
            if (stage == "retained") {
                check(cold.original(key).contentEquals(marker))
                refused { cold.retain(key,"replacement".toByteArray()) }
            } else refused { cold.original(key) }
            check(files == directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) })
        }
        println("PASS child exits after claim, partial result and full retention. Reopened lookup unchanged")

        val kept = binding("retained")
        partial(directory,"claim-" + ref("unrelated-torn"),byteArrayOf())
        val originalRequest = "request-retained".toByteArray()
        val ref = fingerprint(originalRequest)
        val account = ref("applicant")
        val queryBytes = "YNX2-STATUS $ref $account\n".toByteArray()
        val query = StatusQuery(queryBytes)
        query.match(originalRequest, account)
        refused { query.match(originalRequest + 0, account) }
        refused { query.match(originalRequest, ref("other")) }
        refused { StatusQuery(queryBytes + 10) }
        refused { StatusQuery("YNX2-STATUS $ref ../invalid\n".toByteArray()) }
        val files = directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) }
        val fresh = reopen(directory)
        check(fresh.claimForRequest(query.request) == kept.operation)
        check(fresh.original(kept).contentEquals(marker))
        refused { fresh.claimForRequest(ref("absent")) }
        refused { fresh.claimForRequest("../escape") }
        for (id in listOf("claim", "partial")) {
            check(fresh.claimForRequest(ref("request-$id")) == binding(id).operation)
            refused { fresh.original(binding(id)) }
        }
        val archive = kept.original
        check(approvalState(archive,archive,20,25,19) == "NOT_STARTED")
        check(approvalState(archive,archive,20,25,20) == "ENTRY_MATCHED_IN_WINDOW")
        check(approvalState(archive,archive,20,25,25) == "EXPIRED")
        check(approvalState(null,archive,20,25,23) == "ENTRY_ABSENT")
        refused { approvalState(archive+0,archive,20,25,23) }
        check(files == directory.toFile().listFiles()!!.associate { it.name to fingerprint(it.readBytes()) })
        partial(directory,"claim-" + ref("duplicate"),archive)
        refused { fresh.claimForRequest(query.request) }
        println("PASS read-only installation request to retained operation after child exit, exact account, missing approvals, window and duplicate handling")
        val result = directory.resolve("result-" + kept.operation)
        Files.write(result,"changed".toByteArray())
        refused { one.original(kept) }
        refused { one.claim(kept) }
        refused { OriginalLedger(directory,testId(directory).copy(inode=0)).archive(kept.operation) }
        val torn = binding("torn")
        partial(directory,"claim-" + torn.operation,byteArrayOf())
        refused { one.archive(torn.operation) }
        refused { one.claim(torn) }
        val link = binding("link")
        Files.createSymbolicLink(directory.resolve("claim-" + link.operation),result)
        check(one.conflict(link) == OriginalLedger.Conflict.OPERATION)
        refused { one.archive(link.operation) }
        refused { one.claim(link) }
        val alias = binding("alias")
        Files.createLink(directory.resolve("claim-" + alias.operation),result)
        refused { one.archive(alias.operation) }
        println("PASS altered, truncated, symlinked, hardlinked and wrong-directory records refused")
    } finally {
        directory.toFile().deleteRecursively()
    }
}
