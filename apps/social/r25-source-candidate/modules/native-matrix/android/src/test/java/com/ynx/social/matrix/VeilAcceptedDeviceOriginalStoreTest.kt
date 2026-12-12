package com.ynx.social.matrix

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

/** Actual production store with host file IO. These are PUBLIC DATA fixtures,
 * not valid Source proofs; no Native call, grant, device or ratchet is created.
 * The Android OS adapter and Native restore still require installed-client QA. */
class VeilAcceptedDeviceOriginalStoreTest {
    private open class HostPlatform : VeilAcceptedDeviceOriginalStore.Platform {
        val publications = AtomicInteger()
        var failPublish: Throwable? = null
        var failAfterPublish: Throwable? = null
        override fun chmod(file: File, mode: Int) { /* Not Android permission evidence. */ }
        override fun syncDirectory(directory: File) { /* Not power-loss evidence. */ }
        override fun publishFirst(staged: File, committed: File) {
            publications.incrementAndGet(); failPublish?.let { throw it }
            Files.createLink(committed.toPath(), staged.toPath()); failAfterPublish?.let { throw it }
        }
    }
    private class Case(val base: File, val platform: HostPlatform = HostPlatform()) {
        fun store(pkg: String = "com.ynx.social.m1qa") = VeilAcceptedDeviceOriginalStore(base.canonicalFile, pkg, platform)
        val root get() = File(base, "social-accepted-device-original-v1")
        val committed get() = File(root, "device.original")
        val staged get() = File(root, "device.original.new")
    }
    private fun fresh() = Case(Files.createTempDirectory("ynx-public-device-original-").toFile())
    private fun original() = "{\"version\":1,\"finalOriginal\":\"AQ\",\"currentOriginal\":\"Ag\",\"currentPredecessors\":[\"Aw\"],\"independentTerminalOriginal\":\"BA\",\"checkpointOriginal\":\"BQ\"}".toByteArray()
    private fun rejected(body: () -> Unit): Throwable {
        try { body() } catch (failure: Throwable) { return failure }
        throw AssertionError("Expected refusal, not success")
    }
    @Test fun absentReadDoesNotInitializeOrGrant() {
        val c = fresh(); assertNull(c.store().read()); assertFalse(c.root.exists()); assertEquals(0, c.platform.publications.get())
    }
    @Test fun exactFiveOriginalsAndOperationSurviveColdNewStore() {
        val c = fresh(); val bytes = original(); c.store().retainAccepted("operation-original-1", bytes)
        val cold = checkNotNull(c.store().read())
        try { assertEquals("operation-original-1", cold.operation); assertArrayEquals(bytes, cold.originalCopy()) } finally { cold.erase() }
        assertTrue(c.staged.isFile); assertEquals(1, c.platform.publications.get())
    }
    @Test fun callerMutationCannotChangeSavedOriginal() {
        val c = fresh(); val bytes = original(); val expected = bytes.copyOf(); c.store().retainAccepted("op-1", bytes); bytes.fill(0)
        val cold = checkNotNull(c.store().read()); try { assertArrayEquals(expected, cold.originalCopy()) } finally { cold.erase() }
    }
    @Test fun returnedCopyCannotChangeNextRead() {
        val c = fresh(); val bytes = original(); c.store().retainAccepted("op-1", bytes)
        val first = checkNotNull(c.store().read()); first.originalCopy().fill(0); first.erase()
        val second = checkNotNull(c.store().read()); try { assertArrayEquals(bytes, second.originalCopy()) } finally { second.erase() }
    }
    @Test fun identicalDuplicateDoesNotRepublishOrModifySuccess() {
        val c = fresh(); val bytes = original(); c.store().retainAccepted("op-1", bytes)
        val saved = c.committed.readBytes(); val stamp = c.committed.lastModified(); c.store().retainAccepted("op-1", bytes.copyOf())
        assertArrayEquals(saved, c.committed.readBytes()); assertEquals(stamp, c.committed.lastModified()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun changedOperationRejectsAndPreservesOriginal() {
        val c = fresh(); val bytes = original(); c.store().retainAccepted("op-1", bytes); val saved = c.committed.readBytes()
        assertTrue(rejected { c.store().retainAccepted("op-2", bytes) }.message.orEmpty().contains("DIFFERENT_RETAINED"))
        assertArrayEquals(saved, c.committed.readBytes()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun changedRawBytesRejectAndPreserveOriginal() {
        val c = fresh(); c.store().retainAccepted("op-1", original()); val saved = c.committed.readBytes()
        rejected { c.store().retainAccepted("op-1", "not-the-original".toByteArray()) }
        assertArrayEquals(saved, c.committed.readBytes()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun invalidSizeAndOperationHaveNoWriteEffect() {
        val c = fresh(); rejected { c.store().retainAccepted("op-1", ByteArray(0)) }
        rejected { c.store().retainAccepted("op-1", ByteArray(VeilAcceptedDeviceOriginalStore.RAW_LIMIT + 1)) }
        rejected { c.store().retainAccepted("bad\noperation", original()) }
        assertFalse(c.root.exists()); assertEquals(0, c.platform.publications.get())
    }
    @Test fun exactJniUpperBoundSurvivesAsOpaqueDataNotProof() {
        val c = fresh(); val bytes = ByteArray(VeilAcceptedDeviceOriginalStore.RAW_LIMIT) { (it % 251).toByte() }
        c.store().retainAccepted("bound-only-not-native-proof", bytes)
        val observed = checkNotNull(c.store().read()); try { assertArrayEquals(bytes, observed.originalCopy()) } finally { observed.erase() }
    }
    @Test fun partialFirstWriteStaysUnknownAndNeverTruncates() {
        val c = fresh(); assertTrue(c.root.mkdir()); c.staged.writeBytes(byteArrayOf(1, 2, 3)); val retained = c.staged.readBytes()
        assertTrue(rejected { c.store().read() }.message.orEmpty().contains("PERSISTENCE_UNKNOWN"))
        rejected { c.store().retainAccepted("op-1", original()) }
        assertArrayEquals(retained, c.staged.readBytes()); assertFalse(c.committed.exists()); assertEquals(0, c.platform.publications.get())
    }
    @Test fun publishFailureRetainsFirstCauseAndOriginalAttempt() {
        val c = fresh(); val first = IOException("injected-publication-failure"); c.platform.failPublish = first
        assertSame(first, rejected { c.store().retainAccepted("op-1", original()) })
        val staged = c.staged.readBytes(); assertTrue(staged.isNotEmpty()); assertFalse(c.committed.exists()); c.platform.failPublish = null
        rejected { c.store().retainAccepted("op-1", original()) }
        assertArrayEquals(staged, c.staged.readBytes()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun unknownAfterPublishKeepsBothAndReadOnlyReconcilesData() {
        val c = fresh(); val first = IOException("injected-after-link"); c.platform.failAfterPublish = first; val bytes = original()
        assertSame(first, rejected { c.store().retainAccepted("op-1", bytes) })
        assertTrue(c.committed.isFile); assertTrue(c.staged.isFile)
        val observed = checkNotNull(c.store().read()); try { assertArrayEquals(bytes, observed.originalCopy()) } finally { observed.erase() }
        assertEquals(1, c.platform.publications.get()) // Read never replays Native or republish.
    }
    @Test fun unexpectedBackupPreservesAllBytesAndRefusesObservation() {
        val c = fresh(); c.store().retainAccepted("op-1", original()); val saved = c.committed.readBytes()
        val backup = File(c.root, "device.original.bak"); backup.writeBytes(byteArrayOf(9))
        rejected { c.store().read() }; rejected { c.store().retainAccepted("op-1", original()) }
        assertArrayEquals(saved, c.committed.readBytes()); assertArrayEquals(byteArrayOf(9), backup.readBytes())
    }
    @Test fun corruptDataIsNotAbsenceOrPermission() {
        val c = fresh(); c.store().retainAccepted("op-1", original()); val bad = c.committed.readBytes()
        bad[bad.lastIndex] = (bad.last().toInt() xor 1).toByte(); c.committed.writeBytes(bad)
        assertTrue(rejected { c.store().read() }.message.orEmpty().contains("INTEGRITY_UNKNOWN"))
        assertArrayEquals(bad, c.committed.readBytes()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun foreignPackageCannotConsumeOrReplaceData() {
        val c = fresh(); c.store().retainAccepted("op-1", original()); val saved = c.committed.readBytes()
        rejected { c.store("com.ynx.social").read() }; rejected { c.store("com.ynx.social").retainAccepted("op-1", original()) }
        assertArrayEquals(saved, c.committed.readBytes()); assertEquals(1, c.platform.publications.get())
    }
    @Test fun oversizedDiskRecordIsBoundedAndPreserved() {
        val c = fresh(); assertTrue(c.root.mkdir()); c.committed.writeBytes(ByteArray(VeilAcceptedDeviceOriginalStore.RAW_LIMIT + 1025))
        rejected { c.store().read() }; assertEquals((VeilAcceptedDeviceOriginalStore.RAW_LIMIT + 1025).toLong(), c.committed.length())
    }
    @Test fun symlinkedRootCannotTouchForeignData() {
        val c = fresh(); val other = Files.createTempDirectory("ynx-public-device-foreign-"); Files.createSymbolicLink(c.root.toPath(), other)
        rejected { c.store().retainAccepted("op-1", original()) }; assertEquals(0, other.toFile().listFiles()!!.size)
    }
    @Test fun competingWriterCannotReplaceOriginalOrLeakLock() {
        val base = Files.createTempDirectory("ynx-public-device-contention-").toFile(); val entered = CountDownLatch(1); val release = CountDownLatch(1)
        val platform = object : HostPlatform() {
            override fun publishFirst(staged: File, committed: File) {
                entered.countDown(); check(release.await(5, TimeUnit.SECONDS)); super.publishFirst(staged, committed)
            }
        }
        val c = Case(base, platform); var firstFailure: Throwable? = null
        val worker = Thread { try { c.store().retainAccepted("first", original()) } catch (failure: Throwable) { firstFailure = failure } }
        worker.start(); check(entered.await(5, TimeUnit.SECONDS))
        try { rejected { c.store().retainAccepted("second", original()) } } finally { release.countDown() }
        worker.join(5000); assertFalse(worker.isAlive); assertNull(firstFailure)
        val observed = checkNotNull(c.store().read()); try { assertEquals("first", observed.operation) } finally { observed.erase() }
        assertEquals(1, platform.publications.get())
    }
}
