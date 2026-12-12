package com.ynx.social.matrix

import okhttp3.ResponseBody

/** Public refusals emitted by social_login_http.go and the unconfigured M1 QA router. */
enum class VeilLoginBusinessError(internal val httpStatus: Int) {
    INVALID_LOGIN_REQUEST(400),
    INVALID_LOGIN_ASSOCIATION(400),
    INVALID_LOGIN_ORIGINAL(400),
    INVALID_LOGIN_INTENT(400),
    REQUEST_REJECTED(400),
    LOGIN_ORIGIN_NOT_VERIFIED(403),
    LOGIN_ASSOCIATION_REQUIRED(403),
    NOT_FOUND(404),
    METHOD_NOT_ALLOWED(405),
    LOGIN_ATTEMPT_REQUIRES_RESOLUTION(409),
    LOGIN_CALLBACK_NOT_ACCEPTED(409),
    LOGIN_ACCOUNT_NOT_OBSERVED(409),
    LOGIN_BACKEND_NOT_CONFIGURED(503),
    M1QA_BOUND_CONSUMER_REQUIRED(503);

    private val wire = """{"status":"$name","deviceAuthorization":"REQUIRED"}"""

    private fun appliesTo(operation: String, profile: VeilSocialLoginProfile) = when (this) {
        REQUEST_REJECTED, M1QA_BOUND_CONSUMER_REQUIRED -> profile == VeilSocialLoginProfile.M1_QA
        INVALID_LOGIN_INTENT -> operation == "start"
        LOGIN_ASSOCIATION_REQUIRED -> operation != "start" && operation != "original"
        LOGIN_ATTEMPT_REQUIRES_RESOLUTION -> operation != "account" && operation != "callback"
        LOGIN_CALLBACK_NOT_ACCEPTED -> operation == "callback"
        LOGIN_ACCOUNT_NOT_OBSERVED -> operation == "account"
        else -> true
    }

    internal companion object {
        private val login = setOf("start", "original", "resume", "status", "callback", "redeem", "account", "cancel")
        fun supports(operation: String) = operation in login

        // Match the Go encoder's two fixed ASCII fields, allowing its final LF.
        // Consume at most the longest public literal plus two bytes. Never construct
        // an input string, retain a server field, or read a different service's body.
        fun match(operation: String, profile: VeilSocialLoginProfile, status: Int, body: ResponseBody): VeilLoginBusinessError? {
            if (!supports(operation)) return null
            val candidates = entries.filterTo(mutableListOf()) { it.httpStatus == status && it.appliesTo(operation, profile) }
            if (candidates.isEmpty()) return null
            val length = body.contentLength()
            if (length < -1 || length > candidates.maxOf { it.wire.length } + 1) return null
            val input = body.byteStream()
            var at = 0
            while (candidates.isNotEmpty()) {
                val byte = input.read()
                if (byte == -1 || byte == 10) {
                    val count = if (byte == 10) at + 1 else at
                    if (length != -1L && length != count.toLong()) return null
                    if (byte == 10 && input.read() != -1) return null
                    return candidates.singleOrNull { it.wire.length == at }
                }
                candidates.removeAll { it.wire.getOrNull(at)?.code != byte }
                at++
            }
            return null
        }
    }
}
