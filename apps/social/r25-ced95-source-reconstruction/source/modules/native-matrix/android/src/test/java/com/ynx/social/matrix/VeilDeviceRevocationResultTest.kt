package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Test

/** PUBLIC HTTP DATA controls only; no live Source/Root, signer, or device grant. */
class VeilDeviceRevocationResultTest {
    private val original = VeilDeviceRevocationResult.Original("a".repeat(64), "PUBLIC-device", "2", "9007199254740993", "b".repeat(64))
    private val revoke = VeilDeviceRevocationResult.Route.REVOKE
    private val query = VeilDeviceRevocationResult.Route.QUERY_ORIGINAL
    private fun recorded(epoch: String="9007199254740994") = """{"state":"REVOKED_RECORDED","operation":"${original.operation}","device":"PUBLIC-device","epoch":"2","directoryEpoch":"$epoch","bodySHA256":"${original.bodySHA256}","deliveryState":"NOT_CONFIRMED"}"""
    private fun decode(body: String, status: Int=200, route: VeilDeviceRevocationResult.Route=revoke) = VeilDeviceRevocationResult.decode(status,body.toByteArray(),original,route)
    private fun refuses(body: String, status: Int=200, route: VeilDeviceRevocationResult.Route=revoke) {
        try { decode(body,status,route); fail("Bad public result accepted") } catch (_: IllegalArgumentException) {} catch (_: IllegalStateException) {}
    }
    @Test fun recordedDirectoryIsNotFullRevocationOrAuthorityOrRetry() {
        val r=decode(recorded()) as VeilDeviceRevocationResult.Result.Recorded
        assertSame(original,r.original);assertEquals("9007199254740994",r.directoryEpoch)
        assertEquals("NOT_CONFIRMED",r.deliveryState);assertFalse(r.mayResubmit);assertFalse(r.authorityGranted)
    }
    @Test fun originalQueryRequiresExactRecordedDirectoryEpochNotCurrentHead() {
        decode(recorded(),route=query)
        refuses(recorded("9007199254740995"),route=query)
        decode(recorded("9007199254740995"),route=revoke)
        refuses(recorded("9007199254740993"))
    }
    @Test fun allOriginalAssociationFieldsAreChecked() {
        for ((a,b) in listOf(original.operation to "c".repeat(64),"PUBLIC-device" to "OTHER-device","\"epoch\":\"2\"" to "\"epoch\":\"3\"",original.bodySHA256 to "d".repeat(64),"NOT_CONFIRMED" to "CONFIRMED")) refuses(recorded().replace(a,b))
    }
    @Test fun jsonDuplicateDecodedKeysAndExtraFieldsAreRefused() {
        refuses(recorded().replace("{","{\"state\":\"REVOKED_RECORDED\","))
        refuses(recorded().replace("{","{\"st\\u0061te\":\"REVOKED_RECORDED\","))
        refuses(recorded().dropLast(1)+",\"RootGranted\":\"true\"}")
        refuses(recorded()+"{}")
        refuses(recorded().replace("\"epoch\":\"2\"","\"epoch\":2"))
    }
    @Test fun canonicalUnsigned64DoesNotRoundThroughDouble() {
        refuses(recorded("09007199254740994"));refuses(recorded("18446744073709551616"))
        refuses(recorded("9.007199254740994e15"));refuses(recorded("-1"))
        decode(recorded("18446744073709551615"))
    }
    @Test fun http200AndAStateStringCannotManufactureReceipt() {
        refuses("""{"state":"REVOKED_RECORDED"}""")
        refuses(recorded(),status=503)
        refuses("""{"state":"UNKNOWN_RETAIN_ORIGINAL","operation":"${original.operation}"}""",status=200)
    }
    @Test fun refusalsKeepExactOriginalAndNeverOfferAReplacementMutation() {
        for ((state,status) in listOf("UNKNOWN_RETAIN_ORIGINAL" to 503,"ORIGINAL_QUERY_REQUIRED" to 409,"BLOCKED_AUTH" to 403,"BLOCKED_AUTH" to 503,"STALE" to 409)) {
            val r=decode("""{"state":"$state","operation":"${original.operation}"}""",status)
            assertTrue(r is VeilDeviceRevocationResult.Result.Refused);assertSame(original,r.original)
            assertFalse(r.mayResubmit);assertFalse(r.authorityGranted);assertEquals("NOT_CONFIRMED",r.deliveryState)
        }
    }
    @Test fun missingOrForeignOperationNeverSettlesOriginal() {
        val unbound=decode("""{"state":"STALE"}""",409) as VeilDeviceRevocationResult.Result.Refused
        assertFalse(unbound.operationObserved);assertSame(original,unbound.original);assertFalse(unbound.mayResubmit)
        refuses("""{"state":"STALE","operation":"${"e".repeat(64)}"}""",409)
        refuses("""{"state":"ORIGINAL_QUERY_REQUIRED","operation":"${original.operation}","device":"PUBLIC-device"}""",409)
    }
    @Test fun notObservedIsQueryOnlyAndNeverAnAbortOrResendPermission() {
        val body="""{"state":"ORIGINAL_NOT_OBSERVED","operation":"${original.operation}"}"""
        refuses(body,403);val r=decode(body,403,query);assertSame(original,r.original);assertFalse(r.mayResubmit)
    }
    @Test fun earlyProtocolRefusalsWithoutOperationRemainUnsettled() {
        for ((state,status) in listOf("INVALID" to 400,"POST_REQUIRED" to 405,"REQUEST_STOPPED" to 408)) {
            val r=decode("""{"state":"$state"}""",status);assertSame(original,r.original);assertFalse(r.mayResubmit)
            val bound=decode("""{"state":"$state","operation":"${original.operation}"}""",status) as VeilDeviceRevocationResult.Result.Refused
            assertTrue(bound.operationObserved);assertFalse(bound.mayResubmit)
        }
    }
    @Test fun unknownStatesWrongCaseAndInvalidUtf8AreRefused() {
        refuses("""{"state":"SUCCESS"}""")
        refuses(recorded().replace("REVOKED_RECORDED","revoked_recorded"))
        try { VeilDeviceRevocationResult.decode(200,byteArrayOf(0xc0.toByte(),0x80.toByte()),original,revoke);fail("Invalid UTF8 accepted") } catch (_: java.nio.charset.CharacterCodingException) {}
    }
    @Test fun presenterNeverTurnsDirectoryReceiptIntoFullRevocation() {
        val r=decode(recorded())
        for(locale in listOf("en","zh","zh-Hant")) {
            val text=VeilDeviceRevocationPresentation.describe(r,locale)
            assertTrue(text.title.isNotBlank());assertTrue(text.detail.isNotBlank())
            assertFalse(text.title.contains("success",ignoreCase=true));assertFalse(text.title.contains("成功"))
        }
        assertTrue(VeilDeviceRevocationPresentation.describe(r,"en").detail.contains("not confirmed revoked"))
    }
    @Test fun unboundRefusalIsNotPresentedAsTheOutcomeOfOriginal() {
        val r=decode("""{"state":"STALE"}""",409)
        assertEquals("Original outcome is not confirmed",VeilDeviceRevocationPresentation.describe(r,"en").title)
        assertFalse(r.mayResubmit)
    }
    @Test fun everyReceiptFieldIsRequiredAndNullNeverSubstitutesForAnOriginal() {
        val fields=VeilFirstDeviceEnrollmentWire.flat(recorded(),8192)
        for(key in fields.keys) {
            val incomplete=fields.filterKeys { it!=key }.entries.joinToString(",","{","}") { "\"${it.key}\":\"${it.value}\"" }
            refuses(incomplete)
        }
        refuses(recorded().replace("\"operation\":\"${original.operation}\"","\"operation\":null"))
    }
    @Test fun excessiveResponseIsRefusedBeforeParsing() {
        refuses(" ".repeat(8193))
    }

    @Test fun originalBindingRejects129ByteDeviceAndZeroDirectoryEpoch() {
        for ((device,epoch) in listOf("x".repeat(129) to "1", "PUBLIC-device" to "0")) {
            try {
                VeilDeviceRevocationResult.Original(original.operation,device,"2",epoch,original.bodySHA256)
                fail("Invalid original binding accepted")
            } catch (_: IllegalArgumentException) {}
        }
    }
    @Test fun originalBindingAccepts128ByteDeviceAndLargestIncrementableU64() {
        val bound=VeilDeviceRevocationResult.Original(original.operation,"x".repeat(128),"2","18446744073709551614",original.bodySHA256)
        val raw=recorded("18446744073709551615").replace("PUBLIC-device",bound.device).toByteArray()
        val result=VeilDeviceRevocationResult.decode(200,raw,bound,query) as VeilDeviceRevocationResult.Result.Recorded
        assertSame(bound,result.original);assertEquals("18446744073709551615",result.directoryEpoch)
        assertEquals("NOT_CONFIRMED",result.deliveryState);assertFalse(result.mayResubmit);assertFalse(result.authorityGranted)
    }

}
