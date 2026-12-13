package com.ynxweb4.wallet

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.security.ConfirmationPrompt
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec

// JS may only open a foreground native screen, never set the challenge, read
// certificates, issue an approval or invoke key generation.
internal class ApprovalSetup(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    override fun getName() = "YNXApprovalSetup"
    override fun getConstants(): MutableMap<String, Any> =
        mutableMapOf("available" to runCatching { EnrollmentStore.open(ctx) }.isSuccess)
    @ReactMethod fun inspectDevice(promise: Promise) {
        ctx.runOnUiQueueThread {
            try {
                val host = checkNotNull(ctx.currentActivity)
                check(ctx.lifecycleState == LifecycleState.RESUMED && host.hasWindowFocus() && !host.isFinishing)
                val result = approvalReadiness(host)
                check(ctx.currentActivity === host && ctx.lifecycleState == LifecycleState.RESUMED &&
                    host.hasWindowFocus() && !host.isFinishing)
                promise.resolve(result)
            } catch (_: Exception) {
                promise.reject("DEVICE_CHECK_UNAVAILABLE", "Bring Wallet to the foreground and check again")
            }
        }
    }

    @ReactMethod fun open(promise: Promise) {
        ctx.runOnUiQueueThread {
            try {
                EnrollmentStore.open(ctx)
                val host = checkNotNull(ctx.currentActivity)
                check(ctx.lifecycleState == LifecycleState.RESUMED && host.hasWindowFocus() && !host.isFinishing)
                host.startActivity(Intent(host, ApprovalEnrollmentActivity::class.java))
                promise.resolve(null)
            } catch (_: Exception) {
                promise.reject("APPROVAL_SETUP_UNAVAILABLE", "Device setup unavailable")
            }
        }
    }
}

private const val SAVE_CHAIN = 401
private const val SAVE_REQUEST = 402
private const val IMPORT_CHALLENGE = 403

class ApprovalEnrollmentActivity : Activity() {
    private lateinit var store: EnrollmentStore
    private lateinit var message: TextView
    private lateinit var action: Button
    private lateinit var alternate: Button
    private var proof: ByteArray? = null
    private var revision = 0L
    @Volatile private var epoch = 0L
    @Volatile private var active = false

