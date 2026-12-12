package android.os
class Looper { companion object { val main=Looper(); fun getMainLooper()=main; fun myLooper():Looper?=null } }
class Handler(val looper:Looper) { fun post(f:()->Unit):Boolean { if(rejectPost) return false; if(queuePost) posted.add(f) else f(); return true }; fun postDelayed(f:()->Unit,ms:Long):Boolean { if(rejectTimer) return false; timers.add(f); return true }; companion object { var rejectPost=false; var queuePost=false; var rejectTimer=false; val posted= java.util.Collections.synchronizedList(mutableListOf<()->Unit>()); val timers= mutableListOf<()->Unit>() } }
class HandlerThread(n:String) { val looper=Looper(); fun start(){} }
object SystemClock { var now=0L; fun elapsedRealtime()=now }
object Build { object VERSION { const val SDK_INT=26 } }
open class ProxyFileDescriptorCallback { open fun onGetSize():Long=0; open fun onRead(offset:Long,size:Int,data:ByteArray):Int=0; open fun onRelease(){} }
open class ParcelFileDescriptor { fun close(){}; class AutoCloseOutputStream(p:ParcelFileDescriptor):java.io.OutputStream(){ override fun write(b:Int){} }; companion object { const val MODE_READ_ONLY=0; fun createPipe()=arrayOf(ParcelFileDescriptor(),ParcelFileDescriptor()) } }