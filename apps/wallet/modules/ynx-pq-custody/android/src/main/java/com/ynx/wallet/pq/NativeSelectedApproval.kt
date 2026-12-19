package com.ynx.wallet.pq

import android.app.Activity
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import android.security.ConfirmationCallback
import android.security.ConfirmationPrompt
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import java.lang.ref.WeakReference
import java.security.KeyFactory
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** Android Protected Confirmation for ONE original action. Never a React method.
 * The EC key proves the local protected UI receipt only. Transaction signing
 * still requires the original dual PQ credentials and durable admission. */
internal class NativeSelectedApproval private constructor(
    activity: Activity, private val prompt: String, private val pin: ByteArray,
    private val extra: ByteArray, private val protection: Int, timeout: Int
) {
    private val host = WeakReference(activity)
    private val actor = Thread.currentThread()
    private val deadline = SystemClock.elapsedRealtime() + timeout
    private val answer = CompletableFuture<ByteArray?>()
    private val entered = AtomicBoolean()
    private val retired = AtomicBoolean()
    @Volatile private var ui: ConfirmationPrompt? = null
    private var signed: ByteArray? = null

    private external fun nativeSelectionStopped(): Boolean

    private fun live(): Boolean {
        val owner = host.get() ?: return false
        // Only the synchronous custody actor owns the selection scope.
        // The callback merely records what the UI returned. It cannot grant
        // approval without the actor rechecking revocation before signing.
        if (Thread.currentThread() === actor && nativeSelectionStopped()) retired.set(true)
        return !retired.get() && SystemClock.elapsedRealtime() < deadline &&
            owner === NativeSelectedAccountUI.resumedHost()
    }

    // Provisioning must pin the attested approval key in a reviewed release.
    // No creation, alias rotation, self-enrollment or public key from JS.
    private fun material(): Pair<PrivateKey, ECPublicKey> {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val public = ks.getCertificate(ALIAS).publicKey as ECPublicKey
        require(public.params.curve.field.fieldSize == 256)
        require(MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(public.encoded), pin))
        val key = ks.getKey(ALIAS, null) as PrivateKey
        val info = KeyFactory.getInstance("EC", "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
        require(info.keystoreAlias == ALIAS && info.isUserConfirmationRequired)
        require(info.origin == KeyProperties.ORIGIN_GENERATED && info.keySize == 256)
        require(info.purposes and KeyProperties.PURPOSE_SIGN != 0)
        val level = if (Build.VERSION.SDK_INT >= 31) when (info.securityLevel) {
            KeyProperties.SECURITY_LEVEL_STRONGBOX -> 3
            KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> 2
            else -> 0
        } else {
            @Suppress("DEPRECATION")
            if (info.isInsideSecureHardware) 2 else 0
        }
        require(level >= protection)
        return key to public
    }

    // The system callback must stay the only producer of the actual answer.
    // A revoke wakes this worker within one bounded wait, never by completing
    // a synthetic dismissal. close() still owns the original prompt and ACK.
    private fun awaitAnswer(): ByteArray? {
        while (!answer.isDone) {
            val remaining = deadline - SystemClock.elapsedRealtime()
            if (remaining <= 0) throw TimeoutException()
            if (nativeSelectionStopped()) {
                retired.set(true)
                runCatching { ui?.cancelPrompt() }
                return null
            }
            try {
                return answer.get(minOf(remaining, 100L), TimeUnit.MILLISECONDS)
            } catch (_: TimeoutException) {
                // Recheck on this same actor, including after a prompt race.
            }
        }
        return answer.getNow(null)
    }

    fun approve(): Int {
        if (Thread.currentThread() !== actor || Looper.myLooper() === Looper.getMainLooper() ||
            !live() || !entered.compareAndSet(false, true)) return 9901
        if (!pending.compareAndSet(null, this)) return 9902
        return try {
            val owner = host.get() ?: return 9902
            val (key, _) = material()
            val confirmation = ConfirmationPrompt.Builder(owner).setPromptText(prompt)
                .setExtraData(extra.copyOf()).build()
            if (!live()) return 9903
            val callback = object : ConfirmationCallback() {
                override fun onConfirmed(dataThatWasConfirmed: ByteArray) {
                    answer.complete(if (live()) dataThatWasConfirmed.copyOf() else null)
                }
                override fun onDismissed() { answer.complete(null) }
                override fun onCanceled() { answer.complete(null) }
                override fun onError(e: Throwable) { answer.completeExceptionally(e) }
            }
            ui = confirmation
            if (!live()) { ui = null; return 9903 }
            try {
                confirmation.presentPrompt(owner.mainExecutor, callback)
            } catch (e: android.security.ConfirmationAlreadyPresentingException) {
                answer.complete(null)
                return 9902
            } catch (e: android.security.ConfirmationNotAvailableException) {
                answer.complete(null)
                return 9902
            }
            val raw = awaitAnswer() ?: return 9903
            if (!live() || !OriginalConfirmationPayload.matches(raw, prompt, extra)) return 9904
            signed = Signature.getInstance("SHA256withECDSA").run {
                initSign(key)
                update(raw)
                if (!live()) return 9903
                sign()
            }
            if (current()) 0 else 9904
        } catch (_: Exception) { 9902 }
        finally { if (ui == null || answer.isDone) pending.compareAndSet(this, null) }
    }

    fun current(): Boolean {
        if (Thread.currentThread() !== actor || !live()) return false
        val signature = signed ?: return false
        return try {
            val raw = answer.getNow(null) ?: return false
            val (_, public) = material()
            OriginalConfirmationPayload.matches(raw, prompt, extra) &&
                Signature.getInstance("SHA256withECDSA").run {
                    initVerify(public)
                    update(raw)
                    verify(signature)
                } && live()
        } catch (_: Exception) { false }
    }

    fun close(): Boolean {
        if (Thread.currentThread() !== actor) return false
        retired.set(true)
        if (ui != null && !answer.isDone) {
            runCatching { ui?.cancelPrompt() }
            runCatching { answer.get(2, TimeUnit.SECONDS) }
            if (!answer.isDone) return false
        }
        pending.compareAndSet(this, null)
        ui = null
        signed = null
        return true
    }

    companion object {
        private val pending = AtomicReference<NativeSelectedApproval?>()
        // Stop UI work immediately. This is not an ACK, so close still waits
        // for the original system callback on the dedicated custody actor.
        fun revokePending() {
            val owner = pending.get() ?: return
            owner.retired.set(true)
            if (!owner.answer.isDone) runCatching { owner.ui?.cancelPrompt() }
        }
        private const val ALIAS = "ynx.wallet.pq.device-approval.v1"
        private fun bytes(hex: String): ByteArray {
            require(hex.length == 64 && hex.all { it in "0123456789abcdef" })
            return ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        }

        @JvmStatic fun create(prompt: String, pin: String, binding: String, protection: Int, timeout: Int): NativeSelectedApproval? {
            if (Build.VERSION.SDK_INT < 28 || timeout !in 1000..30000 || protection !in 2..3) return null
            val owner = NativeSelectedAccountUI.resumedHost() ?: return null
            if (!ConfirmationPrompt.isSupported(owner) || prompt.length !in 1..1024) return null
            val nonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
            return NativeSelectedApproval(owner, prompt, bytes(pin), bytes(binding) + nonce, protection, timeout)
        }
    }
}
