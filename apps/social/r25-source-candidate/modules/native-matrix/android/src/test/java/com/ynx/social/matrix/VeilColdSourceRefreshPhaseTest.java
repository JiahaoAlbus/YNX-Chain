package com.ynx.social.matrix;

import org.junit.Test;
import static org.junit.Assert.*;

/** Pure transport phase controls only. No fake authentication, owner or Root. */
public final class VeilColdSourceRefreshPhaseTest {
    @Test public void originalFirstResponseIsPermittedWithoutAccountFacts() {
        assertTrue(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(0, false));
    }
    @Test public void refreshCannotPrecedeActualOriginalAccountObservation() {
        assertFalse(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(1, false));
    }
    @Test public void sameOriginalAccountObservationPermitsOnePrefixRefresh() {
        assertTrue(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(1, true));
    }
    @Test public void secondObservationNeverPermitsThirdResponse() {
        assertFalse(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(2, true));
        assertFalse(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(2, false));
    }
    @Test public void invalidCountersAreNotAnInitializationOrRefresh() {
        for (int value : new int[] {-1, Integer.MIN_VALUE, 3, Integer.MAX_VALUE}) {
            assertFalse(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(value, false));
            assertFalse(VeilOwnKeyColdRecoveryLease.acceptsSourceResponseAt(value, true));
        }
    }
}
