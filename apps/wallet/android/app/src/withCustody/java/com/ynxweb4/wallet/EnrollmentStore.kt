package com.ynxweb4.wallet

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom

internal const val ALIAS = "ynx.wallet.pq.device-approval.v1"
internal fun now() = System.currentTimeMillis() / 1000L
internal fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

// Never replace a claim, a key or a previous request. A torn file is an
// unknown outcome, not a reason to retry. All files stay in noBackupFilesDir.
internal class EnrollmentStore private constructor(
    private val ctx: Context,
    private val legacy: DeviceChallenge?,
    val issuer: IssuerChallenge?,
    private val version: Long,
    private val signer: String
) {
    companion object {
        private val guard = Any()
        private fun requirePackage(ctx: Context) {
            check(Build.VERSION.SDK_INT >= 28 && BuildConfig.BUILD_TYPE == "release")
            check(ctx.packageName == "com.ynxweb4.wallet")
            check(ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
        }

        // This is exactly the signer and version used for an installation
        // request. Displaying them never supplies a missing issuer.
        data class Installation(val version: Long, val signer: String)

        @Suppress("DEPRECATION")
        fun installation(ctx: Context): Installation {
            requirePackage(ctx)
            val pkg = ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signer = checkNotNull(pkg.signingInfo).apkContentsSigners.single().toByteArray()
            check(pkg.longVersionCode > 0 && signer.isNotEmpty())
            return Installation(pkg.longVersionCode, fingerprint(signer))
        }

        fun open(ctx: Context): EnrollmentStore {
            requirePackage(ctx)
            val assets = checkNotNull(ctx.assets.list(""))
            if (useLegacy(assets)) return EnrollmentStore(ctx,
                ctx.assets.open(DeviceChallenge.ASSET).use { DeviceChallenge.read(it) }, null, 0L, "")
            val issuer = ctx.assets.open(IssuerChallenge.ASSET).use { IssuerChallenge.read(it) }
            val installed = installation(ctx)
            return EnrollmentStore(ctx, null, issuer, installed.version, installed.signer)
        }
    }

    private val claim = File(ctx.noBackupFilesDir, "$ALIAS.claim")
    private val request = File(ctx.noBackupFilesDir, "$ALIAS.request.v2")
    // This is a verified import, never a generation claim or authorization.
    // Do not use the legacy challenge file as a preview. Its existence can
    // mean a previous key generation was interrupted.
    private val reply = File(ctx.noBackupFilesDir, "$ALIAS.reply.v2")
    private val challenge = File(ctx.noBackupFilesDir, "$ALIAS.challenge.v2")

    private fun present(file: File): Boolean = try {
        check(OsConstants.S_ISREG(Os.lstat(file.path).st_mode))
        true
    } catch (e: ErrnoException) {
        if (e.errno != OsConstants.ENOENT) throw e
        false
    }

    private fun reserve(file: File, bytes: ByteArray) {
        val fd = Os.open(file.path, OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or
            OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 384)
        try {
            check(Os.write(fd, bytes, 0, bytes.size) == bytes.size)
            Os.fsync(fd)
        } finally { Os.close(fd) }
        val dir = Os.open(ctx.noBackupFilesDir.path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW, 0)
        try { check(OsConstants.S_ISDIR(Os.fstat(dir).st_mode)); Os.fsync(dir) } finally { Os.close(dir) }
        check(file.inputStream().use { it.bounded(bytes.size) }.contentEquals(bytes))
    }

    private fun originalRequest(original: Boolean): ByteArray {
        check(present(request))
        val bytes = request.inputStream().use { it.bounded(320) }
        checkNotNull(issuer).checkRequest(bytes, version, signer, original)
        return bytes
    }

    fun exportRequest(expected: String?): ByteArray = synchronized(guard) {
        val current = checkNotNull(issuer)
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        if (expected != null) {
            val bytes = originalRequest(false)
            EnrollmentRequest.read(current, version, signer, bytes).requireCurrent(expected)
            return@synchronized bytes
        }
        check(!present(request) && !present(reply))
        val nonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
        reserve(request, current.request(version, signer, nonce))
        originalRequest(false)
    }

    // Re-open the original after the document picker and independently bind
    // it to this installed signer + issuer. Never reserve, write or generate.
    fun inspectHistoricalReply(bytes: ByteArray, expected: String): String = synchronized(guard) {
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        if (present(reply)) check(savedReply().contentEquals(bytes))
        historicalReply(checkNotNull(issuer), version, signer, originalRequest(true), expected, bytes, now())
    }

    private fun savedReply(): ByteArray {
        check(present(reply))
        return reply.inputStream().use { it.bounded(384) }
    }

    fun retainReply(bytes: ByteArray, expected: String): DeviceChallenge = synchronized(guard) {
        val source = checkNotNull(issuer)
        val original = originalRequest(false)
        EnrollmentRequest.read(source, version, signer, original).requireCurrent(expected)
        verifyPreview(bytes, original)
        if (!present(reply)) reserve(reply, bytes)
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        checkedReply(source, version, signer, originalRequest(false), savedReply(), bytes, now())
    }

    private fun verifyPreview(bytes: ByteArray, original: ByteArray): DeviceChallenge {
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        return checkNotNull(issuer).verify(original, bytes).also { check(it.live(now())) }
    }

    data class Selection(val ticket: DeviceChallenge, val existing: Boolean)

    data class Inspection(val selection: Selection?, val pending: EnrollmentRequest?,
                          val receipt: DeviceChallenge? = null)

    fun selection(): Selection? = inspect().selection

    // Only the retained, authenticated original may be read after a restart.
    // With no key, any previous claim (including an empty file) is terminal.
    fun inspect(): Inspection = synchronized(guard) {
        val hasKey = keyStore().containsAlias(ALIAS)
        check(present(claim) == hasKey)
        val ticket = if (legacy != null) {
            check(!present(request) && !present(challenge) && !present(reply))
            legacy
        } else {
            check(present(challenge) == hasKey)
            if (!hasKey) {
                if (!present(request)) {
                    check(!present(reply))
                    return@synchronized Inspection(null, null)
                }
                val bytes = originalRequest(true)
                val source = checkNotNull(issuer)
                val pending = EnrollmentRequest.read(source, version, signer, bytes)
                val receipt = if (present(reply)) checkedReply(source, version, signer, bytes, savedReply()) else null
                return@synchronized Inspection(null, pending, receipt)
            }
            val used = challenge.inputStream().use { it.bounded(384) }
            // Installations enrolled before this feature have no reply file.
            if (present(reply)) check(savedReply().contentEquals(used))
            checkNotNull(issuer).verify(originalRequest(true), used)
        }
        if (hasKey) {
            val saved = claim.inputStream().use { it.bounded(32) }
            check(MessageDigest.isEqual(saved, digest(ticket.value)))
        }
        Inspection(Selection(ticket, hasKey), null)
    }

    fun reserveGeneration(ticket: DeviceChallenge, envelope: ByteArray?, foreground: () -> Boolean) {
        synchronized(guard) {
            check(foreground() && ticket.live(now()))
            val current = selection()
            if (issuer != null) {
                check(current == null)
                val bytes = checkNotNull(envelope)
                val verified = checkedReply(issuer, version, signer, originalRequest(false), savedReply(), bytes, now())
                check(verified.level == ticket.level && verified.value.contentEquals(ticket.value))
                reserve(challenge, bytes)
            } else {
                check(current != null && !current.existing && current.ticket === ticket && envelope == null)
            }
            check(foreground() && !keyStore().containsAlias(ALIAS))
            reserve(claim, digest(ticket.value))
        }
    }
}
