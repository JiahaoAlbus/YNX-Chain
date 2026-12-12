package android.system
class ErrnoException(s:String,code:Int):Exception(s)
object OsConstants { const val EINVAL=22 }