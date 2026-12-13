package com.ynxweb4.wallet

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS

// Read only, on the approved issuer host. Neither the request hash displayed
// by a phone nor a caller-supplied account is an authority. The issuer must
// first authenticate the applicant and supply its own original account hash.
internal class StatusQuery(input: ByteArray) {
    private val fields = asciiLines(input, 1).single().split(' ').also {
        require(it.size == 3 && it[0] == "YNX2-STATUS")
    }
    val request = originalHash(fields[1])
    private val account = originalHash(fields[2])

    fun match(originalRequest: ByteArray, approvedAccount: String) {
        require(fingerprint(originalRequest) == request && account == approvedAccount)
    }
}

// A missing registry entry alone cannot prove a revocation. Only the
// operator's withdrawal log can distinguish that from a configuration loss.
internal fun approvalState(approved: ByteArray?, archived: ByteArray, start: Long, end: Long, now: Long): String {
    require(start < end && archived.isNotEmpty())
    if (approved == null) return "ENTRY_ABSENT"
    require(approved.contentEquals(archived))
    return when {
        now < start -> "NOT_STARTED"
        now >= end -> "EXPIRED"
        else -> "ENTRY_MATCHED_IN_WINDOW"
    }
}

internal fun requestStatus(query: StatusQuery): String {
    fun observe(issuer: ReviewedIssuer): String {
        val op = issuer.ledger.claimForRequest(query.request)
        val (signed, envelope) = issuer.lookup(op)
        query.match(signed.request, signed.account)
        val path = issuer.approvalDirectory().resolve(op)
        val live = if (Files.notExists(path, NOFOLLOW_LINKS)) null
                   else issuer.approved(op).ledgerKey.original
        val state = approvalState(live, signed.ledgerKey.original, signed.start, signed.end,
            System.currentTimeMillis() / 1000L)
        return listOf(
            "OP=" + op,
            "DEPLOYMENT_SHA256=" + issuer.fingerprint,
            "REVIEW_SHA256=" + signed.ledgerKey.reference.hex(),
            "REQUEST_SHA256=" + query.request,
            "CHALLENGE_INPUT_SHA256=" + fingerprint(signed.body),
            "REPLY_SHA256=" + fingerprint(envelope),
            "REGISTRY=" + state,
            "READ ONLY. Recheck revocation with the issuer. Do not deliver or reissue."
        ).joinToString("\n")
    }
    // Reopen the registry and original journal at the same published pins.
    // No signed material, approval or partial observation escapes a mismatch.
    val before = observe(ReviewedIssuer.open())
    require(before == observe(ReviewedIssuer.open()))
    return before
}
