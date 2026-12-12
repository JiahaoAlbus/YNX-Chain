package com.ynx.social.matrix

object PublicSourceProbe {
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
 @JvmStatic fun main(args:Array<String>) {
  System.load(args.single())
  run {
   VeilMatrixSourcePublicNative.reset()
   val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),false)
   val source=VeilNativeMatrixSource.capture(ports) {}
   val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
   val business=VeilNativeMessageBusiness.control(Native(),binding)
   val result=business.readLocalOnly(emptyMap())
   check(result["kind"]=="AUTHORIZED")
   check(VeilMatrixSourcePublicNative.prepareCalls==0 && VeilMatrixSourcePublicNative.executeCalls==0 && VeilMatrixSourcePublicNative.recordWriteAttempts==0)
   check(VeilMatrixSourcePublicNative.beginKinds.all { it==3 })
   check(source.retainedFailure()==null)
   println("clean kind=${result["kind"]} sourceReadKinds=${VeilMatrixSourcePublicNative.beginKinds} noPrepareExecuteWrite=true")
  }
  run {
   VeilMatrixSourcePublicNative.reset()
   val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),false)
   val source=VeilNativeMatrixSource.capture(ports) {}
   val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
   val business=VeilNativeMessageBusiness.control(Native(),binding)
   source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { records ->
    val field=source.javaClass.getDeclaredField("transaction").also{it.isAccessible=true}
    val original=checkNotNull(field.get(source));check(source.retainedFailure()==null)
    val finishBefore=VeilMatrixSourcePublicNative.finishCalls
    val result=business.readLocalOnly(emptyMap())
    check(result["kind"]=="UNAVAILABLE");check(field.get(source)===original)
    check(source.retainedFailure()==null && VeilMatrixSourcePublicNative.outcomeQueries==0)
    check(VeilMatrixSourcePublicNative.finishCalls==finishBefore && VeilMatrixSourcePublicNative.beginKinds==listOf(3))
    check(VeilMatrixSourcePublicNative.prepareCalls==0 && VeilMatrixSourcePublicNative.executeCalls==0)
    records.state()
    println("SELECTED_NO_FIRST_REENTRANT_NO_OUTCOME_NO_FINISH_PASS")
   }
   check(VeilMatrixSourcePublicNative.finishCalls==1)
  }
  for (outcome in listOf(3,1,2)) {
   VeilMatrixSourcePublicNative.reset()
   val ports=VeilNativeProductPorts();ports.acceptDeviceRecords(byteArrayOf(1),false)
   val source=VeilNativeMatrixSource.capture(ports) {}
   val binding=VeilMatrixProductBinding.owned(source,source.originalCourier())
   VeilMatrixSourcePublicNative.finishStatus=16
   val caught=runCatching { source.recordStore.transaction(VeilMatrixProductBinding.RecordAccess.READ) { it.state() } }.exceptionOrNull()
   checkNotNull(caught);val first=checkNotNull(source.retainedFailure());val oldFinishes=VeilMatrixSourcePublicNative.finishCalls
   VeilMatrixSourcePublicNative.finishStatus=0;VeilMatrixSourcePublicNative.transactionOutcome=outcome
   val n=Native();val business=VeilNativeMessageBusiness.control(n,binding)
   val snapshot=business.readLocalOnly(emptyMap())
   check(source.retainedFailure()===first)
   val field=source.javaClass.getDeclaredField("transaction").also { it.isAccessible=true }
   check(field.get(source)!=null) // no read fallback drains the selected original
   check(VeilMatrixSourcePublicNative.outcomeQueries==0)
   check(VeilMatrixSourcePublicNative.finishCalls==oldFinishes)
   check(VeilMatrixSourcePublicNative.beginKinds==listOf(3))
   check(VeilMatrixSourcePublicNative.prepareCalls==0 && VeilMatrixSourcePublicNative.executeCalls==0 && VeilMatrixSourcePublicNative.recordWriteAttempts==0)
   println("outcome=$outcome kind=${snapshot["kind"]} firstPreserved=${source.retainedFailure()===first} outcomeQueries=${VeilMatrixSourcePublicNative.outcomeQueries} finishBefore=$oldFinishes finishAfter=${VeilMatrixSourcePublicNative.finishCalls} begins=${VeilMatrixSourcePublicNative.beginKinds}")
  }
 }
}
