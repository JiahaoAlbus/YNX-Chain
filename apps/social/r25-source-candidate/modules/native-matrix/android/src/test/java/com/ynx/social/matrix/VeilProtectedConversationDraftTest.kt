package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
/** PUBLIC JNI/storage controls only; not Android process or AEAD execution proof. */
class VeilProtectedConversationDraftTest {
    companion object { init { System.load(checkNotNull(System.getProperty("ynx.public.source.fixture"))) } }
    @Before fun reset() = VeilMatrixSourcePublicNative.reset()
    private fun source(): VeilNativeMatrixSource {
        val ports=VeilNativeProductPorts(); ports.acceptDeviceRecords(byteArrayOf(1),false)
        return VeilNativeMatrixSource.capture(ports) {}
    }
    private fun binding(s:VeilNativeMatrixSource) = VeilMatrixProductBinding.owned(s,s.originalCourier())
    private fun opened(): Pair<VeilNativeMatrixSource,VeilMatrixProductBinding> {
        val s=source();val b=binding(s)
        b.openConversation(mapOf("viewRevision" to "0","conversationId" to "room-a"))
        // PUBLIC fixture only: initialized index is not a real anti-rollback proof.
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentPickerOriginals",org.json.JSONArray());records.state(state)
        };return s to b
    }
    private fun context(account:String="public-account",revision:String="1") = mapOf<String,Any?>(
        "callId" to 1,"epoch" to 1,"action" to "saveDraft","accountViewRef" to account,"viewRevision" to revision)
    private fun load(room:String="room-a",revision:String="1") = mapOf<String,Any?>("type" to "loadDraft","viewRevision" to revision,"conversationId" to room)
    private fun save(body:String="未发送 draft🙂\n",revision:String="0",reply:String?=null) = mapOf<String,Any?>(
        "type" to "saveDraft","viewRevision" to "1","conversationId" to "room-a","draftRevision" to revision,"body" to body,"replyToMessageId" to reply)
    private fun state() = JSONObject(String(checkNotNull(VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]),Charsets.UTF_8))
    private fun putState(value:JSONObject) { VeilMatrixSourcePublicNative.rows["1:normal-product-v1"]=value.toString().toByteArray(Charsets.UTF_8) }
    @Test fun emptyLoadIsRead3OnlyAndDoesNotInventAWriteOrSend() {
        val (_,b)=opened();val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        val before=VeilMatrixSourcePublicNative.beginKinds.size
        val value=b.loadProtectedDraft(load(),context());assertEquals("",value["body"]);assertEquals("0",value["draftRevision"])
        assertEquals("read",value["completion"]);assertNull(value["originalOperationRef"])
        assertEquals(listOf(3),VeilMatrixSourcePublicNative.beginKinds.drop(before))
        assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun unicodeDraftRestoresFromSameProtectedBytesIntoRebuiltCaller() {
        val (_,b)=opened();val body="未发送 Mixed 🙂\n\t文字"
        val value=b.saveProtectedDraft(save(body),context());assertEquals("stored",value["completion"]);assertEquals("1",value["draftRevision"])
        assertEquals(1,state().getLong("revision"));assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
        val rebuilt=binding(source());val read=rebuilt.loadProtectedDraft(load(),context())
        assertEquals(body,read["body"]);assertEquals("1",read["draftRevision"]);assertNull(read["replyToMessageId"])
        assertEquals(3,VeilMatrixSourcePublicNative.beginKinds.last())
    }
    @Test fun staleSaveCannotReplaceNewerDraft() {
        val (_,b)=opened();b.saveProtectedDraft(save("new"),context());val bytes=state().toString()
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save("old"),context())["code"])
        assertEquals(bytes,state().toString());assertEquals("new",b.loadProtectedDraft(load(),context())["body"])
    }
    @Test fun clearKeepsRevisionTombstoneAndDoesNotResurrectOldText() {
        val (_,b)=opened();b.saveProtectedDraft(save("text"),context())
        val cleared=b.saveProtectedDraft(save("","1"),context());assertEquals("2",cleared["draftRevision"])
        assertEquals("",cleared["body"]);assertNull(cleared["replyToMessageId"])
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save("late","1"),context())["code"])
        assertEquals("",binding(source()).loadProtectedDraft(load(),context())["body"])
    }
    @Test fun accountOrViewMismatchCannotWriteAnotherScope() {
        val (_,b)=opened();val original=state().toString();val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save(),context("other-account"))["code"])
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save(),context(revision="0"))["code"])
        assertEquals(original,state().toString());assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts)
    }
    @Test fun absentRouteAndInactiveConversationAreNotDraftAuthority() {
        val (_,b)=opened();assertEquals("STALE_VIEW",b.loadProtectedDraft(load("missing"),context())["code"])
        putState(state().put("active",JSONObject.NULL));assertEquals("STALE_VIEW",b.saveProtectedDraft(save(),context())["code"])
        assertFalse(state().has("drafts"))
    }
    @Test fun malformedUnicodeAndNonCanonicalCasAreRefusedWithoutWrite() {
        val (_,b)=opened();val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        assertThrows(IllegalArgumentException::class.java) { b.saveProtectedDraft(save("bad\uD800"),context()) }
        for (revision in listOf("00","+1","-1","1.0","9007199254740991"))
            assertThrows(IllegalArgumentException::class.java) { b.saveProtectedDraft(save(revision=revision),context()) }
        assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts);assertFalse(state().has("drafts"))
    }
    private fun target(status:String="CLOSED",room:String="room-a") {
        val value=JSONObject().put("version",1).put("reference","draft-target").put("account","public-account")
            .put("type","message").put("logicalId","draft-target").put("conversationId",room).put("status",status)
        VeilMatrixSourcePublicNative.rows["2:draft-target"]=value.toString().toByteArray(Charsets.UTF_8)
    }
    @Test fun replyBindsExistingConfirmedOriginalInTheSameConversation() {
        val (_,b)=opened();target()
        b.saveProtectedDraft(save(reply="draft-target"),context())
        assertEquals("draft-target",binding(source()).loadProtectedDraft(load(),context())["replyToMessageId"])
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun savedReplyWithMissingOriginalIsReviewOnlyAndPreservesDraft() {
        val (_,b)=opened();target();b.saveProtectedDraft(save("PUBLIC preserved",reply="draft-target"),context())
        VeilMatrixSourcePublicNative.rows.remove("2:draft-target")
        val original=state().toString();val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        val result=b.loadProtectedDraft(load(),context())
        assertEquals("REVIEW_REQUIRED",result["code"]);assertEquals("replyToMessageId",result["field"])
        assertEquals(original,state().toString());assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts)
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun savedReplyWithUnknownOriginalIsReviewOnlyAndPreservesBoth() {
        val (_,b)=opened();target();b.saveProtectedDraft(save("PUBLIC preserved",reply="draft-target"),context())
        target(status="UNKNOWN");val original=state().toString();val reply=VeilMatrixSourcePublicNative.rows["2:draft-target"]!!.copyOf()
        val result=b.loadProtectedDraft(load(),context())
        assertEquals("REVIEW_REQUIRED",result["code"]);assertEquals("replyToMessageId",result["field"])
        assertEquals(original,state().toString());assertArrayEquals(reply,VeilMatrixSourcePublicNative.rows["2:draft-target"])
        assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
    }
    @Test fun wrongConversationReplyCannotBeStored() {
        val (_,b)=opened();target(room="other-room")
        assertEquals("INPUT_INVALID",b.saveProtectedDraft(save(reply="draft-target"),context())["code"])
        assertFalse(state().has("drafts"))
    }
    @Test fun savedUnknownOriginalBlocksDraftWriteAndIsPreserved() {
        val (_,b)=opened();target(status="UNKNOWN");val original=VeilMatrixSourcePublicNative.rows["2:draft-target"]!!.copyOf()
        assertEquals("REVIEW_REQUIRED",b.saveProtectedDraft(save(),context())["code"])
        assertArrayEquals(original,VeilMatrixSourcePublicNative.rows["2:draft-target"]);assertFalse(state().has("drafts"))
    }
    @Test fun malformedProtectedDraftIsNotOverwrittenOrSilentlyCleared() {
        val (_,b)=opened();val malformed=JSONObject().put("revision",1).put("body",7).put("replyToMessageId",JSONObject.NULL)
        putState(state().put("drafts",JSONObject().put("room-a",malformed)));val original=state().toString()
        assertThrows(Exception::class.java) { b.loadProtectedDraft(load(),context()) }
        assertEquals(original,state().toString())
    }
    @Test fun fullProtectedDraftCapacityDoesNotTruncateOtherRooms() {
        val (_,b)=opened();val rows=JSONObject()
        repeat(32) { rows.put("other-$it",JSONObject().put("revision",1).put("body","x".repeat(16000)).put("replyToMessageId",JSONObject.NULL)) }
        putState(state().put("drafts",rows));val original=state().toString()
        assertThrows(IllegalArgumentException::class.java) { b.saveProtectedDraft(save("y".repeat(16000)),context()) }
        assertEquals(original,state().toString());assertEquals(32,state().getJSONObject("drafts").length())
    }
    @Test fun grantExpiryCannotReadOrWriteStoredPlaintext() {
        val (_,b)=opened();b.saveProtectedDraft(save(),context());val original=state().toString()
        VeilMatrixSourcePublicNative.deviceCurrentStatus=4
        val begins=VeilMatrixSourcePublicNative.beginCalls
        assertThrows(IllegalStateException::class.java) { b.loadProtectedDraft(load(),context()) }
        assertThrows(IllegalStateException::class.java) { b.saveProtectedDraft(save("replace","1"),context()) }
        assertEquals(begins,VeilMatrixSourcePublicNative.beginCalls);assertEquals(original,state().toString())
    }
    @Test fun uncertainDraftWriteKeepsOriginalScopeAndNeverRetriesFinish() {
        val (s,b)=opened();VeilMatrixSourcePublicNative.finishStatus=16
        val first=assertThrows(VeilNativeMatrixSource.Refused::class.java) { b.saveProtectedDraft(save(),context()) }
        assertSame(first,s.retainedFailure());val finishes=VeilMatrixSourcePublicNative.finishCalls
        val writes=VeilMatrixSourcePublicNative.recordWriteAttempts
        assertThrows(IllegalStateException::class.java) { b.saveProtectedDraft(save(),context()) }
        assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls);assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts)
        assertSame(first,s.retainedFailure());assertTrue(s.hasRetainedWork())
    }
    @Test fun boundSelectionAndDraftCasShareProtectedWriteAndReadRemainsReviewOnly() {
        val (s,b)=opened(); val id="e34107ba-47f3-4788-9a82-8d030c29238c"
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentSelectionLifecycle.register(records,"public-account",id,96)
            records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),JSONObject().put("version",1).put("id",id)
                .put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED"))
        }
        val result=b.saveProtectedDraft(save("caption") + ("attachmentSelectionReference" to id),context())
        assertEquals("stored",result["completion"])
        assertEquals(id,state().getJSONObject("drafts").getJSONObject("room-a").getString("attachmentSelectionReference"))
        assertEquals("REVIEW_REQUIRED",b.loadProtectedDraft(load(),context())["code"])
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save("stale") + ("attachmentSelectionReference" to id),context())["code"])
    }
    @Test fun unknownSelectionCannotBeBoundToDraft() {
        val (s,b)=opened();val id="e34107ba-47f3-4788-9a82-8d030c29238c"
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentSelectionLifecycle.register(records,"public-account",id,96)
            records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),JSONObject().put("version",1).put("id",id)
                .put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","UNKNOWN"))
        }
        assertThrows(IllegalArgumentException::class.java) { b.saveProtectedDraft(save() + ("attachmentSelectionReference" to id),context()) }
    }

    @Test fun explicitCancelUsesSameDraftRevisionAndKeepsOriginalSelectionRecord() {
        val (s,b)=opened();val id="e34107ba-47f3-4788-9a82-8d030c29238c"
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentSelectionLifecycle.register(records,"public-account",id,96)
            records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),JSONObject().put("version",1).put("id",id)
                .put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED"))
        }
        b.saveProtectedDraft(save("caption") + ("attachmentSelectionReference" to id),context())
        assertEquals("STALE_VIEW",b.saveProtectedDraft(save("caption") + ("cancelAttachmentReference" to id),context())["code"])
        assertTrue(state().getJSONObject("drafts").getJSONObject("room-a").has("attachmentSelectionReference"))
        val cleared=b.saveProtectedDraft(save("caption","1") + ("cancelAttachmentReference" to id),context())
        assertEquals("stored",cleared["completion"]);assertFalse(state().getJSONObject("drafts").getJSONObject("room-a").has("attachmentSelectionReference"))
        assertNotNull(s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.history(VeilAttachmentSelectionLifecycle.key(id,"meta")) })
    }

    @Test fun unknownBoundWriteRetainsOriginalAndRefusesSecondWrite() {
        val (s,b)=opened();val id="e34107ba-47f3-4788-9a82-8d030c29238c"
        s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            VeilAttachmentSelectionLifecycle.register(records,"public-account",id,96)
            records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),JSONObject().put("version",1).put("id",id)
                .put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED"))
        }
        VeilMatrixSourcePublicNative.finishStatus=16
        val first=assertThrows(VeilNativeMatrixSource.Refused::class.java) { b.saveProtectedDraft(save("caption") + ("attachmentSelectionReference" to id),context()) }
        assertSame(first,s.retainedFailure());val writes=VeilMatrixSourcePublicNative.recordWriteAttempts;val finishes=VeilMatrixSourcePublicNative.finishCalls
        val again=assertThrows(VeilNativeMatrixSource.Refused::class.java) { b.saveProtectedDraft(save("caption") + ("attachmentSelectionReference" to id),context()) }
        assertSame(first,again)
        assertEquals(writes,VeilMatrixSourcePublicNative.recordWriteAttempts);assertEquals(finishes,VeilMatrixSourcePublicNative.finishCalls)
    }

    @Test fun selectionMetadataNeverCoercesNumericViewOrTextEpoch() {
        for (field in listOf("view", "epoch")) {
            VeilMatrixSourcePublicNative.reset();val (s,b)=opened();val id="e34107ba-47f3-4788-9a82-8d030c29238c"
            s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                VeilAttachmentSelectionLifecycle.register(records,"public-account",id,96)
                val meta=JSONObject().put("version",1).put("id",id).put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED")
                if (field=="view") meta.put(field,1) else meta.put(field,"1")
                records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),meta)
            }
            val before=VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() }
            assertThrows(RuntimeException::class.java) { b.saveProtectedDraft(save("caption") + ("attachmentSelectionReference" to id),context()) }
            assertArrayEquals(before.getValue("1:normal-product-v1"),VeilMatrixSourcePublicNative.rows.getValue("1:normal-product-v1"))
            assertArrayEquals(before.getValue("1:attachment-v5:$id:meta"),VeilMatrixSourcePublicNative.rows.getValue("1:attachment-v5:$id:meta"))
        }
    }
    @Test fun malformedSelectionIndexCannotBeReplacedByEmptyIndex() {
        val (s,b)=opened();s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
            val state=checkNotNull(records.state());state.put("attachmentSelections","corrupt");records.state(state)
        }
        val before=VeilMatrixSourcePublicNative.rows.mapValues { it.value.copyOf() };val id="e34107ba-47f3-4788-9a82-8d030c29238c"
        assertThrows(Exception::class.java) { b.saveProtectedDraft(save() + ("attachmentSelectionReference" to id),context()) }
        assertArrayEquals(before.getValue("1:normal-product-v1"),VeilMatrixSourcePublicNative.rows.getValue("1:normal-product-v1"))
    }

    @Test fun attachmentPrepareNeverCoercesNumericViewOrTextEpoch() {
        for (field in listOf("view", "epoch")) {
            VeilMatrixSourcePublicNative.reset();val (s,_)=opened();val id="e34107ba-47f3-4788-9a82-8d030c29238c"
            s.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.WRITE) { records ->
                val meta=JSONObject().put("version",1).put("id",id).put("account","public-account").put("conversation","room-a").put("view","1").put("epoch",1).put("phase","SELECTED")
                if(field=="view") meta.put(field,1) else meta.put(field,"1")
                records.history(VeilAttachmentSelectionLifecycle.key(id,"meta"),meta)
            }
            val owner=VeilSourceAttachmentStore(s,s.recordStore,s.originalCourier(),null)
            val cmd=mapOf<String,Any?>("type" to "sendAttachment","conversationId" to "room-a","selectionReference" to id,"caption" to "caption")
            assertThrows(Exception::class.java) { owner.prepare(cmd,context(),s.routes().single()) }
            assertEquals(0,VeilMatrixSourcePublicNative.prepareCalls)
        }
    }

}
