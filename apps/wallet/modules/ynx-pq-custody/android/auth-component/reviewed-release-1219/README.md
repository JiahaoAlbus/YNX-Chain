# Android split Auth archive and reviewed release handoff

The existing four-argument build always has an empty release table. The new
path only consumes decisions from the independent Auth/Root release owner.
No such approval or protected input has been supplied. Both review constants
in `inputs.mjs` are unset. Missing approval rejects before a reviewed build
creates output. No command here installs a role, signs anything or admits a
phone. Keep operator inputs and all generated files outside the checkout and
outside APK assets. The compiled policy constants are readable in the image,
so only information cleared for that distribution can be used.

## What the owner must review

Use the existing audited source review process. The project has no separate
authenticated row delivery service or signing format for this step. An
issuer challenge, observed Android attestation key, local JSON or public
test header cannot serve as a Root decision. Confirm the actual signer,
ordinary release build and device, independent evidence acceptance, original
Source18 and registered roles, Android directory identities, rollback floors
and approved Gateway with the original owners. Preserve any previous records
and UNKNOWN operations. Never copy a credential or private key into a row.

One protected manifest covers one Android installation and network. Use
compact UTF-8 JSON with exactly one final LF and these ordered keys.
The SHA-256 reference comes independently from the original reviewer.
Integers other than mode and minimumProtection are unsigned decimal strings.
All digests are 64 lower-case hex digits without a prefix.

~~~text
format variant applicationId platform build signer issuerAssetSHA256 deployment
evidenceSHA256 sourcePinsSHA256 coreSHA256 from until uid gid minimumProtection
androidApprovalSpkiSHA256 rootDigest registryDigest networkID rows
~~~

The first four values are YNX-ANDROID-REVIEWED-RELEASE/v1, release,
com.ynxweb4.wallet, android. The build is the target version code. Pin the
app signer DER, exact V2 issuer asset, reviewed deployment and independently
accepted evidence by digest. The approval SPKI digest belongs to that
particular confirmed device. The issuer challenge key has a different role.
Use the exact source-pins.json and Core arm64 760a30fcb shared image digests.
The review validity interval is [from, until) in UTC Unix seconds. uid and
gid identify the Android app. minimumProtection is 2 or 3. The workflow
accepts one or more rows with the following ordered keys.

~~~text
mode reference source journal slot credentialReference registrationRevision
itemID uiTimeoutMS enrollmentDigest spki currentFrames registeredDigests
originalRegistrationDigest expectedNonce previousHead previousSequence
previousFloor previousTimeFloor previousExecutionHeight transactionGateway
~~~

* Each directory is [locator, device, inode]. Use the already provisioned
  identities. Native derives the private Android leaf. No paths or fds enter
  this channel. The original OS43 identifier is itemID. credentialReference
  is a keystore reference only. uiTimeoutMS is 1000 to 120000 inclusive.
* spki is the approved Source18 service pin. Its existing endpoint is fixed.
  currentFrames contains three reviewed Source statement frames in original
  order. registeredDigests holds root, profile, current and subject. Preserve
  existing nonce and all prior state limits. Use the empty string for absent
  previousHead or originalRegistrationDigest only as allowed by Source.
* Mode 1 selects an original payment. transactionGateway keys are host,
  spki, networkID and nativeChainID in that order. Supply an independent
  DNS host and SPKI, the same network and chain "6423". No IP address,
  observer URL or Source18 pin can become a transaction destination.
* Mode 3 selects a cold read only. It may have a historical registration
  digest or a null transactionGateway for local-only results. Its source
  must be independently provisioned, even when it shares a reference with
  mode 1. Selection uses the pair (mode, reference), up to 20 per mode.
  To recover the same operation, preserve the exact journal and slot,
  original operation ID and all V2 originals. A reference alone proves none
  of these. Native checks the original contents, live Source and approvals.
  An absent current document or expired 30-second observation cannot be
  fixed by compiling a row. A query never enters signing or submission.
* This channel does not commission mode 2 account restoration. Existing
  restore and combined archive producers remain separate.

## Independent publication steps

1. Compare the reviewed data and record the two digests, without emitting
   C++ or granting access. The comparison also works on a proposed manifest
   outside the protected directory. It does not establish origin or liveness.

~~~sh
node compare.mjs manifest "$ABS_MANIFEST" "$INDEPENDENT_MANIFEST_SHA256"
~~~

