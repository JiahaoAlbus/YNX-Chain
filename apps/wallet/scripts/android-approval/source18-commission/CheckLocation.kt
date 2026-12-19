package com.ynxweb4.wallet

// Same public vector as directory.PUBLIC.cpp and controls.mjs. No Android
// device, credential, issuer, signing key or enrollment original is used.
fun main() {
    val location = EnrollmentLocation(42L, -1L, 10001, 10002, 10001, 10003)
    val request = "a".repeat(64)
    val expected = "7f2a02ece8c4475dd34db1567986a4e0c9d22bf94f1a88c77b2cf2261faac88c"
    check(location.binding(request) == expected)
    check(location.binding("b".repeat(64)) != expected)
    for (changed in listOf(location.copy(device = 43), location.copy(inode = 1),
        location.copy(directoryGid = 10003), location.copy(processGid = 10001),
        location.copy(directoryUid = 10111, processUid = 10111))) {
        check(changed.binding(request) != expected)
    }
    for (invalid in listOf(location.copy(processUid = 0), location.copy(directoryUid = 10003),
        location.copy(processGid = 0), location.copy(inode = 0), location.copy(device = 0))) {
        check(runCatching { invalid.binding(request) }.isFailure)
    }
    for (invalid in listOf("", "0".repeat(64), request.uppercase(), request + "\n")) {
        check(runCatching { location.binding(invalid) }.isFailure)
    }
    println("PASS Kotlin unsigned inode + installation + original-request binding " + expected)
}
