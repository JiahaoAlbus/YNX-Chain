package com.ynx.social.matrix

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.atomic.AtomicReference
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

/** Actual NIO journal/lock/reopen tests. PUBLIC local bookkeeping only: no
 * Native key creation, system authentication, Source or device grant is mocked. */
class VeilPreparedLocalIntentResumeTest {
    private val stores = ArrayList<VeilDeviceEnrollmentPendingStore>()
    private fun directory(): Path {
        val parent = Path.of(checkNotNull(System.getProperty("ynx.test.prepared.root") ?: System.getProperty("java.io.tmpdir")))
        Files.createDirectories(parent)
        return Files.createTempDirectory(parent, "public-local-intent-",
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------"))).resolve("store")
    }
    private fun open(path: Path): VeilDeviceEnrollmentPendingStore {
        val constructor = VeilDeviceEnrollmentPendingStore::class.java.getDeclaredConstructor(Path::class.java)
        constructor.isAccessible = true
        return constructor.newInstance(path).also { stores.add(it) }
    }
    private fun prepared(path: Path): VeilLocalGenesisProducer.Record {
        val first = open(path)
        val record = VeilLocalGenesisProducer(first).prepare("installation-local-v1", 1, emptyList()).record
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.READY, first.status())
        first.close()
        return record
    }
    @After fun closeOwnedStores() { for (store in stores.asReversed()) store.close() }

