package com.ynxweb4.cloud

import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDatabaseCorruptException
import android.database.DatabaseErrorHandler
import android.system.Os
import android.system.OsConstants
import android.system.ErrnoException
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.ViewManager
import java.io.File

// Android's default corruption handler can delete database files and sidecars.
// Preserve original records and let the operation fail closed instead.
private val preserveOriginalOnCorruption = DatabaseErrorHandler { throw SQLiteDatabaseCorruptException("Original database unavailable") }

class CloudAtomicClaimPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(CloudAtomicClaim(context), CloudLocalDraft(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<in Nothing, in Nothing>> = emptyList()
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    when (name) { "YNXCloudAtomicClaim" -> CloudAtomicClaim(reactContext); "YNXCloudLocalDraft" -> CloudLocalDraft(reactContext); else -> null }
}

/** Separate local drafts only. They are not claim history, authority or send permission. */
class CloudLocalDraft(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "YNXCloudLocalDraft"
  // SQLiteDatabase opens by path; lstat does not bind the file it opens.
  // Keep the native bridge closed as well as the JS gate until this is resolved
  // and the actual Android implementation has passed device qualification.
  private val pathIdentityQualified = false
  private val schema = "CREATE TABLE local_draft (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL)"
  private fun openDraft(create: Boolean): SQLiteDatabase {
    val path = File(context.noBackupFilesDir, "cloud-multipart-local-drafts-v1.sqlite3")
    val fresh = create && path.createNewFile()
    if (fresh) for (suffix in arrayOf("-journal", "-wal", "-shm")) {
      try { Os.lstat(path.absolutePath + suffix); throw IllegalStateException("draft unavailable") }
      catch (e: ErrnoException) { if (e.errno != OsConstants.ENOENT) throw e }
    }
    val stat = Os.lstat(path.absolutePath)
    if (!OsConstants.S_ISREG(stat.st_mode) || stat.st_nlink != 1L) throw IllegalStateException("draft unavailable")
    val db = SQLiteDatabase.openDatabase(path.absolutePath, null, (if (create) SQLiteDatabase.OPEN_READWRITE else SQLiteDatabase.OPEN_READONLY) or SQLiteDatabase.NO_LOCALIZED_COLLATORS, preserveOriginalOnCorruption)
    try {
      db.execSQL("PRAGMA busy_timeout=5000")
      if (fresh) db.execSQL(schema)
      val valid = db.rawQuery("SELECT sql FROM sqlite_master WHERE type='table' AND name='local_draft'", null).use { it.moveToFirst() && it.getString(0) == schema && !it.moveToNext() }
      if (!valid) throw IllegalStateException("draft unavailable")
      val onlyDraft = db.rawQuery("SELECT count(*) FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'", null).use { it.moveToFirst() && it.getInt(0) == 1 && !it.moveToNext() }
      val intact = db.rawQuery("PRAGMA quick_check(1)", null).use { it.moveToFirst() && it.getString(0) == "ok" && !it.moveToNext() }
      if (!onlyDraft || !intact) throw IllegalStateException("draft unavailable")
      if (create) {
        val journal = db.rawQuery("PRAGMA journal_mode=DELETE", null).use { it.moveToFirst() && it.getString(0).equals("delete", true) }
        if (!journal) throw IllegalStateException("draft unavailable")
        db.execSQL("PRAGMA synchronous=FULL")
      }
      return db
    } catch (e: Exception) { db.close(); throw e }
  }
  @ReactMethod fun create(id: String, body: String, digest: String, promise: Promise) {
    if (!pathIdentityQualified) { promise.resolve("UNKNOWN"); return }
    if (!id.matches(Regex("^[0-9a-f]{32}$")) || !digest.matches(Regex("^[0-9a-f]{64}$")) || body.length !in 1..8192 || body.toByteArray(Charsets.UTF_8).size !in 1..8192) { promise.resolve("UNKNOWN"); return }
    var db: SQLiteDatabase? = null; var result = "UNKNOWN"
    try {
      val opened = openDraft(true); db = opened; opened.beginTransaction()
      try {
        opened.execSQL("INSERT OR IGNORE INTO local_draft(id,body,digest) VALUES(?,?,?)", arrayOf(id, body, digest))
        val inserted = opened.rawQuery("SELECT changes()", null).use { it.moveToFirst() && it.getInt(0) == 1 }
        opened.setTransactionSuccessful(); result = if (inserted) "STORED" else "EXISTS"
      } finally { opened.endTransaction() }
    } catch (_: Exception) { result = "UNKNOWN" } finally { try { db?.close() } catch (_: Exception) { result = "UNKNOWN" } }
    promise.resolve(result)
  }
  @ReactMethod fun read(id: String, promise: Promise) {
    if (!pathIdentityQualified) { promise.resolve(null); return }
    if (!id.matches(Regex("^[0-9a-f]{32}$"))) { promise.resolve(null); return }
    var db: SQLiteDatabase? = null; var result: com.facebook.react.bridge.WritableMap? = null
    try {
      val opened = openDraft(false); db = opened
      opened.rawQuery("SELECT body,digest FROM local_draft WHERE id=? AND length(CAST(body AS BLOB)) BETWEEN 1 AND 8192 AND length(digest)=64", arrayOf(id)).use {
        if (it.moveToFirst()) { val body=it.getString(0); val digest=it.getString(1); if (body.toByteArray(Charsets.UTF_8).size in 1..8192 && digest.matches(Regex("^[0-9a-f]{64}$")) && !it.moveToNext()) { result=Arguments.createMap().apply { putString("body",body); putString("digest",digest) } } }
      }
    } catch (_: Exception) { result = null } finally { try { db?.close() } catch (_: Exception) { result = null } }
    promise.resolve(result)
  }
}

/** Candidate only: app activation remains disabled pending device qualification. */
class CloudAtomicClaim(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "YNXCloudAtomicClaim"
  // Direct bridge callers need the same qualification as the JS path.
  private val nativeClaimQualified = false

  // Read-only diagnostics: presence and integrity do not prove complete history.
  @ReactMethod
  fun historyStatus(promise: Promise) {
    var db: SQLiteDatabase? = null
    var result = "UNKNOWN"
    try {
      val path = File(context.noBackupFilesDir, "cloud-original-claim-v1.db")
      val opened = SQLiteDatabase.openDatabase(path.absolutePath, null, SQLiteDatabase.OPEN_READONLY, preserveOriginalOnCorruption)
      db = opened
      val schema = opened.rawQuery("SELECT sql FROM sqlite_master WHERE type='table' AND name='original_claim'", null).use {
        it.moveToFirst() && it.getString(0) == "CREATE TABLE original_claim (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL)" && !it.moveToNext()
      }
      val integrity = opened.rawQuery("PRAGMA quick_check(1)", null).use {
        it.moveToFirst() && it.getString(0) == "ok" && !it.moveToNext()
      }
      if (schema && integrity) result = "PRESENT_UNVERIFIED"
    } catch (_: Exception) { result = "UNKNOWN" } finally { try { db?.close() } catch (_: Exception) { result = "UNKNOWN" } }
    promise.resolve(result)
  }

  @ReactMethod
  fun claim(id: String, digest: String, promise: Promise) {
    if (!nativeClaimQualified) { promise.resolve("UNKNOWN"); return }
    if (!id.matches(Regex("^[0-9a-f]{32}$")) || !digest.matches(Regex("^[0-9a-f]{64}$"))) {
      promise.resolve("UNKNOWN"); return
    }
    var db: SQLiteDatabase? = null
    var result = "UNKNOWN"
    try {
      val path = File(context.noBackupFilesDir, "cloud-original-claim-v1.db")
      // Missing database may mean a lost claim history; never recreate it here.
      val opened = SQLiteDatabase.openDatabase(path.absolutePath, null, SQLiteDatabase.OPEN_READWRITE, preserveOriginalOnCorruption)
      db = opened
      val mode = opened.rawQuery("PRAGMA journal_mode=DELETE", null).use { it.moveToFirst() && it.getString(0).equals("delete", ignoreCase = true) }
      if (!mode) throw IllegalStateException("journal mode")
      opened.execSQL("PRAGMA synchronous=FULL")
      val synchronous = opened.rawQuery("PRAGMA synchronous", null).use { it.moveToFirst() && it.getInt(0) == 2 }
      if (!synchronous) throw IllegalStateException("synchronous mode")
      opened.execSQL("PRAGMA busy_timeout=5000")
      val schema = opened.rawQuery("SELECT sql FROM sqlite_master WHERE type='table' AND name='original_claim'", null).use {
        it.moveToFirst() && it.getString(0) == "CREATE TABLE original_claim (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL)" && !it.moveToNext()
      }
      if (!schema) throw IllegalStateException("claim schema unavailable")
      opened.beginTransaction()
      try {
        opened.execSQL("INSERT OR IGNORE INTO original_claim(id,digest) VALUES(?,?)", arrayOf(id, digest))
        val inserted = opened.rawQuery("SELECT changes()", null).use { it.moveToFirst() && it.getInt(0) == 1 }
        val matches = opened.rawQuery("SELECT digest FROM original_claim WHERE id=?", arrayOf(id)).use {
          it.moveToFirst() && it.getString(0) == digest && !it.moveToNext()
        }
        if (!matches) throw IllegalStateException("claim mismatch")
        opened.setTransactionSuccessful()
        result = if (inserted) "CLAIMED" else "EXISTS"
      } finally { opened.endTransaction() }
    } catch (_: Exception) { result = "UNKNOWN" } finally { try { db?.close() } catch (_: Exception) { result = "UNKNOWN" } }
    promise.resolve(result)
  }
}
