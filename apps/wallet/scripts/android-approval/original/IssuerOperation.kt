package com.ynxweb4.wallet

import kotlin.system.exitProcess

// Binary-safe stdout only on a successful explicit lookup. No original
// result, no signature attempt and no implicit recovery on an issue error.
fun main(args: Array<String>) {
    var attempted = false
    try {
        val mode = args.first()
        if (mode == "status") {
            require(args.size == 1)
            val query = StatusQuery(System.`in`.bounded(192))
            println(requestStatus(query))
            check(!System.out.checkError())
            return
        }
        if (mode == "preflight" || mode == "preflight-cert") {
            require(args.size in 1..2)
            val operation = args.getOrNull(1)?.let(::originalHash)
            if (!IssuerPreflight().run(operation, mode == "preflight-cert")) exitProcess(2)
            return
        }
        require((mode == "issue" && args.size == 3) || (mode in setOf("inspect", "lookup") && args.size == 2))
        val op = originalHash(args[1])
        val deployment = ReviewedIssuer.open()
        when (mode) {
            "inspect" -> {
                val review = deployment.approved(op)
                println("Operation $op")
                println("Account binding ${review.account}")
                println("Original request ${fingerprint(review.request)}")
                println("Challenge input ${fingerprint(review.body)}")
                println("Issuer SPKI ${deployment.issuer.keyHash}")
                println("Level ${review.level}, UTC seconds [${review.start}, ${review.end})")
                println("Review SHA256 ${review.ledgerKey.reference.hex()}")
                println("Review only. No issuance or enrollment.")
            }
            "issue" -> {
                val review = deployment.approved(op)
                attempted = true
                deployment.issue(review, args[2])
                System.err.println("Original sealed. Use lookup for the original evidence. No registration granted.")
            }
            "lookup" -> {
                val (review, envelope) = deployment.lookup(op)
                val now = System.currentTimeMillis() / 1000L
                if (now !in review.start until review.end) System.err.println("HISTORICAL: outside original validity window.")
                System.err.println("Original evidence only. Check current authorization independently before delivery.")
                System.out.write(envelope)
                check(!System.out.checkError())
            }
        }
    } catch (_: UnavailableIssueSnapshot) {
        System.err.println("BLOCKED=ATTESTATION_SNAPSHOT UNKNOWN. Preserve originals. Use read-only lookup. Do not retry issuance.")
        exitProcess(1)
    } catch (_: Exception) {
        System.err.println(if (attempted || args.firstOrNull() in setOf("lookup", "status"))
            "UNKNOWN. Preserve originals. Use read-only lookup or contact the original issuer. Do not retry issuance."
            else "Unavailable. Check the approved deployment and original inputs.")
        exitProcess(1)
    }
}
