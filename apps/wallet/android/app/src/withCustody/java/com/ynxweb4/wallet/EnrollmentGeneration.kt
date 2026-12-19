package com.ynxweb4.wallet

// One foreground proof creation attempt. An exported V2 request may outlive
// device enrollment or be followed by a stricter signed challenge. Neither
// the original screen's checks nor a successful previous call is reusable.
internal class EnrollmentGeneration(
    private val ticket: DeviceChallenge,
    private val issuer: IssuerChallenge?,
    private val foreground: () -> Boolean,
    private val time: () -> Long,
    private val supported: (Int) -> Boolean,
    private val requireRequestDevice: (IssuerChallenge) -> Unit
) {
    fun requireCurrent() {
        check(foreground() && ticket.live(time()))
        if (issuer != null) {
            check(ticket.level in issuer.minimum..3)
            requireRequestDevice(issuer)
        }
        // The device inquiry uses the issuer floor. The signed challenge can
        // require StrongBox even when the issuer's minimum permits the TEE.
        check(supported(ticket.level))
        check(foreground() && ticket.live(time()))
    }
}
