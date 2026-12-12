package com.ynx.social.matrix
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
class VeilSourceCleanupInventoryTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    @Before fun reset() = VeilMatrixSourcePublicNative.reset()
    private fun source(): VeilNativeMatrixSource {
        val ports = VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1), false)
        return VeilNativeMatrixSource.capture(ports) {}
    }
    @Test fun registeredEmptyInventoryNeitherDisposesNorAuthorizes() {
        val s = source(); VeilMatrixSourcePublicNative.deviceCurrentStatus = 4
        val v = s.cleanupInventoryForOwner(); assertTrue(v.registered); assertFalse(v.drained)
        assertEquals(0, VeilMatrixSourcePublicNative.closeCalls)
        assertTrue(checkNotNull(VeilMatrixSourcePublicNative.cleanupOutput).all { it == 0L })
        assertThrows(IllegalStateException::class.java) { s.identity() }
        val first = s.retainedFailure(); assertNotNull(first)
        assertFalse(productWorkBlocksOwnerClose(s,null,null,null,first))
        s.closeForOwner(); assertSame(first,s.retainedFailure())
        assertTrue(s.isClosedForOwner()); assertFalse(s.hasRetainedWork())
        assertThrows(IllegalStateException::class.java) { s.identity() }
        assertEquals(1,VeilMatrixSourcePublicNative.acquisitionCalls)
    }
    @Test fun wideChildCountCannotTruncateToEmpty() {
        val s=source(); VeilMatrixSourcePublicNative.cleanupReport[4]=1L shl 32
        assertEquals(1L shl 32,s.cleanupInventoryForOwner().children)
        assertTrue(s.hasRetainedWork()); assertTrue(productWorkBlocksOwnerClose(s,null,null,null,null))
        assertThrows(IllegalStateException::class.java) { s.closeForOwner() }
        assertEquals(0,VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun activeAndRustRecordsEachBlockNativeClose() {
        for (i in listOf(2,9)) {
            VeilMatrixSourcePublicNative.reset(); val s=source(); VeilMatrixSourcePublicNative.cleanupReport[i]=1
            assertTrue(s.hasWorkBlockingOwnerClose())
            assertThrows(IllegalStateException::class.java) { s.closeForOwner() }
            assertEquals(0,VeilMatrixSourcePublicNative.closeCalls)
        }
    }
    @Test fun malformedNativeInventoryStaysRefused() {
        for ((i,value) in listOf(0 to 2L,1 to 0L,4 to -1L,5 to (1L shl 32),8 to 1L)) {
            VeilMatrixSourcePublicNative.reset(); val s=source(); VeilMatrixSourcePublicNative.cleanupReport[i]=value
            assertTrue(s.hasRetainedWork()); assertTrue(s.hasWorkBlockingOwnerClose())
            assertThrows(IllegalArgumentException::class.java) { s.closeForOwner() }
            assertTrue(checkNotNull(VeilMatrixSourcePublicNative.cleanupOutput).all { it==0L })
            assertEquals(0,VeilMatrixSourcePublicNative.closeCalls)
        }
    }
    @Test fun negativeFirstCauseAndPhysicalDrainRemainUnknownWithoutSecondClose() {
        val s=source(); VeilMatrixSourcePublicNative.cleanupReport=longArrayOf(0,1,0,1,0,-7,0,0,1,0,1)
        VeilMatrixSourcePublicNative.closeStatus=-7
        assertEquals(-7,s.cleanupInventoryForOwner().firstCause)
        assertTrue(s.hasRetainedWork()); assertFalse(s.hasWorkBlockingOwnerClose())
        val first=assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.closeForOwner() }
        assertSame(first,s.retainedFailure()); assertFalse(s.isClosedForOwner())
        assertEquals(-7,s.cleanupInventoryForOwner().firstCause)
        assertSame(first,assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.closeForOwner() })
        assertEquals(1,VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun failedQueryCannotInterpretZeroBufferAsDrained() {
        val s=source(); VeilMatrixSourcePublicNative.cleanupStatus=16
        assertTrue(s.hasRetainedWork()); val first=s.retainedFailure(); assertNotNull(first)
        assertTrue(s.hasWorkBlockingOwnerClose()); assertSame(first,s.retainedFailure())
        assertThrows(VeilNativeMatrixSource.Refused::class.java) { s.closeForOwner() }
        assertEquals(0,VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun wrongWorkerDoesNotObserveNativeInventory() {
        val s=source(); var failure:Throwable?=null
        val t=Thread { try { s.cleanupInventoryForOwner() } catch(e:Throwable) { failure=e } }
        t.start();t.join(); assertNotNull(failure); assertEquals(0,VeilMatrixSourcePublicNative.cleanupQueries)
        assertNull(s.retainedFailure())
    }
    @Test fun differentSourceBindingCannotReleaseOwner() {
        val a=source(); val b=source()
        val binding=VeilMatrixProductBinding.owned(b,b.originalCourier())
        assertTrue(productWorkBlocksOwnerClose(a,binding,null,null,null))
        assertEquals(0,VeilMatrixSourcePublicNative.closeCalls)
    }
    @Test fun realAttachedOwnerCanCleanAfterCachedDeliveryLosesGrantWithoutRevivingReply() {
        val ports=VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1),false)
        val source=VeilNativeMatrixSource.capture(ports) {}
        val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
        val business=VeilNativeMessageBusiness.owned(ports,binding)
        val coordinator=VeilSocialMessagingCoordinator();coordinator.attach(business)
        val request=VeilSocialMessagingCoordinator.Request.decode(
            """{"callId":1,"epoch":1,"action":"openConversation","accountViewRef":"public-account","viewRevision":"0"}""",
            """{"type":"openConversation","viewRevision":"0","conversationId":"room-a"}""")
        val reply=coordinator.process(request); assertNotNull(reply["result"])
        VeilMatrixSourcePublicNative.deviceCurrentStatus=4
        val first=assertThrows(IllegalStateException::class.java) { coordinator.process(request) }
        assertTrue(coordinator.hasRetainedWork())
        val calls=VeilMatrixSourcePublicNative.deviceQueries
        assertFalse(productWorkBlocksOwnerClose(source,binding,business,coordinator,first))
        assertEquals(calls,VeilMatrixSourcePublicNative.deviceQueries)
        source.closeForOwner()
        assertFalse(productWorkBlocksOwnerClose(source,binding,business,coordinator,first))
        assertSame(first,assertThrows(IllegalStateException::class.java) { coordinator.process(request) })
        assertEquals(1,VeilMatrixSourcePublicNative.closeCalls)
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
}
