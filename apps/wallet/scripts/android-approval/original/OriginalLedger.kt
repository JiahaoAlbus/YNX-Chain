package com.ynxweb4.wallet

import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.StandardOpenOption.*
import java.nio.file.attribute.PosixFilePermissions

internal fun originalHash(s: String) = s.also {
    require(it.matches(Regex("[a-f0-9]{64}")) && it.any { ch -> ch != '0' })
}

internal data class FileIdentity(val device: Long, val inode: Long, val uid: Long) {
    companion object {
        fun checkPath(path: Path, directory: Boolean, permissions: String): FileIdentity {
            val attrs = Files.readAttributes(path, "unix:dev,ino,uid,nlink,isDirectory,isRegularFile,mode", NOFOLLOW_LINKS)
            require(attrs[if (directory) "isDirectory" else "isRegularFile"] == true)
            fun number(key: String) = (attrs[key] as Number).toLong()
            require(number("mode").toInt() and 3584 == 0) // setuid/setgid/sticky
            require(directory || number("nlink") == 1L)
            require(Files.getPosixFilePermissions(path, NOFOLLOW_LINKS) == PosixFilePermissions.fromString(permissions))
            return FileIdentity(number("dev"), number("ino"), number("uid"))
        }
    }
}

internal fun originalFile(path: Path, owner: Long, permissions: String, limit: Int): ByteArray {
    val before = FileIdentity.checkPath(path, false, permissions)
    require(before.uid == owner)
    val value = Files.newInputStream(path, READ, NOFOLLOW_LINKS).use { it.bounded(limit) }
    require(value.isNotEmpty() && FileIdentity.checkPath(path, false, permissions) == before)
    return value
}

// This directory is provisioned and pinned by the existing release owner.
// There is no create-directory, reset, retry, remove, replacement or fallback.
internal class OriginalLedger(private val directory: Path, private val identity: FileIdentity) {
    private val mode = "rw-------"

    fun current() {
        check(identity == FileIdentity.checkPath(directory, true, "rwx------"))
    }

    fun checkDeployment() {
        current()
        check(Files.isReadable(directory) && Files.isExecutable(directory) && Files.isWritable(directory))
        check(!Files.getFileStore(directory).isReadOnly)
        current()
    }

    private fun read(name: String, limit: Int): ByteArray {
        current()
        val bytes = originalFile(directory.resolve(name), identity.uid, mode, limit)
        current()
        return bytes
    }

    private fun writeOnce(name: String, bytes: ByteArray) {
        current()
        require(bytes.size in 1..1536)
        val attrs = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString(mode))
        FileChannel.open(directory.resolve(name), setOf(CREATE_NEW, WRITE, NOFOLLOW_LINKS), attrs).use {
            val buffer = ByteBuffer.wrap(bytes)
            while (buffer.hasRemaining()) check(it.write(buffer) > 0)
            it.force(true)
        }
        FileChannel.open(directory, READ, NOFOLLOW_LINKS).use { it.force(true) }
        check(read(name, bytes.size).contentEquals(bytes))
    }

    internal class Binding(op: String, request: String, nonce: String, archive: ByteArray) {
        val operation = originalHash(op)
        val requestKey = "request-" + originalHash(request)
        val nonceKey = "nonce-" + originalHash(nonce)
        val original = archive.copyOf()
        val reference = digest(original)
    }

    fun untouched(op: String): Boolean {
        current()
        val key = originalHash(op)
        return listOf("claim-", "result-", "ready-").all {
            Files.notExists(directory.resolve(it + key), NOFOLLOW_LINKS)
        }
    }

    // Advisory before accessing the token. Exclusive creation in claim()
    // remains mandatory because another process can win after this check.
    enum class Conflict { OPERATION, REQUEST, RESERVATION }

    fun conflict(b: Binding): Conflict? {
        checkDeployment()
        val result = when {
            !untouched(b.operation) -> Conflict.OPERATION
            !Files.notExists(directory.resolve(b.requestKey), NOFOLLOW_LINKS) -> Conflict.REQUEST
            !Files.notExists(directory.resolve(b.nonceKey), NOFOLLOW_LINKS) -> Conflict.RESERVATION
            else -> null
        }
        current()
        return result
    }

    // The operation wins first. Even another approved operation cannot reuse
    // its installation request or reserved nonce. Losing a race burns the
    // partial claim. Signing cannot precede all three durable markers.
    fun claim(b: Binding) {
        require(untouched(b.operation))
        writeOnce("claim-" + b.operation, b.original)
        writeOnce(b.requestKey, b.reference)
        writeOnce(b.nonceKey, b.reference)
        checkClaim(b)
    }

    fun archive(op: String): ByteArray = read("claim-" + originalHash(op), 1536)

    // V2 already retains request -> review digest and claim-OP -> review.
    // Resolve only an unambiguous original. Never build a second index, walk
    // subdirectories, follow links or use a filename as proof of approval.
    // The caller must still verify the review, nonce, request and result.
    fun claimForRequest(request: String): String {
        val marker = "request-" + originalHash(request)
        val expected = read(marker, 32).also { check(it.size == 32) }
        var found: String? = null
        val claim = Regex("claim-[0-9a-f]{64}")
        Files.newDirectoryStream(directory).use { entries ->
            var count = 0
            for (entry in entries) {
                check(++count <= 262144)
                val name = entry.fileName.toString()
                if (!claim.matches(name)) continue
                // An unrelated torn, empty claim cannot match a sealed
                // review. It stays occupied and is never removed or repaired.
                val file = directory.resolve(name)
                check(FileIdentity.checkPath(file, false, mode).uid == identity.uid)
                if (Files.size(file) == 0L) continue
                val op = name.substringAfter("claim-")
                if (!digest(archive(op)).contentEquals(expected)) continue
                check(found == null)
                found = op
            }
        }
        val op = checkNotNull(found)
        check(digest(archive(op)).contentEquals(expected) && read(marker, 32).contentEquals(expected))
        return op
    }

    fun checkClaim(b: Binding) {
        check(archive(b.operation).contentEquals(b.original))
        check(read(b.requestKey, 32).contentEquals(b.reference))
        check(read(b.nonceKey, 32).contentEquals(b.reference))
    }

    fun retain(b: Binding, envelope: ByteArray) {
        checkClaim(b)
        require(envelope.size in 1..384)
        writeOnce("result-" + b.operation, envelope)
        writeOnce("ready-" + b.operation, digest(b.reference + envelope))
    }

    // Never creates or repairs any file. The caller must independently
    // verify the original approval and the resulting issuer signature too.
    fun original(b: Binding): ByteArray {
        checkClaim(b)
        val ready = read("ready-" + b.operation, 32)
        val result = read("result-" + b.operation, 384)
        check(ready.contentEquals(digest(b.reference + result)))
        return result
    }
}
