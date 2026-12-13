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

    @Test fun inspectionWithOnlyGenericBusinessIsUnavailableAndNeverCallsIt() {
        val result = call("inspectDeviceReview", """"deviceId":"device","viewRevision":"v1"""")
        assertEquals(mapOf("kind" to "error", "code" to "UNAVAILABLE"), result)
        assertEquals(0, genericCalls)
        assertEquals(0, preflights)
    }

    @Test fun retainedStatusRequiresOwnerAndRejectsUserChosenTarget() {
        val result = call("readRetainedDeviceReview", """"viewRevision":"v1"""")
        assertEquals(mapOf("kind" to "error", "code" to "UNAVAILABLE"), result)
        assertThrows(IllegalArgumentException::class.java) {
            call("readRetainedDeviceReview", """"viewRevision":"v1","deviceId":"target"""")
        }
        assertEquals(0, genericCalls)
        assertEquals(0, preflights)
    }

    @Test fun lostReplyStatusCannotCreateOrFindAHeldRequestInOrdinaryBusiness() {
        val reference = "f06.00000000-0000-4000-8000-000000000001"
        val fields = """"viewRevision":"v1","deviceId":"tablet","reviewReference":"$reference""""
        fun status(input: String) = call("readRetainedDeviceReview", input)
        assertEquals(mapOf("kind" to "error", "code" to "UNAVAILABLE"), status(fields))
        for (bad in listOf(fields.replace("tablet", " "), fields.replace("tablet", "a".repeat(129)),
                fields.replace(reference, "other"), fields.replace(""""deviceId":"tablet",""", ""),
                fields + ""","inspectionId":"1"""")) {
            assertThrows(IllegalArgumentException::class.java) { status(bad) }
        }
        assertEquals(0, genericCalls + preflights)
    }

    @Test fun targetPresentationUsesOnlyBoundDisplayFields() {
        val original = VeilDeviceRevocationResult.Original("a".repeat(64), "tablet", "2",
            "18446744073709551614", "b".repeat(64))
        val target = VeilDeviceReviewTarget.from(original)
        val text = target.confirmationText()
        assertTrue(text.contains(original.device) && text.contains(original.directoryEpoch))
        assertFalse(text.contains(original.operation) || text.contains(original.bodySHA256))
        for (state in VeilDeviceReviewSource.State.entries) {
            val receipt = VeilDeviceReviewReceipt.describe(target, state, null)
            assertEquals(mapOf("id" to "tablet", "directoryEpoch" to original.directoryEpoch,
                "progress" to "UNKNOWN"), receipt.presentation())
            assertEquals("unresolved", receipt.resolution)
            assertEquals("review-only", receipt.nextStep)
        }
    }

    @Test fun ordinaryRecoveryCannotSupplyADeviceReceiptMap() {
        val other = VeilSocialMessagingCoordinator()
        other.attach(object : VeilSocialMessagingCoordinator.Business by business {
            override fun execute(command: Map<String, Any?>, context: Map<String, Any?>) = mapOf(
                "kind" to "originalReview", "originalOperationRef" to "f06.00000000-0000-4000-8000-000000000001",
                "resolution" to "unresolved", "nextStep" to "review-only",
                "deviceReceipt" to mapOf("id" to "tablet", "directoryEpoch" to "7", "progress" to "UNKNOWN"))
        })
        val request = VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":1,"epoch":1,"accountViewRef":"test","viewRevision":"v1","action":"reviewRecovery"}""",
            """{"type":"reviewRecovery","originalOperationRef":"ordinary-saved-operation"}""")
        assertThrows(IllegalArgumentException::class.java) { other.process(request) { null } }
    }

    @Test fun scopedLaunchRequiresBothExactFieldsAndAnEarlierInspection() {
        val reference = "f06.00000000-0000-4000-8000-000000000001"
        fun decode(extra: String) = VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":2,"epoch":1,"accountViewRef":"test","viewRevision":"v1","action":"reviewDevice"}""",
            """{"type":"reviewDevice","deviceId":"device","viewRevision":"v1",$extra}""")
        val both = """"inspectionId":"1","reviewReference":"$reference""""
        assertTrue(VeilDeviceRevocationEntry.routes(decode(both)))
        for (bad in listOf(both.substringBefore(','), both.substringAfter(','), both.replace("\"1\"", "\"2\""),
            both.replace("\"1\"", "\"01\""), both.replace(reference, "other"))) {
            assertThrows(IllegalArgumentException::class.java) { decode(bad) }
        }
    }

    @Test fun checkedLaunchMatchesTheOriginalInspectionContextBeforeLookup() {
        val ref = "f06.00000000-0000-4000-8000-000000000001"
        val prior = VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":2,"epoch":5,"accountViewRef":"a","viewRevision":"v1","action":"inspectDeviceReview"}""",
            """{"type":"inspectDeviceReview","viewRevision":"v1","deviceId":"tablet"}""")
        fun candidate(account: String = "a", epoch: Int = 5, view: String = "v1", id: String = "tablet",
                      inspection: String = "2") = VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":3,"epoch":$epoch,"accountViewRef":"$account","viewRevision":"$view","action":"reviewDevice"}""",
            """{"type":"reviewDevice","viewRevision":"$view","deviceId":"$id","inspectionId":"$inspection","reviewReference":"$ref"}""")
        assertTrue(candidate().followsDeviceInspection(prior, ref))
        assertFalse(candidate().followsDeviceInspection(prior, null))
        assertFalse(candidate().followsDeviceInspection(prior, ref.dropLast(1) + "2"))
        assertFalse(candidate().followsDeviceInspection(candidate(), ref))
        for (changed in listOf(candidate(account = "b"), candidate(epoch = 6), candidate(view = "v2"),
                candidate(id = "other"), candidate(inspection = "1"))) {
            assertFalse(changed.followsDeviceInspection(prior, ref))
        }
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
