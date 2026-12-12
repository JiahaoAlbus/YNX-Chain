package com.ynx.social.matrix
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
class VeilSourceCleanupPreexistingApiTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    @Before fun reset() = VeilMatrixSourcePublicNative.reset()
    private fun source(): VeilNativeMatrixSource {
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        return VeilNativeMatrixSource.capture(ports) {}
    }
    @Test fun expiredBusinessGrantDoesNotInventRetainedNativeChildren() {
        val s = source(); VeilMatrixSourcePublicNative.deviceCurrentStatus = 4
        val calls = VeilMatrixSourcePublicNative.deviceQueries
        assertFalse(s.hasRetainedWork())
        assertEquals(calls, VeilMatrixSourcePublicNative.deviceQueries)
        assertThrows(IllegalStateException::class.java) { s.identity() }
    }
    @Test fun emptyOriginalCanCloseAfterBusinessGrantExpires() {
        val s = source(); VeilMatrixSourcePublicNative.deviceCurrentStatus = 4
        val calls = VeilMatrixSourcePublicNative.deviceQueries
        s.closeForOwner()
        assertEquals(1, VeilMatrixSourcePublicNative.closeCalls)
        assertEquals(calls, VeilMatrixSourcePublicNative.deviceQueries)
        assertFalse(s.hasRetainedWork())
    }
    @Test fun ownerMayContinueLaterCleanupAfterActualSourceDisposal() {
        val s=source(); s.closeForOwner()
        val queries=VeilMatrixSourcePublicNative.cleanupQueries
        VeilMatrixSourcePublicNative.deviceCurrentStatus=4
        s.closeForOwner()
        assertEquals(1,VeilMatrixSourcePublicNative.closeCalls)
        assertEquals(queries,VeilMatrixSourcePublicNative.cleanupQueries)
        assertFalse(s.hasRetainedWork())
        assertThrows(IllegalStateException::class.java) { s.identity() }
    }
}
