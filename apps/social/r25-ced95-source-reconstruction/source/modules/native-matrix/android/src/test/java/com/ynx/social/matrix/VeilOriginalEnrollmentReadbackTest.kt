package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test
import sun.misc.Unsafe

class VeilOriginalEnrollmentReadbackTest {
    private val unknown = "ENROLLMENT_UNKNOWN_RETAINED"
    private val missing = "ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED"
    private val attached = "NATIVE_PRODUCT_ATTACHED_OBSERVED"

    @Test fun onlyAnAmbiguousOrCommittedFinalizeArmsReadback() {
        val refusal = VeilSocialLoginClient.Outcome.Refused(VeilSocialLoginClient.Failure.TIMEOUT)
        assertFalse(VeilSocialLoginCoordinator.enrollmentNeedsOriginalReadback(refusal))
        assertTrue(VeilSocialLoginCoordinator.enrollmentNeedsOriginalReadback(refusal.copy(remoteOutcomeUnknown = true)))
        assertTrue(VeilSocialLoginCoordinator.enrollmentNeedsOriginalReadback(
            VeilSocialLoginClient.Outcome.ChallengeState("ENROLLMENT_COMMITTED_UNVERIFIED")))
        assertTrue(VeilSocialLoginCoordinator.enrollmentNeedsOriginalReadback(records(false)))
        assertFalse(VeilSocialLoginCoordinator.enrollmentNeedsOriginalReadback(records(true)))
    }

    @Test fun originalReadCanAdvanceFromUnknownToMissingCourierToAttached() {
        val sameOriginal = records(false)
        val outcomes = listOf(
            VeilSocialLoginClient.Outcome.Refused(VeilSocialLoginClient.Failure.TIMEOUT),
            sameOriginal, sameOriginal,
        ).iterator()
        var armed = true
        var consumes = 0
        fun poll(status: String): String {
            check(armed)
            return VeilSocialLoginCoordinator.readOriginalEnrollment(
                status, { true }, { outcomes.next() }, { armed = false }
            ) {
                assertSame(sameOriginal, it)
                consumes++
                attached
            }
        }
        assertEquals(unknown, poll(unknown))
        assertEquals(missing, poll(unknown))
        assertTrue(armed)
        assertEquals(0, consumes)
        sameOriginal.retainCourierRecord(byteArrayOf(7))
        assertEquals(attached, poll(missing))
        assertFalse(armed)
        assertEquals(1, consumes)
    }

    @Test fun staleReadDoesNotConsumeEvenIfCourierArrived() {
        var current = true
        val original = records(true)
        val error = assertThrows(IllegalStateException::class.java) {
            VeilSocialLoginCoordinator.readOriginalEnrollment(
                missing, { current }, { current = false; original },
                { fail("stale read selected consumption") }
            ) { error("stale original consumed") }
        }
        assertEquals("VEIL_LOGIN_PUBLICATION_NOT_CURRENT", error.message)
    }

    @Test fun nativeFailureLeavesConsumptionDisarmedAndPreservesFirstError() {
        var armed = true
        val first = IllegalStateException("PUBLIC_NATIVE_FIRST_CAUSE")
        val error = assertThrows(IllegalStateException::class.java) {
            VeilSocialLoginCoordinator.readOriginalEnrollment(
                missing, { true }, { records(true) }, { armed = false }
            ) { throw first }
        }
        assertSame(first, error)
        assertFalse(armed)
    }

    // Opaque identities only. The controls never enter Native or construct a grant.
    private fun records(withCourier: Boolean): VeilSocialLoginClient.Outcome.EnrollmentRecords {
        val field = Unsafe::class.java.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = field.get(null) as Unsafe
        fun <T> opaque(type: Class<T>): T = type.cast(unsafe.allocateInstance(type))
        return VeilSocialLoginClient.Outcome.EnrollmentRecords(
            opaque(VeilCryptoEngineOwner.FirstDeviceIntent::class.java),
            opaque(VeilFirstDeviceEnrollmentWire.Prepared::class.java),
            byteArrayOf(1)
        ).also { if (withCourier) it.retainCourierRecord(byteArrayOf(7)) }
    }
}
