package com.ynx.social.matrix

import java.io.File
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardOpenOption

/** PUBLIC host fixture; these files grant no authority and never call Native. */
object ColdOriginalProcessControl {
    private val bytes = "PUBLIC-accepted-original-cold-fixture-v1".toByteArray(Charsets.UTF_8)
    @JvmStatic fun main(args: Array<String>) {
        require(args.size == 3)
        val mode = args[0]; val point = args[1]; val base = File(args[2]).canonicalFile
        val platform = object : VeilAcceptedDeviceOriginalStore.Platform {
            override fun chmod(file: File, mode: Int) { }
            override fun publishFirst(staged: File, committed: File) {
                check(mode == "write") { "READ_REPUBLISHED" }
                println("STAGED_SYNC_RETURNED"); System.out.flush()
                if (point == "before_link") Runtime.getRuntime().halt(71)
                Files.createLink(committed.toPath(), staged.toPath())
                println("LINK_RETURNED"); System.out.flush()
                if (point == "after_link") Runtime.getRuntime().halt(72)
            }
            override fun syncDirectory(directory: File) {
                FileChannel.open(directory.toPath(), StandardOpenOption.READ).use { it.force(true) }
                if (directory.name == "social-accepted-device-original-v1") {
                    println("DIRECTORY_SYNC_RETURNED"); System.out.flush()
                    if (point == "after_directory_sync") Runtime.getRuntime().halt(73)
                }
            }
        }
        val store = VeilAcceptedDeviceOriginalStore(base, "com.ynx.social.m1qa", platform)
        when (mode) {
            "write" -> { store.retainAccepted("public-operation-1", bytes); error("expected injected process halt") }
            "read" -> {
                try {
                    val original = store.read()
                    checkNotNull(original) { "UNEXPECTED_ABSENT" }
                    try { check(original.same("public-operation-1",bytes)); println("READ_ORIGINAL_MATCH") } finally { original.erase() }
                } catch (failure: Throwable) {
                    if (point == "before_link" && failure.message.orEmpty().contains("DEVICE_ORIGINAL_PERSISTENCE_UNKNOWN")) println("READ_RETAINED_UNKNOWN")
                    else throw failure
                }
            }
            else -> error("invalid mode")
        }
    }
}
