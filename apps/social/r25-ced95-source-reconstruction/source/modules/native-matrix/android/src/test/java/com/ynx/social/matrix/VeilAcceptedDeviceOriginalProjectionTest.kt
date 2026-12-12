package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Presentation-only regression for the real strict Client three-field contract.
 * These enum observations are not Native proofs, grants or a login simulation. */
class VeilAcceptedDeviceOriginalProjectionTest {
    private fun exact(value: Map<String, String>, status: String) {
        assertEquals(setOf("status", "nativeBoundary", "deviceAuthorization"), value.keys)
        assertEquals(status, value["status"])
        assertEquals("REQUIRED", value["nativeBoundary"])
        assertEquals("REQUIRED", value["deviceAuthorization"])
    }
    @Test fun allRecoveryEnumsStayOutOfTheStrictAuthenticationMap() {
        for (state in VeilCryptoEngineOwner.ProductRecoveryObservation.entries) {
            exact(ActualAuthenticationProjectionFixture().render("LOCAL_KEYS_AUTHENTICATED", state), "LOCAL_KEYS_AUTHENTICATED")
        }
    }
    @Test fun noOriginalDoesNotBecomeAnAttachedProduct() {
        val f = ActualAuthenticationProjectionFixture()
        f.render("LOCAL_KEYS_AUTHENTICATED", VeilCryptoEngineOwner.ProductRecoveryObservation.NO_ORIGINAL)
        exact(f.followup(), "CHALLENGE_REQUIRED")
    }
    @Test fun actualAttachedObservationKeepsTheAlreadyAcceptedChallengeStatus() {
        val f = ActualAuthenticationProjectionFixture()
        f.render("LOCAL_KEYS_AUTHENTICATED", VeilCryptoEngineOwner.ProductRecoveryObservation.ATTACHED_OBSERVED)
        exact(f.followup(), "NATIVE_PRODUCT_ATTACHED_OBSERVED")
    }
    @Test fun sourcePrerequisiteDoesNotReturnNewFirstDeviceIssuance() {
        val f = ActualAuthenticationProjectionFixture()
        f.render("LOCAL_KEYS_AUTHENTICATED", VeilCryptoEngineOwner.ProductRecoveryObservation.DEVICE_CURRENT_SOURCE_REQUIRED)
        exact(f.followup(), "ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED")
    }
    @Test fun closeDoesNotPublishARecoverySelectionOrExtraField() {
        val f = ActualAuthenticationProjectionFixture()
        exact(f.render("LOCAL_KEYS_AUTHENTICATED", VeilCryptoEngineOwner.ProductRecoveryObservation.ATTACHED_OBSERVED, true), "UNAVAILABLE")
        exact(f.followup(), "CHALLENGE_REQUIRED")
    }
    @Test fun unsuccessfulAuthenticationCannotSelectTheRecoveryBranch() {
        val f = ActualAuthenticationProjectionFixture()
        exact(f.render("RECOVERY_REQUIRED", VeilCryptoEngineOwner.ProductRecoveryObservation.ATTACHED_OBSERVED), "RECOVERY_REQUIRED")
        exact(f.followup(), "CHALLENGE_REQUIRED")
    }
}
