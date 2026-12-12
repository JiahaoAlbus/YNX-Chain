package android.content
import android.net.Uri
import android.database.Cursor
open class Context { var failRevoke=false; var revokes=0; var entered:java.util.concurrent.CountDownLatch?=null; var proceed:java.util.concurrent.CountDownLatch?=null; val packageName="fixture"; val contentResolver=ContentResolver(); fun revokeUriPermission(u:Uri,flags:Int){revokes++; entered?.countDown(); proceed?.await(); if(failRevoke) throw IllegalStateException("PUBLIC revoke failure")}; fun <T> getSystemService(c:Class<T>):T = c.getDeclaredConstructor().newInstance() }
class ContentResolver { var input:java.io.InputStream?=null; fun query(u:Uri,p:Array<String>,a:String?,b:Array<String>?,c:String?):Cursor?=null; fun getType(u:Uri):String?=null; fun openInputStream(u:Uri):java.io.InputStream?=input }
open class ContentProvider { var context:Context?=null; open fun onCreate()=true; open fun getType(u:Uri):String?=null; open fun query(u:Uri,p:Array<out String>?,s:String?,a:Array<out String>?,o:String?):Cursor?=null; open fun openFile(u:Uri,m:String):android.os.ParcelFileDescriptor?=null; open fun insert(u:Uri,v:ContentValues?):Uri?=null; open fun delete(u:Uri,s:String?,a:Array<out String>?)=0; open fun update(u:Uri,v:ContentValues?,s:String?,a:Array<out String>?)=0 }
class ContentValues
class ClipData { companion object { fun newRawUri(n:String,u:Uri)=ClipData() } }
class Intent(val action:String="") { var type:String?=null; var data:Uri?=null; var clipData:ClipData?=null; fun addCategory(s:String){}; fun addFlags(i:Int){}; fun setDataAndType(u:Uri,m:String){data=u;type=m}; companion object { const val ACTION_OPEN_DOCUMENT="pick"; const val ACTION_VIEW="view"; const val CATEGORY_OPENABLE="open"; const val FLAG_GRANT_READ_URI_PERMISSION=1; fun createChooser(i:Intent,n:String)=i } }
