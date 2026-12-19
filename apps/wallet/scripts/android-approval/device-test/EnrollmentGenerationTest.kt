package com.ynxweb4.wallet

// This exercises the device policy only. No key, accepted challenge, Android
// service or authorization is created. Run with the EnrollmentRequest controls
// plus EnrollmentGeneration.kt and this file in the same Kotlin module.
fun main() {
    // Same public test vector as EnrollmentRequestTest.
    val spki = "3059301306072a8648ce3d020106082a8648ce3d03010703420004" +
        "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6" +
        "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    fun policy(level: Int) = IssuerChallenge.read("YNX2-ISSUER $level $spki\n".byteInputStream())
    val issuer = policy(2)
    fun ticket(level: Int) = DeviceChallenge(ByteArray(32) { 1 }, level, 1000, 1200)
    var now = 1000L
    var active = true
    var secure = true
    var strong = true
    var confirmation = true
    var box = true
    var reads = 0
    var afterCheck: () -> Unit = {}
    fun guard(level: Int, source: IssuerChallenge? = issuer, api: Int = 36) =
        EnrollmentGeneration(ticket(level), source, { active }, { now },
            { supportsRequest(it, api, confirmation, box) }) {
            reads++
            requireNewRequestDevice(api, secure, strong, it.minimum, confirmation, box)
            afterCheck()
        }
    fun denied(gate: EnrollmentGeneration) {
        check(runCatching { gate.requireCurrent() }.isFailure)
    }

    val original = guard(2)
    repeat(6) { original.requireCurrent() }
    check(reads == 6)
    // Before the fix this static feature test alone permitted both cases.
    secure = false
    check(supportsRequest(2, 36, confirmation, box))
    denied(original)
    secure = true
    strong = false
    check(supportsRequest(2, 36, confirmation, box))
    denied(original)
    strong = true
    denied(guard(2, api = 29))
    denied(guard(2, policy(3)))
    val elevated = guard(3)
    elevated.requireCurrent()
    box = false
    original.requireCurrent()
    denied(elevated)
    box = true
    denied(guard(3, api = 30))
    confirmation = false
    denied(original)
    confirmation = true
    println("PASS same attempt rechecks lock, strong enrollment, signed protection floor, StrongBox and Confirmation")

    // A slow system condition query may itself outlive the window or UI.
    afterCheck = { active = false }
    denied(original)
    active = true
    afterCheck = { now = 1200 }
    denied(original)
    afterCheck = {}
    now = 999
    denied(original)
    now = 1199
    original.requireCurrent()
    now = 1200
    denied(original)
    now = 1000
    afterCheck = { throw IllegalStateException("public availability error") }
    denied(original)
    val before = reads
    // V1 uses the pre-existing hardware policy without a V2 issuer.
    val legacy = guard(2, source = null, api = 28)
    legacy.requireCurrent()
    confirmation = false
    denied(legacy)
    check(reads == before)
    println("PASS foreground loss during query, validity interval, unavailable system check and existing V1 policy")
}
