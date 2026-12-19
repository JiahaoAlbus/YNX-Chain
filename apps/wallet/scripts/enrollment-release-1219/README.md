# Wallet Android first device enrollment

The release operator uses this path for one ordinary signed arm64 APK before
a device has an accepted approval key. It requires a reviewed issuer and
**zero** compiled authorization rows. It cannot enable transactions, renew a
challenge, repair a lost enrollment, or authorize an install. Keep the existing
nonempty [transaction release checks](../android-approval/signed-package-1219/README.md)
separate. The enrollment review is currently absent.

## Before packaging

1. Establish the normal publisher, issuer, reviewer, hardware custody and
   valid deployment with their existing independent owners. On that issuer's
   protected host use the original [ReleaseHandoffKt asset](../android-approval/original/release/README.md).
   Preserve the exact public first input line, including its LF, as a
   dedicated protected original for this release.

   ~~~text
   YNX2-RELEASE MINIMUM VERSION SIGNER ISSUER REVIEWER DEPLOYMENT
   ~~~

   MINIMUM is 2 or 3. VERSION is the Android version code. SIGNER is the
   ordinary publisher certificate DER SHA-256. ISSUER and REVIEWER are
   distinct P-256 SPKI SHA-256 values. DEPLOYMENT is the original reviewed
   hardware record SHA-256. Never use a developer key, lab signer, applicant
   input or an APK's self-reported signer to select expected values.

2. The release owner reviews the public V2 asset exported in step 1 for
   `android/app/src/release/assets/ynx-approval-issuer-p256.v2`. No V1
   challenge or reviewer asset may be packaged. Keep the issuer service,
   its credentials, original deployment and reviewer outside the build.
   The source-reviewed `approvedEnrollment` in release.mjs remains null
   until the independent release owner has approved the following fields
   for this exact build. There is no local command to grant this approval.

   | Field | Expected source |
   | --- | --- |
   | path | Canonical absolute path on the protected build host to the single public line above |
   | releaseSHA256 | Independent digest of that exact line including LF |
   | issuerAssetSHA256 | Independent digest of the exact issuer asset exported in step 1 |
   | from, until | Canonical decimal strings for the approved UTC Unix-second deployment interval, inclusive start and exclusive end |

   Protected originals use the existing root-owned 0440 single-link file
   rule under root-owned parents without group or other write. This tool
   only reads them. All comparisons depend on a trusted release host, clock,
   controlled SDK and approved source. The public line alone cannot
   authenticate the issuer's hardware or prove current authorization.

## Gradle integration

Use the existing split inputs `ynxAuthMobilePQArchive`,
`ynxAuthMobileCoreRuntime`, `ynxWalletLinkRecord` and normal release
signing configuration. Add the pair `ynxEnrollmentAndroidBuild` and
`ynxEnrollmentAndroidSignerSHA256` together, mutually exclusive with both
`ynxReviewedAndroid*` properties. Only release may use this selection.
Reject missing inputs. Keep debug, lab and ordinary transaction checks
unchanged. The APK must have package com.ynxweb4.wallet, version code 72
through 2100000000, version name `1.0.BUILD-testnet-preview-custody`
with BUILD replaced by that exact code and one arm64 ABI. Reserve a later
version for the independently reviewed transaction upgrade.

Run from apps/wallet. Use absolute paths, one fresh 24-lowercase-hex link
record, and a private scratch area with adequate space in TMPDIR. DIR is
the release APK output directory. LINK is the original module's
`android/build/custody-link/<record>` directory. TOOLS is the SDK
Build Tools directory containing the original pinned apksigner.jar.

~~~sh
SCRIPT=scripts/enrollment-release-1219/release.mjs
node --no-addons --no-global-search-paths "$SCRIPT" preflight "$ARCHIVE" "$CORE" "$BUILD" "$SIGNER"
node --no-addons --no-global-search-paths "$SCRIPT" inspect "$DIR" "$ARCHIVE" "$CORE" "$NDK" "$TOOLS" "$BUILD" "$LINK" "$SIGNER"
node --no-addons --no-global-search-paths "$SCRIPT" verify "$DIR" "$ARCHIVE" "$CORE" "$NDK" "$TOOLS" "$BUILD" "$LINK" "$SIGNER"
~~~

* Before preReleaseBuild and packageRelease, run preflight and keep the
  ordinary zero-row archive verification. The existing four-argument
  archive verifier still validates the pinned archive, receipt, source and
  Core. Pass the signer and issuer to the enrollment checks separately.
* After packageRelease and the original runtime APK check, inspect the
  sole signed candidate. The receipt covers the canonical comparison
  record plus LF, including the original release line digest, variant,
  APK and certificate, V2 asset, Core, zero-row cohort, link ID, map,
  reproduction tar and load comparison. The original map and tar may
  contain sensitive local paths. Keep these private. Matching bytes
  alone cannot prove they came from one controlled invocation.
* The independent release owner must review those exact artifacts from
  that controlled invocation and the approved publisher identity. Only
  that owner can supply the original receipt digest in the protected
  sibling `<path>.package-<BUILD>.sha256`, 64 lower-case hex digits plus LF.
  Never pipe inspect output into this decision. Require verify on that
  same candidate before assembleRelease or installRelease. Changing a
  link record, input or APK requires independent review again. Reject AAB
  and split delivery. Do not cache a prior time-dependent decision.

Expect ENROLLMENT_BUILD below 72, DEBUG_SIGNER for the known 68/69 signer
or an observed Android Debug subject, NO_INDEPENDENT_ENROLLMENT_RELEASE
without reviewed input, and ENROLLMENT_RECEIPT_MISMATCH on changed receipt
or evidence. Every nonzero exit blocks that step. No fallback to an
unconfigured release, QA APK, previous build or the transaction branch.

## Device and upgrade

Before distribution, continue the original signed snapshot, issuer
verification and [first-install public comparison](../android-approval/first-install-1219/README.md)
on this exact APK. Compare the installed version, full APK digest, signer,
issuer and minimum again before proceeding. Use a new installation or a
compatible, same-publisher upgrade. Builds 68 and 69 were lab APKs signed
by Android Debug. A larger version code does not make their signer
compatible. Preserve all existing accounts and UNKNOWN records. Never
uninstall, wipe, downgrade, replace a key or resubmit a pending request.

Use Wallet's existing installation request, original issuer challenge,
protected hardware proof and independent evidence review. Keep the request
on its original build until the device evidence is complete. An upgrade
cannot convert an older request into a live challenge. A later transaction
build needs its own signed release review, accepted device, current and
revocation checks, original account and operation, and user approvals.

## Offline controls

Run `node --no-addons --test scripts/enrollment-release-1219/release.test.mjs`
for public comparisons. To include the exact archived Build 68 and 69
negative cases, supply the optional six paths below. Append both original
link directories to compare their ELF loads, archive, Core and link evidence
as well. These controls never use a signing key, account, device or service.

~~~sh
node --no-addons --no-global-search-paths scripts/enrollment-release-1219/release.test.mjs \
  "$ARCHIVE" "$CORE" "$NDK" "$TOOLS" "$APK68" "$APK69" "$LINK68" "$LINK69"
~~~
