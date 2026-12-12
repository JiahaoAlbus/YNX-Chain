package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Lifecycle DTO tests only: no identity, keys, Native grant or UI flow is fabricated. */
class VeilLocalDeviceRoutingTest {
    private val ready = VeilDeviceEnrollmentPendingStore.Status.READY
    private fun snapshot(state: VeilCryptoEngineOwner.State, attempted: Boolean) =
        VeilCryptoEngineOwner.Snapshot(state, 0, 0, 0, ready, false,
            localGenesisAttempted = attempted)
    private fun auth(state: VeilCryptoEngineOwner.State, attempted: Boolean,
        complete: Boolean = false, status: String? = null, pending: Boolean = false) =
        VeilLocalDeviceRouting.authenticationEligibility(snapshot(state, attempted), pending, complete, status)

    @Test fun freshJournalRemainsLocalPending() {
        assertEquals(VeilCryptoEngineOwner.State.LOCAL_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, VeilDeviceEnrollmentPendingStore.Status.FRESH, false))
    }
    @Test fun readyButEmptyJournalRemainsLocalPending() {
        assertEquals(VeilCryptoEngineOwner.State.LOCAL_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, ready, false))
    }
    @Test fun savedPreparedLocalIntentIsNotFreshGenesis() {
        assertEquals(VeilCryptoEngineOwner.State.RECOVERY_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, ready, true))
    }
    @Test fun savedSubmittedLocalIntentDoesNotRequireEnrollmentRows() {
        assertEquals(VeilCryptoEngineOwner.State.RECOVERY_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, VeilDeviceEnrollmentPendingStore.Status.FRESH, true))
    }
    @Test fun reopenedEnrollmentStillSelectsRecovery() {
        assertEquals(VeilCryptoEngineOwner.State.RECOVERY_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(1, ready, false))
    }
    @Test fun unknownJournalStillSelectsRecovery() {
        assertEquals(VeilCryptoEngineOwner.State.RECOVERY_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, VeilDeviceEnrollmentPendingStore.Status.UNKNOWN, false))
    }
    @Test(expected = IllegalArgumentException::class) fun invalidRowCountCannotSelectFreshState() {
        VeilLocalDeviceRouting.initialOwnerState(-1, ready, false)
    }
    @Test fun coldOwnerRequestsOriginalInspectionNotKeyCreation() {
        assertEquals("LOCAL_INSPECTION_REQUIRED", auth(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false))
    }
    @Test fun failedColdInspectionCannotOfferFreshKeySetup() {
        assertEquals("RECOVERY_REQUIRED", auth(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false, true, "RECOVERY_REQUIRED"))
    }
    @Test fun publicCiphertextLabelWithoutActualOriginalCannotAuthorize() {
        assertEquals("RECOVERY_REQUIRED", auth(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false, true, "CIPHERTEXT_HELD_UNVERIFIED"))
    }
    @Test fun warmOriginalStillRequiresInspection() {
        assertEquals("LOCAL_INSPECTION_REQUIRED", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, true))
    }
    @Test fun unfinishedInspectionDoesNotAuthorize() {
        assertEquals("LOCAL_INSPECTION_REQUIRED", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, true, false, "CIPHERTEXT_HELD_UNVERIFIED"))
    }
    @Test fun observedWarmCiphertextOnlyAllowsSystemPrompt() {
        assertEquals("AUTHENTICATION_ELIGIBLE", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, true, true, "CIPHERTEXT_HELD_UNVERIFIED"))
    }
    @Test fun refusedWarmOriginalCannotAuthorize() {
        assertEquals("RECOVERY_REQUIRED", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, true, true, "REFUSED_RETAINED"))
    }
    @Test fun emptyNewOwnerCanStillStartFirstSetup() {
        assertEquals("LOCAL_SETUP_REQUIRED", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, false))
    }
    @Test fun activeSetupRemainsOriginalSetup() {
        assertEquals("LOCAL_SETUP_REQUIRED", auth(VeilCryptoEngineOwner.State.LOCAL_PENDING, true, true, "CIPHERTEXT_HELD_UNVERIFIED", true))
    }
    @Test fun closingAndDrainStatesNeverOfferAuthentication() {
        for (state in listOf(VeilCryptoEngineOwner.State.CLOSING, VeilCryptoEngineOwner.State.CLOSED,
            VeilCryptoEngineOwner.State.INIT_FAILED, VeilCryptoEngineOwner.State.CLOSE_UNRESOLVED,
            VeilCryptoEngineOwner.State.DRAIN_REQUIRED))
            assertEquals("UNAVAILABLE", auth(state, true, true, "CIPHERTEXT_HELD_UNVERIFIED"))
    }
    @Test fun selectionDoesNotMutateOriginalSnapshotOrNativeBoundary() {
        val original = snapshot(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false)
        val before = original.copy()
        VeilLocalDeviceRouting.authenticationEligibility(original, false, false, null)
        assertEquals(before, original)
        assertFalse(original.localGenesisAttempted)
        assertEquals(VeilCryptoEngineOwner.NativeBoundary.REQUIRED, original.nativeBoundary)
    }
    @Test fun reconciliationWithoutRowsNeverOffersFreshSetup() {
        assertEquals(VeilCryptoEngineOwner.State.RECOVERY_PENDING,
            VeilLocalDeviceRouting.initialOwnerState(0, VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, false))
    }
    @Test fun actuallyInspectedColdOriginalMayOnlyRequestSystemAuthentication() {
        assertEquals("AUTHENTICATION_ELIGIBLE", VeilLocalDeviceRouting.authenticationEligibility(
            snapshot(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false), false, true,
            "CIPHERTEXT_HELD_UNVERIFIED", true))
    }
    @Test fun coldReadMarkerWithoutCompletedInspectionDoesNotAuthorize() {
        assertEquals("LOCAL_INSPECTION_REQUIRED", VeilLocalDeviceRouting.authenticationEligibility(
            snapshot(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false), false, false,
            "CIPHERTEXT_HELD_UNVERIFIED", true))
    }
    @Test fun coldMarkerCannotPromoteJournalStatusToCiphertextReceipt() {
        assertEquals("RECOVERY_REQUIRED", VeilLocalDeviceRouting.authenticationEligibility(
            snapshot(VeilCryptoEngineOwner.State.RECOVERY_PENDING, false), false, true,
            "RECOVERY_REQUIRED", true))
    }
}
