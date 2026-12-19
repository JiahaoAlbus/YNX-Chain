package com.ynx.social.matrix
import org.junit.Test
import org.junit.Assert.*
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicInteger

/** Anonymous, synthetic byte-carrier controls. A valid frame is not a grant. */
class VeilQaNativeRegistrationTest {
 private val app = VeilQaLoginRegistration.Installation(19,"a".repeat(64),"b".repeat(64))
 private fun frame(count:Int=6, size:Int=4):ByteArray {
    val out=ByteBuffer.allocate(10+count*(4+size))
    out.put("YNXSGN02".toByteArray()).putShort(count.toShort())
    repeat(count){i -> out.putInt(size).put(ByteArray(size){(i+1).toByte()})}
    return out.array()
 }
 private fun call(bytes:ByteArray=frame(),edit:(Response.Builder)->Unit={},installed:()->VeilQaLoginRegistration.Installation={app},
                  current:()->Unit={},watch:(Request)->Unit={}):ByteArray {
    val f=VeilSocialQaLoginTransport.configure(VeilSocialLoginProfile.M1_QA).addInterceptor{c->
       val r=c.request();watch(r)
       Response.Builder().request(r).protocol(Protocol.HTTP_1_1).message("control").code(200)
         .header("Content-Type",VeilQaNativeRegistration.MIME).header("Content-Length",bytes.size.toString())
         .header("Cache-Control","no-store").body(bytes.toResponseBody(null)).apply(edit).build()
    }.build()
    return VeilQaNativeRegistration.read(f,installed,current)
 }
 @Test fun exactAnonymousPreservesProfileCertificateRegistrationAndWithdrawals() {
    for(n in listOf(4,5,259)){
       var reads=0;val input=frame(n)
       val out=call(input,watch={r->
           reads++
           assertEquals("https://social.ynxweb4.com/m1qa/v4/login/native-registration",r.url.toString())
           assertEquals("GET",r.method);assertNull(r.body)
           assertEquals(setOf("Origin","Accept","Accept-Encoding","Cache-Control","Connection"),r.headers.names())
           assertEquals("close",r.header("Connection"))
           assertEquals("identity",r.header("Accept-Encoding"))
           assertEquals("application/vnd.ynx.social.qa.native.v2",r.header("Accept"))
           VeilSocialQaLoginTransport.requireRequest(r)
           for(name in listOf("Cookie","Authorization","Proxy-Authorization","Origin","Host","Connection","X-YNX-Social-Login-Original","Range")){
               assertTrue(runCatching{VeilSocialQaLoginTransport.requireRequest(r.newBuilder().addHeader(name,"other").build())}.isFailure)
           }
           assertTrue(runCatching{VeilSocialQaLoginTransport.requireRequest(r.newBuilder().url(r.url.toString()+"?id=example").build())}.isFailure)
       })
       assertEquals(1,reads)
       assertEquals(19,ByteBuffer.wrap(out).int)
       assertEquals(app.artifact+app.certificate,out.copyOfRange(4,132).toString(Charsets.US_ASCII))
       assertArrayEquals(input,out.copyOfRange(132,out.size))
    }
 }
 @Test fun onlyCompleteFramesReachIndependentSignatureCheck() {
    val bytes=frame()
    for(data in listOf(frame(3),frame(260),frame(4,16385),frame(4,0),bytes+0.toByte(),bytes.copyOf(bytes.size-1),bytes.clone().apply{this[0]=0},
       bytes.clone().apply{this[10]=0x7f},bytes.clone().apply{this[9]=7})){
         assertTrue(runCatching{call(data)}.isFailure)
    }
    for(h in listOf("Content-Type","Cache-Control","Content-Length","Transfer-Encoding","Set-Cookie","Content-Encoding","Content-Range","Location","Trailer")){
        assertTrue(h,runCatching{call(edit={it.addHeader(h,"untrusted")})}.isFailure)
    }
    for(s in listOf(206,301,401,404,409,503)){
        var count=0
        assertTrue(runCatching{call(edit={it.code(s)},watch={count++})}.isFailure)
        assertEquals(1,count)
    }
 }
 @Test fun replacementAndLateStopInvalidateTheWholeLookup() {
    val n=AtomicInteger()
    assertTrue(runCatching{call(installed={if(n.incrementAndGet()==1)app else app.copy(version=20)})}.isFailure)
    var checks=0
    call(current={checks++})
    for(stop in 1..checks) {
        var count=0
        assertTrue(runCatching{call(current={check(++count!=stop)})}.isFailure)
        assertEquals(stop,count)
    }
 }
}
