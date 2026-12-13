package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Offline parser/dispatch controls. An ordinary Business and action hint
 * must not receive a device write or a device-specific recovery request. */
class VeilDeviceRevocationEntryTest {
    private val coordinator = VeilSocialMessagingCoordinator()
    private var genericCalls = 0
    private var preflights = 0
    private val business = object : VeilSocialMessagingCoordinator.Business {
        override fun read(context: Map<String, Any?>): Nothing = error("unexpected read")
        override fun execute(command: Map<String, Any?>, context: Map<String, Any?>): Map<String, Any?> {
            genericCalls++
            return mapOf("kind" to "error", "code" to "UNAVAILABLE")
        }
        override fun requireDeliveryCurrent() = Unit
        override fun hasRetainedWork() = false
    }

    init { coordinator.attach(business) }

    private fun call(action: String, fields: String): Any? {
        val request = VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":1,"epoch":1,"accountViewRef":"test","viewRevision":"v1","action":"$action"}""",
            """{"type":"$action",$fields}""")
        return coordinator.process(request) { preflights++; null }["result"]
    }

    @Test fun actionHintCannotDispatchThroughOrdinaryBusinessOrRunPreflight() {
        val result = call("reviewDevice", """"deviceId":"device","viewRevision":"v1"""")
        assertEquals(0, genericCalls)
        assertEquals(0, preflights)
        assertEquals(mapOf("kind" to "error", "code" to "UNAVAILABLE"), result)
    }

    @Test fun missingOriginalNeverFallsThroughToMessageRecovery() {
        val result = call("reviewRecovery", """"originalOperationRef":"f06.00000000-0000-4000-8000-000000000001"""")
        assertEquals(0, genericCalls)
        assertEquals(0, preflights)
        assertEquals(mapOf("kind" to "error", "code" to "REVIEW_REQUIRED"), result)
    }

    @Test fun existingMessageRecoveryStillUsesItsOriginalRoute() {
        call("reviewRecovery", """"originalOperationRef":"ordinary-saved-operation"""")
        assertEquals(1, genericCalls)
        assertEquals(1, preflights)
    }

    @Test fun aSimilarPrefixAloneDoesNotReclassifyExistingRecovery() {
        call("reviewRecovery", """"originalOperationRef":"f06.existing-message"""")
        assertEquals(1, genericCalls)
        assertEquals(1, preflights)
    }
}
