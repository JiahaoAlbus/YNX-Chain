package com.ynx.social.matrix

import org.json.JSONArray
import org.json.JSONObject

/** Local protected journal for the original OS picker operation. This data is
 * not device, route, or restart authorization. All calls are on the original
 * Source worker inside the caller's transaction. */
internal object VeilAttachmentPickerOriginals {
    private const val INDEX = "attachmentPickerOriginals"
    private const val MAX = 250
    private fun key(id: String) = "attachment-picker-v1:$id"
    private fun checkedState(records: VeilMatrixProductBinding.Records, account: String): JSONObject =
        checkNotNull(records.state()).also {
            val actual=it.get("account");require(actual is String && actual == account)
            val revision=it.get("revision")
            require((revision is Int || revision is Long) && (revision as Number).toLong() in 0..9007199254740990L)
        }
    private fun ids(state: JSONObject): List<String> {
        val array = if (state.has(INDEX)) state.getJSONArray(INDEX) else JSONArray()
        require(array.length() <= MAX)
        val values=(0 until array.length()).map { index ->
            val value=array.get(index);require(value is String);value.also(VeilSourceAttachmentContent::uuid)
        }
        require(values.distinct().size == values.size)
        return values
    }
    private fun checkedRow(value: JSONObject, account: String, id: String): JSONObject {
        VeilSourceAttachmentContent.uuid(id)
        require(value.keys().asSequence().toSet() == setOf("version", "id", "account", "conversation", "view", "epoch", "phase"))
        val storedId=value.get("id");val storedAccount=value.get("account")
        require(value.get("version") == 1 && storedId is String && storedId == id && storedAccount is String && storedAccount == account)
        val room=value.get("conversation");require(room is String)
        require(room.isNotBlank() && room.length <= 256 && room.none { it.code in 0..31 || it.code == 127 })
        val view=value.get("view");require(view is String)
        require(view.matches(Regex("0|[1-9][0-9]{0,15}")) && view.toLong() <= 9007199254740990L)
        val epoch=value.get("epoch")
        require((epoch is Int || epoch is Long) && (epoch as Number).toLong() in 1..9007199254740991L)
        val phase=value.get("phase");require(phase is String && phase in setOf("ENTERED", "SELECTED", "CANCELLED", "ACKNOWLEDGED"))
        return value
    }
    private fun row(records: VeilMatrixProductBinding.Records, account: String, id: String): JSONObject =
        checkedRow(checkNotNull(records.history(key(id))),account,id)
    /** Presence is only a local format fact, never Source or anti-rollback proof. */
    fun indexPresent(records: VeilMatrixProductBinding.Records, account: String): Boolean {
        val state=checkedState(records,account);if (!state.has(INDEX)) return false
        ids(state) // Reject an existing malformed index.
        return true
    }
    fun unresolved(records: VeilMatrixProductBinding.Records, account: String, room: String): List<String> {
        val state=checkedState(records,account)
        val indexed=ids(state)
        val keys=records.historyIds()
        require(keys.size <= 4096 && keys.distinct().size == keys.size)
        val discovered=keys.filter { it.startsWith("attachment-picker-v1:") }.map { it.removePrefix("attachment-picker-v1:") }
        require(discovered.distinct().size == discovered.size)
        // An orphaned new-format original remains visible even if its index was
        // lost. An empty scan cannot prove an older picker never ran.
        return (indexed + discovered).distinct().filter {
            val value=row(records,account,it)
            value.getString("conversation") == room && value.getString("phase") in setOf("ENTERED", "SELECTED")
        }
    }
    fun begin(records: VeilMatrixProductBinding.Records, account: String, room: String, view: String, epoch: Long, id: String) {
        VeilSourceAttachmentContent.uuid(id)
        val state=checkedState(records,account);val all=ids(state)
        require(state.has(INDEX)) { "VEIL_PICKER_LEGACY_MIGRATION_REQUIRED" }
        require(state.getLong("revision").toString() == view && state.opt("active") == room)
        // Only compact confirmed terminal entries from the index. Their exact
        // protected history rows remain intact and reject future ID reuse.
        val active=all.filter { row(records,account,it).getString("phase") in setOf("ENTERED", "SELECTED") }
        require(active.size < MAX && id !in all && records.history(key(id)) == null &&
            unresolved(records,account,room).isEmpty())
        val original=JSONObject().put("version",1).put("id",id).put("account",account)
            .put("conversation",room).put("view",view).put("epoch",epoch).put("phase","ENTERED")
        records.history(key(id),checkedRow(original,account,id))
        val index=JSONArray();active.forEach(index::put);index.put(id);records.state(state.put(INDEX,index))
    }
    fun acknowledgeIfPresent(records: VeilMatrixProductBinding.Records, account: String, room: String, id: String) {
        val state=checkedState(records,account)
        val indexed = id in ids(state)
        if (!indexed && records.history(key(id)) == null) return // Legacy: absence is not proof of the old picker outcome.
        val original=row(records,account,id);require(original.getString("conversation") == room)
        if (!indexed) require(original.getString("phase") == "ACKNOWLEDGED")
        when (original.getString("phase")) {
            "SELECTED" -> transition(records,account,room,id,"SELECTED","ACKNOWLEDGED")
            "ACKNOWLEDGED" -> Unit
            else -> error("VEIL_PICKER_ORIGINAL_UNRESOLVED")
        }
    }
    fun cancelIfPresent(records: VeilMatrixProductBinding.Records, account: String, room: String, id: String): Boolean {
        val state=checkedState(records,account)
        val indexed = id in ids(state)
        if (!indexed && records.history(key(id)) == null) return false
        val original=row(records,account,id);require(original.getString("conversation") == room)
        if (!indexed) require(original.getString("phase") == "ACKNOWLEDGED")
        val phase=original.getString("phase");require(phase == "SELECTED" || phase == "ACKNOWLEDGED")
        transition(records,account,room,id,phase,"CANCELLED");return true
    }
    fun transition(records: VeilMatrixProductBinding.Records, account: String, room: String, id: String, expected: String, next: String) {
        val state=checkedState(records,account);val indexed=id in ids(state);val value=row(records,account,id)
        if (!indexed) require(expected == "ACKNOWLEDGED" && next == "CANCELLED")
        require(value.getString("conversation") == room && value.getString("phase") == expected)
        require((expected == "ENTERED" && next in setOf("SELECTED", "CANCELLED")) || (expected == "SELECTED" && next in setOf("ACKNOWLEDGED", "CANCELLED")) || (expected == "ACKNOWLEDGED" && next == "CANCELLED"))
        records.history(key(id),value.put("phase",next))
    }
}
