package com.ynx.social.matrix

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Actual Kotlin request DATA validator. No Native/Root/authority is supplied. */
class VeilInitialSourceRequestTest {
    private fun context() = JSONObject().put("callId", 1).put("epoch", 1)
        .put("action", "establishSession").put("accountViewRef", "PUBLIC-account").put("viewRevision", "1")
    private fun command() = JSONObject().put("type", "establishSession")
        .put("viewRevision", "1").put("conversationId", "PUBLIC-route")
    @Test fun exactSourceEstablishRequestKeepsItsOriginalActionAndFields() {
        val request = VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().toString(), command().toString())
        assertEquals("establishSession", request.context["action"])
        assertEquals(setOf("type", "viewRevision", "conversationId"), checkNotNull(request.command).keys)
    }
    @Test fun generalUiDecodeStillDoesNotExposeAnAlgorithmOrInitAction() {
        assertThrows(IllegalStateException::class.java) {
            VeilSocialMessagingCoordinator.Request.decode(context().toString(), command().toString())
        }
    }
    @Test fun sourceEstablishCannotCarryUserTextOrSubstituteActionOrRevision() {
        for (extra in listOf("body", "replyToMessageId", "peerBundle", "source")) {
            assertThrows(IllegalArgumentException::class.java) {
                VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().toString(), command().put(extra, "PUBLIC").toString())
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().put("action", "sendMessage").toString(), command().toString())
        }
        assertThrows(IllegalArgumentException::class.java) {
            VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().toString(), command().put("viewRevision", "2").toString())
        }
    }
    @Test fun sourceEstablishRetainsStrictDuplicatesAndContextBounds() {
        val raw = command().toString()
        assertThrows(IllegalArgumentException::class.java) {
            VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().toString(), raw.dropLast(1) + ",\"type\":\"establishSession\"}")
        }
        for (field in listOf("callId", "epoch")) assertThrows(IllegalArgumentException::class.java) {
            VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().put(field, 0).toString(), command().toString())
        }
        assertThrows(IllegalArgumentException::class.java) {
            VeilSocialMessagingCoordinator.Request.decodeSourceOriginal(context().toString(), raw + "{}")
        }
    }
}
