package com.ynxweb4.wallet

internal fun registerCustody(packages: MutableList<com.facebook.react.ReactPackage>) {
    packages.add(com.ynx.wallet.pq.YNXPQCustodyPackage())
}
