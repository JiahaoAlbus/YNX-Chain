package com.ynxweb4.wallet

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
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
    private val inspection = ApprovalInspection(ctx)
    @ReactMethod fun inspectDevice(promise: Promise) = inspection.inspectDevice(promise)

    @ReactMethod fun open(promise: Promise) = launch(false, promise)
    @ReactMethod fun openRequest(promise: Promise) = launch(true, promise)

    private fun launch(requestOnly: Boolean, promise: Promise) {
        ctx.runOnUiQueueThread {
            try {
                val store = EnrollmentStore.open(ctx)
                if (requestOnly) check(store.issuer != null)
                val host = checkNotNull(ctx.currentActivity)
                check(ctx.lifecycleState == LifecycleState.RESUMED && host.hasWindowFocus() && !host.isFinishing)
                if (requestOnly) requireRequestDevice(host, checkNotNull(store.issuer))
                host.startActivity(Intent(host, ApprovalEnrollmentActivity::class.java)
                    .putExtra(REQUEST_ONLY, requestOnly))
                promise.resolve(null)
            } catch (_: Exception) {
                promise.reject("APPROVAL_SETUP_UNAVAILABLE", "Device setup unavailable")
            }
        }
    }
}

private const val REQUEST_ONLY = "com.ynxweb4.wallet.REQUEST_ONLY"
private const val SAVE_CHAIN = 401
private const val SAVE_REQUEST = 402
private const val IMPORT_CHALLENGE = 403
private const val CHECK_HISTORY = 404
private const val CHECK_CHAIN = 405
private const val CHECK_REQUEST = 406

class ApprovalEnrollmentActivity : Activity() {
    // First launch may save the public installation request only. Never
    // expose proof export, key generation or receipt import in this mode.
    private val requestOnly by lazy { intent.getBooleanExtra(REQUEST_ONLY, true) }
    private lateinit var store: EnrollmentStore
    private lateinit var message: TextView
    private lateinit var action: Button
    private lateinit var alternate: Button
    private lateinit var inquiry: Button
    private var copyCheck: CancellationSignal? = null
    // A result delivered to a recreated activity cannot start enrollment.
    private data class Picker(val code: Int, val expected: String?, val proof: EnrollmentProof?,
                              val request: EnrollmentStore.RequestInquiry?)
    private var picker: Picker? = null
    private var revision = 0L
    @Volatile private var epoch = 0L
    @Volatile private var active = false

