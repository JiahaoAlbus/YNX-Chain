package com.ynx.social.matrix
object VeilSourceAttachmentCrypto { const val MAX_CLEAR=1000000; fun seal(k:ByteArray,a:ByteArray,c:ByteArray,g:()->Unit):ByteArray=error("not used");fun open(k:ByteArray,a:ByteArray,c:ByteArray,g:()->Unit):ByteArray=error("not used") }
object VeilMatrixProductBinding { class Route(val roomId:String,val remoteSender:String,val localSender:String) }
