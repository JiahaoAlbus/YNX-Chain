package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** PUBLIC codec controls only. No mocked Source becomes a product authority;
 * no HTTP/Root/signature/install/two-client acceptance is claimed here. */
class VeilInitialPrekeyHttpContractTest {
    @Test fun claimUsesFixedNativeFieldOrderNotJSONObjectOrder() {
        assertEquals("{\"peer\":\"peer\",\"peerDevice\":\"device\",\"route\":\"route\",\"logical\":\"logical\"}",
            String(VeilInitialPrekeyHttp.claimBodyData("peer","device","route","logical"), Charsets.UTF_8))
    }
    @Test fun claimEscapingMatchesJsonWithoutHtmlOrSlashRemarshal() {
        val raw=VeilInitialPrekeyHttp.claimBodyData("a/b","a\"b","c\\d","logical")
        assertEquals("{\"peer\":\"a/b\",\"peerDevice\":\"a\\\"b\",\"route\":\"c\\\\d\",\"logical\":\"logical\"}",String(raw,Charsets.UTF_8))
    }
    @Test fun flatDataRejectsDuplicatesAndUnexpectedFields() {
        for(raw in listOf("{\"version\":1,\"version\":1}","{\"version\":1,\"approved\":1}"))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.flatData(raw.toByteArray(),listOf("version"),128)}
    }
    @Test fun flatDataRejectsNestedAndTrailingInput() {
        for(raw in listOf("{\"version\":{}}","{\"version\":1}false","{\"version\":null}"))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.flatData(raw.toByteArray(),listOf("version"),128)}
    }
    @Test fun nativeCanonicalFlatDataKeepsExactBytesAndOrder() {
        val fields=listOf("version","body");val raw="{\"version\":1,\"body\":\"QQ\"}".toByteArray()
        assertEquals("QQ",VeilInitialPrekeyHttp.flatData(raw,fields,128,true)["body"])
        for(bad in listOf("{\"body\":\"QQ\",\"version\":1}","{ \"version\":1,\"body\":\"QQ\"}","{\"version\":1,\"body\":\"Q\\u0051\"}"))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.flatData(bad.toByteArray(),fields,128,true)}
    }
    @Test fun canonicalBase64UrlRejectsPaddingAlphabetAndOversize() {
        assertArrayEquals(byteArrayOf(65),VeilInitialPrekeyHttp.publicBytes("QQ",1))
        for(bad in listOf("QQ==","QQ+","Q/","", "QUJD"))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.publicBytes(bad,1)}
    }
    @Test fun malformedUtf8AndFrameCannotBecomeReady() {
        assertThrows(Exception::class.java){VeilInitialPrekeyHttp.flatData(byteArrayOf(0x7b,0xc3.toByte(),0x28,0x7d),listOf("version"),128)}
        assertThrows(Exception::class.java){VeilInitialPrekeyHttp.decodeFrameData(byteArrayOf(0,1))}
    }
    private fun observation(state:String,target:String,sha:String?=null,data:String?=null):ByteArray {
        val extras=(if(sha==null)"" else ",\"originalResponseSHA256\":\""+sha+"\"")+
            (if(data==null)"" else ",\"originalResponseData\":\""+data+"\"")
        return ("{\"version\":1,\"state\":\""+state+"\",\"originalRequestSHA256\":\""+target+"\""+extras+"}").toByteArray(Charsets.UTF_8)
    }
    private fun publicSha(raw:ByteArray)=java.security.MessageDigest.getInstance("SHA-256").digest(raw).joinToString(""){"%02x".format(it.toInt()and 255)}
    private fun publicB64(raw:ByteArray)=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(raw)
    @Test fun queryBodyKeepsCanonicalOriginalAndRejectsOtherTargets() {
        val target="7".repeat(64)
        assertEquals("{\"originalRequestSHA256\":\""+target+"\"}",String(VeilInitialPrekeyHttp.authorizationQueryBodyData(target),Charsets.UTF_8))
        for(bad in listOf("0".repeat(64),"A".repeat(64),"7".repeat(63),target+"\n"))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.authorizationQueryBodyData(bad)}
    }
    @Test fun pendingQueryFactsNeverContainAResponseOrPermission() {
        val target="7".repeat(64)
        for(state in listOf("PREKEY_AUTHORIZATION_NOT_OBSERVED","PREKEY_AUTHORIZATION_UNCONFIRMED")){
            val fact=VeilInitialPrekeyHttp.authorizationObservationData(observation(state,target),target)
            assertEquals(state,fact.state);assertEquals(target,fact.originalRequestSha256)
            assertNull(fact.originalResponseSha256);assertNull(fact.responseData())
        }
    }
    @Test fun observedPublicResponseIsDigestBoundAndIndependentlyOwned() {
        val target="7".repeat(64);val data="PUBLIC-CONTROL-DATA-NOT-A-GRANT".toByteArray();val sha=publicSha(data)
        val raw=observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,sha,publicB64(data))
        val fact=VeilInitialPrekeyHttp.authorizationObservationData(raw,target);raw.fill(0)
        assertEquals(sha,fact.originalResponseSha256);assertArrayEquals(data,fact.responseData())
        fact.responseData()!!.fill(0);assertArrayEquals(data,fact.responseData())
    }
    @Test fun maximumOriginalPublicResponseFitsItsExactExpansionBound() {
        val target="7".repeat(64);val data=ByteArray(1048576){(it%251).toByte()}
        val raw=observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,publicSha(data),publicB64(data))
        assertTrue(raw.size<=VeilInitialPrekeyHttp.AUTHORIZATION_QUERY_BYTES)
        assertArrayEquals(data,VeilInitialPrekeyHttp.authorizationObservationData(raw,target).responseData())
        assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.authorizationObservationData(ByteArray(VeilInitialPrekeyHttp.AUTHORIZATION_QUERY_BYTES+1),target)}
    }
    @Test fun queryRejectsWrongOriginalDigestAndUnknownState() {
        val target="7".repeat(64);val data=byteArrayOf(65)
        for(raw in listOf(observation("APPROVED",target),observation("PREKEY_AUTHORIZATION_NOT_OBSERVED","8".repeat(64)),
            observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,"8".repeat(64),publicB64(data))))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.authorizationObservationData(raw,target)}
    }
    @Test fun queryRejectsIncompletePairsAndPayloadOnPendingStates() {
        val target="7".repeat(64);val data=byteArrayOf(65);val sha=publicSha(data);val b64=publicB64(data)
        for(raw in listOf(observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target),
            observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,sha,null),
            observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,null,b64),
            observation("PREKEY_AUTHORIZATION_UNCONFIRMED",target,sha,b64)))
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.authorizationObservationData(raw,target)}
    }
    @Test fun queryRejectsDuplicateExtraMalformedAndNoncanonicalData() {
        val target="7".repeat(64);val good=String(observation("PREKEY_AUTHORIZATION_NOT_OBSERVED",target),Charsets.UTF_8)
        val bad=listOf(good.replace("\"version\":1","\"version\":1,\"version\":1"),good.dropLast(1)+",\"approved\":1}"," "+good,
            String(observation("PREKEY_AUTHORIZATION_RESPONSE_OBSERVED",target,publicSha(byteArrayOf(65)),"QQ=="),Charsets.UTF_8))
        for(raw in bad)assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.authorizationObservationData(raw.toByteArray(),target)}
        assertThrows(Exception::class.java){VeilInitialPrekeyHttp.authorizationObservationData(byteArrayOf(0x7b,0xc3.toByte(),0x28,0x7d),target)}
    }
    @Test fun queryOptionalFieldsDoNotLoosenExistingClosedSchemas() {
        assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.flatData("{\"version\":1,\"originalResponseData\":\"QQ\"}".toByteArray(),listOf("version"),128)}
    }

    @Test fun completedOrUnselectedOriginalNeverStartsAReadSignatureOrRequest() {
        for(phase in listOf("PUBLISHED","SESSION_ESTABLISHED","CLAIMED","SESSION_ATTEMPTED","SELECTED","NATIVE_ATTEMPTED","NATIVE_OBSERVED","AUTHORIZATION_OBSERVED","EFFECT_ATTEMPTED","EFFECT_OBSERVED","arbitrary"))
            assertFalse(phase,VeilInitialPrekeyHttp.authorizationReadEligibleData(phase))
        assertTrue(VeilInitialPrekeyHttp.authorizationReadEligibleData("UNKNOWN"))
        assertTrue(VeilInitialPrekeyHttp.authorizationReadEligibleData("AUTHORIZATION_ATTEMPTED"))
    }

    private val claimLogical="7f387ca5-8225-4c51-8f29-bab65c10835f"
    private fun confirmedPublicClaimRow():org.json.JSONObject {
        val bundle="PUBLIC-CONTROL-ONLY-NOT-A-VALID-SIGNAL-BUNDLE".toByteArray()
        val claim=org.json.JSONObject().put("peer","peer").put("peerDevice","device").put("route","route")
            .put("logical",claimLogical).put("bundle",publicB64(bundle)).put("bundleSHA256",publicSha(bundle))
        val response=org.json.JSONObject(claim.toString()).put("version",1).put("state","PUBLIC_PREKEYS_CLAIMED")
        return org.json.JSONObject().put("version",1).put("account","account").put("operation","claim")
            .put("logical",claimLogical).put("phase","CLAIMED").put("failureRetained",false)
            .put("effectBody",publicB64(VeilInitialPrekeyHttp.claimBodyData("peer","device","route",claimLogical)))
            .put("effect",org.json.JSONObject().put("status",200).put("complete",true).put("bytes",publicB64(response.toString().toByteArray())))
            .put("claim",claim).put("retainedMarker","KEEP-ORIGINAL")
    }
    private fun confirmedData(row:org.json.JSONObject)=VeilInitialPrekeyHttp.confirmedClaimData(row,"account","peer","device","route",claimLogical)
    @Test fun confirmedClaimDataRetainsExactPublicResultWithoutMutationOrAuthority() {
        val row=confirmedPublicClaimRow();val before=row.toString();val claim=confirmedData(row)
        assertEquals(claimLogical,claim.logical);assertEquals("peer",claim.peer);assertEquals("device",claim.peerDevice)
        val bundle=claim.canonicalBundle.copyOf();claim.canonicalBundle.fill(0)
        assertArrayEquals(bundle,confirmedData(row).canonicalBundle);assertEquals(before,row.toString())
        assertEquals("KEEP-ORIGINAL",row.getString("retainedMarker"))
    }
    @Test fun onlyDurablyClaimedNeverSessionAttemptedOrUnknownCanSupplyRecoveryData() {
        for(phase in listOf("SELECTED","NATIVE_ATTEMPTED","NATIVE_OBSERVED","AUTHORIZATION_ATTEMPTED","AUTHORIZATION_OBSERVED","EFFECT_ATTEMPTED","EFFECT_OBSERVED","PUBLISHED","SESSION_ATTEMPTED","SESSION_ESTABLISHED","UNKNOWN")) {
            val row=confirmedPublicClaimRow().put("phase",phase);val original=row.toString()
            assertThrows(IllegalArgumentException::class.java){confirmedData(row)};assertEquals(original,row.toString())
        }
    }
    @Test fun confirmedClaimRejectsFailureAndDifferentAccountOperationOrOriginal() {
        for((key,value)in listOf("failureRetained" to true,"account" to "other","operation" to "publish","logical" to "b5f8e2fc-a930-4c85-a0ab-5d27114404a1","version" to 2)) {
            val row=confirmedPublicClaimRow().put(key,value)
            assertThrows(IllegalArgumentException::class.java){confirmedData(row)}
        }
    }
    @Test fun confirmedClaimRejectsPartialFailedOrOpenReceipt() {
        for(change in listOf<(org.json.JSONObject)->Unit>({it.put("complete",false)},{it.put("status",503)},{it.put("complete","true")},{it.put("status","200")},{it.put("extra",true)},{it.put("bytes","QQ==")})) {
            val row=confirmedPublicClaimRow();change(row.getJSONObject("effect"))
            assertThrows(Exception::class.java){confirmedData(row)}
        }
    }
    @Test fun confirmedClaimRejectsAlteredResponseBindingAndDigest() {
        for((key,value)in listOf("version" to 2,"state" to "APPROVED","peer" to "other","peerDevice" to "other","route" to "other","logical" to "b5f8e2fc-a930-4c85-a0ab-5d27114404a1","bundleSHA256" to "0".repeat(64),"extra" to 1)) {
            val row=confirmedPublicClaimRow();val effect=row.getJSONObject("effect")
            val raw=VeilInitialPrekeyHttp.publicBytes(effect.get("bytes"),32768)
            val changed=org.json.JSONObject(String(raw,Charsets.UTF_8)).put(key,value)
            effect.put("bytes",publicB64(changed.toString().toByteArray()))
            assertThrows(IllegalArgumentException::class.java){confirmedData(row)}
        }
    }
    @Test fun confirmedClaimRequiresSameSavedCopyAndCanonicalEffectBody() {
        for((key,value)in listOf("peer" to "other","peerDevice" to "other","route" to "other","logical" to "other","bundle" to "QQ","bundleSHA256" to "0".repeat(64),"extra" to "other")) {
            val row=confirmedPublicClaimRow();row.getJSONObject("claim").put(key,value)
            assertThrows(IllegalArgumentException::class.java){confirmedData(row)}
        }
        val row=confirmedPublicClaimRow().put("effectBody",publicB64(VeilInitialPrekeyHttp.claimBodyData("other","device","route",claimLogical)))
        assertThrows(IllegalArgumentException::class.java){confirmedData(row)}
    }
    private fun publicIdentityBundle(identity:ByteArray,oneTime:Boolean):ByteArray {
        val bytes=java.io.ByteArrayOutputStream();val out=java.io.DataOutputStream(bytes)
        fun field(value:ByteArray){out.writeShort(value.size);out.write(value)}
        out.write("YNXPKB1\u0000".toByteArray(Charsets.UTF_8));out.writeInt(1);out.writeInt(1);out.writeByte(if(oneTime)1 else 0)
        if(oneTime){out.writeInt(1);field(byteArrayOf(5)+ByteArray(32){1})}
        out.writeInt(1);field(byteArrayOf(5)+ByteArray(32){2});field(ByteArray(64){3});field(identity)
        out.writeInt(1);field(ByteArray(32){4});field(ByteArray(64){5});out.flush();return bytes.toByteArray()
    }
    @Test fun confirmedRecoveryRequiresSameCurrentOwnPublicIdentityNotAnotherDevice() {
        val identity=byteArrayOf(5)+ByteArray(32){7};val other=byteArrayOf(5)+ByteArray(32){8}
        for(oneTime in listOf(false,true)) {
            val bundle=publicIdentityBundle(identity,oneTime)
            VeilInitialPrekeyHttp.requireSameClassicIdentityData(bundle,identity)
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.requireSameClassicIdentityData(bundle,other)}
            assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.requireSameClassicIdentityData(bundle+byteArrayOf(0),identity)}
        }
        assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.requireSameClassicIdentityData(ByteArray(17),identity)}
        assertThrows(IllegalArgumentException::class.java){VeilInitialPrekeyHttp.requireSameClassicIdentityData(publicIdentityBundle(identity,false),identity.copyOf(32))}
    }

}
