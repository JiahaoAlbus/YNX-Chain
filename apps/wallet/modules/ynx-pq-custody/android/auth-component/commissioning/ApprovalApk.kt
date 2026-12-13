package com.ynxweb4.wallet

import com.android.apksig.ApkVerifier
import com.android.apksig.apk.ApkUtils
import com.android.apksig.internal.zip.CentralDirectoryRecord
import com.android.apksig.internal.zip.LocalFileRecord
import com.android.apksig.util.DataSources
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path

// Inspect one bounded, immutable byte snapshot. No shell helpers, device,
// installation, replacement signer, trust-on-first-use or APK modification.
internal class ApprovalApk private constructor(
    val hash: String, val version: Long, val signer: String, val asset: ByteArray?,
    val legacy: Boolean, val lab: Boolean
) {
    fun checkCandidate(): IssuerChallenge {
        require(!lab && !legacy && asset != null)
        return IssuerChallenge.read(asset.inputStream())
    }

    companion object {
        fun read(path: Path): ApprovalApk {
            require(Files.isRegularFile(path, NOFOLLOW_LINKS))
            val length = Files.size(path)
            require(length in 1..(256L * 1024 * 1024))
            val input = Files.newInputStream(path, NOFOLLOW_LINKS).use { it.bounded(length.toInt()) }
            require(input.size.toLong() == length)
            val source = DataSources.asDataSource(ByteBuffer.wrap(input))
            val result = ApkVerifier.Builder(source).build().verify()
            require(result.isVerified && (result.isVerifiedUsingV2Scheme || result.isVerifiedUsingV3Scheme))
            val signer = fingerprint(result.signerCertificates.single().encoded)
            val zip = ApkUtils.findZipSections(source)
            val offset = zip.zipCentralDirectoryOffset
            require(zip.zipCentralDirectorySizeBytes in 1..(16L * 1024 * 1024))
            val dirs = source.getByteBuffer(offset, zip.zipCentralDirectorySizeBytes.toInt()).order(ByteOrder.LITTLE_ENDIAN)
            val names = mutableSetOf<String>()
            var issuer: ByteArray? = null
            repeat(zip.zipCentralDirectoryRecordCount) {
                val record = CentralDirectoryRecord.getRecord(dirs)
                require(names.add(record.name))
                if (record.name == "assets/" + IssuerChallenge.ASSET) {
                    require(record.uncompressedSize in 1L..256L)
                    issuer = LocalFileRecord.getUncompressedData(source, record, offset)
                }
            }
            require(!dirs.hasRemaining())
            val manifest = ApkUtils.getAndroidManifest(source)
            require(ApkUtils.getPackageNameFromBinaryAndroidManifest(manifest.duplicate().order(manifest.order())) == "com.ynxweb4.wallet")
            require(!ApkUtils.getDebuggableFromBinaryAndroidManifest(manifest.duplicate().order(manifest.order())))
            val version = ApkUtils.getLongVersionCodeFromBinaryAndroidManifest(manifest.duplicate().order(manifest.order()))
            require(version > 0)
            require("lib/arm64-v8a/libynx_pq_custody.so" in names)
            return ApprovalApk(fingerprint(input), version, signer, issuer,
                "assets/" + DeviceChallenge.ASSET in names, names.any { it.endsWith("/libynx_lab_runtime.so") })
        }
    }
}
