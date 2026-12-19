package com.ynxweb4.wallet

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

internal fun registerCustody(packages: MutableList<com.facebook.react.ReactPackage>) {
    check(BuildConfig.APPLICATION_ID == "com.ynxweb4.wallet")
    check(BuildConfig.BUILD_TYPE == "custodyLab" ||
        (BuildConfig.BUILD_TYPE == "deviceLab" && BuildConfig.VERSION_CODE == 77 &&
            BuildConfig.VERSION_NAME == "1.0.71-testnet-preview-device-lab"))
    packages.add(com.ynx.wallet.pq.YNXPQCustodyPackage())
    packages.add(object : BaseReactPackage() {
        override fun getModule(name: String, reactContext: ReactApplicationContext) =
            when (name) {
                LedgerObserver.NAME -> LedgerObserver(reactContext)
                LabInspection.NAME -> LabInspection(reactContext)
                else -> null
            }
        override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
            mapOf(
                LedgerObserver.NAME to ReactModuleInfo(LedgerObserver.NAME,
                    LedgerObserver::class.java.name, false, false, false, false),
                LabInspection.NAME to ReactModuleInfo(LabInspection.NAME,
                    LabInspection::class.java.name, false, false, false, false)
            )
        }
    })
}

internal class LabInspection(ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    companion object { const val NAME = "YNXApprovalInspection" }
    private val inspection = ApprovalInspection(ctx)
    override fun getName() = NAME
    @ReactMethod fun inspectDevice(promise: Promise) = inspection.inspectDevice(promise)
}
