package com.ynx.social.matrix

import android.content.Context
import android.content.ContextWrapper
import java.io.File
import java.nio.file.Files
import java.util.ArrayDeque
import org.junit.Assert.*
import org.junit.Test

/** Queue lifecycle only. Execute the real owner constructor with a PUBLIC
 * path-only Context fixture, but never call open() or start its worker. Normal
 * Android JVM tests provide the existing mockable SDK constructor surface.
 * There is no Native owner, key, account, grant or initialized coordinator.
 * Actual dispatch/receipt/execute methods and their assertions stay unchanged. */
class VeilCourierWorkerCustodyTest {
    private fun field(name: String) = VeilCryptoEngineOwner::class.java.getDeclaredField(name).also { it.isAccessible = true }
    private class PublicContext(private val directory: File) : ContextWrapper(null) {
        override fun getApplicationContext(): Context = this
        override fun getNoBackupFilesDir(): File = directory
        override fun getPackageName(): String = "com.ynx.social.m1qa"
    }
    private fun owner(): VeilCryptoEngineOwner {
        val directory = Files.createTempDirectory("ynx-courier-public-context-").toFile().canonicalFile
        // Supported reflection calls the real private constructor; it does not
        // allocate an uninitialized instance or synthesize LOCAL_PENDING.
        val constructor = VeilCryptoEngineOwner::class.java.getDeclaredConstructor(Context::class.java)
            .also { it.isAccessible = true }
        val owner = constructor.newInstance(PublicContext(directory))
        val worker = field("worker").get(owner) as Thread
        assertEquals(Thread.State.NEW, worker.state)
        assertFalse(worker.isAlive)
        assertFalse(owner.initialized().done())
        assertEquals(VeilCryptoEngineOwner.State.STARTING, owner.read().state)
        assertEquals(VeilCryptoEngineOwner.NativeBoundary.REQUIRED, owner.read().nativeBoundary)
        return owner
    }
    private fun dispatch(owner: VeilCryptoEngineOwner, bytes: ByteArray, action: (VeilCryptoEngineOwner.PendingScope) -> Unit): VeilCryptoEngineOwner.Receipt<*> {
        val method = VeilCryptoEngineOwner::class.java.declaredMethods.single { it.name == "dispatchOwnedBytes" }.also { it.isAccessible = true }
        return method.invoke(owner, null, bytes, action) as VeilCryptoEngineOwner.Receipt<*>
    }
    private fun execute(owner: VeilCryptoEngineOwner) {
        val queue = field("queue").get(owner) as ArrayDeque<*>
        val work = queue.removeFirst()
        val method = VeilCryptoEngineOwner::class.java.declaredMethods.single { it.name == "executeWork" }.also { it.isAccessible = true }
        method.invoke(owner, work)
    }
    @Test fun interruptedWaiterCannotEraseStillQueuedPrivateOriginal() {
        val owner = owner(); val bytes = "PUBLIC_CREDENTIAL".toByteArray()
        val receipt = dispatch(owner, bytes) { assertEquals("PUBLIC_CREDENTIAL", bytes.toString(Charsets.UTF_8)) }
        Thread.currentThread().interrupt()
        try { assertThrows(InterruptedException::class.java) { receipt.await(1) } }
        finally { Thread.interrupted() }
        assertFalse(receipt.done())
        assertEquals("PUBLIC_CREDENTIAL", bytes.toString(Charsets.UTF_8))
        execute(owner)
        assertTrue(receipt.done()); assertTrue(bytes.all { it == 0.toByte() })
        assertEquals(Unit, receipt.await(1))
    }
    @Test fun rejectedQueueErasesItsPrivateCopyWithoutRunningAction() {
        val owner = owner(); field("closeRequested").setBoolean(owner, true)
        val bytes = byteArrayOf(7); var ran = false
        assertThrows(java.lang.reflect.InvocationTargetException::class.java) { dispatch(owner, bytes) { ran = true } }
        assertFalse(ran); assertTrue(bytes.all { it == 0.toByte() })
    }
    @Test fun failedWorkerErasesPrivateBytesBeforePublishingSameFailure() {
        val owner = owner(); val bytes = byteArrayOf(7); val first = IllegalStateException("PUBLIC_CAUSE")
        val receipt = dispatch(owner, bytes) { throw first }
        execute(owner)
        assertTrue(bytes.all { it == 0.toByte() })
        assertSame(first, assertThrows(IllegalStateException::class.java) { receipt.await(1) })
    }
}
