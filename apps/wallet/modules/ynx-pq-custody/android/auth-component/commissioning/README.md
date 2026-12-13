# Android device evidence for review

Run this inspector on the independent issuer host. Do not package the tool,
the evidence or the registry with the app. It reads the public APK and can
compare an original device request before issuance or inspect a previously
issued operation and the PEM saved by
`ApprovalEnrollmentActivity`. It does not resolve a signing provider, write
the ledger, create or replace a key, consume a challenge, add a release row,
sign a transfer or grant permission.

## Build on a trusted workstation

Use the Wallet checkout containing the [original issuer](../../../../../scripts/android-approval/original/README.md)
and its [challenge protocol](../../../../../scripts/android-approval/README.md).
Run from `apps/wallet` with JDK 17, Kotlin 2.1.20 and a fresh private output
directory. Use trusted dependencies. The inputs below were checked locally.

| Classpath file | SHA-256 |
| --- | --- |
| Android Build Tools 36.0.0 lib/apksigner.jar | 3716d9311e55d2b0918a2fd9d54ba9e406c5f6abeea700b287f11259bc163dec |
| org.bouncycastle bcprov-jdk18on 1.79 | 0d81ecc3124536b539bce9aa3fe9621b7f84c9cee371b635a5b31c78b79ab1da |
| com.google.code.gson gson 2.11.0 | 57928d6e5a6edeb2abd3770a8f95ba44dce45f3b23b7a9dc2b309c581552a78b |

