# Android V2 signing service to release handoff

Run this public-data tool as the existing V2 issuer service user. It reads
the fixed, protected deployment, checks the two independent key pins and
returns the exact reviewed APK issuer asset. It never opens the token,
creates an approval, writes the registry, or decides who is authorized.
The hardware reviewer's detached signature is required even for export.
The original service still requires its approved provider and protected
signing hardware to issue the installation challenge.

## Compile

Start in `apps/wallet` with the private output directory, JDK 17, Kotlin
2.1.20 and classpath from the [APK commissioning instructions](../../../../modules/ynx-pq-custody/android/auth-component/commissioning/README.md).
Use an absolute path for PRIVATE. Keep this tool and its controls off the
device and off the service's issuance classpath.

~~~sh
set -euC
umask 077
D=android/app/src/withCustody/java/com/ynxweb4/wallet
O=scripts/android-approval/original
C=modules/ynx-pq-custody/android/auth-component/commissioning
CP="$ANDROID_HOME/build-tools/36.0.0/lib/apksigner.jar:$BCPROV_JAR:$GSON_JAR"
kotlinc "$D/IssuerChallenge.kt" "$D/DeviceChallenge.kt" \
  "$O/OriginalLedger.kt" "$O/ReviewedIssuer.kt" "$O/IssuerPreflight.kt" \
  "$O/../public-review/PublicPins.kt" "$C"/*.kt "$O/release/ReleaseHandoff.kt" \
  -cp "$CP" -include-runtime -d "$PRIVATE/handoff.jar"
kotlinc -cp "$CP:$PRIVATE/handoff.jar" -Xfriend-paths="$PRIVATE/handoff.jar" \
  "$O/release/test/CheckRelease.kt" -d "$PRIVATE/controls.jar"
java -cp "$CP:$PRIVATE/handoff.jar:$PRIVATE/controls.jar" com.ynxweb4.wallet.CheckReleaseKt
MAIN=com.ynxweb4.wallet.ReleaseHandoffKt
~~~

## Hand off a reviewed deployment

All inputs are bounded, strict ASCII with one LF per line. Obtain the
independent pins from the release authority. Hashes are lower-case SHA-256
hex. SIGNER covers the APK signing certificate DER. ISSUER and REVIEWER
cover their distinct P-256 SPKI DER. DEPLOYMENT covers the complete
signed `approved-hardware.v2` file. Public leaf is the exact issuer
certificate DER encoded as lowercase hex. Keep operator input files
private. Never take these values from an installation request.

~~~text
YNX2-RELEASE MINIMUM VERSION SIGNER ISSUER REVIEWER DEPLOYMENT
PUBLIC_LEAF_HEX
~~~

~~~sh
java -cp "$CP:$PRIVATE/handoff.jar" "$MAIN" asset \
  < "$PRIVATE/release.input" > "$PRIVATE/issuer.asset"
~~~

Use the output only on exit 0 and after checking its SHA-256 against
the signed hardware statement. Transfer only those public bytes to the
release builder, as `android/app/src/release/assets/ynx-approval-issuer-p256.v2`
for the matching build. Do not install an empty file if the command
failed. Keep registry material and the review key out of the APK.

For `verify.input` append one line with the independently approved
final APK SHA-256 to the two release lines. The existing signed
attestation snapshot must pin that exact APK. Verify the actual APK on
the original issuer host with its absolute path.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/handoff.jar" "$MAIN" verify "$APK" < "$PRIVATE/verify.input"
~~~

## Prepare the original review without signing

After authenticating the applicant, account and request out of band,
append the following three lines to the verify input. OP and ACCOUNT
are the original authority's references. Use the exact device request
and challenge input from [ChallengeHandoff](../../README.md) and the
original reserved nonce. Include the independently reviewed request hash.

~~~text
YNX2-ORIGINAL OP ACCOUNT REQUEST_SHA
YNX2-REQUEST com.ynxweb4.wallet VERSION SIGNER ISSUER MINIMUM INSTALL_NONCE
YNX2-CHALLENGE REQUEST_SHA LEVEL START END RESERVED_NONCE
~~~

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/handoff.jar" "$MAIN" review-input "$APK" \
  < "$PRIVATE/review.input" > "$PRIVATE/review.bytes"
~~~

The independent reviewer checks the applicant and release, signs the
exact two output lines including both LFs, and returns their digest and
DER P-256 SHA256withECDSA signature. Append these as two lowercase hex
lines to the original six-line input.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/handoff.jar" "$MAIN" attach "$APK" \
  < "$PRIVATE/attach.input" > "$PRIVATE/original.candidate"
~~~

The four-line result passes the original service's approval verifier.
Only the existing registry owner can install this verified record
exclusively as [approved/OP](../README.md). Confirm the candidate hash
in the issuer's inspect step. The read-only occupancy checks reserve
nothing. An occupied or uncertain operation, request or nonce requires
original lookup, never a new reservation. A valid release or review
alone does not register a transaction signer or authorize payment.

## Return the original challenge to its applicant

Preserve the complete eight-line `attach.input` and exact APK from the
review. Verify the installation through the signed-package check above.
On a compatible phone, check the installation details and choose
**Device request** on the initial page or use **Prepare device approval proof**
in Account. Export the request once and compare its fingerprint independently.
Do not recreate a lost request, reservation, account binding or operation.

After the original service has sealed the result, use the same eight lines
to retrieve it. This operation does not use the signing token. Use a fresh
private output path. Only deliver the file on exit status zero, after verifying
its SHA-256 against the tool's output and reconfirming the recipient.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/handoff.jar" "$MAIN" deliver "$APK" \
  < "$PRIVATE/attach.input" > "$PRIVATE/original-reply.v2"
sha256sum "$PRIVATE/original-reply.v2"
~~~

The command verifies the independent reviewer signature, sealed original
operation, request, nonce, issuer signature and current approval. It checks
the installed candidate's signed APK, operator certificate, deployment and
attestation snapshot, then reads the result and live approval again. A
withdrawn approval, incomplete journal, stale snapshot, expired window or
changed bytes block handoff. Historical `lookup` remains available for
investigation. Never use historical output as a substitute for current
permission. A failure or dropped response does not authorize another issue.

After unlocking Wallet, import the reply in Account. Wallet preserves the
verified reply separately from key generation. After an interruption,
check the original fingerprint, confirm current status with the issuer,
and reselect the exact same reply before separately confirming creation
of the hardware proof. An older installation request or an expired reply
remains read-only. Preserve unresolved claims even if the key is missing.

The phone cannot observe changes to an offline operator after delivery.
This check reports approval at the time of handoff only. Registration still
requires independent verification of the returned hardware proof and a
current authorization at the time of use. A challenge or a saved device
certificate alone never permits signing or sending a transaction.

### Control a newer unconfigured APK without introducing an issuer

`CheckReleaseKt` accepts `APK EXPECTED_VERSION EXPECTED_SHA256` as optional
arguments. Use the independently recorded release manifest values. The
legacy single-APK invocation keeps its original Build 52 pins. These controls
require an unconfigured APK and verify rejection by the actual package
consumer after matching its signer, version and hash. They never accept test
public keys as an installed issuer or create an approved row.

~~~sh
java -cp "$CP:$PRIVATE/handoff.jar:$PRIVATE/controls.jar" \
  com.ynxweb4.wallet.CheckReleaseKt "$APK" "$EXPECTED_VERSION" "$EXPECTED_SHA256"
~~~

This positive control proves that the actual APK parser and missing-issuer
refusal execute. It does not validate a configured production deployment,
protected hardware, issuance, registration or a user approval. Without the
real independent roles and original protected service, keep those steps
unavailable rather than installing the public test material.
