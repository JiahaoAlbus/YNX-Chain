package com.ynx.social.matrix

object PublicReadOnlyControl {
 private class Native:VeilNativeMessageBusiness.NativePort {
  var held=false; var failure:Throwable?=null; var checks=0
  override fun deviceCurrent(){checks++;failure?.let{throw it}}
  override fun openSession(records:ByteArray)=error("unexpected session")
  override fun epoch():Long=error("unexpected epoch")
  override fun acquire(epoch:Long,frame:ByteArray):VeilNativeMessageBusiness.NativeOperation=error("unexpected acquire")
  override fun execute(original:VeilNativeMessageBusiness.NativeOperation,epoch:Long,frame:ByteArray):Long=error("unexpected execute")
  override fun advance(original:VeilNativeMessageBusiness.NativeOperation,epoch:Long):Long=error("unexpected advance")
  override fun output(original:VeilNativeMessageBusiness.NativeOperation,epoch:Long,consume:(VeilNativeMessageOutput)->Unit)=error("unexpected output")
  override fun retire(original:VeilNativeMessageBusiness.NativeOperation,epoch:Long)=error("unexpected retire")
  override fun hasRetainedWork()=held
 }
 private class Binding:VeilNativeMessageBusiness.Binding {
  var polls=0;var prepares=0;var checks=0
  override fun checkCurrent(){checks++}
  override fun projection():Map<String,Any?> = mapOf("kind" to "AUTHORIZED","accountViewRef" to "public-a","viewRevision" to "v1","actions" to listOf("sendMessage","reviewRecovery","openConversation","requestContact"))
  override fun openConversation(command:Map<String,Any?>)=projection()
  override fun nextIncoming(capture:(VeilNativeMessageBusiness.Message)->Unit){polls++}
  override fun prepare(command:Map<String,Any?>,context:Map<String,Any?>,capture:(VeilNativeMessageBusiness.Original)->Unit){prepares++;error("unexpected prepare")}
  override fun hasRetainedWork()=false
  override fun hasRetainedReadFailure()=false
 }
 private fun request(id:Int)=VeilSocialMessagingCoordinator.Request.decode("""{"callId":$id,"epoch":1,"action":"readSnapshot","accountViewRef":null,"viewRevision":null}""")
 @JvmStatic fun main(args:Array<String>) {
  val n=Native();val b=Binding();val business=VeilNativeMessageBusiness.control(n,b);val c=VeilSocialMessagingCoordinator();c.attach(business)
  val original=request(1);val first=c.process(original){"PREKEY_BINDING_REQUIRED"};val snapshot=first["snapshot"] as Map<*,*>
  check(snapshot["kind"]=="AUTHORIZED");check(snapshot["actions"]==listOf("reviewRecovery","openConversation"));check(b.polls==0&&b.prepares==0)
  val again=c.process(original){error("repeated preflight")};check(first==again);check(b.polls==0)
  val unavailable=c.process(request(2)){"UNAVAILABLE"};check((unavailable["snapshot"] as Map<*,*>)["kind"]=="UNAVAILABLE");check(b.polls==0)
  n.held=true;val held=c.process(request(3)){"PREKEY_BINDING_REQUIRED"};check((held["snapshot"] as Map<*,*>)["kind"]=="UNAVAILABLE");check(b.polls==0);n.held=false
  val error=IllegalStateException("PUBLIC-first-current-failure");n.failure=error
  val failed=c.process(request(4)){"PREKEY_BINDING_REQUIRED"};check((failed["snapshot"] as Map<*,*>)["kind"]=="UNAVAILABLE");check(business.retainedFailure()===error)
  n.failure=null;val later=c.process(request(5)){"PREKEY_BINDING_REQUIRED"};check((later["snapshot"] as Map<*,*>)["kind"]=="UNAVAILABLE");check(business.retainedFailure()===error);check(b.polls==0&&b.prepares==0)
  println("PUBLIC_READONLY_SAME_CALL_PENDING_FIRST_NO_POLL_PASS")
 }
}
