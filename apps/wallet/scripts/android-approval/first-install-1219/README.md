# Android Wallet first installation, offline comparison

Run on an independent review workstation. This uses public material released
for comparison. Keep the protected issuer service, its registry, journal,
provider references, device exports and account files out of this process.
Do not install this helper or its input files on a phone.

## Build and check locally

Use JDK 17, the existing offline Kotlin 2.1.20 compiler cache, SDK build tools
36.0.0, Gson 2.11.0 and Bouncy Castle 1.79 as for the evidence review. From
this directory run the controls, then use the control directory printed by
the script. Each run creates its own ignored output. No Gradle or ADB.

~~~sh
bash test/check.sh
CP=$(cat "$CONTROL_DIR/classpath")
MAIN=com.ynxweb4.wallet.FirstInstallKt
java -Xmx768m -cp "$CP" "$MAIN" "$APK" "$APK_SHA" "$BUILD" </dev/null
~~~

Use canonical absolute paths. Supply the independent release SHA-256 and
positive Android version code, not values taken from the file under review.
The three-argument check always exits 1. It reports the first blocking step,
including APK signature/package, SHA-256, build, laboratory variant, legacy
asset, or missing/invalid V2 issuer. PUBLIC_MATERIAL_REQUIRED means the next
step needs the independent material below. The comparison covers a single
immutable snapshot of the selected APK. Compare again after any file change.

To include known blocked APKs in the controls, pass one or more groups of
four arguments to `bash test/check.sh` in the order APK, SHA-256, build,
expected block (LAB_PACKAGE, LEGACY_OR_MIXED or ISSUER_MISSING). The APK must
pass the actual signature, ordinary package, non-debug, custody library,
expected hash and build checks before the expected block.

## Compare the reviewed release

Use the first five ASCII lines, including LF, of the existing
[SnapshotHandoff original input](../first-commission-1219/README.md).
Append the independent deployment scope shown on line six. The last line
is only for the optional --installed comparison.

~~~text
YNX2-RELEASE MINIMUM VERSION SIGNER ISSUER REVIEWER DEPLOYMENT
PUBLIC_LEAF_HEX
APK_SHA256
YNX2-SNAPSHOT-INPUT ROOT_SHA256 STATUS_SHA256 FRESH_FROM FRESH_UNTIL START END
SIGNED_SNAPSHOT_SHA256
YNX2-PUBLIC-SCOPE ISSUER_CERT_SHA256 DEPLOYMENT_FROM DEPLOYMENT_UNTIL
YNX2-DISPLAY BUILD APK_SHA256 SIGNER ISSUER MINIMUM
~~~

Get these pins, the deployment's validity bounds, original APK identity and
status freshness independently from the release and review authorities.
All hashes use lowercase SHA-256 hex. SIGNER covers the app signer certificate
DER. ISSUER and REVIEWER cover separate P-256 public SPKI DERs. PUBLIC_LEAF_HEX
is the issuer certificate DER in lowercase hex. ISSUER_CERT_SHA256 covers that
certificate. DEPLOYMENT covers the complete signed hardware endorsement.
Do not export the hardware endorsement itself. Times are UTC Unix seconds
with exclusive upper bounds. The signed snapshot is the exact two-line
public record including both LFs. Use only independently cleared copies.

~~~sh
java -Xmx768m -cp "$CP" "$MAIN" "$APK" "$APK_SHA" "$BUILD" \
  "$REVIEWER_SPKI_DER" "$ANDROID_ROOT_DER" "$STATUS_JSON" "$SIGNED_SNAPSHOT" \
  < "$SIX_LINES"
~~~

The existing APK verifier checks the exact signed release. The public issuer
certificate must match the approved certificate and the issuer asset in that
APK. The reviewer's signature covers the deployment digest, Android root,
status bytes, validity interval and exact APK digest. This tool checks those
bindings and the original root/status rules. The operator still owns the
external pins, authority independence, status provenance and reliable clock.
Never fill gaps with the values printed by the app or an unreviewed package.

After installing independently, compare the four public installation fields
and enrollment minimum on Wallet's device check screen. Append line seven
with those observed values and add `--installed` after the snapshot path.
Missing or ambiguous fields cannot be treated as matching. Line seven has
no influence on the independently reviewed expectations.

Only exit 0 and PUBLIC_COMPARISON_ONLY indicate matching public material.
A match cannot establish a live protected deployment, current registration,
hardware possession, device capability, or permission to issue or pay.
The normal phone checks and protected ReleaseHandoff, SnapshotHandoff and
[original request preissue checks](../../../modules/ynx-pq-custody/android/auth-component/commissioning/README.md)
remain mandatory. Preserve existing records and unresolved operations.
