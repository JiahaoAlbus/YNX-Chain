package com.ynx.social.matrix
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import java.util.concurrent.atomic.AtomicReference
fun pick(name:String):Any? {val c=Context();val a=Activity();val ui=VeilAttachmentUi(c){a};c.contentResolver.filename=name;c.contentResolver.input=java.io.ByteArrayInputStream(byteArrayOf(42));val result=AtomicReference<Any?>();val t=Thread{try{result.set(ui.choose{})}catch(e:Throwable){result.set(e)}};t.start();val until=System.nanoTime()+5_000_000_000L;while(a.picks==0&&System.nanoTime()<until)Thread.sleep(1);check(a.picks==1);ui.onActivityResult(a,0x5941,Activity.RESULT_OK,Intent().apply{data=Uri("content://public")});t.join(5000);check(!t.isAlive);ui.close();return result.get()}
fun descriptor(name:String) {VeilSourceAttachmentContent.Descriptor("123e4567-e89b-42d3-a456-426614174000","!room","@alice","@bob",name,"application/octet-stream","",1,57,"0".repeat(64),"0".repeat(64),ByteArray(32)).close()}
fun main(){for(n in listOf("中文😀.png","x".repeat(255),"x".repeat(253)+"😀","x".repeat(254)+"😀")){val r=pick(n);check(r is VeilAttachmentUi.Selected);println("input=${n.length} selected=${r.name.length} last=${r.name.last().code.toString(16)}");check(r.name == if(n.length==256) "x".repeat(254) else n);descriptor(r.name);check(r.clear.contentEquals(byteArrayOf(42)))};for(n in listOf("bad\uD800name","bad\uDC00name")){val r=pick(n);check(r is IllegalArgumentException && r.message=="VEIL_ATTACHMENT_NAME_INVALID")};println("PASS actual choose and descriptor PUBLIC name controls")}
