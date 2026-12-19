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
            check(BuildConfig.BUILD_TYPE == "release")
            requireInspectionPackage(ctx)
        }

        private fun requireInspectionPackage(ctx: Context) {
            check(Build.VERSION.SDK_INT >= 28 &&
                (BuildConfig.BUILD_TYPE == "release" || BuildConfig.BUILD_TYPE == "custodyLab" ||
                    BuildConfig.BUILD_TYPE == "deviceLab"))
            check(ctx.packageName == "com.ynxweb4.wallet")
            check(ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
        }

        // This is exactly the signer and version used for an installation
        // request. Displaying them never supplies a missing issuer.
        data class Installation(val version: Long, val signer: String)

        @Suppress("DEPRECATION")
        fun installation(ctx: Context): Installation {
            requireInspectionPackage(ctx)
            val pkg = ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signer = checkNotNull(pkg.signingInfo).apkContentsSigners.single().toByteArray()
            check(pkg.longVersionCode > 0 && signer.isNotEmpty())
            return Installation(pkg.longVersionCode, fingerprint(signer))
        }

        // A public comparison with the issuer's attestation snapshot only.
        // This proves neither the publisher's authorization nor enrollment.
        fun apkHash(ctx: Context, expected: Installation): String {
            fun singleApk(): String {
                check(installation(ctx) == expected)
                val info = ctx.packageManager.getApplicationInfo(ctx.packageName, 0)
                check(info.splitSourceDirs.isNullOrEmpty() && ctx.applicationInfo.splitSourceDirs.isNullOrEmpty())
                return info.sourceDir.also { check(it == ctx.applicationInfo.sourceDir && File(it).isAbsolute) }
            }
            val path = singleApk()
            val fd = Os.open(path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
            try {
                val before = Os.fstat(fd)
                check(OsConstants.S_ISREG(before.st_mode) && before.st_size in 1..(256L * 1024 * 1024))
                fun same(now: android.system.StructStat) = before.st_dev == now.st_dev &&
                    before.st_ino == now.st_ino && before.st_size == now.st_size &&
                    before.st_mtime == now.st_mtime && before.st_ctime == now.st_ctime
                val hash = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(128 * 1024)
                var remaining = before.st_size
                while (remaining > 0) {
                    val n = Os.read(fd, buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                    check(n > 0)
                    hash.update(buffer, 0, n)
                    remaining -= n
                }
                check(Os.read(fd, buffer, 0, 1) == 0 && same(Os.fstat(fd)))
                check(singleApk() == path && same(Os.lstat(path)))
                return hash.digest().hex()
            } finally { Os.close(fd) }
        }

        // No issuer, credential, alias lookup or original-byte read is needed
        // to warn an upgraded installation that local files must be retained.
        // This projection is not a result lookup or an enrollment decision.
        fun recordPresence(ctx: Context): String = synchronized(guard) {
            try {
                requireInspectionPackage(ctx)
                val directory = ctx.noBackupFilesDir
                val root = Os.lstat(directory.path)
                check(OsConstants.S_ISDIR(root.st_mode) && root.st_uid == ctx.applicationInfo.uid)
                enrollmentRecordsPresence { artifact ->
                    try {
                        val stat = Os.lstat(File(directory, ALIAS + artifact.suffix).path)
                        check(OsConstants.S_ISREG(stat.st_mode) && stat.st_nlink == 1L &&
                            stat.st_uid == ctx.applicationInfo.uid)
                        true
                    } catch (e: ErrnoException) {
                        if (e.errno != OsConstants.ENOENT) throw e
                        false
                    }
                }
            } catch (_: Exception) { "unknown" }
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

    private fun artifact(kind: EnrollmentArtifact) = File(ctx.noBackupFilesDir, ALIAS + kind.suffix)
    private val claim = artifact(EnrollmentArtifact.CLAIM)
    private val request = artifact(EnrollmentArtifact.REQUEST)
    // This is a verified import, never a generation claim or authorization.
    // Do not use the legacy challenge file as a preview. Its existence can
    // mean a previous key generation was interrupted.
    private val reply = artifact(EnrollmentArtifact.REPLY)
    private val challenge = artifact(EnrollmentArtifact.CHALLENGE)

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

    fun hasRequestRecord(): Boolean = synchronized(guard) { issuer != null && present(request) }

    // Read-only even if key creation previously stopped mid-claim. The
    // request must still match this signer, issuer and an installed build.
    // Never return a ticket, key, raw request or enrollment state here.
    fun originalInquiry(): String = synchronized(guard) {
        val bytes = originalRequest(true)
        val query = EnrollmentRequest.read(checkNotNull(issuer), version, signer, bytes).inquiry()
        check(originalRequest(true).contentEquals(bytes))
        query
    }

    fun exportRequest(expected: String?, requireCreationDevice: () -> Unit): ByteArray = synchronized(guard) {
        val current = checkNotNull(issuer)
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        if (expected != null) {
            val bytes = originalRequest(false)
            EnrollmentRequest.read(current, version, signer, bytes).requireCurrent(expected)
            return@synchronized bytes
        }
        check(!present(request) && !present(reply))
        // The unlocked Account entry can create the first request too. Recheck
        // live Android requirements inside this owner before reserving anything.
        // An existing exact copy is not a new enrollment attempt.
        requireCreationDevice()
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

    fun reserveGeneration(ticket: DeviceChallenge, envelope: ByteArray?, requireCurrent: () -> Unit) {
        synchronized(guard) {
            requireCurrent()
            check(ticket.live(now()))
            val current = selection()
            if (issuer != null) {
                check(current == null)
                val bytes = checkNotNull(envelope)
                val verified = checkedReply(issuer, version, signer, originalRequest(false), savedReply(), bytes, now())
                check(verified.level == ticket.level && verified.value.contentEquals(ticket.value) &&
                    verified.issued == ticket.issued && verified.expires == ticket.expires)
                check(installation(ctx) == Installation(version, signer))
                // Recheck after Keystore, file and signature reads. A new
                // challenge file is already a non-retryable effect.
                requireCurrent()
                reserve(challenge, bytes)
            } else {
                check(current != null && !current.existing && current.ticket === ticket && envelope == null)
            }
            check(!keyStore().containsAlias(ALIAS))
            requireCurrent()
            reserve(claim, digest(ticket.value))
        }
    }
}
