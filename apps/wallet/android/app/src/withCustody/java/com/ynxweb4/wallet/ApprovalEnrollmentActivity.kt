package com.ynxweb4.wallet

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Build
import android.os.Bundle
import android.security.ConfirmationPrompt
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.system.Os
import android.system.OsConstants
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
import java.io.File
import java.io.FileOutputStream
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec

private const val ALIAS = "ynx.wallet.pq.device-approval.v1"
private fun request(ctx: Context): DeviceChallenge {
    check(ctx.packageName == "com.ynxweb4.wallet")
    check(ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
    return ctx.assets.open(DeviceChallenge.ASSET).use { DeviceChallenge.read(it) }
}

// JS may only open a foreground native screen, never set the challenge, read
// certificates, issue an approval or invoke key generation.
internal class ApprovalSetup(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    override fun getName() = "YNXApprovalSetup"
    override fun getConstants(): MutableMap<String, Any> =
        mutableMapOf("available" to runCatching { request(ctx) }.isSuccess)
    @ReactMethod fun open(promise: Promise) {
        ctx.runOnUiQueueThread {
            try {
                request(ctx)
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

private fun now() = System.currentTimeMillis() / 1000L
private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
private fun fingerprint(bytes: ByteArray) = digest(bytes).joinToString("") { "%02x".format(it) }

class ApprovalEnrollmentActivity : Activity() {
    private lateinit var message: TextView
    private lateinit var action: Button
    private var proof: ByteArray? = null
    private var active = false
    override fun onResume() { super.onResume(); active = true }
    override fun onPause() { active = false; super.onPause() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (Build.VERSION.SDK_INT >= 31) window.setHideOverlayWindows(true)
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 100, 48, 64) }
        message = TextView(this).apply { textSize = 18f }
        action = Button(this).apply { filterTouchesWhenObscured = true }
        page.addView(message)
        page.addView(action)
        page.addView(Button(this).apply { text = "关闭 / Close"; setOnClickListener { finish() } })
        setContentView(ScrollView(this).apply { addView(page) })
        val ticket = runCatching { request(this) }.getOrNull()
        if (ticket == null || Build.VERSION.SDK_INT < 28 ||
            !runCatching { ConfirmationPrompt.isSupported(this) }.getOrDefault(false)) {
            message.text = "此设备或版本不支持受保护的交易确认。\nProtected confirmation unavailable."
            action.isEnabled = false
            return
        }
        message.text = "请与签发方核对请求摘要。仅首次创建硬件审批密钥，已有密钥只读取证明。此操作不会批准付款或完成登记。\nCheck the request with the issuer. Prepare the device key once or read its existing proof. No payment or registration.\n\n" + fingerprint(ticket.value)
        action.text = "准备设备证明 / Prepare proof"
        action.setOnClickListener {
            if (!active || !hasWindowFocus()) return@setOnClickListener
            action.isEnabled = false
            Thread {
                val result = runCatching { prepare(ticket) }.getOrNull()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (result == null) {
                        message.text = "未取得证明。请核对设备、请求有效期和原登记记录。请勿删除或替换密钥。\nProof unavailable. Check the device, deadline and original registration. Do not replace keys."
                    } else {
                        proof = result.second
                        message.text = "原审批公钥摘要。证书包含设备信息，仅交独立签发方核验，尚未授予权限。\nApproval key fingerprint. Certificates contain device information. Share only with the issuer for verification. No authority granted.\n\n" + result.first
                        action.text = "保存公开证明 / Save certificate chain"
                        action.isEnabled = true
                        action.setOnClickListener {
                            if (active && hasWindowFocus()) runCatching {
                                startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                                    type = "application/x-pem-file"
                                    addCategory(Intent.CATEGORY_OPENABLE)
                                    putExtra(Intent.EXTRA_TITLE, "YNX-device-attestation.pem")
                                }, 401)
                            }.onFailure { message.text = "无法打开文件选择器 / File picker unavailable" }
                        }
                    }
                }
            }.start()
        }
    }

    @Deprecated("Android activity result")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code != 401 || result != RESULT_OK) return
        val bytes = proof ?: return
        val target = data?.data?.takeIf { it.scheme == "content" } ?: return
        action.isEnabled = false
        Thread {
            val saved = runCatching {
                checkNotNull(contentResolver.openOutputStream(target, "wt")).use { it.write(bytes) }
                checkNotNull(contentResolver.openInputStream(target)).use { input ->
                    check(bytes.all { input.read() == (it.toInt() and 255) } && input.read() == -1)
                }
            }.isSuccess
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    message.text = if (saved) "证书已保存，等待独立核验 / Saved. Verification still required."
                        else "未能核实文件，请检查保存位置 / Could not verify file"
                    action.isEnabled = !saved
                }
            }
        }.start()
    }

    private fun prepare(ticket: DeviceChallenge): Pair<String, ByteArray> {
        check(Build.VERSION.SDK_INT >= 28)
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!ks.containsAlias(ALIAS)) {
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
            // All writers use this one alias. Never retry even if the process
            // exits between key creation and obtaining the certificate chain.
            val claim = File(noBackupFilesDir, ALIAS + ".claim")
            check(claim.createNewFile())
            FileOutputStream(claim).use { it.write(digest(ticket.value)); it.fd.sync() }
            val dir = Os.open(noBackupFilesDir.path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW, 0)
            try { check(OsConstants.S_ISDIR(Os.fstat(dir).st_mode)); Os.fsync(dir) } finally { Os.close(dir) }
            check(!ks.containsAlias(ALIAS) && ticket.live(now()))
            generator.generateKeyPair()
        }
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
        check(chain.size in 2..12 && chain[0].getExtensionValue("1.3.6.1.4.1.11129.2.1.17") != null)
        for (i in 0 until chain.lastIndex) chain[i].verify(chain[i + 1].publicKey)
        val pem = chain.joinToString("") { cert ->
            val base64 = android.util.Base64.encodeToString(cert.encoded, android.util.Base64.NO_WRAP)
            "-----BEGIN CERTIFICATE-----\n" + base64.chunked(64).joinToString("\n") + "\n-----END CERTIFICATE-----\n"
        }
        return fingerprint(chain.first().publicKey.encoded) to pem.toByteArray(Charsets.US_ASCII)
    }
}