    override fun onResume() { super.onResume(); active = true }
    override fun onPause() { active = false; epoch++; super.onPause() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (Build.VERSION.SDK_INT >= 31) window.setHideOverlayWindows(true)
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 100, 48, 64) }
        message = TextView(this).apply { textSize = 18f }
        action = Button(this).apply { filterTouchesWhenObscured = true }
        alternate = Button(this).apply { filterTouchesWhenObscured = true }
        page.addView(message)
        page.addView(action)
        page.addView(alternate)
        page.addView(Button(this).apply { text = "关闭 / Close"; setOnClickListener { finish() } })
        setContentView(ScrollView(this).apply { addView(page) })
        val source = runCatching { EnrollmentStore.open(this) }.getOrNull()
        if (source == null || Build.VERSION.SDK_INT < 28 ||
            !runCatching { ConfirmationPrompt.isSupported(this) }.getOrDefault(false)) {
            show("此设备或版本不支持受保护的交易确认。\nProtected confirmation unavailable.")
            return
        }
        store = source
        inspect()
    }

    private fun show(text: String) {
        message.text = text
        for (button in listOf(action, alternate)) {
            button.visibility = android.view.View.GONE
            button.setOnClickListener(null)
        }
    }

    private fun button(view: Button, title: String, click: () -> Unit) {
        view.text = title
        view.visibility = android.view.View.VISIBLE
        view.setOnClickListener {
            if (!active || !hasWindowFocus() || isFinishing) return@setOnClickListener
            action.visibility = android.view.View.GONE
            alternate.visibility = android.view.View.GONE
            click()
        }
    }

    private fun <T> runTask(reason: String, task: () -> T, done: (T) -> Unit) {
        val current = ++revision
        show("请稍候 / Please wait")
        Thread {
            val result = runCatching(task)
            runOnUiThread {
                if (isFinishing || isDestroyed || current != revision) return@runOnUiThread
                result.fold(done, { show(reason) })
            }
        }.start()
    }

    private val conflict = "无法核对原请求、密钥或证明。请联系原签发方，切勿删除、重置密钥或重复登记。\nOriginal request, key or proof unavailable. Contact the issuer. Do not reset keys or enroll again."

    private fun inspect() {
        runTask(conflict, { store.selection() }) { original ->
            if (original != null) review(original.ticket, null, original.existing)
            else {
                show("设备登记 · 第一步\n将本机请求交给独立签发方，取得签名挑战后在此导入。请求包含随机安装标识和版本信息，不含账户或私钥。仅交给已核实的签发方。\nSave this installation request for your issuer, then import their signed challenge. Share only with your issuer.\n\n签发公钥摘要 / Issuer fingerprint\n" + checkNotNull(store.issuer).keyHash)
                button(action, "保存设备请求 / Save request") { choose(SAVE_REQUEST) }
                button(alternate, "导入签名挑战 / Import challenge") { choose(IMPORT_CHALLENGE) }
            }
        }
    }

    private fun review(ticket: DeviceChallenge, envelope: ByteArray?, existing: Boolean) {
        val description = if (existing) {
            "仅查看原设备证明，不会生成新密钥。\nRead original evidence without replacing the device key."
        } else {
            "请与签发方核对挑战摘要，再首次创建硬件审批密钥。此操作不会批准付款或完成登记。\nConfirm the challenge fingerprint with your issuer before creating the hardware key. No payment or registration."
        }
        val protection = if (ticket.level == 3) "StrongBox" else "TEE / StrongBox"
        show("$description\n\n$protection\n挑战摘要 / Challenge fingerprint\n" + fingerprint(ticket.value) +
            "\n\n有效期至 / Expires\n" + java.time.Instant.ofEpochSecond(ticket.expires))
        if (!existing && !ticket.live(now())) {
            message.append("\n\n请求未生效或已过期 / Request not active or expired")
            return
        }
        button(action, if (existing) "查看原证明 / Read proof" else "准备设备证明 / Prepare proof") {
            val startEpoch = epoch
            runTask(conflict, { prepare(ticket, envelope, existing) { active && epoch == startEpoch } }) { result ->
                proof = result.second
                show("原审批公钥摘要。证书包含设备信息，仅交独立签发方核验，尚未授予权限。\nApproval key fingerprint. Certificates contain device information. Share only with the issuer. No authority granted.\n\n" + result.first)
                button(action, "保存公开证明 / Save certificate chain") { choose(SAVE_CHAIN) }
            }
        }
    }

    private fun choose(code: Int) {
        val importing = code == IMPORT_CHALLENGE
        runCatching {
            startActivityForResult(Intent(if (importing) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT).apply {
                type = when (code) {
                    SAVE_CHAIN -> "application/x-pem-file"
                    SAVE_REQUEST -> "text/plain"
                    else -> "*/*"
                }
                addCategory(Intent.CATEGORY_OPENABLE)
                putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                if (!importing) putExtra(Intent.EXTRA_TITLE,
                    if (code == SAVE_CHAIN) "YNX-device-attestation.pem" else "YNX-device-request.txt")
            }, code)
        }.onFailure { show("无法打开文件选择器 / File picker unavailable") }
    }

    @Deprecated("Android activity result")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (!::store.isInitialized || code !in SAVE_CHAIN..IMPORT_CHALLENGE) return
        revision++
        if (result != RESULT_OK) { inspect(); return }
        val target = data?.data?.takeIf {
            it.scheme == "content" && !it.authority.isNullOrBlank() &&
                it.authority != packageName && !it.authority!!.startsWith("$packageName.")
        } ?: return show("请选择本地文档 / Select a local document")
        if (code == IMPORT_CHALLENGE) {
            runTask("挑战无效。请核对原设备请求、签发方签名和有效期。\nInvalid challenge. Check the original request, issuer signature and deadline.", {
                val bytes = checkNotNull(contentResolver.openInputStream(target)).use { it.bounded(384) }
                store.preview(bytes) to bytes
            }) { review(it.first, it.second, false) }
            return
        }
        runTask("未能核实文件，请检查保存位置 / Could not verify file", {
            val bytes = if (code == SAVE_CHAIN) checkNotNull(proof) else store.exportRequest()
            checkNotNull(contentResolver.openOutputStream(target, "wt")).use { it.write(bytes) }
            checkNotNull(contentResolver.openInputStream(target)).use {
                check(bytes.contentEquals(it.bounded(bytes.size)))
            }
            fingerprint(bytes)
        }) { hash ->
            if (code == SAVE_CHAIN) show("证书已保存，等待独立核验 / Saved. Verification still required.")
            else {
                show("请求已保存。请向签发方核对请求摘要，取得签名挑战后导入。\nRequest saved. Verify the fingerprint with the issuer before importing the signed challenge.\n\n$hash")
                button(action, "导入签名挑战 / Import challenge") { choose(IMPORT_CHALLENGE) }
            }
        }
    }

    private fun prepare(ticket: DeviceChallenge, envelope: ByteArray?, existing: Boolean,
                        foreground: () -> Boolean): Pair<String, ByteArray> {
        check(Build.VERSION.SDK_INT >= 28 && foreground())
        val ks = keyStore()
        if (!existing) {
            check(!ks.containsAlias(ALIAS))
            check(ticket.live(now()))
            val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserConfirmationRequired(true)
                .setAttestationChallenge(ticket.value)
            if (ticket.level == 3) {
                check(Build.VERSION.SDK_INT >= 31)
                builder.setIsStrongBoxBacked(true)
            }
            val generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore")
            generator.initialize(builder.build())
            store.reserveGeneration(ticket, envelope, foreground)
            check(!ks.containsAlias(ALIAS) && ticket.live(now()) && foreground())
            generator.generateKeyPair()
        }
        val original = checkNotNull(store.selection())
        check(original.existing && original.ticket.level == ticket.level &&
              original.ticket.value.contentEquals(ticket.value))
        val key = ks.getKey(ALIAS, null) as PrivateKey
        val info = KeyFactory.getInstance("EC", "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
        check(info.origin == KeyProperties.ORIGIN_GENERATED && info.keystoreAlias == ALIAS)
        check(info.keySize == 256 && info.isUserConfirmationRequired &&
            info.purposes == KeyProperties.PURPOSE_SIGN && KeyProperties.DIGEST_SHA256 in info.digests)
        val level = if (Build.VERSION.SDK_INT >= 31) when (info.securityLevel) {
            KeyProperties.SECURITY_LEVEL_STRONGBOX -> 3
            KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> 2
            else -> 0
        } else {
            @Suppress("DEPRECATION")
            if (info.isInsideSecureHardware) 2 else 0
        }
        check(level >= ticket.level)
        val chain = checkNotNull(ks.getCertificateChain(ALIAS)).map { it as X509Certificate }
        check(chain.size in 2..12)
        val extension = checkNotNull(chain.first().getExtensionValue("1.3.6.1.4.1.11129.2.1.17"))
        check(matchesAttestation(extension, ticket))
        for (i in 0 until chain.lastIndex) chain[i].verify(chain[i + 1].publicKey)
        val pem = chain.joinToString("") { cert ->
            val base64 = android.util.Base64.encodeToString(cert.encoded, android.util.Base64.NO_WRAP)
            "-----BEGIN CERTIFICATE-----\n" + base64.chunked(64).joinToString("\n") + "\n-----END CERTIFICATE-----\n"
        }
        return fingerprint(chain.first().publicKey.encoded) to pem.toByteArray(Charsets.US_ASCII)
    }
}