    override fun onResume() { super.onResume(); active = true }
    override fun onPause() {
        active = false
        epoch++
        copyCheck?.cancel()
        copyCheck = null
        super.onPause()
    }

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
        // Independent from the preparation buttons. A lost confirmation
        // feature, an interrupted key claim or an upgrade must not turn a
        // read-only status inquiry into another key generation attempt.
        inquiry = Button(this).apply {
            text = "核对原申请 / Check original request"
            visibility = android.view.View.GONE
            filterTouchesWhenObscured = true
            setOnClickListener {
                if (!active || !hasWindowFocus() || isFinishing || picker != null) return@setOnClickListener
                val start = epoch
                runTask("无法核实原申请。请与原签发方核对，勿重复申请。\nRequest unknown. Check with the issuer. Do not reapply.",
                    { store.originalInquiry() }) { original ->
                    if (!active || epoch != start || !hasWindowFocus()) {
                        show(conflict)
                        return@runTask
                    }
                    show(original.summary + "\n\n可从内部存储选择先前保存的设备请求文件。\nChoose a saved device request under Internal storage.")
                    inquiry.visibility = android.view.View.GONE
                    button(alternate, "比对已保存申请 / Compare saved request") {
                        choose(CHECK_REQUEST, request = original)
                    }
                    if (runCatching { ConfirmationPrompt.isSupported(this@ApprovalEnrollmentActivity) }.getOrDefault(false)) {
                        button(action, "返回原申请 / Back to request", ::inspect)
                    }
                }
            }
        }
        page.addView(inquiry)
        page.addView(Button(this).apply { text = "关闭 / Close"; setOnClickListener { finish() } })
        setContentView(ScrollView(this).apply { addView(page) })
        val source = runCatching { EnrollmentStore.open(this) }.getOrNull()
        if (source == null || (requestOnly && source.issuer == null) || Build.VERSION.SDK_INT < 28) {
            show("此设备或版本不支持受保护的交易确认。\nProtected confirmation unavailable.")
            return
        }
        store = source
        if (!runCatching { ConfirmationPrompt.isSupported(this) }.getOrDefault(false)) {
            val reason = "受保护的交易确认不可用。\nProtected confirmation unavailable."
            runTask(reason, { Unit }, { show(reason) })
            return
        }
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
        inquiry.visibility = android.view.View.GONE
        show("请稍候 / Please wait")
        Thread {
            val result = runCatching(task)
            val canInquire = !requestOnly && runCatching { store.hasRequestRecord() }.getOrDefault(false)
            runOnUiThread {
                if (isFinishing || isDestroyed || current != revision) return@runOnUiThread
                if (canInquire) inquiry.visibility = android.view.View.VISIBLE
                result.fold(done, { show(reason) })
            }
        }.start()
    }

    private val conflict = "无法核对原请求、密钥或证明。请联系原签发方，切勿删除、重置密钥或重复登记。\nOriginal request, key or proof unavailable. Contact the issuer. Do not reset keys or enroll again."

    private fun supported(level: Int) = runCatching {
        supportsRequest(level, Build.VERSION.SDK_INT, ConfirmationPrompt.isSupported(this),
            level == 3 && packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_STRONGBOX_KEYSTORE))
    }.getOrDefault(false)

    private fun inspect() {
        runTask(conflict, { store.inspect() }) { state ->
            val original = state.selection
            if (original != null) {
                if (requestOnly) show("请解锁钱包，在账户页核对原证明。\nUnlock Wallet to check the original proof in Account.")
                else review(original.ticket, null, original.existing, original.replyHash)
                return@runTask
            }
            val issuer = checkNotNull(store.issuer)
            val pending = state.pending
            val requirement = if (issuer.minimum == 3) "3 · StrongBox" else "2 · TEE / StrongBox"
            val identity = "\n\n签发方最低要求 / Issuer minimum\n$requirement" +
                "\n\n签发公钥摘要 / Issuer fingerprint\n" + issuer.keyHash
            if (pending == null) {
                show("设备登记 · 第一步\n先保存本机请求，仅交已核实的签发方。请求含随机安装标识和版本，不含账户或私钥。\nSave the installation request. Share only with your verified issuer." + identity)
            } else {
                show("本机已有登记请求 · Build ${pending.version}\n原请求摘要 / Original request SHA-256\n" + pending.hash + identity)
                val retained = state.receipt
                if (retained != null) {
                    message.append("\n\n已核对原签发回复，仅供查阅。没有授予交易权限。\nOriginal issuer reply verified for reference only. No transfer permission.\n" +
                        challengeComparison(retained) + "\n\n有效期至 / Expires\n" +
                        java.time.Instant.ofEpochSecond(retained.expires))
                    if (!pending.current || !retained.live(now())) {
                        message.append("\n\n本版本或当前时间不能继续，请向原签发方查询，勿重新申请。\nCheck this build and window with the issuer. Do not reapply.")
                        return@runTask
                    }
                    if (!requestOnly && supported(retained.level)) {
                        message.append("\n\n请向签发方核对当前状态，再选择同一原回复。\nConfirm current status with the issuer before selecting the same reply.")
                        button(action, "核对并继续 / Check and continue") { choose(IMPORT_CHALLENGE, pending.hash) }
                    } else message.append("\n\n请在账户页核对设备要求。\nCheck the device requirements in Account.")
                    return@runTask
                }
                if (!pending.current) {
                    message.append("\n\n这是升级前的请求。请联系原签发方核对进度，勿重新申请或清除数据。\nEarlier build. Check this request with the original issuer. Do not reset or reapply.")
                    if (!requestOnly) button(action, "核对原签发回复 / Check original reply") { choose(CHECK_HISTORY, pending.hash) }
                    return@runTask
                }
            }
            if (!supported(issuer.minimum)) {
                message.append("\n\n设备不满足上述硬件要求。\nRequired hardware unavailable.")
                return@runTask
            }
            if (pending == null) {
                button(action, "保存设备请求 / Save request") { choose(SAVE_REQUEST) }
            } else {
                message.append("\n\n请与签发方核对原请求，再导入对应挑战。保存副本不会生成新请求。\nCheck the request with your issuer. A copy keeps the same request.")
                if (!requestOnly) button(action, "导入签名挑战 / Import challenge") { choose(IMPORT_CHALLENGE, pending.hash) }
                button(alternate, "另存原请求 / Save a copy") { choose(SAVE_REQUEST, pending.hash) }
            }
        }
    }

    private fun review(ticket: DeviceChallenge, envelope: ByteArray?, existing: Boolean,
                       replyHash: String? = envelope?.let(::fingerprint)) {
        val description = if (existing) {
            "仅查看原设备证明，不会生成新密钥。\nRead original evidence without replacing the device key."
        } else {
            "请与签发方核对挑战摘要，再首次创建硬件审批密钥。此操作不会批准付款或完成登记。\nConfirm the challenge fingerprint with your issuer before creating the hardware key. No payment or registration."
        }
        val protection = if (ticket.level == 3) "StrongBox" else "TEE / StrongBox"
        val comparison = if (store.issuer != null) challengeComparison(ticket)
            else "挑战摘要 / Challenge fingerprint\n" + fingerprint(ticket.value)
        show("$description\n\n$protection\n" + comparison +
            (replyHash?.let { "\n\n签发回复全文 / Signed reply SHA-256\n$it" } ?: "") +
            "\n\n有效期至 / Expires\n" + java.time.Instant.ofEpochSecond(ticket.expires))
        if (!existing && !ticket.live(now())) {
            message.append("\n\n请求未生效或已过期 / Request not active or expired")
            return
        }
        if (!existing && !runCatching {
                store.issuer?.let { requireRequestDevice(this, it) }
                supported(ticket.level)
            }.getOrDefault(false)) {
            message.append("\n\n请检查安全锁屏、强生物识别及挑战要求的硬件。保留原申请并向签发方核对。\nCheck screen lock, strong biometrics and required hardware. Keep the original request and check with the issuer.")
            return
        }
        button(action, if (existing) "查看原证明 / Read proof" else "准备设备证明 / Prepare proof") {
            val startEpoch = epoch
            val failure = if (existing) conflict else
                "设备条件或原申请无法核实，准备结果未知。请保留资料，联系原签发方，勿重置或重办。\nDevice or request could not be verified. Outcome unknown. Keep the records and contact the issuer. Do not reset or reapply."
            runTask(failure, { prepare(ticket, envelope, existing) { active && epoch == startEpoch } }) { result ->
                if (!active || epoch != startEpoch || !hasWindowFocus() || result.replyHash != replyHash) {
                    show(failure)
                    return@runTask
                }
                show("证书包含设备信息，仅交独立签发方核验。以下摘要不授予权限。\nCertificates contain device information. Share only with the issuer. These hashes grant no permission.\n\n" + result.summary())
                button(action, "保存公开证明 / Save certificate chain") { choose(SAVE_CHAIN, proof = result) }
                offerComparison(result)
            }
        }
    }

    private fun offerComparison(proof: EnrollmentProof) {
        if (requestOnly || proof.replyHash == null) return
        message.append("\n\n核对副本时请从「内部存储」选择 PEM 文件。\nSelect the PEM file under Internal storage to compare.")
        button(alternate, "核对已保存证书 / Compare saved PEM") { choose(CHECK_CHAIN, proof = proof) }
    }

    private fun choose(code: Int, expected: String? = null, proof: EnrollmentProof? = null,
                       request: EnrollmentStore.RequestInquiry? = null) {
        check(!requestOnly || code == SAVE_REQUEST)
        picker = Picker(code, expected, proof, request)
        val importing = code == IMPORT_CHALLENGE || code == CHECK_HISTORY || code == CHECK_CHAIN || code == CHECK_REQUEST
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
        }.onFailure { picker = null; show("无法打开文件选择器 / File picker unavailable") }
    }

    @Deprecated("Android activity result")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (!::store.isInitialized || code !in SAVE_CHAIN..CHECK_REQUEST) return
        revision++
        val selected = picker
        picker = null
        if (requestOnly && code != SAVE_REQUEST) { show(conflict); return }
        if (code == CHECK_REQUEST || selected?.code == CHECK_REQUEST) {
            // A cancelled or recreated picker must not re-enter preparation
            // or probe a key. Only an explicit foreground click can read.
            val original = selected?.request
            val target = data?.data
            if (code != CHECK_REQUEST || selected?.code != code || original == null ||
                result != RESULT_OK || target == null || target.scheme != "content" || data.clipData != null) {
                show("未完成比对，请重新核对原申请。\nComparison not completed. Check the original request again.")
                if (original != null) inquiry.visibility = android.view.View.VISIBLE
                return
            }
            show("只读比对文件与本机原申请，不会导入或修改登记。\nRead-only comparison. No import or enrollment change.\n\n" + original.summary)
            button(action, "开始核对 / Compare now") {
                val start = epoch
                val signal = CancellationSignal()
                copyCheck = signal
                val failure = "未能确认文件一致。请保留原资料，勿重办或重置。\nComparison inconclusive. Keep the records. Do not reset or reapply."
                runTask(failure, {
                    runCatching {
                        store.checkRequestCopy(target, original, signal) { active && epoch == start }
                    }.isSuccess
                }) { matches ->
                    val current = copyCheck === signal && !signal.isCanceled && active && epoch == start && hasWindowFocus()
                    if (copyCheck === signal) copyCheck = null
                    if (matches && current) {
                        show("核对时文件与本机原申请逐字节一致。仅核对设备文件，不证明账户、登记或交易权限。\n" +
                            "Exact device request copy at comparison time only. No proof of account, enrollment or payment permission.\n\n" +
                            original.summary)
                    } else show(failure)
                }
            }
            return
        }
        if (result != RESULT_OK || selected == null || selected.code != code) { inspect(); return }
        val target = data?.data?.takeIf {
            it.scheme == "content" && !it.authority.isNullOrBlank() &&
                it.authority != packageName && !it.authority!!.startsWith("$packageName.")
        } ?: return show("请选择本地文档 / Select a local document")
        if (code == CHECK_CHAIN) {
            val expected = selected.proof ?: return show(conflict)
            // onActivityResult can arrive before resume. Never start this read
            // from the callback or let it fall through to the export path.
            show("只读比对已选文件与本机原证明，不会导入文件或改变登记。\nCompare with the original on this device. No import or registration change.\n\n" + expected.summary())
            button(action, "开始核对 / Compare now") {
                val start = epoch
                val signal = CancellationSignal()
                copyCheck = signal
                val failure = "未能确认一致。请保留原资料，从内部存储选择原 PEM，勿重置或重新申请。\nComparison inconclusive. Keep the records and select the original PEM from Internal storage. Do not reset or reapply."
                runTask(failure, {
                    runCatching {
                        store.checkLocalCopy(target, expected, signal) {
                            check(active && epoch == start)
                            originalProof(expected.ticket(), keyStore())
                        }
                    }.isSuccess
                }) { matches ->
                    if (copyCheck !== signal || signal.isCanceled || !active || epoch != start || !hasWindowFocus()) {
                        show(failure)
                        return@runTask
                    }
                    copyCheck = null
                    if (matches) show("核对时文件与本机原证明逐字节一致。不能据此确认登记、有效性或交易权限。\nExact copy at comparison time only. Registration, validity and payment permission remain unverified.\n\n" + expected.summary())
                    else show(failure)
                    offerComparison(expected)
                }
            }
            return
        }
        if (code == CHECK_HISTORY) {
            runTask("无法核实原回复。请联系原签发方查询，勿重新申请。\nCannot verify the original reply. Contact the issuer. Do not reapply.", {
                val bytes = checkNotNull(contentResolver.openInputStream(target)).use { it.bounded(384) }
                store.inspectHistoricalReply(bytes, checkNotNull(selected.expected))
            }) { show(it) }
            return
        }
        if (code == IMPORT_CHALLENGE) {
            runTask("挑战无效。请核对原设备请求、签发方签名和有效期。\nInvalid challenge. Check the original request, issuer signature and deadline.", {
                val bytes = checkNotNull(contentResolver.openInputStream(target)).use { it.bounded(384) }
                store.retainReply(bytes, checkNotNull(selected.expected)) to bytes
            }) { review(it.first, it.second, false) }
            return
        }
        runTask("未能核实文件，请检查保存位置 / Could not verify file", {
            val bytes = if (code == SAVE_CHAIN) checkNotNull(selected.proof).exportBytes() else {
                check(supported(checkNotNull(store.issuer).minimum))
                if (requestOnly) requireRequestDevice(this, checkNotNull(store.issuer))
                store.exportRequest(selected.expected) { requireRequestDevice(this, checkNotNull(store.issuer)) }
            }
            checkNotNull(contentResolver.openOutputStream(target, "wt")).use { it.write(bytes) }
            checkNotNull(contentResolver.openInputStream(target)).use {
                check(bytes.contentEquals(it.bounded(bytes.size)))
            }
            fingerprint(bytes)
        }) { hash ->
            if (code == SAVE_CHAIN) {
                show("证书已保存，等待独立核验 / Saved. Verification still required.\n\nPEM SHA-256\n$hash")
                offerComparison(checkNotNull(selected.proof))
            }
            else {
                if (requestOnly) {
                    show("设备请求已保存。请核对下方摘要，收到原签发回复后，在账户页选择准备设备审批证明。\nRequest saved. Check this fingerprint and open Account to import the issuer reply.\n\n$hash")
                    return@runTask
                }
                show("请求已保存。请向签发方核对请求摘要，取得签名挑战后导入。\nRequest saved. Verify the fingerprint with the issuer before importing the signed challenge.\n\n$hash")
                if (!requestOnly) button(action, "导入签名挑战 / Import challenge") { choose(IMPORT_CHALLENGE, hash) }
            }
        }
    }

    private fun prepare(ticket: DeviceChallenge, envelope: ByteArray?, existing: Boolean,
                        foreground: () -> Boolean): EnrollmentProof {
        check(!requestOnly && Build.VERSION.SDK_INT >= 28 && foreground())
        val ks = keyStore()
        if (!existing) {
            val generation = EnrollmentGeneration(ticket, store.issuer, foreground, ::now, ::supported) {
                requireRequestDevice(this, it)
            }
            check(!ks.containsAlias(ALIAS))
            generation.requireCurrent()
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
            store.reserveGeneration(ticket, envelope, generation::requireCurrent)
            check(!ks.containsAlias(ALIAS))
            generation.requireCurrent()
            generator.generateKeyPair()
            generation.requireCurrent()
        }
        return originalProof(ticket, ks)
    }

    private fun originalProof(ticket: DeviceChallenge, ks: java.security.KeyStore): EnrollmentProof {
        check(!requestOnly && Build.VERSION.SDK_INT >= 28)
        val original = checkNotNull(store.selection())
        check(original.existing && original.ticket.level == ticket.level &&
              original.ticket.issued == ticket.issued && original.ticket.expires == ticket.expires &&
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
        return EnrollmentProof(ticket, original.replyHash, fingerprint(chain.first().publicKey.encoded),
            pem.toByteArray(Charsets.US_ASCII))
    }
}
