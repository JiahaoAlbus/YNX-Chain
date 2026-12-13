# First Android issuer hardware review

Run only on the independent issuer host. This helper consumes the
[public pin handoff](../../public-review/README.md) and the existing
[issuer registry contract](../README.md). It never creates a role or key,
opens a token, signs, installs a record or changes a journal. It does not
enroll a user device. The original operator retains exclusive control of
activation, revocation and all protected paths.

## Prerequisites

Before requesting an endorsement, the responsible parties must establish
the independent issuer and reviewer, validate their separate pins, qualify
the exact hardware and release, reserve the original service UID and
protect one physical journal. Confirm with the authoritative inventory
that this is a first deployment. Empty local files or directories cannot
prove that history was never lost.

The registry path, ownership and permissions are fixed by the original
tool. The existing APK issuer asset, reviewer asset and hardware-review
evidence must already be supplied by the original operator. Both journal
and approved directories must exist and be empty for input and verify.
An existing, unreadable or ambiguous approved-hardware.v2 blocks both.
Use original to compare an existing record. Never delete a record, swap
the journal or change the release to force initialization.

Only the independent reviewer can establish hardware origin, protected
authentication, always-sensitive and never-extractable status, the
provider and alias binding, role independence and authorization. The
literal hardware assertion in the input is pending their decision.
An evidence hash or certificate alone cannot establish those facts.

## Commands

Use Kotlin 2.1.20 and JDK 17 from apps/wallet. Use a private scratch
directory outside the registry and checkout. Build separately from the
issuing CLI and use the fully qualified entry point.

~~~sh
set -euC
umask 077
D=android/app/src/withCustody/java/com/ynxweb4/wallet
S=scripts/android-approval
O=$S/original
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" \
  "$S/public-review/PublicPins.kt" "$O/OriginalLedger.kt" \
  "$O/ReviewedIssuer.kt" "$O/IssuerPreflight.kt" \
  "$O/hardware/HardwareReview.kt" -d "$PRIVATE/hardware.jar"
CLI=com.ynxweb4.wallet.HardwareReviewKt
~~~

Prepare two ASCII lines on stdin with exactly one LF after each.
Use separately reviewed public values only. Do not put private key
material, credentials, user data or an applicant's claimed identity here.

~~~text
YNX2-HARDWARE-INPUT LEVEL ISSUER_PIN REVIEWER_PIN CERT_SHA EVIDENCE_SHA VERSION SIGNER PROVIDER ALIAS FROM UNTIL
BASE64_PUBLIC_CERTIFICATE_DER
~~~

LEVEL must match both original public records. The two pins are independent
lowercase SHA-256 digests of the DER public keys. CERT_SHA covers the exact
single public signing leaf on line two, encoded there with standard padded
Base64 and no wrapping. EVIDENCE_SHA covers the original hardware-review
bytes. VERSION and SIGNER are the reviewed Android version code and signing
certificate SHA-256. PROVIDER and ALIAS are the original approved identifiers.
Use canonical positive decimal Unix seconds with a live half-open window
[FROM, UNTIL). No challenge lifetime is extended by these commands.

~~~sh
kotlin -classpath "$PRIVATE/hardware.jar" "$CLI" input \
  < "$METADATA" > "$PRIVATE/pending.txt"
~~~

Review the exact 15 fields on stdout, including the deployment's actual
service UID and journal device and inode. Confirm every identifier through
the existing independent channel. Only that authority may sign the complete
line including LF using SHA256withECDSA. Preserve its independently confirmed
lowercase SHA-256 as BODY_SHA. If approved, append the external DER signature
as lowercase hex and one LF to the same two metadata lines for verify.

~~~sh
kotlin -classpath "$PRIVATE/hardware.jar" "$CLI" verify "$BODY_SHA" \
  < "$METADATA_WITH_EXTERNAL_SIGNATURE" > "$PRIVATE/verified.candidate"
~~~

Verify recomputes the input from the protected originals and requires
both the reviewed digest and external signature. Its two-line stdout
is a candidate for the original operator's independent review. Neither
command writes the registry. Serialize deployment changes externally.
On error, ignore any partial output and preserve the original state.

After the separate authorized installation, compare against ROW_SHA,
the independently retained SHA-256 of the complete signed two-line record
including both final LFs.

~~~sh
kotlin -classpath "$PRIVATE/hardware.jar" "$CLI" original "$ROW_SHA"
~~~

Original uses ReviewedIssuer.open, verifies the protected signed record
and exact physical journal identity, and reports the version and whether
the signed window is current. It does not check current token possession.
An expired record may be matched for history only. Use the existing
preflight for live prerequisites. No result here authorizes issuance.

## Controls

Include hardware/test/CheckHardwareReview.kt in the compilation above,
then run com.ynxweb4.wallet.CheckHardwareReviewKt. Public vectors exercise
canonical input, binding and rejection of an unrelated signature. Scratch
directories exercise first-use refusal. No signing key, credential,
successful live endorsement or registered device is exercised.
