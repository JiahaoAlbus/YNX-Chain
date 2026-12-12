package com.ynx.social.matrix
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
/** Actual normal Binding projection with PUBLIC view fixtures only.
 * No device permission, session, network, native grant or installed acceptance. */
class VeilNormalContactProjectionTest {
 private val route = VeilMatrixProductBinding.Route("PUBLIC-route", "Public peer", "PUBLIC-peer", "!public:example.invalid", "@self:example.invalid", "@peer:example.invalid")
 private class Rows : VeilMatrixProductBinding.Records {
  override fun state(): JSONObject? = null
  override fun state(value: JSONObject) { error("PUBLIC_NO_WRITES") }
  override fun operation(id: String): JSONObject? = null
  override fun operation(id: String, value: JSONObject) { error("PUBLIC_NO_WRITES") }
  override fun operations() = emptyList<String>()
  override fun history(id: String): JSONObject? = null
  override fun history(id: String, value: JSONObject) { error("PUBLIC_NO_WRITES") }
  override fun removeHistory(id: String) { error("PUBLIC_NO_WRITES") }
 }
 private class ViewSource(val selectedRoutes: List<VeilMatrixProductBinding.Route>, val selectedContacts: List<VeilMatrixProductBinding.ContactEntry>) : VeilMatrixProductBinding.NativeSource {
  var failure: Throwable? = null
  var selectedBlocked: List<VeilMatrixProductBinding.BlockedContact> = emptyList()
  var selectedActions: Set<String> = emptySet()
  var selectedRequests = listOf(VeilMatrixProductBinding.Invitation("PUBLIC-pending", "PUBLIC-incoming", "Pending peer", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
  override fun checkCurrent() { failure?.let { throw it } }
  override fun identity() = VeilMatrixProductBinding.Identity("PUBLIC-account", "Public user", "PUBLIC-user")
  override fun routes() = selectedRoutes
  override fun contacts() = selectedContacts
  override fun invitations() = selectedRequests
  override fun blockedContacts() = selectedBlocked
  override fun contactActions() = selectedActions
  override fun prepareMessage(command: Map<String, Any?>, context: Map<String, Any?>, logicalId: String, originalFrame: ByteArray, capture: (VeilMatrixProductBinding.MessageAuthority) -> Unit) { error("PUBLIC_NO_MESSAGE_AUTHORITY") }
  override fun prepareIncoming(route: VeilMatrixProductBinding.Route, eventId: String, logicalId: String, originalFrame: ByteArray, capture: (VeilMatrixProductBinding.MessageAuthority) -> Unit) { error("PUBLIC_NO_MESSAGE_AUTHORITY") }
  override fun prepareContact(command: Map<String, Any?>, context: Map<String, Any?>, capture: (VeilNativeMessageBusiness.Contact) -> Unit) { error("PUBLIC_NO_CONTACT_AUTHORITY") }
  override fun hasRetainedWork() = false
 }
 private fun binding(source: ViewSource) = VeilMatrixProductBinding.control(source, object : VeilMatrixProductBinding.Store {
  override fun <T> transaction(access: VeilMatrixProductBinding.RecordAccess, block: (VeilMatrixProductBinding.Records) -> T): T { require(access == VeilMatrixProductBinding.RecordAccess.READ); return block(Rows()) }
 }, VeilMatrixCiphertextHttpTransport.create("https://example.invalid/", "PUBLIC-NOT-A-CREDENTIAL".toCharArray()))
 @Test fun acceptedContactWithoutRealRouteStaysVisibleWithoutInventingConversation() {
  val source = ViewSource(emptyList(), listOf(VeilMatrixProductBinding.ContactEntry("PUBLIC-relation", "PUBLIC-peer", "Public peer", "PUBLIC-display-alias", null)))
  val view = binding(source).projection(); val contacts = view["contacts"] as List<*>
  assertEquals(1, contacts.size); assertNull((contacts.single() as Map<*,*>)["conversationId"])
  assertTrue((view["conversations"] as List<*>).isEmpty())
  assertEquals("PUBLIC-pending", ((view["contactRequests"] as List<*>).single() as Map<*,*>)["id"])
 }
 @Test fun acceptedContactUsesOnlySamePeerActualExistingConversation() {
  val source = ViewSource(listOf(route), listOf(VeilMatrixProductBinding.ContactEntry("PUBLIC-relation", "PUBLIC-peer", "Public peer", "PUBLIC-display-alias", route.id)))
  val view = binding(source).projection()
  assertEquals(route.id, ((view["contacts"] as List<*>).single() as Map<*,*>)["conversationId"])
  assertEquals(route.id, ((view["conversations"] as List<*>).single() as Map<*,*>)["id"])
  for (bad in listOf("PUBLIC-missing", route.id)) {
   val invalid = ViewSource(listOf(route), listOf(VeilMatrixProductBinding.ContactEntry("PUBLIC-relation", if (bad == route.id) "OTHER-peer" else "PUBLIC-peer", "Public peer", "PUBLIC-display-alias", bad)))
   assertThrows(IllegalArgumentException::class.java) { binding(invalid).projection() }
  }
 }
 @Test fun currentFailureIsPreservedAndNeverBecomesAnEmptySuccessfulContactView() {
  val source = ViewSource(emptyList(), emptyList()); val failure = IllegalStateException("PUBLIC current failed")
  source.failure = failure
  val observed = assertThrows(IllegalStateException::class.java) { binding(source).projection() }
  assertSame(failure, observed)
 }
 @Test fun contactReleaseProjectionNeverInfersNewActions() {
  val source = ViewSource(emptyList(), emptyList())
  source.selectedActions = setOf("requestContact", "acceptContact")
  val old = binding(source).projection()["actions"] as List<*>
  assertTrue(old.contains("requestContact")); assertFalse(old.contains("rejectContact")); assertFalse(old.contains("blockContact")); assertFalse(old.contains("unblockContact"))
  source.selectedActions = setOf("rejectContact")
  val exact = binding(source).projection()["actions"] as List<*>
  assertTrue(exact.contains("rejectContact")); assertFalse(exact.contains("requestContact")); assertFalse(exact.contains("blockContact"))
 }
 @Test fun ownBlockedProjectionUsesExplicitPeerAndDoesNotRestoreFriend() {
  val source = ViewSource(emptyList(), emptyList())
  source.selectedBlocked = listOf(VeilMatrixProductBinding.BlockedContact("PUBLIC-blocked", "Blocked peer"))
  val view = binding(source).projection()
  assertTrue((view["contacts"] as List<*>).isEmpty())
  assertEquals("PUBLIC-blocked", ((view["blockedContacts"] as List<*>).single() as Map<*,*>)["peerAccountId"])
  assertFalse((view["actions"] as List<*>).contains("unblockContact"))
 }
 @Test fun conflictingBlockedRouteMustNotRemainSendable() {
  val source = ViewSource(listOf(route), emptyList())
  source.selectedBlocked = listOf(VeilMatrixProductBinding.BlockedContact("PUBLIC-peer", "Blocked peer"))
  assertThrows(IllegalArgumentException::class.java) { binding(source).projection() }
 }
 @Test fun unknownContactActionIsNotAcceptedAsUiCapability() {
  val source = ViewSource(emptyList(), emptyList()); source.selectedActions = setOf("adminOverride")
  assertThrows(IllegalArgumentException::class.java) { binding(source).projection() }
 }
 @Test fun actualNormalRequestParserAcceptsNewCommandsAndRejectsActorInjection() {
  for (action in listOf("rejectContact", "blockContact", "unblockContact")) {
   val context = JSONObject().put("callId", 1).put("epoch", 1).put("action", action).put("accountViewRef", "PUBLIC-account").put("viewRevision", "v1")
   val command = JSONObject().put("type", action).put("viewRevision", "v1")
   command.put(if (action == "rejectContact") "requestId" else "peerAccountId", if (action == "rejectContact") "PUBLIC-request" else "PUBLIC-peer")
   assertEquals(action, VeilSocialMessagingCoordinator.Request.decode(context.toString(), command.toString()).command?.get("type"))
   command.put("actor", "PUBLIC-imposter")
   assertThrows(IllegalArgumentException::class.java) { VeilSocialMessagingCoordinator.Request.decode(context.toString(), command.toString()) }
  }
 }
 @Test fun actualNormalRequestParserRejectsNonCanonicalPeer() {
  val context = JSONObject().put("callId", 1).put("epoch", 1).put("action", "blockContact").put("accountViewRef", "PUBLIC-account").put("viewRevision", "v1")
  for (peer in listOf("", "display name", "x".repeat(257), "中")) {
   val command = JSONObject().put("type", "blockContact").put("viewRevision", "v1").put("peerAccountId", peer)
   assertThrows(IllegalArgumentException::class.java) { VeilSocialMessagingCoordinator.Request.decode(context.toString(), command.toString()) }
  }
 }
 @Test fun nullableHandlesAndBothDirectionsRemainExplicitWithoutInventingConsent() {
  val source = ViewSource(emptyList(), listOf(VeilMatrixProductBinding.ContactEntry("PUBLIC-contact", "PUBLIC-peer", "Peer", null, null)))
  source.selectedRequests = listOf(VeilMatrixProductBinding.Invitation("PUBLIC-sent", "PUBLIC-sent-peer", "Sent peer", VeilMatrixProductBinding.ContactRequestDirection.OUTGOING))
  val binding = binding(source); val view = binding.projection()
  assertNull(((view["contacts"] as List<*>).single() as Map<*,*>)["publicIdentifier"])
  val sent = (view["contactRequests"] as List<*>).single() as Map<*,*>
  assertEquals("outgoing", sent["direction"]); assertNull(sent["publicIdentifier"])
  for (action in listOf("acceptContact", "rejectContact")) assertEquals("STALE_VIEW", binding.validate(mapOf("type" to action, "requestId" to "PUBLIC-sent")))
  source.selectedRequests = listOf(VeilMatrixProductBinding.Invitation("PUBLIC-incoming", "PUBLIC-other", "Other", VeilMatrixProductBinding.ContactRequestDirection.INCOMING))
  assertNull(binding.validate(mapOf("type" to "acceptContact", "requestId" to "PUBLIC-incoming")))
 }
 @Test fun eachDirectionRemainsBoundedAndDuplicatePeerIsRejected() {
  val source = ViewSource(emptyList(), emptyList())
  for (direction in VeilMatrixProductBinding.ContactRequestDirection.values()) {
   source.selectedRequests = (1..100).map { VeilMatrixProductBinding.Invitation("PUBLIC-request-$it", "PUBLIC-peer-$it", "Peer", direction) }
   assertEquals(100, (binding(source).projection()["contactRequests"] as List<*>).size)
   source.selectedRequests = source.selectedRequests + VeilMatrixProductBinding.Invitation("PUBLIC-excess", "PUBLIC-excess-peer", "Peer", direction)
   assertThrows(IllegalArgumentException::class.java) { binding(source).projection() }
  }
  source.selectedRequests = listOf(VeilMatrixProductBinding.Invitation("PUBLIC-a", "PUBLIC-same-peer", "A", VeilMatrixProductBinding.ContactRequestDirection.INCOMING), VeilMatrixProductBinding.Invitation("PUBLIC-b", "PUBLIC-same-peer", "B", VeilMatrixProductBinding.ContactRequestDirection.OUTGOING))
  assertThrows(IllegalArgumentException::class.java) { binding(source).projection() }
 }

}
