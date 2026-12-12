package com.ynx.social.matrix
import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
/** PUBLIC packet controls only: no Source, signing, HTTP or authority fixture. */
class VeilNativePrekeyReadPacketTest {
 private val nonce=ByteArray(32){7};private val frame="PUBLIC-FRAME-DATA".toByteArray();private val proof="{}".toByteArray()
 private fun magic(s:String)=(s+"\u0000").toByteArray()
 private fun prepared(f:ByteArray=frame)=ByteBuffer.allocate(44+f.size).put(magic("YNXPKD1")).putInt(f.size).put(f).put(nonce).array()
 private fun produced(f:ByteArray=frame,p:ByteArray=proof,n:ByteArray=nonce)=ByteBuffer.allocate(48+f.size+p.size).put(magic("YNXPKL1")).putInt(f.size).put(f).putInt(p.size).put(p).put(n).array()
 private fun retained(state:Int,p:ByteArray)=ByteBuffer.allocate(48+p.size).put(magic("YNXPKQ2")).putInt(state).put(nonce).putInt(p.size).put(p).array()
 @Test fun preparedFrameAndNonceAreIndependentData(){val raw=prepared();val(f,n)=VeilNativePrekeyRequestJni.readPreparedData(raw);raw.fill(0);assertArrayEquals(frame,f);assertArrayEquals(nonce,n)}
 @Test fun producedProofRequiresSamePreparedFrameAndNonce(){val raw=produced();val p=VeilNativePrekeyRequestJni.readProducedData(raw,frame,nonce);raw.fill(0);assertArrayEquals(proof,p);assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readProducedData(produced(),byteArrayOf(1),nonce)};assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readProducedData(produced(),frame,ByteArray(32))}}
 @Test fun oldWriteProofAndTruncatedPacketsCannotBecomeReadProof(){for(raw in listOf(produced().copyOf(20),produced().also{it[6]='P'.code.toByte()},produced()+byteArrayOf(0)))assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readProducedData(raw,frame,nonce)}}
 @Test fun frameBoundsAndHostileLengthsRejectBeforeAllocation(){for(raw in listOf(prepared(ByteArray(16385)),prepared().also{ByteBuffer.wrap(it).putInt(8,-1)},prepared().copyOf(43)))assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readPreparedData(raw)}}
 @Test fun completeRetainedPacketsRemainDataAndNeverUseProduceParser(){for(state in 1..2){val raw=retained(state,produced());assertEquals(state,VeilNativePrekeyRequestJni.readRetainedData(raw,nonce));assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readProducedData(raw,frame,nonce)}}}
 @Test fun partialUnknownPreservesOpaqueOriginalData(){for(p in listOf(byteArrayOf(),byteArrayOf(1,2,3)))assertEquals(3,VeilNativePrekeyRequestJni.readRetainedData(retained(3,p),nonce));assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readRetainedData(retained(1,byteArrayOf()),nonce)}}
 @Test fun retainedWrongNonceStateAndLengthAreRejected(){for(raw in listOf(retained(0,byteArrayOf()),retained(4,byteArrayOf()),retained(3,byteArrayOf()).also{it[12]=8},retained(3,byteArrayOf())+byteArrayOf(0)))assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readRetainedData(raw,nonce)}}
 @Test fun maximumProofUsesTheFrozenBound(){val p=ByteArray(655360){65};assertArrayEquals(p,VeilNativePrekeyRequestJni.readProducedData(produced(p=p),frame,nonce));assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readProducedData(produced(p=ByteArray(655361)),frame,nonce)}}
 private fun oldPacket(f:ByteArray=frame,j:ByteArray="PUBLIC-ORIGINAL-AUTHORIZE-DATA".toByteArray(),n:ByteArray=nonce)=ByteBuffer.allocate(48+f.size+j.size).put(magic("YNXPKA1")).putInt(f.size).put(f).putInt(j.size).put(j).put(n).array()
 private fun oldRetained(state:Int,first:Int,p:ByteArray)=ByteBuffer.allocate(52+p.size).put(magic("YNXPKQ1")).putInt(state).putInt(first).put(nonce).putInt(p.size).put(p).array()
 @Test fun nativeAuthorizeReadbackRecoversOnlyOriginalOwnedData(){for(state in 1..2){val raw=oldRetained(state,if(state==1)0 else 37,oldPacket());val data=VeilNativePrekeyRequestJni.retainedAuthorizeData(raw)!!;raw.fill(0);assertArrayEquals("PUBLIC-ORIGINAL-AUTHORIZE-DATA".toByteArray(),data[0]);assertArrayEquals(frame,data[1]);assertArrayEquals(nonce,data[2])}}
 @Test fun partialNativeAuthorizeCannotConstructAnOriginal(){assertNull(VeilNativePrekeyRequestJni.retainedAuthorizeData(oldRetained(3,0,byteArrayOf())));assertNull(VeilNativePrekeyRequestJni.retainedAuthorizeData(oldRetained(3,37,byteArrayOf(1,2,3))))}
 @Test fun nativeAuthorizeReadbackRejectsChangedNonceStateAndTruncation(){for(raw in listOf(oldRetained(1,37,oldPacket()),oldRetained(2,0,oldPacket()),oldRetained(1,0,oldPacket(n=ByteArray(32))),oldRetained(1,0,oldPacket()).dropLast(1).toByteArray()))assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.retainedAuthorizeData(raw)}}
 @Test fun oldAndReadRetainedDomainsCannotBeConfused(){assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.retainedAuthorizeData(retained(1,produced()))};assertThrows(IllegalArgumentException::class.java){VeilNativePrekeyRequestJni.readRetainedData(oldRetained(1,0,oldPacket()),nonce)}}

}