2. After independent acceptance only, the release owner must freeze the
   exact build choice in reviewed source. The fields of reviewedBuild are
   path, manifestSHA256, headerSHA256, llvmBin and toolsSHA256. The manifest
   path must be canonical, root-owned, single-link 0440, under root-owned
   directories without group or other write. Use a sealed reviewed NDK.
   llvmBin is the exact canonical bin path. toolsSHA256 maps
   aarch64-linux-android24-clang++, clang++, llvm-ar and llvm-nm to their
   reviewed file digests. Protect the whole toolchain and build workspace,
   including headers and libraries. Pinning executables alone cannot do so.
   Do not add a CLI override, environment variable or private material.

3. The authorized original builder can then request only the frozen input.
   The fixed header is used solely by MobileQualifiedOriginal.cpp. The
   build retains all eight original object checks and verifies archived
   bytes before recording the candidate. Ignore incomplete output and
   retain it for review. A successful build creates no installation right.

~~~sh
node ../build-archive.mjs "$AUTH_SOURCE" "$CORE18_INCLUDE" "$NDK" "$NEW_OUTPUT" --reviewed-release
node compare.mjs archive "$ABS_ARCHIVE" "$ARCHIVE_SHA256" "$RECEIPT_SHA256"
~~~

4. Independently reproduce and review the exact bytes. Only then can the
   original release owner freeze reviewedOutput with archiveSHA256 and
   receiptSHA256 in reviewed source. The latter covers the entire sibling
   archive.json. The full archive, ordered arm64 objects, metadata, time,
   original manifest, build, signer and V2 issuer asset are checked again
   for consumption. A changed input requires new independent review.

## Read-only build integration

Invoke before the Android split link and again on the final inputs. Use real
target build parameters from the packaging owner. No inputs may move between
verification and linking. Keep the APK signature and installed digest checks.

~~~sh
node verify.mjs "$VARIANT" "$ABS_ARCHIVE" "$ABS_CORE" "$BUILD"
node verify.mjs release "$ABS_ARCHIVE" "$ABS_CORE" "$BUILD" "$APP_SIGNER_SHA256" "$ABS_ISSUER_ASSET"
~~~

The four-argument form admits only a separately pinned zero-row archive
for debug, custodyLab, deviceLab or an uncommissioned release. A distinct
reproduction needs independent empty-table review before adding its exact
pair of digests to the empty list. The six-argument form requires a reviewed
regular release. A package with an issuer for initial enrollment can still
use an empty archive, but cannot claim a transfer row. Return code 1 is a
block. The same function is exported as
`verifyAuthArchive({variant,archive,core,build,signer,issuerAsset})`. Do not
invoke it for old combined archives or other platforms. No success result
certifies registration, dispatch, finality or release eligibility.

## Offline controls

~~~sh
node --test reviewed.test.mjs
node check-archive.mjs "$ABS_ARCHIVE" "$ABS_CORE" "$ARCHIVE_SHA256" "$RECEIPT_SHA256"
~~~

The second command requires the previously reviewed zero-row Android split
cohort. It never edits the inputs or builds a package.

### Upgrade from the original enrollment installation

Keep the transaction manifest and accepted-evidence digest unchanged. The
reviewedBuild decision for a nonempty archive must additionally pin a
`device` object with three independent references. These references must
be selected by the original Auth/Root reviewer, never from a phone, build
argument, directory scan or the unauthenticated output of a comparison.

* `acceptedEvidenceSHA256` is the already reviewed evidence decision
  digest in the transaction manifest. The following two comparisons cannot
  be used as this decision.
* `comparisonSHA256` is the independently retained digest from the live
  `EvidenceReviewKt compare` review of the original issued request and
  hardware proof. Preserve its four original ASCII input lines including
  each LF at `<manifest>.device-pins`. The domain separator is included
  when calculating the digest. Never append a historical or status line.
* `enrollmentReceiptSHA256` is the original enrollment package owner's
  protected `.package-<build>.sha256` digest from
  `scripts/enrollment-release-1219/release.mjs verify`. Preserve its exact
  `JSON.stringify(result.record) + LF` bytes at
  `<manifest>.enrollment-record`. Keep the wrapper outside this input.

Both files require the same protected directory, owner and 0440 single-link
rules as the manifest. Keep them outside source control and the application.
The four lines bind the original enrollment build, signer, deployment,
device SPKI, minimum protection and exact APK to this upgrade. The original
enrollment version must precede the transaction build. Neither current lab
version numbers nor the later transaction APK can stand in for that APK.
Unchanged enrollment issuer assets keep the original request readable.
Mode 3 retains its independent registration and current requirements.
The build, archive recheck and signed comparison entry all require these
inputs. Public manifest comparison still checks shape and digests only.
This handoff grants no approval and supplies no physical Source, credential
or journal. Current status and authorization still belong to the issuer
and the live Native actor.
