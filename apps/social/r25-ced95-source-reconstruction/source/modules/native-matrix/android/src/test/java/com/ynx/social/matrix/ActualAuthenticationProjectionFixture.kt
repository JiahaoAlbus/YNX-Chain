package com.ynx.social.matrix

import java.util.concurrent.CompletableFuture

/** Exact production presentation fragment only. Does not invoke Native or grant authority. */
internal class ActualAuthenticationProjectionFixture {
 private val gate=Any()
 private var destroyed=false
 private val lifecycle=object { fun isOpen()=true }
 private val owner=Any()
 private var authenticatedSetup:CompletableFuture<Map<String,String>>?=null
 private var authenticatedSetupRetryable=false
 private var acceptedDeviceRecovery:VeilCryptoEngineOwner.ProductRecoveryObservation?=null
    private fun setupProjection(status: String) = mapOf(
        "status" to status, "nativeBoundary" to "REQUIRED", "deviceAuthorization" to "REQUIRED"
    )
    private fun recoveredProductStatusLocked(): String? = when (acceptedDeviceRecovery) {
        VeilCryptoEngineOwner.ProductRecoveryObservation.ATTACHED_OBSERVED -> "NATIVE_PRODUCT_ATTACHED_OBSERVED"
        VeilCryptoEngineOwner.ProductRecoveryObservation.DEVICE_CURRENT_SOURCE_REQUIRED -> "ENROLLMENT_ACCEPTED_PRODUCT_SOURCE_REQUIRED"
        else -> null
    }
 fun render(status:String,recoveredProduct:VeilCryptoEngineOwner.ProductRecoveryObservation?,closed:Boolean=false):Map<String,String>{
 destroyed=closed
 val current=owner
 val retryable=false
 val retained=CompletableFuture<Map<String,String>>()
 authenticatedSetup=retained
                        synchronized(gate) {
                            val currentOriginal = !destroyed && lifecycle.isOpen() && owner === current && authenticatedSetup === retained
                            authenticatedSetupRetryable = currentOriginal && retryable
                            if (currentOriginal && status == "LOCAL_KEYS_AUTHENTICATED")
                                acceptedDeviceRecovery = recoveredProduct
                            // Keep the existing exact three-field RN contract.
                            // Recovery selection remains private Native-owner DATA.
                            retained.complete(setupProjection(if (currentOriginal) status else "UNAVAILABLE"))
                        }
 return retained.join()
 }
 fun followup()=setupProjection(recoveredProductStatusLocked()?:"CHALLENGE_REQUIRED")
}