~~~sh
set -eu
umask 077
D=android/app/src/withCustody/java/com/ynxweb4/wallet
O=scripts/android-approval/original
C=modules/ynx-pq-custody/android/auth-component/commissioning
CP="$ANDROID_HOME/build-tools/36.0.0/lib/apksigner.jar:$BCPROV_JAR:$GSON_JAR"
kotlinc "$D/IssuerChallenge.kt" "$D/DeviceChallenge.kt" \
  "$O/OriginalLedger.kt" "$O/ReviewedIssuer.kt" "$C"/*.kt \
  -cp "$CP" -include-runtime -d "$PRIVATE/inspect.jar"
kotlinc -cp "$CP:$PRIVATE/inspect.jar" -Xfriend-paths="$PRIVATE/inspect.jar" \
  "$C/test/Check.kt" -d "$PRIVATE/controls.jar"
java -cp "$CP:$PRIVATE/inspect.jar:$PRIVATE/controls.jar" com.ynxweb4.wallet.CheckKt
~~~

The controls exercise installation request matching, public ASN.1 layouts,
protection levels and serial list parsing. They use
no private keys, trust anchors or successful enrollment. Do not put the
controls or the original issuer command line on the inspection classpath.

## Inspect an APK before requesting a device proof

~~~sh
MAIN=com.ynxweb4.wallet.CheckDeviceEvidenceKt
java -Xmx768m -cp "$CP:$PRIVATE/inspect.jar" "$MAIN" apk "$APK"
~~~

This mode reads a single bounded APK snapshot. It requires a verified
signature, a single current signer, the exact non-debuggable package
`com.ynxweb4.wallet`, the arm64 custody module and the v2 issuer asset.
The lab runtime and legacy challenge are excluded from v2 commissioning.
A reported signer fingerprint alone does not establish issuer trust. Run
the existing [APK custody check](../../../../../scripts/check-custody-runtime-apk.mjs)
separately for the native ABI, dependency and runtime identity.

## Check a first request against the actual APK before issuance

The APK reports the signed asset's minimum. The independent reviewer can
require a higher level for this exact challenge. Level 2 allows TEE or
StrongBox, level 3 requires StrongBox. Both require Android Protected
Confirmation. For the full credential read path plan for API 30 or later
and a secure lock, and for level 3 plan for API 31 or later. A registered
account may require more protection than the issuer minimum. Check the
account policy before reserving any challenge. The APK alone cannot
identify this device's capability or authorize any operation.

On the original installation, choose **Save request**. Send the unchanged
file privately to the verified issuer. Confirm its SHA-256 with the user
over a separate trusted channel. After independent review and before
contacting the signing token, run on the issuer host with the approved
operation, review digest and signed snapshot described below.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/inspect.jar" "$MAIN" preissue \
  "$APK" "$OP" "$REVIEW_SHA256" < "$PRIVATE/YNX-device-request.txt"
~~~

The check compares the version, signer, issuer, exact APK digest, original
installation request including its nonce, and the currently signed review.
It rejects an expired window, deployment change or ledger conflict. This
only inspects readiness. A concurrent claim can still win. The original
issuer must enforce its own checks and exclusive claim. For a previously
attempted issue, use original lookup and preserve any unresolved state.
Never clear the key, reinstall or request a fresh operation as a retry.

## Compare the issuer's original records to the exported proof

Use the original reviewed service account, JRE and locked-down registry.
The existing service operator must serialize updates, expiry and revocation
with inspection, use a trusted clock and enforce ACLs and rollback protection.
Only the original signed operation in that deployment can be inspected.
OP and REVIEW_SHA256 have the same meaning as in the original issuer tool.
Never substitute a new operation if lookup fails.

The release reviewer supplies two additional root-owned 0440 regular files
in `/opt/ynx/android-approval/v2`, with the existing registry protections.

* `attestation-status.json` contains the complete current [Android certificate
  status response](https://developer.android.com/privacy-and-security/security-key-attestation#certificate_status).
  The reviewer must obtain the original HTTPS bytes independently and honor
  the response's cache lifetime.
* `attestation-snapshot.v1` contains two ASCII lines, each ending in LF.
  The first line has this exact field order.

~~~text
YNX2-ATTESTATION-SNAPSHOT DEPLOYMENT ROOT STATUS START END APK
SIGNATURE
~~~

DEPLOYMENT is the original approved hardware record digest. ROOT is the DER
SHA-256 of the independently reviewed Android attestation root certificate.
STATUS and APK are the SHA-256 digests of the complete status bytes and the
reviewed final APK. All digests are lowercase hexadecimal. START and END
are canonical positive decimal UTC seconds. This half-open window must fit
the deployment validity and the independently checked status freshness.
SIGNATURE is the approval reviewer's SHA256withECDSA signature over the first
line **including LF**, in lowercase hex DER. The tool never selects a root
from the applicant's file or generates a snapshot signature.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/inspect.jar" "$MAIN" inspect \
  "$APK" "$OP" "$REVIEW_SHA256" < "$PRIVATE/device.pem"
~~~

Keep both inputs and report private. A nonzero exit invalidates all output.
The inspector matches the verified APK bytes, issuer asset, signer and
version to the signed deployment and snapshot. It reads the exact current
approval and original ledger envelope before and after checking the device.
The PEM must match the app's canonical leaf-first export, including the
reviewed root. It verifies current certificate validity, PKIX path, all
serials against the mandatory Android JSON status snapshot and the leaf
[Android KeyDescription](https://source.android.com/docs/security/features/keystore/attestation#schema).
No exemption is made for expired factory keys. The scope is a single
package and signer, verified locked boot, P-256 generated in hardware,
SHA-256 signing only, hardware Trusted Confirmation and the original
challenge with the required TEE or StrongBox level. The report gives the
issuer floor, reviewed challenge floor, attestation level and KeyMint level
separately in Wallet numbering. Each of the two hardware levels must meet
the challenge floor. Neither proves access to the transaction credential.

## What remains outside this inspection

Only an independent issuer can confirm the applicant and account binding,
challenge non-reuse, patch policy, deployment currency and current revocation
status. It must independently accept the proof before commissioning the
device approval SPKI in a reviewed Auth build. The observed hash does not
authorize writing a row.

The [Android Auth source](../README.md) still requires the issuer's separate
Root, enrollment, profile, current and registered role originals. A row also
pins the same application's directory identities for public originals,
journal and registered slot, account and credential policy, mode, operation
reference and the independently authenticated chain Gateway. The profile
selection `walletMobileQualifiedV1` and current proof must be freshly
verified on the actual device. The normal uncommissioned build has zero
reviewed rows. It accepts no command-line, environment or APK override to
insert one. Preserve unresolved records as UNKNOWN.