    @Test fun preparedRecordResumesWithoutWritingJournalOrChangingAssociation() {
        val path = directory(); val before = prepared(path)
        val bytes = Files.readAllBytes(path.resolve("pending-v1.bin"))
        val reopened = open(path)
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, reopened.status())
        val producer = VeilLocalGenesisProducer(reopened)
        val original = producer.resumePrepared("installation-local-v1")
        assertEquals(before, original.record)
        assertArrayEquals(before.association(), original.record.association())
        assertNull(original.record.nativeIds)
        assertEquals(VeilLocalGenesisProducer.Phase.PREPARED, original.record.phase)
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.READY, reopened.status())
        assertArrayEquals(bytes, Files.readAllBytes(path.resolve("pending-v1.bin")))
        assertSame(original, producer.prepare("installation-local-v1", 1, emptyList()))
        producer.revalidate(original)
    }
    @Test fun repeatedNormalPrepareObservesSameResumedOriginal() {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened)
        val original = producer.resumePrepared("installation-local-v1")
        repeat(3) { assertSame(original, producer.prepare("installation-local-v1", 1, emptyList())) }
        assertSame(original, producer.getOriginal("installation-local-v1"))
    }
    @Test fun duplicateResumeRejectsWithoutPoisoningSuccessfulOriginal() {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened)
        val original = producer.resumePrepared("installation-local-v1")
        assertThrows(IllegalStateException::class.java) { producer.resumePrepared("installation-local-v1") }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.READY, reopened.status())
        assertSame(original, producer.prepare("installation-local-v1", 1, emptyList()))
        producer.revalidate(original)
    }
    @Test fun anotherProducerCannotReplaceSuccessfulResumedOriginal() {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened)
        val original = producer.resumePrepared("installation-local-v1")
        assertThrows(IllegalStateException::class.java) {
            VeilLocalGenesisProducer(reopened).resumePrepared("installation-local-v1")
        }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.READY, reopened.status())
        assertSame(original, producer.getOriginal("installation-local-v1"))
    }
    @Test fun wrongSlotDoesNotConsumeValidUnsubmittedSetup() {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened)
        assertThrows(IllegalStateException::class.java) { producer.resumePrepared("other-installation") }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, reopened.status())
        assertEquals("installation-local-v1", producer.resumePrepared("installation-local-v1").record.slot)
    }
    private fun submittedRecord(withIds: Boolean) {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened)
        val record = producer.resumePrepared("installation-local-v1").record
        val submitted = record.copy(phase = VeilLocalGenesisProducer.Phase.SUBMITTED)
        assertTrue(reopened.replaceLocalIntent(1, emptyList(), submitted))
        if (withIds) assertTrue(reopened.replaceLocalIntent(1, emptyList(), submitted.copy(
            nativeIds = VeilLocalGenesisProducer.NativeIds(ByteArray(32) { (it + 1).toByte() }))))
        reopened.close()
        val third = open(path); val bytes = Files.readAllBytes(path.resolve("pending-v1.bin"))
        assertThrows(IllegalStateException::class.java) {
            VeilLocalGenesisProducer(third).resumePrepared("installation-local-v1")
        }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, third.status())
        assertArrayEquals(bytes, Files.readAllBytes(path.resolve("pending-v1.bin")))
    }
    @Test fun submittedWithoutNativeIdsNeverReturnsToFreshSetup() = submittedRecord(false)
    @Test fun submittedWithPublicNativeIdsNeverReturnsToFreshSetup() = submittedRecord(true)
    @Test fun incompleteMarkerRemainsUnknownAndIsNotRemoved() {
        val path = directory(); prepared(path)
        Files.write(path.resolve("pending-v1.prepare"), "PUBLIC-INCOMPLETE".toByteArray(Charsets.US_ASCII))
        val reopened = open(path)
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.UNKNOWN, reopened.status())
        assertThrows(IllegalStateException::class.java) {
            VeilLocalGenesisProducer(reopened).resumePrepared("installation-local-v1")
        }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.UNKNOWN, reopened.status())
        assertEquals("PUBLIC-INCOMPLETE", String(Files.readAllBytes(path.resolve("pending-v1.prepare")), Charsets.US_ASCII))
    }
    @Test fun changedJournalRetainsOriginalAndUnknownFailure() {
        val path = directory(); prepared(path); val reopened = open(path)
        val record = reopened.localIntentRecord(); val journal = path.resolve("pending-v1.bin")
        val changed = Files.readAllBytes(journal); changed[changed.lastIndex] = (changed.last().toInt() xor 1).toByte()
        Files.write(journal, changed)
        val producer = VeilLocalGenesisProducer(reopened)
        val first = assertThrows(IllegalStateException::class.java) { producer.resumePrepared("installation-local-v1") }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.UNKNOWN, reopened.status())
        assertSame(record, reopened.localIntentRecord())
        assertSame(first, assertThrows(IllegalStateException::class.java) { producer.resumePrepared("installation-local-v1") })
    }
    @Test fun sameBytesAtReplacedInodeDoNotResume() {
        val path = directory(); prepared(path); val reopened = open(path)
        val record = reopened.localIntentRecord(); val journal = path.resolve("pending-v1.bin")
        val replacement = path.resolve("public-replacement.bin")
        Files.createFile(replacement, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))
        Files.write(replacement, Files.readAllBytes(journal))
        Files.move(replacement, journal, ATOMIC_MOVE, REPLACE_EXISTING)
        assertThrows(IllegalStateException::class.java) {
            VeilLocalGenesisProducer(reopened).resumePrepared("installation-local-v1")
        }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.UNKNOWN, reopened.status())
        assertSame(record, reopened.localIntentRecord())
    }
    @Test fun wrongWorkerRejectionLeavesOwnerAbleToResume() {
        val path = directory(); prepared(path); val reopened = open(path)
        val producer = VeilLocalGenesisProducer(reopened); val rejected = AtomicReference<Throwable?>()
        val thread = Thread { try { producer.resumePrepared("installation-local-v1") } catch (failure: Throwable) { rejected.set(failure) } }
        thread.start(); thread.join(5000)
        assertFalse(thread.isAlive); assertTrue(rejected.get() is IllegalStateException)
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, reopened.status())
        assertEquals("installation-local-v1", producer.resumePrepared("installation-local-v1").record.slot)
    }
    @Test fun equalButDifferentPublicRecordCannotReconcileStore() {
        val path = directory(); prepared(path); val reopened = open(path)
        val original = checkNotNull(reopened.localIntentRecord())
        assertThrows(IllegalStateException::class.java) { reopened.resumePreparedLocalIntent(original.copy()) }
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.RECONCILIATION_REQUIRED, reopened.status())
        assertSame(original, VeilLocalGenesisProducer(reopened).resumePrepared("installation-local-v1").record)
    }
    @Test fun normalCoordinatorUsesSameResumedLocalOriginal() {
        val path = directory(); prepared(path); val reopened = open(path)
        val coordinator = VeilDeviceEnrollmentCoordinator(elapsedMillis = { 0L }, pendingStore = reopened)
        val original = coordinator.resumePreparedLocalGenesis("installation-local-v1")
        assertSame(original, coordinator.prepareLocalGenesis("installation-local-v1"))
        coordinator.revalidateLocalGenesis(original)
        assertEquals(0, reopened.recoveredCount())
        assertEquals(VeilDeviceEnrollmentPendingStore.Status.READY, coordinator.durableStatus())
    }
    @Test fun preparedObservationDoesNotFlushDirtyJournal() {
        val path = directory(); prepared(path); val reopened = open(path)
        val coordinator = VeilDeviceEnrollmentCoordinator(elapsedMillis = { 0L }, pendingStore = reopened)
        val original = coordinator.resumePreparedLocalGenesis("installation-local-v1")
        val before = Files.readAllBytes(path.resolve("pending-v1.bin"))
        coordinator.observePreparedLocalGenesis(original)
        assertArrayEquals(before, Files.readAllBytes(path.resolve("pending-v1.bin")))
        val dirty = coordinator.javaClass.getDeclaredField("dirty"); dirty.isAccessible = true; dirty.setBoolean(coordinator, true)
        assertThrows(IllegalStateException::class.java) { coordinator.observePreparedLocalGenesis(original) }
        assertArrayEquals(before, Files.readAllBytes(path.resolve("pending-v1.bin")))
        dirty.setBoolean(coordinator, false)
        coordinator.observePreparedLocalGenesis(original)
    }
}
