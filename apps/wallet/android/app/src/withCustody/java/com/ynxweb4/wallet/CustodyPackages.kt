package com.ynxweb4.wallet

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

internal fun registerCustody(packages: MutableList<com.facebook.react.ReactPackage>) {
    packages.add(com.ynx.wallet.pq.YNXPQCustodyPackage())
    if (BuildConfig.BUILD_TYPE != "release") return
    packages.add(object : BaseReactPackage() {
        override fun getModule(name: String, reactContext: ReactApplicationContext) =
            if (name == "YNXApprovalSetup") ApprovalSetup(reactContext) else null
        override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
            val name = "YNXApprovalSetup"
            mapOf(name to ReactModuleInfo(name, ApprovalSetup::class.java.name, false, false, false, false))
        }
    })
}
