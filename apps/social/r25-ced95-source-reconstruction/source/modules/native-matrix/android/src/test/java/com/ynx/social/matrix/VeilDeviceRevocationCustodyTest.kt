package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

class VeilDeviceRevocationCustodyTest {
    private fun row(gen: String = "9007199254740993", epoch: String = "4",
                    root: String = "b".repeat(64)) = listOf("1", "PUBLIC-A", "desk", gen, epoch,
        "0", "a".repeat(64), root).joinToString("\n").toByteArray()

    @Test fun privateRowRoundTripCannotBecomeAReview() {
        val raw = row()
        val observed = VeilDeviceRevocationCustody.Actor.decode(raw)
        raw.fill(0)
        assertEquals("desk", observed.device)
        assertEquals(9007199254740993uL, observed.generation)
        assertTrue(observed.same(VeilDeviceRevocationCustody.Actor.decode(row())))
        assertFalse(observed.same(VeilDeviceRevocationCustody.Actor.decode(row(epoch = "5"))))
        assertFalse(observed.same(VeilDeviceRevocationCustody.Actor.decode(row(root = "c".repeat(64)))))
        val loan: VeilDeviceReviewSource.Borrow = observed
        assertFalse(loan is VeilDeviceReviewSource.Held)
        assertTrue(VeilDeviceReviewSource.Inspectable::class.java.isAssignableFrom(VeilNativeMatrixSource::class.java))
    }

    @Test fun invalidCounterDigestVersionOrTrailingFieldsCannotDescribeTheOriginal() {
        val invalid = listOf(row("0"), row("+1"), row("01"), row("18446744073709551616"),
            row(epoch = "18446744073709551615"), row(root = "0".repeat(64)), row(root = "Z".repeat(64)),
            row() + 10.toByte(), row().also { it[0] = 50 }, row().also { it[3] = 0 })
        for (raw in invalid) {
            assertTrue(runCatching { VeilDeviceRevocationCustody.Actor.decode(raw) }.isFailure)
        }
    }
}
