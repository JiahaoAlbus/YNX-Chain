package com.ynxweb4.wallet

import android.app.Activity
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.os.Build
import android.security.ConfirmationPrompt
import androidx.biometric.BiometricManager
import com.facebook.react.bridge.Arguments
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
