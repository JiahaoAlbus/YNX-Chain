# Compare an original Android device proof with an independent Auth review

Run only on the approved issuer host. The outputs are read-only comparisons.
They do not create a registration receipt, sign an approval, prove present
possession, decide revocation, or write a release row. No command
accesses a token, contacts a device or prepares a transfer.

## Inputs and operator responsibilities

Use the existing [release handoff](../original/release/README.md) and
[device evidence inspection](../../../modules/ynx-pq-custody/android/auth-component/commissioning/README.md).
Authenticate the original account and applicant independently. Retain the
exact request exported before hardware generation, the original delivered
two-line reply, the exported PEM and the signed APK. The phone cannot export
a fresh request after the alias claim. Never clear its data, reset the alias,
substitute a new APK or reissue a challenge to repair a gap.

Keep the three private exports in an operator-controlled directory. Each
must be a single-link regular file, owned by the original approved issuer
service user with mode 0600. Supply all four paths as absolute, canonical
paths. Use the original protected launcher, software verification providers,
trusted clock, registry permissions, change serialization and rollback
controls specified by [ReviewedIssuer](../original/README.md).
Never allow an applicant to choose filesystem paths or supply the review pins.

For `compare`, supply four ASCII lines on stdin, each terminated by LF.

~~~text
YNX2-RELEASE MINIMUM VERSION SIGNER ISSUER REVIEWER DEPLOYMENT
YNX2-ORIGINAL OP ACCOUNT REQUEST_SHA
YNX2-EVIDENCE REVIEW_SHA APK_SHA SNAPSHOT_SHA REPLY_SHA PEM_SHA
YNX2-AUTH-COMPARE APPROVAL_SPKI_SHA MINIMUM_PROTECTION
~~~

Use the two existing release and original scope lines from the independent
review. OP is the original issuer operation, not a transfer ID. ACCOUNT is
the signed account reference from that operation. REVIEW_SHA covers the
four-line signed operation including the signature. SNAPSHOT_SHA covers the
complete signed attestation snapshot. The other SHA fields bind the exact
original bytes (including all line endings). Use nonzero lowercase SHA-256
hex. Supply them over a trusted channel independent of the subjects of the
comparison. The last line is a local comparison format, not an Auth API.
The independent Auth reviewer must supply the intended release's
`androidApprovalSpkiSHA256` (DER SPKI digest) and `minimumProtection` (1,
2 or 3). Do not copy a submitted leaf into a trusted row. If an independent
value is missing, stop at the existing evidence inspector.

The comparison requires an independently issued challenge at least as strong
as the APK minimum and the native floor `max(2, minimumProtection)`. Both
attestation and KeyMint must meet the challenge level. If the intended row is
stronger than the reviewed challenge, the mismatch blocks comparison even if
the exported key claims a stronger level. The independent reviewer must
resolve this discrepancy without a second issuance for the same operation.

## Build and compare

From apps/wallet use Kotlin 2.1.20 and JDK 17 with the three pinned classpath
files documented by the device evidence inspector. Use an approved private
output directory outside the checkout. Exclude the controls and issuer CLI
from the deployed classpath.

