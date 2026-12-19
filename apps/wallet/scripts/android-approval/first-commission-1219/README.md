# Android Wallet V2 first commissioning

These are offline helpers for the existing independent issuer. Keep them out of
the APK and the signing command's classpath. They create no authority, key,
enrollment, operation or signature. Outputs are for independent review only.
Never send private keys, token login data, customer records or device evidence
to either helper. Keep the metadata private.

The ordinary Android release package is `com.ynxweb4.wallet`. Neither a
developer role nor a lab installation qualifies. A phone with a local Wallet
account still needs an authorized issuer, a separately controlled reviewer and
an approved hardware-backed token. An absent issuer cannot be bootstrapped
from the phone or the APK. Have the existing authorities independently confirm
the intended token, policy, hardware origin, non-extractability, approved
service provider and alias, public certificate and both public key pins.
No self-enrollment or software fallback is available.

## Build and controls

From apps/wallet use JDK 17, Kotlin 2.1.20 and the three pinned jars documented
by the [device evidence verifier](../../../modules/ynx-pq-custody/android/auth-component/commissioning/README.md).
Use a fresh private output directory outside the checkout and the registry.

~~~sh
set -euC
umask 077
D=android/app/src/withCustody/java/com/ynxweb4/wallet
S=scripts/android-approval
O=$S/original
F=$S/first-commission-1219
C=modules/ynx-pq-custody/android/auth-component/commissioning
CP="$ANDROID_HOME/build-tools/36.0.0/lib/apksigner.jar:$BCPROV_JAR:$GSON_JAR"
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" \
  "$O/OriginalLedger.kt" "$O/ReviewedIssuer.kt" "$O/IssuerPreflight.kt" \
  "$S/public-review/PublicPins.kt" "$O/hardware/HardwareReview.kt" \
  "$O/release/ReleaseHandoff.kt" "$C"/*.kt "$F"/*.kt \
  -jvm-target 17 -cp "$CP" -include-runtime -d "$PRIVATE/handoff.jar"
