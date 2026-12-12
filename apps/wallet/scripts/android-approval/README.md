# Android approval key evidence

Only the full com.ynxweb4.wallet release can request evidence. A dedicated
commissioning build for one installation must have the same reviewed signing
identity as the subsequent update. The production archive and the original
issuer remain mandatory. Do not install a demo challenge or reuse one APK
for a cohort. No operator asset is shipped by default.

The independent issuer reserves a random 32-byte challenge for one pending
device enrollment and records its digest, protection requirement and deadline.
In the isolated signed build only, the reviewed release operator places the
following single ASCII line (one final LF) in
android/app/src/release/assets/ynx-approval-challenge.v1

    YNX1 <level> <issued-unix-seconds> <expires-unix-seconds> <64-lowercase-hex>

Level 2 requires TEE or stronger. Level 3 requires verifiable StrongBox.
The period is at most one day. The APK binds the request for transport. The
request does not grant trust. Never accept an unsigned runtime replacement,
Intent extras or JS input. Confirm the request digest with the issuer out of
band before tapping Prepare proof under Account. The device may refuse if
Android Protected Confirmation is unavailable. Keep proof private to the
issuer. Do not transfer private keys, recovery words, or Wallet profiles.

First use reserves the fixed alias in no-backup storage before generating an
attested confirmation-only key. A partial attempt with no key stays blocked.
Existing keys always read the original certificate chain. A new challenge
does not update the original attestation. Do not uninstall or replace a key
on timeout. Reconcile an existing enrollment with its original issuer first.

The PEM is untrusted evidence. The independent issuer must verify a pinned
hardware attestation root, revocation, the attested package and signing
certificate, verified boot, key origin and hardware enforcement including
trusted confirmation, the original unconsumed challenge, account binding,
expiry and required protection. Check the issuer clock. Reconcile the original
request after interruptions. Only after independent acceptance may the
reviewed operator pin the DER SPKI hash in ReviewedMobileRelease. The app
does not write this row. Authorization, revocation and per-action approvals
remain required. A device certificate is not a transaction signature.

For a JVM-only format check, compile CheckDeviceChallenge.kt together with
android/app/src/withCustody/java/com/ynxweb4/wallet/DeviceChallenge.kt
using Kotlin 2.1.20 and run com.ynxweb4.wallet.CheckDeviceChallengeKt.
The Android compile check is :app:compileReleaseKotlin. Neither verifies
an installed app, hardware or an issuer.
