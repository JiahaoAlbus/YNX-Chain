package com.ynxweb4.wallet

internal fun registerCustody(packages: MutableList<com.facebook.react.ReactPackage>) {
    check(BuildConfig.APPLICATION_ID == "com.ynxweb4.wallet.offline" && BuildConfig.BUILD_TYPE == "offline")
}
