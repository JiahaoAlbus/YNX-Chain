package com.ynxweb4.wallet

import android.app.Activity
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.os.Build
import android.security.ConfirmationPrompt
import androidx.biometric.BiometricManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.bridge.WritableMap

// Point-in-time device conditions and fixed local file metadata only.
// No alias access, original file contents, credential or selected account.
// The native approval code always performs its own checks when the user proceeds.
internal fun approvalReadiness(host: Activity): WritableMap {
    val api = Build.VERSION.SDK_INT
    val strong = runCatching {
        when (BiometricManager.from(host).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)) {
            BiometricManager.BIOMETRIC_SUCCESS -> "enrolled"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "setup"
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "missing"
            else -> "unknown"
        }
    }.getOrDefault("unknown")
    val installation = runCatching { EnrollmentStore.installation(host) }.getOrNull()
    var issuerFingerprint: String? = null
    var minimum: Int? = null
    val pin = runCatching {
        val assets = checkNotNull(host.assets.list(""))
        when {
            DeviceChallenge.ASSET !in assets && IssuerChallenge.ASSET !in assets -> "missing"
            api < 28 -> "unsupported"
            useLegacy(assets) -> {
                val challenge = host.assets.open(DeviceChallenge.ASSET).use { DeviceChallenge.read(it) }
                if (challenge.live(now())) {
                    minimum = challenge.level
                    "legacy"
                } else "expired"
            }
            else -> {
                val issuer = host.assets.open(IssuerChallenge.ASSET).use { IssuerChallenge.read(it) }
                minimum = issuer.minimum
                issuerFingerprint = issuer.keyHash
                "present"
            }
        }
    }.getOrDefault("invalid")
    fun probe(check: () -> Boolean): String =
        runCatching { if (check()) "yes" else "no" }.getOrDefault("unknown")
    return Arguments.createMap().apply {
        putInt("api", api)
        putString("enrollmentRecords", EnrollmentStore.recordPresence(host))
        putString("lock", probe { checkNotNull(host.getSystemService(KeyguardManager::class.java)).isDeviceSecure })
        putString("strong", strong)
        putString("confirmation", probe { api >= 28 && ConfirmationPrompt.isSupported(host) })
        putString("strongBox", probe { api >= 31 && host.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE) })
        putString("issuer", pin)
        installation?.let {
            putString("build", it.version.toString())
            putString("appSigner", it.signer)
            issuerFingerprint?.let { hash -> putString("issuerFingerprint", hash) }
        }
        minimum?.let { putInt("minimum", it) }
    }
}

// First-launch requests are independent of an account. Repeat the Android
// credential checks at the write boundary without accepting JS observations.
internal fun requireRequestDevice(host: Activity, issuer: IssuerChallenge) {
    val api = Build.VERSION.SDK_INT
    check(api >= 30)
    requireNewRequestDevice(api, checkNotNull(host.getSystemService(KeyguardManager::class.java)).isDeviceSecure,
        BiometricManager.from(host).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS, issuer.minimum, ConfirmationPrompt.isSupported(host),
        api >= 31 && host.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE))
}

// Both variants use the same foreground and installed-APK checks.
// Only the release module exports separate enrollment actions.
internal class ApprovalInspection(private val ctx: ReactApplicationContext) {
    private val inspecting = java.util.concurrent.atomic.AtomicBoolean()
    fun inspectDevice(promise: Promise) {
        ctx.runOnUiQueueThread {
            if (!inspecting.compareAndSet(false, true)) {
                promise.reject("DEVICE_CHECK_BUSY", "A check is already in progress")
                return@runOnUiQueueThread
            }
            fun failed() {
                inspecting.set(false)
                promise.reject("DEVICE_CHECK_UNAVAILABLE", "Bring Wallet to the foreground and check again")
            }
            try {
                val host = checkNotNull(ctx.currentActivity)
                fun active() = ctx.currentActivity === host && ctx.lifecycleState == LifecycleState.RESUMED &&
                    host.hasWindowFocus() && !host.isFinishing && !host.isDestroyed
                check(active())
                val expected = runCatching { EnrollmentStore.installation(host) }.getOrNull()
                val owner = host.applicationContext
                // Stream off the UI thread. A split APK, partial read or
                // replacement must never be shown as the full reviewed APK.
                Thread {
                    val hash = expected?.let { runCatching { EnrollmentStore.apkHash(owner, it) }.getOrNull() }
                    ctx.runOnUiQueueThread {
                        try {
                            check(active())
                            val result = approvalReadiness(host)
                            if (hash != null && expected == EnrollmentStore.installation(host))
                                result.putString("apkSha256", hash)
                            check(active())
                            inspecting.set(false)
                            promise.resolve(result)
                        } catch (_: Exception) { failed() }
                    }
                }.start()
            } catch (_: Exception) { failed() }
        }
    }
}
