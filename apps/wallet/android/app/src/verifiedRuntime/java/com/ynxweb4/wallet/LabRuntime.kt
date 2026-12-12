package com.ynxweb4.wallet

import android.content.Context
import java.security.MessageDigest
import java.util.zip.ZipFile

internal object LabRuntime {
    private const val LIBRARY = "lib/arm64-v8a/libynx_artifact_release.so"

    fun verify(context: Context, hash: String, load: () -> Boolean) {
        // Check the bytes installed in this APK, not a copy in app data.
        val digest = MessageDigest.getInstance("SHA-256")
        ZipFile(context.applicationInfo.sourceDir).use { apk ->
            apk.getInputStream(checkNotNull(apk.getEntry(LIBRARY))).use { input ->
                val block = ByteArray(65536)
                while (true) {
                    val n = input.read(block)
                    if (n < 0) break
                    digest.update(block, 0, n)
                }
            }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != hash) throw LinkageError()
        System.loadLibrary("ynx_lab_runtime")
        if (!load()) throw LinkageError()
    }
}
