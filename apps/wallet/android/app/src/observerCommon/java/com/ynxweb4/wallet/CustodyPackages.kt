package com.ynxweb4.wallet

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

internal fun registerCustody(packages: MutableList<com.facebook.react.ReactPackage>) {
    check(BuildConfig.APPLICATION_ID == "com.ynxweb4.wallet.observer" && BuildConfig.BUILD_TYPE == LabTransport.variant)
    // No custody, transaction or key API is registered in this application.
    packages.add(object : BaseReactPackage() {
        override fun getModule(name: String, reactContext: ReactApplicationContext) =
            if (name == LedgerObserver.NAME) LedgerObserver(reactContext) else null
        override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
            val name = LedgerObserver.NAME
            mapOf(name to ReactModuleInfo(name, LedgerObserver::class.java.name, false, false, false, false))
        }
    })
}