~~~sh
set -euC
umask 077
D=android/app/src/withCustody/java/com/ynxweb4/wallet
S=scripts/android-approval
O=$S/original
K=modules/ynx-pq-custody/android/auth-component/commissioning
CP="$ANDROID_HOME/build-tools/36.0.0/lib/apksigner.jar:$BCPROV_JAR:$GSON_JAR"
kotlinc -jvm-target 17 -cp "$CP" "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" \
  "$O/OriginalLedger.kt" "$O/ReviewedIssuer.kt" "$O/RequestStatus.kt" "$O/IssuerPreflight.kt" \
  "$S/public-review/PublicPins.kt" "$O/release/ReleaseHandoff.kt" "$K"/*.kt \
  "$S/evidence-review-1219/EvidenceReview.kt" -include-runtime -d "$PRIVATE/review.jar"
MAIN=com.ynxweb4.wallet.EvidenceReviewKt
java -Xmx768m -cp "$CP:$PRIVATE/review.jar" "$MAIN" compare \
  "$APK" "$REQUEST" "$DELIVERED_REPLY" "$PEM" < "$REVIEW_PINS"
~~~

The tool reopens the issuer deployment, resolves the exact request to one
operation, verifies the original signed approval and issued envelope, compares
both exports byte for byte and checks the signed APK, signed snapshot, current
status list, full certificate path and hardware fields. It checks the live
approval, original ledger, files and validity again before returning
`COMPARISON_ONLY`. Keep the comparison SHA-256 independently in a controlled
record, together with all four input lines. This digest covers the ASCII
domain `YNX2-EVIDENCE-COMPARISON/v1` plus LF and those four canonical lines.
It is reproducible by anyone with the inputs. It cannot prove a comparison
ran, a reviewer accepted the device, or an original is still authorized.

## Read after restart

Append the independently retained comparison SHA-256 and LF as line five.
Use the same four paths and original signed deployment. Do not start another
issuance or substitute an approval for an unavailable original.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/review.jar" "$MAIN" reopen \
  "$APK" "$REQUEST" "$DELIVERED_REPLY" "$PEM" < "$ORIGINAL_PINS"
~~~

This mode checks the correlation digest, original deployment and APK, sealed
operation, signed challenge, private exports and archived leaf SPKI. It reports
only historical correspondence and the observed registry state. It never
uses an earlier clock, an archived status list or expired material as live
hardware evidence. An absent registry entry can also mean lost state. It
does not prove revocation. Any failure, partial output or nonzero exit leaves
the result UNKNOWN. Preserve all original artifacts. A successful comparison
still requires independent device acceptance, verified Auth Root, enrollment,
profile, original account, registered role and current records. Transaction
confirmation and submission require separate approval. The transaction
journal's SignOnceV2 and ReadOriginalV2 are unrelated to this issuer lookup.

## Check archived serials against a current signed list

For `status`, keep the five `reopen` lines unchanged. Append one ASCII line
`YNX2-STATUS-SNAPSHOT CURRENT_SHA` plus LF. Obtain CURRENT_SHA independently
from the reviewer. It covers the complete current signed
`attestation-snapshot.v1` including its signature and line endings. Never
replace SNAPSHOT_SHA in line three. A list-file digest alone is insufficient.

~~~sh
java -Xmx768m -cp "$CP:$PRIVATE/review.jar" "$MAIN" status \
  "$APK" "$REQUEST" "$DELIVERED_REPLY" "$PEM" < "$STATUS_PINS"
~~~

This checks the same archived bytes and original issuer operation as
`reopen`. The live signed snapshot must still cover that exact deployment,
APK and archived chain root. The lookup checks the saved challenge against
the leaf extension and reads every certificate serial against the complete
signed-list input. Only the list window may be used for this historical
observation. No live challenge, certificate path or hardware approval can be
inferred. The original deployment, exports, issuer entry and snapshot are
checked again before reporting. If the deployment has been replaced or a
required current snapshot is unavailable, preserve the originals. Do not
substitute another release or an archived list.

With a successful exit, `SERIAL_LOOKUP_ONLY` reports `SERIAL_LIST` as
`REVOKED`, `SUSPENDED`, `REVOKED_AND_SUSPENDED` or `NO_LIST_MATCH`.
Any match anywhere in the chain blocks the live evidence check. An unmatched
list only describes the reviewed snapshot. It does not establish current
authorization. `REGISTRY` separately describes the original challenge entry,
which can be expired or absent. All outputs retain `ENROLLMENT=UNKNOWN`.
No result permits registration, signing, retry or transfer.

## Isolated controls

Run `bash test/check.sh` here with the existing development cache. For an
unconfigured signed APK, append its absolute path, independently retained
digest, version code and either `unconfigured` or `lab`. Repeat groups of
four for additional negative controls. These controls include no valid
issuance or device proof and never access a registry. They use only public
comparison fields, cold JVM parsing and the given signed APKs. No live
acceptance or hardware test is claimed.