kotlinc "$F/test"/*.kt -cp "$CP:$PRIVATE/handoff.jar" \
  -jvm-target 17 -Xfriend-paths="$PRIVATE/handoff.jar" -d "$PRIVATE/check.jar"
RUN="$CP:$PRIVATE/handoff.jar"
java -cp "$RUN:$PRIVATE/check.jar" com.ynxweb4.wallet.CheckIdentityKt
java -cp "$RUN:$PRIVATE/check.jar" com.ynxweb4.wallet.CheckSnapshotKt
~~~

For an unconfigured build only, append the independently recorded APK path,
complete SHA-256 and version code to CheckSnapshotKt to test rejection **after**
the existing package signature checks. It must not accept a lab APK or an APK
with an issuer. These tests use public data. They do not prove hardware custody,
supply an endorsement or register a device.

All operator input lines below are strict ASCII terminated by LF, including the
last line. Use lower-case hex for hashes. On any error discard partial output
and preserve all original evidence. Serialize registry changes externally.

## Initial public key and restart

Use the [hardware review input](../original/hardware/README.md) unchanged as
the first two lines. Append the original reviewer's canonical public DER SPKI
as lowercase hex on the third line. The first line carries both independent
SPKI pins and the hash of the publicly exported PKCS#11 signing certificate.
Use only a release authority's values, never pins calculated from an applicant.

~~~text
YNX2-HARDWARE-INPUT LEVEL ISSUER_PIN REVIEWER_PIN CERT_SHA EVIDENCE_SHA VERSION SIGNER PROVIDER ALIAS FROM UNTIL
BASE64_PUBLIC_CERTIFICATE_DER
REVIEWER_SPKI_HEX
~~~

~~~sh
ID=com.ynxweb4.wallet.IssuerIdentityKt
java -cp "$RUN" "$ID" issuer-spki < "$IDENTITY" > "$PRIVATE/issuer.der"
~~~

On success the 91 public bytes are the original certificate's P-256 SPKI. The
tool checks certificate validity, signing usage, non-CA status, distinct pins
and both public point encodings. Compare independently, then pass the DER to
[PublicPinsKt](../public-review/README.md). Follow the existing hardware review
and [protected registry](../original/README.md) process. Only the separate
authority can approve the original hardware statement. Do not put the reviewer
or its asset in Wallet.

After independent installation, repeat the comparison as the designated
service user after restart. DEPLOYMENT is the retained independent SHA-256 of
the complete signed approved-hardware.v2. Use the exact same three input lines.

~~~sh
java -cp "$RUN" "$ID" restart-compare "$DEPLOYMENT" < "$IDENTITY"
~~~

This reads the protected deployment twice. It rebuilds the endorsed bytes
from both public assets, the original hardware evidence, original provider and
alias, holder certificate, APK signer and version, window, service UID and
physical journal identity. It does not open PKCS#11. Only the original
ReviewedIssuer.issue, following a separately authorized **new** operation,
can resolve the configured provider and non-exportable alias and verify the
actual token certificate again. A lookup or restart must never invoke issue.

## First attestation snapshot

Use [ReleaseHandoffKt asset](../original/release/README.md) from the approved
deployment before the release operator builds the APK. The signed APK must
contain exactly that issuer asset. Keep the original independent Android
attestation CA certificate DER outside the app. The operator must obtain the
complete Android status bytes through the approved source and stage them as
`attestation-status.json` with the registry's existing protections. Do not
select the root from a device's export. The helper accepts no URL.

Lines 1–3 are the existing release verification input. Line 2 is the issuer
token's **public** certificate, different from the attestation root. Line 4
pins the original root and status bytes and carries independently verified
status freshness bounds. Times are positive canonical UTC Unix seconds.
The snapshot's half-open interval must fit inside the approved deployment,
root validity and status freshness. The external reviewer must verify the
fetch origin and cache lifetime. Local files alone cannot prove either.

~~~text
YNX2-RELEASE MINIMUM VERSION SIGNER ISSUER REVIEWER DEPLOYMENT
PUBLIC_LEAF_HEX
APK_SHA256
YNX2-SNAPSHOT-INPUT ROOT_SHA256 STATUS_SHA256 FRESH_FROM FRESH_UNTIL START END
~~~

~~~sh
SNAP=com.ynxweb4.wallet.SnapshotHandoffKt
java -Xmx768m -cp "$RUN" "$SNAP" input "$APK" "$ROOT_DER" \
  < "$PUBLIC_INPUT" > "$PRIVATE/pending.txt"
~~~

Use canonical absolute paths. The output is exactly the first
`YNX2-ATTESTATION-SNAPSHOT` line including LF expected by the existing
Snapshot.read. Have the original independent reviewer inspect that line,
its sources and the current policy. For attach only, append the independently
confirmed SHA-256 of that line and the reviewer's detached SHA256withECDSA
DER signature in lowercase hex, each on a separate line.

~~~sh
java -Xmx768m -cp "$RUN" "$SNAP" attach "$APK" "$ROOT_DER" \
  < "$ATTACH_INPUT" > "$PRIVATE/snapshot.candidate"
~~~

Both commands reject an existing snapshot. Absence alone cannot establish
first use. The operator owns that decision, rollback protection and exclusive
installation. Neither command installs or replaces any file. Only after
independent installation of `attestation-snapshot.v1`, append the independently
retained SHA-256 of the entire signed two-line record to the original four input
lines and run the following check.

~~~sh
java -Xmx768m -cp "$RUN" "$SNAP" original "$APK" "$ROOT_DER" < "$ORIGINAL_INPUT"
~~~

This invokes the production Snapshot.read, reopens the APK and deployment, and
compares the exact signed record and current window. A mismatch, missing input,
expiry or I/O ambiguity blocks the handoff. Do not delete a record to retry.

## Existing downstream boundaries

1. Run ReleaseHandoffKt verify. On an eligible phone with a local account, open
   **Account → Prepare device approval proof → Save request**. Keep the original
   app data. Keep the exact request bytes. Its digest alone cannot recreate it.
2. Follow the existing authenticated applicant, request, hardware challenge,
   preissue, original approval and delivery workflow. The issuer must match
   the original account independently. The request alone does not identify it.
3. After interruption use IssuerOperationKt status or lookup only. They read
   the original challenge, not a payment result. A partial claim or missing
   evidence stays UNKNOWN. No command here refreshes or replaces an approval.
4. On-device proof creation and independent attestation verification remain
   separate. The reviewed Auth rows, original credentials and authenticated
   transaction transport are still required. Wallet's **Records → Check original
   transfer** uses the native operation journal, never this issuer journal.
