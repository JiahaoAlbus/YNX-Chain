package com.ynxweb4.wallet

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.provider.DocumentsContract
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructStat
import java.io.Closeable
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
        fun apkHash(ctx: Context, expected: Installation): String =
            ApkSource(ctx, expected).use { it.measure() }

        // Pin the source before claiming a fresh request. Read the potentially
        // large APK outside the store monitor, never by reopening its path.
        private class ApkSource(private val ctx: Context, private val expected: Installation) : Closeable {
            private fun singleApk(): String {
                check(installation(ctx) == expected)
                val info = ctx.packageManager.getApplicationInfo(ctx.packageName, 0)
                check(info.splitSourceDirs.isNullOrEmpty() && ctx.applicationInfo.splitSourceDirs.isNullOrEmpty())
                return info.sourceDir.also { check(it == ctx.applicationInfo.sourceDir && File(it).isAbsolute) }
            }

            private val path = singleApk()
            private val fd = Os.open(path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
            private val before = try {
                Os.fstat(fd).also {
                    check(OsConstants.S_ISREG(it.st_mode) && it.st_size in 1..(256L * 1024 * 1024))
                    check(singleApk() == path && it.same(Os.lstat(path)))
                }
            } catch (e: Throwable) { Os.close(fd); throw e }

            override fun close() = Os.close(fd)

            fun measure(): String {
                val hash = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(128 * 1024)
                var remaining = before.st_size
                while (remaining > 0) {
                    val n = Os.read(fd, buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                    check(n > 0)
                    hash.update(buffer, 0, n)
                    remaining -= n
                }
                check(Os.read(fd, buffer, 0, 1) == 0 && before.same(Os.fstat(fd)))
                check(singleApk() == path && before.same(Os.lstat(path)))
                return hash.digest().hex()
            }
        }

        private fun StructStat.same(other: StructStat) = st_dev == other.st_dev &&
            st_ino == other.st_ino && st_size == other.st_size &&
            st_mtime == other.st_mtime && st_ctime == other.st_ctime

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
    private val requestApk = artifact(EnrollmentArtifact.APK)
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
        val bytes = request.inputStream().use { it.bounded(EnrollmentRequest.MAX_REQUEST) }
        checkNotNull(issuer).checkRequest(bytes, version, signer, original)
        return bytes
    }

    private fun readApkRecord(): ByteArray {
        val path = requestApk.path
        val before = Os.lstat(path)
        check(OsConstants.S_ISREG(before.st_mode) && before.st_uid == ctx.applicationInfo.uid &&
            before.st_nlink == 1L && before.st_size == EnrollmentRequest.APK_BYTES.toLong())
        val fd = Os.open(path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or
            OsConstants.O_CLOEXEC or OsConstants.O_NONBLOCK, 0)
        try {
            check(before.same(Os.fstat(fd)))
            val record = ByteArray(EnrollmentRequest.APK_BYTES)
            check(Os.read(fd, record, 0, record.size) == record.size)
            check(before.same(Os.fstat(fd)) && before.same(Os.lstat(path)))
            return record
        } finally { Os.close(fd) }
    }

    fun hasRequestRecord(): Boolean = synchronized(guard) { issuer != null && present(request) }

    class RequestInquiry(val summary: String, val original: EnrollmentRequest, val file: StructStat)

    private fun requestIdentity(): StructStat {
        requirePackage(ctx)
        check(ctx.applicationInfo.uid == android.os.Process.myUid())
        check(installation(ctx) == Installation(version, signer))
        val directory = Os.lstat(ctx.noBackupFilesDir.path)
        check(OsConstants.S_ISDIR(directory.st_mode) && directory.st_uid == ctx.applicationInfo.uid)
        return Os.lstat(request.path).also {
            check(OsConstants.S_ISREG(it.st_mode) && it.st_uid == ctx.applicationInfo.uid &&
                it.st_nlink == 1L && it.st_size in 1L..EnrollmentRequest.MAX_REQUEST.toLong())
        }
    }

    private fun readForComparison(expected: StructStat): ByteArray = synchronized(guard) {
        check(expected.same(requestIdentity()))
        val fd = Os.open(request.path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or
            OsConstants.O_CLOEXEC or OsConstants.O_NONBLOCK, 0)
        try {
            check(expected.same(Os.fstat(fd)))
            val bytes = ByteArray(expected.st_size.toInt())
            check(Os.read(fd, bytes, 0, bytes.size) == bytes.size && Os.read(fd, ByteArray(1), 0, 1) == 0)
            checkNotNull(issuer).checkRequest(bytes, version, signer, original = true)
            check(expected.same(Os.fstat(fd)) && expected.same(requestIdentity()))
            bytes
        } finally { Os.close(fd) }
    }

    // Only shown in the native, user-initiated original request inquiry.
    // Measure the current Android application root, never any role, slot,
    // credential, directory listing or path received from another process.
    private fun installationLocation(requestHash: String, file: StructStat): String {
        val app = ctx.applicationContext
        val uid = Os.geteuid()
        val gid = Os.getegid()
        fun root(): File {
            requirePackage(app)
            check(!app.isDeviceProtectedStorage && app.applicationInfo.uid == uid &&
                uid == Os.geteuid() && gid == Os.getegid() && installation(app) == Installation(version, signer))
            return app.dataDir.also { check(it.isAbsolute && it == ctx.noBackupFilesDir.parentFile) }
        }
        fun identity(st: StructStat): EnrollmentLocation {
            check(OsConstants.S_ISDIR(st.st_mode) && st.st_mode and 0xfff == 0x1c0 &&
                st.st_uid == uid && st.st_nlink > 0)
            return EnrollmentLocation(st.st_dev, st.st_ino, st.st_uid, st.st_gid, uid, gid)
        }
        val path = root()
        val named = identity(Os.lstat(path.path))
        val fd = Os.open(path.path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK or
            OsConstants.O_NOFOLLOW or OsConstants.O_CLOEXEC, 0)
        try {
            check(identity(Os.fstat(fd)) == named)
            check(fingerprint(readForComparison(file)) == requestHash)
            val comparison = named.binding(requestHash)
            check(root() == path && named == identity(Os.lstat(path.path)) && named == identity(Os.fstat(fd)))
            return comparison
        } finally { Os.close(fd) }
    }

    // Read-only even if key creation previously stopped mid-claim. The
    // request must still match this signer, issuer and an installed build.
    // Never return a ticket, key, raw request or enrollment state here.
    fun originalInquiry(): RequestInquiry = synchronized(guard) {
        val file = requestIdentity()
        val bytes = originalRequest(true)
        val original = EnrollmentRequest.read(checkNotNull(issuer), version, signer, bytes)
        val query = try { original.inquiry(readApkRecord()) } catch (_: Exception) { original.inquiry() }
        val location = try {
            val binding = installationLocation(original.hash, file)
            "\n\n当前安装与原申请的核对码 / Current installation and request\n$binding" +
                "\n仅供核对，不代表设备已登记。\nFor comparison only. Not proof of registration."
        } catch (_: Exception) {
            "\n\n无法核对当前位置。请保留原申请。\nInstallation check unavailable. Keep the original request."
        }
        check(readForComparison(file).contentEquals(bytes))
        check(file.same(requestIdentity()))
        RequestInquiry(query + location, original, file)
    }

    fun exportRequest(expected: String?, requireCreationDevice: () -> Unit): ByteArray = synchronized(guard) {
        val current = checkNotNull(issuer)
        check(!present(claim) && !present(challenge) && !keyStore().containsAlias(ALIAS))
        if (expected != null) {
            val bytes = originalRequest(false)
            EnrollmentRequest.read(current, version, signer, bytes).requireCurrent(expected)
            return@synchronized bytes to null
        }
        check(!present(request) && !present(reply))
        check(!present(requestApk))
        // The unlocked Account entry can create the first request too. Recheck
        // live Android requirements inside this owner before reserving anything.
        // An existing exact copy is not a new enrollment attempt.
        requireCreationDevice()
        val nonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val bytes = current.request(version, signer, nonce)
        val target = Installation(version, signer)
        val source = try { ApkSource(ctx, target) } catch (_: Exception) { null }
        try {
            check(installation(ctx) == target)
            requireCreationDevice()
            reserve(request, bytes)
            check(originalRequest(false).contentEquals(bytes))
            bytes to source
        } catch (e: Throwable) {
            source?.close()
            throw e
        }
    }.let { (bytes, source) ->
        // Only the process which won O_EXCL for the original can reach this
        // write. A crash, unreadable APK or disk error leaves that request
        // intact. Copies and later builds must never fill in missing evidence.
        if (source == null) return@let bytes
        val hash = try { source.use { it.measure() } } catch (_: Exception) { null }
        synchronized(guard) {
            check(installation(ctx) == Installation(version, signer))
            check(originalRequest(false).contentEquals(bytes))
            if (hash != null) {
                val original = EnrollmentRequest.read(checkNotNull(issuer), version, signer, bytes)
                try { reserve(requestApk, original.apkRecord(hash)) }
                catch (_: Exception) { /* Missing or torn observation is displayed as unknown. */ }
            }
            bytes
        }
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

    data class Selection(val ticket: DeviceChallenge, val existing: Boolean, val replyHash: String? = null)

    data class Inspection(val selection: Selection?, val pending: EnrollmentRequest?,
                          val receipt: DeviceChallenge? = null)

    fun selection(): Selection? = inspect().selection

    // Only the retained, authenticated original may be read after a restart.
    // With no key, any previous claim (including an empty file) is terminal.
    fun inspect(): Inspection = synchronized(guard) {
        val hasKey = keyStore().containsAlias(ALIAS)
        check(present(claim) == hasKey)
        var originalReplyHash: String? = null
        val ticket = if (legacy != null) {
            check(!present(request) && !present(challenge) && !present(reply) && !present(requestApk))
            legacy
        } else {
            check(present(challenge) == hasKey)
            if (!hasKey) {
                if (!present(request)) {
                    check(!present(reply) && !present(requestApk))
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
            checkNotNull(issuer).verify(originalRequest(true), used).also {
                originalReplyHash = fingerprint(used)
            }
        }
        if (hasKey) {
            val saved = claim.inputStream().use { it.bounded(32) }
            check(MessageDigest.isEqual(saved, digest(ticket.value)))
        }
        Inspection(Selection(ticket, hasKey, originalReplyHash), null)
    }

    fun checkRequestCopy(uri: Uri, expected: RequestInquiry, cancel: CancellationSignal,
                         currentScreen: () -> Boolean) {
        check(issuer != null && expected.original.size in 1..EnrollmentRequest.MAX_REQUEST)
        check(currentScreen() && expected.file.same(requestIdentity()))
        compareLocalDocument(uri, expected.original.size, cancel) { first, second ->
            expected.original.compareCopy({ !cancel.isCanceled && currentScreen() },
                { readForComparison(expected.file) }, first, second)
        }
        check(currentScreen() && expected.file.same(requestIdentity()))
    }

    fun checkLocalCopy(uri: Uri, expected: EnrollmentProof, cancel: CancellationSignal,
                       readOriginal: () -> EnrollmentProof) {
        check(issuer != null && expected.replyHash != null && expected.size in 1..EnrollmentProof.MAX_PEM)
        compareLocalDocument(uri, expected.size, cancel) { first, second ->
            expected.compare({ !cancel.isCanceled }, first, readOriginal, second)
        }
    }

    // EXTRA_LOCAL_ONLY is a picker hint. Accept only a single primary-volume
    // document from Android's built-in external storage provider. Never use
    // the document ID as a path or keep the grant. Do not hold the enrollment
    // monitor across provider calls.
    private fun compareLocalDocument(uri: Uri, size: Int, cancel: CancellationSignal,
                                     compare: (() -> ByteArray, () -> ByteArray) -> Unit) {
        cancel.throwIfCanceled()
        val authority = "com.android.externalstorage.documents"
        val id = DocumentsContract.getDocumentId(uri)
        EnrollmentProof.requirePrimaryDocument(id)
        require(uri == DocumentsContract.buildDocumentUri(authority, id))
        val provider = checkNotNull(ctx.packageManager.resolveContentProvider(authority, 0))
        check(provider.packageName == "com.android.externalstorage" &&
            provider.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0)
        fun open() = checkNotNull(ctx.contentResolver.openFileDescriptor(uri, "r", cancel))
        open().use { first ->
            val before = Os.fstat(first.fileDescriptor)
            check(OsConstants.S_ISREG(before.st_mode) && before.st_nlink == 1L &&
                before.st_size == size.toLong())
            fun read(fd: java.io.FileDescriptor): ByteArray {
                cancel.throwIfCanceled()
                check(before.same(Os.fstat(fd)))
                val bytes = ByteArray(size)
                var offset = 0
                while (offset < bytes.size) {
                    cancel.throwIfCanceled()
                    val count = Os.read(fd, bytes, offset, bytes.size - offset)
                    check(count > 0)
                    offset += count
                }
                check(Os.read(fd, ByteArray(1), 0, 1) == 0 && before.same(Os.fstat(fd)))
                return bytes
            }
            // Hold the first inode through the independent second open. Reject
            // replacements, short reads, append races and changed device data.
            compare({ read(first.fileDescriptor) },
                { open().use { second -> read(second.fileDescriptor) } })
            val after = Os.fstat(first.fileDescriptor)
            check(after.st_nlink == 1L && before.same(after))
            cancel.throwIfCanceled()
        }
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
