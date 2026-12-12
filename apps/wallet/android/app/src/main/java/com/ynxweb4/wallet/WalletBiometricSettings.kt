package com.ynxweb4.wallet

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

private const val NAME = "YNXWalletBiometricSettings"

internal class WalletBiometricSettingsPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext) =
    if (name == NAME) WalletBiometricSettings(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(NAME to ReactModuleInfo(NAME, WalletBiometricSettings::class.java.name, false, false, false, false))
  }
}

// Diagnostics and navigation only. No credential, enrollment result or approval crosses this bridge.
internal class WalletBiometricSettings(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = NAME

  @ReactMethod
  fun readAvailability(promise: Promise) {
    try {
      val manager = BiometricManager.from(reactApplicationContext)
      val strong = manager.canAuthenticate(BIOMETRIC_STRONG)
      promise.resolve(Arguments.createMap().apply {
        putInt("strong", strong)
        // A weak enrollment can explain a failure, never satisfy the strong check.
        if (strong != BiometricManager.BIOMETRIC_SUCCESS) putInt("weak", manager.canAuthenticate(BIOMETRIC_WEAK))
      })
    } catch (error: RuntimeException) {
      promise.reject("BIOMETRIC_STATUS_UNAVAILABLE", "Cannot check system biometrics", error)
    }
  }

  @ReactMethod
  fun openEnrollment(promise: Promise) {
    val context = reactApplicationContext
    context.runOnUiQueueThread {
      val activity = context.currentActivity
      if (activity == null || activity.isFinishing || activity.isDestroyed || context.lifecycleState != LifecycleState.RESUMED) {
        promise.reject("SETTINGS_UNAVAILABLE", "Wallet must be in the foreground")
        return@runOnUiQueueThread
      }
      // RN Linking.sendIntent writes JS numbers as Double; Settings expects an Integer.
      val opened = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
        openSystemSettings(activity, Intent(Settings.ACTION_BIOMETRIC_ENROLL).apply {
          putExtra(Settings.EXTRA_BIOMETRIC_AUTHENTICATORS_ALLOWED, BIOMETRIC_STRONG)
        })
      if (opened || openSystemSettings(activity, Intent(Settings.ACTION_SECURITY_SETTINGS))) {
        promise.resolve(null)
      } else {
        promise.reject("SETTINGS_UNAVAILABLE", "Open the device security settings")
      }
    }
  }

  private fun openSystemSettings(activity: Activity, intent: Intent): Boolean {
    return try {
      val handler = activity.packageManager.resolveActivity(intent, PackageManager.MATCH_SYSTEM_ONLY)?.activityInfo
        ?: return false
      intent.setClassName(handler.packageName, handler.name)
      activity.startActivity(intent)
      true
    } catch (_: RuntimeException) {
      false
    }
  }
}
