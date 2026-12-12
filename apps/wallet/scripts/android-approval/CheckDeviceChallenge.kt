package com.ynxweb4.wallet

// Public parser inputs only. Never installed as an enrollment challenge.
fun main() {
    val ok = "YNX1 3 1800000000 1800000300 " + "fe".repeat(32) + "\n"
    fun load(s: String) = DeviceChallenge.read(s.byteInputStream())
    check(load(ok).let {
        it.level == 3 && it.live(1800000000) && !it.live(1799999999) && !it.live(1800000300)
    })
    check(load(ok.replace("1 3", "1 2")).level == 2)
    for (bad in listOf(
        "", "foo", ok + ok, ok.trim(), ok + " ", ok.replace("fe", "FE"),
        ok.replace("fe", "00"), ok.replace("1 3", "1 1"), ok.replace("1800000300", "1800000000"),
        ok.replace("1800000300", "1800086401")
    )) check(runCatching { load(bad) }.isFailure)
    println("PASS challenge request shape, levels, start, expiry, invalid inputs")
}
