package com.ynx.social.matrix

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Read-only OS default-network observation; never probes a remote service. */
class VeilDeviceNetworkModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("YNXSocialDeviceNetwork")
        AsyncFunction("readDeviceNetwork") {
            try {
                val context = appContext.reactContext?.applicationContext
                val manager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                if (manager == null) "UNKNOWN" else {
                    val network = manager.activeNetwork
                    if (network == null) "OFFLINE"
                    else {
                        val capabilities = manager.getNetworkCapabilities(network)
                        when {
                            capabilities == null -> "UNKNOWN"
                            !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> "LOCAL_ONLY"
                            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> "INTERNET_VALIDATED"
                            else -> "INTERNET_UNVALIDATED"
                        }
                    }
                }
            } catch (_: SecurityException) { "UNKNOWN" }
              catch (_: RuntimeException) { "UNKNOWN" }
        }
    }
}
