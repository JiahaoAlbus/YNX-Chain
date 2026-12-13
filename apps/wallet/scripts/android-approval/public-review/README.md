# Android public issuer handoff

Run on the review workstation with Kotlin 2.1.20 and JDK 17 from apps/wallet.
Use a new private directory under a user-owned canonical path with mode 0700.

    D=android/app/src/withCustody/java/com/ynxweb4/wallet
    S=scripts/android-approval/public-review
    kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$S/PublicPins.kt" -d "$PRIVATE/pins.jar"
    kotlin -classpath "$PRIVATE/pins.jar" com.ynxweb4.wallet.PublicPinsKt \
      "$LEVEL" "$ISSUER_DER" "$ISSUER_PIN" "$REVIEWER_DER" "$REVIEWER_PIN" "$PRIVATE/fresh-review"

Both public inputs are absolute paths to canonical P-256 SPKI DER, 91 bytes.
Obtain their separate lowercase SHA-256 pins from the authorized reviewers
independently of the files under review. Never take them from the applicant.
Level 2 requires a TEE or higher. Level 3 requires StrongBox. A distinct key
does not prove independent custody. Verify role ownership, hardware origin,
permitted use and revocation procedures independently. No private key input
is supported. No credentials, decisions, reservations or signatures are made.

The original app parser reads both candidate public records. Ignore any
partial result. No output path can already exist. Only after external
approval, the release operator reviews the issuer candidate as the V2
public asset under the parent README. The reviewer asset stays on the
independent issuer host. Compare both file digests with the independently
signed hardware record in ../original/README.md before deployment. Keep
all outputs outside Git and outside the app until review.

Run public format controls separately. Never distribute their output.

    kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$S/PublicPins.kt" "$S/test/CheckPublicPins.kt" -d "$PRIVATE/check.jar"
    kotlin -classpath "$PRIVATE/check.jar" com.ynxweb4.wallet.CheckPublicPinsKt
