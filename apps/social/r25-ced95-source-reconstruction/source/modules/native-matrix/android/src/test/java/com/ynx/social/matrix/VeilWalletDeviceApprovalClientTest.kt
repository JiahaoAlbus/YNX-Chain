package com.ynx.social.matrix

import com.ynxweb4.wallet.deviceapproval.DeviceApprovalResultV1
import com.ynxweb4.wallet.deviceapproval.IDeviceApprovalV1
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.util.concurrent.FutureTask
import org.junit.Assert.*
import org.junit.Test

class VeilWalletDeviceApprovalClientTest {
    private val device = ByteArray(32) { 1 }
    private val pair = ByteArray(32) { 2 }
    private val digest = ByteArray(32) { 3 }

    @Test fun disconnectRecoveryUsesTheOriginalTupleAndNeverSelectsAnotherDispatch() {
        val envelope = ByteBuffer.allocate(111).put(device).put(pair).put(digest)
        for (value in listOf<Byte>(4, 5, 6)) envelope.putInt(1).put(value)
        val prepared = VeilWalletDeviceApprovalClient.Prepared.fromNative(envelope.array())
        val original = prepared.original
        val calls = mutableListOf<String>()
        val service = Proxy.newProxyInstance(
            IDeviceApprovalV1::class.java.classLoader, arrayOf(IDeviceApprovalV1::class.java),
        ) { _, method, args ->
            calls += method.name
            assertArrayEquals(ByteArray(32) { 1 }, args[0] as ByteArray)
            assertArrayEquals(pair, args[1] as ByteArray)
            assertArrayEquals(digest, args[2] as ByteArray)
            null
        } as IDeviceApprovalV1
        device.fill(9)
        original.dispatchOnce(service, prepared)
        original.dispatchOnce(service, prepared)
        original.query(service)
        prepared.close()
        assertEquals(listOf("dispatch", "query"), calls)
        val otherThread = FutureTask {
            runCatching { original.requireOriginalWorker() }.exceptionOrNull()
        }
        Thread(otherThread).start()
        assertTrue(otherThread.get() is IllegalStateException)
    }

    @Test fun missingAndCrossOperationResultsNeverExposeApprovalBytes() {
        val original = VeilWalletDeviceApprovalClient.Original(device, pair, digest)
        val result = DeviceApprovalResultV1().apply {
            deviceOperation = device.copyOf()
            pairOperation = pair.copyOf()
            requestDigest = digest.copyOf()
            status = DeviceApprovalResultV1.NOT_FOUND
        }
        val unknown = VeilWalletDeviceApprovalClient.Result.Unknown
        assertSame(unknown, original.decode(result))
        result.status = DeviceApprovalResultV1.PENDING
        assertSame(VeilWalletDeviceApprovalClient.Result.Pending, original.decode(result))
        result.approvalOriginal = byteArrayOf(7)
        assertSame(unknown, original.decode(result))
        result.status = DeviceApprovalResultV1.APPROVED
        result.policyOriginal = byteArrayOf(8)
        result.requestOriginal = byteArrayOf(9)
        result.pairOperation = ByteArray(32)
        assertSame(unknown, original.decode(result))
        result.pairOperation = pair.copyOf()
        val approval = original.decode(result) as VeilWalletDeviceApprovalClient.Result.Approved
        approval.use { assertArrayEquals(byteArrayOf(7), it.approval) }
        assertArrayEquals(byteArrayOf(0), approval.approval)
        assertArrayEquals(byteArrayOf(0), approval.policy)
        assertArrayEquals(byteArrayOf(0), approval.request)
    }
}
