package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Public wire controls only: reflection builds DTOs, never a Native authority. */
class VeilFirstDeviceStorageWireTest {
    private fun frame(generation: Long = 9007199254740993L, size: Int = 3): ByteArray {
        val out = ByteArray(4116)
        "YNXCSB01".toByteArray(Charsets.US_ASCII).copyInto(out)
        ByteBuffer.wrap(out).order(ByteOrder.BIG_ENDIAN).putLong(8, generation).putInt(16, size)
        if (size in 1..4096) repeat(size) { out[20 + it] = (it + 1).toByte() }
        return out
    }
    private fun reject(body: () -> Unit) {
        try { body(); fail("malformed public DATA accepted") } catch (_: IllegalArgumentException) { }
    }
    private fun prepared(): VeilFirstDeviceEnrollmentWire.Prepared {
        val constructor = VeilFirstDeviceEnrollmentWire.Original::class.java.declaredConstructors.single { it.parameterCount == 3 }
        constructor.isAccessible = true
        val fields = linkedMapOf("operation" to "fd2-public-control", "proposal" to "AQ", "nonce" to "Ag",
            "requestDigest" to "Aw", "issuedAtMs" to "1", "expiresMs" to "2")
        val original = constructor.newInstance(fields, ByteArray(0), null) as VeilFirstDeviceEnrollmentWire.Original
        val c = VeilFirstDeviceEnrollmentWire.Prepared::class.java.declaredConstructors.single { it.parameterCount == 6 }
        c.isAccessible = true
        return c.newInstance(original, 7L, "public-control", "device-control", ByteArray(0), ByteArray(0)) as VeilFirstDeviceEnrollmentWire.Prepared
    }
    private fun response(version: String = "1", operation: String = "fd2-public-control", epoch: String = "1", extra: String = ""): String =
        "{\"version\":$version,\"state\":\"STORAGE_REGISTERED_UNADMITTED\",\"operation\":\"$operation\",\"recordOriginal\":\"AQID\",\"keyEpoch\":\"$epoch\",\"registrationRevision\":\"2\"$extra}\n"
    @Test fun exactOriginalBytesAndLargeGenerationArePreserved() {
        val bytes = frame()
        val association = VeilFirstDeviceStorageWire.Association.decode(bytes)
        bytes.fill(0)
        assertEquals("9007199254740993", association.generation)
        val nonce = ByteArray(32) { 9 }
        val f = VeilFirstDeviceEnrollmentWire.flat(association.body(prepared(), nonce).toString(Charsets.UTF_8), 8192)
        assertEquals(10, f.size)
        assertEquals("AQID", f["storageAssociation"])
        assertEquals("9007199254740993", f["storageGeneration"])
        assertEquals(VeilFirstDeviceEnrollmentWire.b64(nonce), f["sourceNonce"])
        assertEquals("7", f["revision"])
    }
    @Test fun rejectsWrongFrameSizeMagicGenerationLengthAndPadding() {
        for (bytes in listOf(frame().copyOf(4115), frame().also { it[0] = 0 }, frame(0), frame(-1),
            frame(size = 0), frame(size = 4097), frame().also { it[4115] = 1 }))
            reject { VeilFirstDeviceStorageWire.Association.decode(bytes) }
    }
    @Test fun maxPositiveGenerationAndAssociationAreAccepted() {
        assertEquals(Long.MAX_VALUE.toString(), VeilFirstDeviceStorageWire.Association.decode(frame(Long.MAX_VALUE, 4096)).generation)
    }
    @Test fun responseRetainsOpaqueCopyOnly() {
        val result = VeilFirstDeviceStorageWire.Registered.decode(response(), prepared())
        val copy = result.originalCopy(); copy.fill(0)
        assertArrayEquals(byteArrayOf(1, 2, 3), result.originalCopy())
    }
    @Test fun rejectsNonNumericOrChangedVersion() {
        for (v in listOf("\"1\"", "0", "2", "10", "1.0", "true", "null"))
            reject { VeilFirstDeviceStorageWire.Registered.decode(response(version = v), prepared()) }
    }
    @Test fun rejectsWrongOperationAddedOrDuplicateFieldsAndTrailingData() {
        for (text in listOf(response(operation = "other"), response(extra = ",\"root\":\"fake\""),
            response(extra = ",\"keyEpoch\":\"3\""), response() + "{}"))
            reject { VeilFirstDeviceStorageWire.Registered.decode(text, prepared()) }
    }
    @Test fun rejectsNonCanonicalAndOverflowEpoch() {
        for (v in listOf("0", "01", "-1", "1.0", "18446744073709551616"))
            reject { VeilFirstDeviceStorageWire.Registered.decode(response(epoch = v), prepared()) }
    }
    @Test fun existingStringOnlyParserStillRejectsNumbers() {
        reject { VeilFirstDeviceEnrollmentWire.flat("{\"version\":1}", 100) }
        reject { VeilFirstDeviceStorageWire.Registered.decode(response().replace("AQID", "AQID="), prepared()) }
    }
}
