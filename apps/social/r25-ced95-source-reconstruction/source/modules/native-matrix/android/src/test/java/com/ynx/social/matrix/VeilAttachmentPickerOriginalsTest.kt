package com.ynx.social.matrix

import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

/** Actual Kotlin protected-store adapter and PUBLIC JNI fixture only. No OS
 * picker, real Source grant, Android process death, or production authority. */
class VeilAttachmentPickerOriginalsTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    private val first="e34107ba-47f3-4788-9a82-8d030c29238c"
    private val next="7f242896-c508-4ca8-9671-18049718472f"
    @Before fun reset()=VeilMatrixSourcePublicNative.reset()
    private fun source():VeilNativeMatrixSource {
        val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),false)
        return VeilNativeMatrixSource.capture(ports) {}
    }
    private fun opened():VeilNativeMatrixSource {
        val value=source();VeilMatrixProductBinding.owned(value,value.originalCourier())
            .openConversation(mapOf("viewRevision" to "0","conversationId" to "room-a"))
        // PUBLIC fixture simulates a previously initialized journal; not a production freshness proof.
        value.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentPickerOriginals",org.json.JSONArray());records.state(state)
        };return value
    }
    private fun begin(value:VeilNativeMatrixSource,id:String)=value.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
        VeilAttachmentPickerOriginals.begin(it,"public-account","room-a","1",1,id)
    }
    private fun unresolved(value:VeilNativeMatrixSource)=value.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) {
        VeilAttachmentPickerOriginals.unresolved(it,"public-account","room-a")
    }
    @Test fun enteredIsReobservedFromProtectedRowsByRebuiltCaller() {
        val s=opened();begin(s,first);assertEquals(listOf(first),unresolved(source()))
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun selectedRemainsUnresolvedUntilSameOriginalAcknowledged() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",first,"ENTERED","SELECTED")
        }
        assertEquals(listOf(first),unresolved(s))
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.acknowledgeIfPresent(it,"public-account","room-a",first)
        }
        assertTrue(unresolved(s).isEmpty());begin(s,next);assertEquals(listOf(next),unresolved(s))
    }
    @Test fun cancelledOriginalDoesNotEraseItsRecordAndNewChoiceCanBegin() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",first,"ENTERED","CANCELLED")
        }
        assertTrue(unresolved(s).isEmpty());begin(s,next);assertEquals(listOf(next),unresolved(s))
        assertTrue(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(first) })
    }
    @Test fun failedBeginRetainsFirstAndDoesNotStartAnotherWrite() {
        val s=opened();VeilMatrixSourcePublicNative.finishStatus=16
        val failure=assertThrows(VeilNativeMatrixSource.Refused::class.java) { begin(s,first) }
        assertSame(failure,s.retainedFailure());val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        val again=assertThrows(VeilNativeMatrixSource.Refused::class.java) { begin(s,next) }
        assertSame(failure,again);assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts)
    }
    @Test fun explicitCancelBeforeDraftBindingPreservesOriginalAndAllowsNewChoice() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentSelectionLifecycle.register(records,"public-account",first,96)
            VeilAttachmentPickerOriginals.transition(records,"public-account","room-a",first,"ENTERED","SELECTED")
            records.history(VeilAttachmentSelectionLifecycle.key(first,"meta"),org.json.JSONObject().put("version",1).put("id",first)
                .put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED"))
        }
        val binding=VeilMatrixProductBinding.owned(s,s.originalCourier())
        val ctx=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "saveDraft","accountViewRef" to "public-account","viewRevision" to "1")
        val cmd=mapOf<String,Any?>("type" to "saveDraft","viewRevision" to "1","conversationId" to "room-a","draftRevision" to "0","body" to "caption","replyToMessageId" to null,"cancelAttachmentReference" to first)
        assertEquals("stored",binding.saveProtectedDraft(cmd,ctx)["completion"]);assertTrue(unresolved(s).isEmpty())
        assertTrue(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(first) });begin(s,next)
    }

    @Test fun selectedUnacknowledgedOriginalRefusesAnotherPickerInSameRoom() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",first,"ENTERED","SELECTED")
        }
        assertThrows(IllegalArgumentException::class.java) { begin(s,next) }
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun malformedIndexRefusesBeginAndPreservesOriginalState() {
        val s=opened();s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentPickerOriginals","corrupt");records.state(state)
        }
        val before=VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
        assertThrows(org.json.JSONException::class.java) { begin(s,first) }
        assertArrayEquals(before.getValue("1:normal-product-v1"),VeilMatrixSourcePublicNative.rows.getValue("1:normal-product-v1"))
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun malformedIndexRefusesMessageAdmissionBeforePrepare() {
        val s=opened();s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentPickerOriginals",org.json.JSONObject());records.state(state)
        }
        val b=VeilMatrixProductBinding.owned(s,s.originalCourier())
        assertThrows(org.json.JSONException::class.java) { b.validate(mapOf("type" to "sendMessage","conversationId" to "room-a","body" to "hello","replyToMessageId" to null)) }
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun terminalIndexCompactionKeepsEveryOriginalAndAllowsMoreThanCapacity() {
        val s=opened();val all=(0 until 260).map { "00000000-0000-4000-8000-%012x".format(it) }
        for (id in all) {
            begin(s,id)
            s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
                VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",id,"ENTERED","CANCELLED")
            }
        }
        assertTrue(unresolved(s).isEmpty())
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { records ->
            all.forEach { id -> assertEquals("CANCELLED",checkNotNull(records.history("attachment-picker-v1:$id")).getString("phase")) }
            assertTrue(checkNotNull(records.state()).getJSONArray("attachmentPickerOriginals").length() <= 1)
        }
    }
    @Test fun compactedOriginalCannotBeReused() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",first,"ENTERED","CANCELLED")
        }
        begin(s,next)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",next,"ENTERED","CANCELLED")
        }
        assertThrows(IllegalArgumentException::class.java) { begin(s,first) }
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun compactedAcknowledgedOriginalCanBeCancelledWithoutLosingNewPending() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.transition(it,"public-account","room-a",first,"ENTERED","SELECTED")
            VeilAttachmentPickerOriginals.acknowledgeIfPresent(it,"public-account","room-a",first)
        }
        begin(s,next)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) {
            VeilAttachmentPickerOriginals.acknowledgeIfPresent(it,"public-account","room-a",first)
            assertTrue(VeilAttachmentPickerOriginals.cancelIfPresent(it,"public-account","room-a",first))
        }
        assertEquals(listOf(next),unresolved(s))
    }

    @Test fun committedCompactionWithLostFinishRetainsFirstAndOriginalRows() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentPickerOriginals.transition(records,"public-account","room-a",first,"ENTERED","CANCELLED")
            val state=checkNotNull(records.state());state.put("readThrough",org.json.JSONObject());records.state(state)
        }
        VeilMatrixSourcePublicNative.failWatermarkFinish=true
        VeilMatrixSourcePublicNative.commitWatermarkBeforeFailure=true
        val failure=assertThrows(VeilNativeMatrixSource.Refused::class.java) { begin(s,next) }
        assertSame(failure,s.retainedFailure());val writes=VeilMatrixSourcePublicNative.recordWriteAttempts;val closes=VeilMatrixSourcePublicNative.finishCalls
        val again=assertThrows(VeilNativeMatrixSource.Refused::class.java) { begin(s,next) };assertSame(failure,again)
        assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(closes,VeilMatrixSourcePublicNative.finishCalls)
        assertTrue(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(first) });assertTrue(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(next) })
        val state=org.json.JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8))
        assertEquals(next,state.getJSONArray("attachmentPickerOriginals").getString(0))
    }

    @Test fun malformedTerminalIdentityCannotBeCompactedOrOverwritten() {
        for (field in listOf("conversation", "view", "epoch")) for (missing in listOf(true,false)) {
            VeilMatrixSourcePublicNative.reset();val s=opened();begin(s,first)
            s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                VeilAttachmentPickerOriginals.transition(records,"public-account","room-a",first,"ENTERED","CANCELLED")
                val key="attachment-picker-v1:$first";val value=checkNotNull(records.history(key))
                if (missing) value.remove(field) else value.put(field,org.json.JSONObject())
                records.history(key,value)
            }
            val before=VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
            assertThrows(RuntimeException::class.java) { begin(s,next) }
            assertArrayEquals(before.getValue("1:normal-product-v1"),VeilMatrixSourcePublicNative.rows.getValue("1:normal-product-v1"))
            assertArrayEquals(before.getValue("1:attachment-picker-v1:$first"),VeilMatrixSourcePublicNative.rows.getValue("1:attachment-picker-v1:$first"))
            assertFalse(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(next) });assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
        }
    }

    @Test fun numericTerminalRoomOrViewCannotBeCoercedBeforeCompaction() {
        for (field in listOf("conversation", "view")) {
            VeilMatrixSourcePublicNative.reset();val s=opened();begin(s,first)
            s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                VeilAttachmentPickerOriginals.transition(records,"public-account","room-a",first,"ENTERED","CANCELLED")
                val key="attachment-picker-v1:$first";val value=checkNotNull(records.history(key));value.put(field,if(field=="view") 1 else 7);records.history(key,value)
            }
            val before=VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
            assertThrows(RuntimeException::class.java) { begin(s,next) }
            assertArrayEquals(before.getValue("1:normal-product-v1"),VeilMatrixSourcePublicNative.rows.getValue("1:normal-product-v1"))
            assertArrayEquals(before.getValue("1:attachment-picker-v1:$first"),VeilMatrixSourcePublicNative.rows.getValue("1:attachment-picker-v1:$first"))
            assertFalse(VeilMatrixSourcePublicNative.rows.keys.any { it.contains(next) })
        }
    }

    @Test fun missingIndexDoesNotHideNewFormatEnteredOriginal() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.remove("attachmentPickerOriginals");records.state(state)
        }
        assertEquals(listOf(first),unresolved(s))
        val binding=VeilMatrixProductBinding.owned(s,s.originalCourier())
        val ctx=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "loadDraft","accountViewRef" to "public-account","viewRevision" to "1")
        val load=mapOf<String,Any?>("type" to "loadDraft","viewRevision" to "1","conversationId" to "room-a")
        assertEquals("REVIEW_REQUIRED",binding.loadProtectedDraft(load,ctx)["code"])
        assertThrows(IllegalArgumentException::class.java) { begin(s,next) }
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun malformedUnindexedOriginalFailsClosedInsteadOfVanishing() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.remove("attachmentPickerOriginals");records.state(state)
            val key="attachment-picker-v1:$first";val original=checkNotNull(records.history(key));original.remove("epoch");records.history(key,original)
        }
        assertThrows(Exception::class.java) { unresolved(s) };assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun fullCatalogStillFindsUnindexedEnteredOriginal() {
        val s=opened();begin(s,first)
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentPickerOriginals",org.json.JSONArray());records.state(state)
        }
        val existing=VeilMatrixSourcePublicNative.rows.size
        repeat(4096-existing) { VeilMatrixSourcePublicNative.rows["1:PUBLIC-unrelated-$it"]="{}".toByteArray() }
        assertEquals(4096,VeilMatrixSourcePublicNative.rows.size)
        assertEquals(listOf(first),unresolved(s))
        assertThrows(IllegalArgumentException::class.java) { begin(s,next) }
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun actualWriteBudgetRejectsNewRowAtCapacity() {
        assertThrows(IllegalArgumentException::class.java) { VeilWriteBudget.requireReplacement(4096,4096*29L,0,1) }
        VeilWriteBudget.requireReplacement(4096,4096*29L,29,1)
    }

    @Test fun historyEnumerationOverCapacityFailsWithoutTruncatingOrWriting() {
        val s=opened();repeat(4097) { VeilMatrixSourcePublicNative.rows["1:PUBLIC-unrelated-$it"]="{}".toByteArray() }
        val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        assertThrows(IllegalArgumentException::class.java) { unresolved(s) }
        assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

    @Test fun legacyMissingIndexAndEmptyEnumerationNeverAdmitsPickerOrTextSend() {
        val s=opened();s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.remove("attachmentPickerOriginals");records.state(state)
        }
        val binding=VeilMatrixProductBinding.owned(s,s.originalCourier())
        val ctx=mapOf<String,Any?>("callId" to 1,"epoch" to 1,"action" to "loadDraft","accountViewRef" to "public-account","viewRevision" to "1")
        val load=mapOf<String,Any?>("type" to "loadDraft","viewRevision" to "1","conversationId" to "room-a")
        assertEquals("REVIEW_REQUIRED",binding.loadProtectedDraft(load,ctx)["code"])
        val save=mapOf<String,Any?>("type" to "saveDraft","viewRevision" to "1","conversationId" to "room-a","draftRevision" to "0","body" to "PUBLIC","replyToMessageId" to null)
        assertEquals("REVIEW_REQUIRED",binding.saveProtectedDraft(save,ctx)["code"])
        assertEquals("REVIEW_REQUIRED",binding.validate(mapOf("type" to "sendMessage","conversationId" to "room-a","body" to "PUBLIC","replyToMessageId" to null)))
        assertThrows(IllegalArgumentException::class.java) { begin(s,first) };assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }

}
