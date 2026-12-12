package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** Synthetic public transport tests. No Source, device permission or real login. */
class VeilCourierEnrollmentWireTest {
    private val wire = VeilFirstDeviceEnrollmentWire
    private fun fixture(): Pair<VeilFirstDeviceEnrollmentWire.Original, VeilFirstDeviceEnrollmentWire.Prepared> {
        val pair = ByteArray(2657) { 1 }.also { it[0] = 5 }
        val request = VeilFirstDeviceChallengeWire.Request.fromProjection(pair)
        val now = System.currentTimeMillis()
        val challenge = "{\"state\":\"CHALLENGE_ISSUED\",\"deviceAuthorization\":\"REQUIRED\",\"challenge\":" +
            wire.json(linkedMapOf("operation" to request.operation,"nonce" to wire.b64(ByteArray(32) { 7 }),
            "requestDigest" to request.digest,"issuedAtMs" to now.toString(),"expiresMs" to (now+60000).toString())).toString(Charsets.UTF_8) + "}"
        val original = VeilFirstDeviceEnrollmentWire.Original.retained(request, VeilFirstDeviceChallengeWire.Challenge.decode(challenge, request))
        val ctor = VeilFirstDeviceEnrollmentWire.Prepared::class.java.declaredConstructors.first { it.parameterCount == 6 }.also { it.isAccessible = true }
        val prepared = ctor.newInstance(original,1L,"PUBLIC_ID","PUBLIC_DEVICE",byteArrayOf(1),byteArrayOf(2)) as VeilFirstDeviceEnrollmentWire.Prepared
        return original to prepared
    }
    private fun fields(original: VeilFirstDeviceEnrollmentWire.Original): MutableMap<String,String> = linkedMapOf(
        "revision" to "1", "state" to "committed", "operation" to original.operation,
        "identity" to "PUBLIC_ID", "device" to "PUBLIC_DEVICE", "deviceAuthorization" to "REQUIRED",
        "deviceRecords" to wire.b64("{\"version\":1,\"finalOriginal\":\"AQ\",\"currentOriginal\":\"Ag\",\"currentPredecessors\":[],\"independentTerminalOriginal\":\"Aw\",\"checkpointOriginal\":\"BA\"}".toByteArray()))
    private fun parse(f: Map<String,String>, p: Pair<VeilFirstDeviceEnrollmentWire.Original,VeilFirstDeviceEnrollmentWire.Prepared>) =
        wire.observation(wire.json(f).toString(Charsets.UTF_8),p.first,p.second)
    @Test fun optionalCompanionKeepsExactSixOriginalsAndPrivateCopies() {
        val p=fixture();val f=fields(p.first);val originals=parse(f,p).originalRecordsCopy()!!
        f["courierRecord"]=wire.b64("PUBLIC_COURIER".toByteArray());val actual=parse(f,p)
        assertArrayEquals(originals,actual.originalRecordsCopy())
        val copy=actual.courierRecordCopy()!!;copy.fill(0)
        assertEquals("PUBLIC_COURIER",actual.courierRecordCopy()!!.toString(Charsets.UTF_8))
        assertFalse(actual.toString().contains("PUBLIC_COURIER"))
        actual.eraseCourierRecord();assertNull(actual.courierRecordCopy())
    }
    @Test fun unavailableIsAcceptedOnlyWithCommittedOriginalRecords() {
        val p=fixture();val f=fields(p.first);f["courierState"]="unavailable"
        assertNull(parse(f,p).courierRecordCopy())
        for (state in listOf("canceled","prepared")) {
            f["state"]=state;assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
        }
        f["state"]="committed";f.remove("deviceRecords")
        assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
    }
    @Test fun contradictoryUnknownAndUnboundedCompanionsAreRefused() {
        val p=fixture();val f=fields(p.first);f["courierRecord"]=wire.b64(ByteArray(16384) { 1 })
        assertEquals(16384,parse(f,p).courierRecordCopy()!!.size)
        f["courierRecord"]=wire.b64(ByteArray(16385) { 1 })
        assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
        f["courierRecord"]="AQ==";assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
        f["courierRecord"]="AQ";f["courierState"]="unavailable"
        assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
        f.remove("courierRecord");f["courierState"]="ready"
        assertThrows(IllegalArgumentException::class.java) { parse(f,p) }
    }
}
