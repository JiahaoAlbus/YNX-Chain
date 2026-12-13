# Android custody component check

Use the Wallet module root as the working directory. Supply the original Auth
`mobile-registered-custody-source-successor` tree (including the reviewed
`qualified-original-successor/final-r1` and the r4 capture header), Core18
`build-r1/include`, and an output directory that does not yet exist.

```sh
node test/run-native-controls.mjs
node android/auth-component/check.mjs "$AUTH_SOURCE" "$CORE18_INCLUDE" "$FRESH_OUTPUT" \
  "$NDK_LLVM_BIN" "$PREFAB_CMAKE"
```

The last two arguments are a pair. Omit both for only the host journal test.
The Android check uses NDK 27.1.12297006 LLVM bin tools, arm64 API 24, and
the generated arm64 prefab CMake config directory containing ReactAndroid
0.86.0 and fbjni 0.7.0. It reads the module target source list from CMake.
The pinned input files are copied to fresh staging and patched only there.
The script checks the postimages, runs a PUBLIC ASan/UBSan journal control
and links relocatable objects. Keep the output outside the module and away
from app profiles. The PUBLIC driver must never be linked in an app.

## Contract for the original Auth and Native producers

* Rebuild the Auth source cohort together. The private QualifiedOriginal
  interface adds operation-specific controls. Do not mix old and new objects. Preserve
  `ProtectedMobilePQ.h` and add both private include paths (`native` and
  `android/auth-component`) when building the staged Auth sources.
* Phase 6 on current_v1 only rechecks the already acknowledged Member of the
  same original review and operation. The selected Native owner must support
  that read-only phase including its original review and lifecycle checks.
  An old owner rejecting phase 6 stops the flow with the retained outcome.
  SIGN and BROADCAST remain separate. No retry or alternative phase is valid.
* A sign claim may have been persisted before cancellation. The pre-primitive
  check observes cancellation, expiry and runtime loss through its return.
  It does not promise atomic revocation inside the underlying primitive or
  recovery of bytes lost before durable storage.
* The original final-r1 release source has no transaction endpoint. The
  Android successor requires independently reviewed chain Gateway data in
  the same row. Missing configuration stops broadcast before submission
  admission. Original reads remain subject to Source and journal checks.
* No reviewed release rows, trusted device selection, Source18/transaction
  runtime, application identity or live transport are installed here.
  `unresolved.txt` lists outstanding symbols including platform dependencies.
  Never pass the component object to YNX_AUTH_MOBILE_ARCHIVE. Normal release
  builds still require a separately qualified Auth archive and one Core runtime.

## Verify the strict component link on macOS arm64

The Wallet transaction producer at 760a30fcb2d5f3a74a2b2b924f584b437b900009
includes the Source V2 verifier and SignOnce/ReadOriginal in one Go runtime.
Use its offline build and the component check above in separate directories.

```sh
bash "$PRODUCER/scripts/verify/wallet-android-v2.sh" "$NDK" "$NEW_CORE"
node android/auth-component/link-component.mjs "$FRESH_OUTPUT" "$NEW_CORE" "$NDK_LLVM_BIN" "$PREFAB_CMAKE" "$NEW_LINK"
```

The NDK link retains --no-undefined. The selection, approval and lifecycle
implementations are required strong symbols in the checked graph. Inspect NEW_LINK/link.log and
inputs.sha256. No weak fallback, private key, account or review is used.
Go 1.26.11 does not offer c-archive for android/arm64. The experimental
c-shared library has a stable SONAME and 16 KiB-aligned segments. This
component check cannot supply YNX_AUTH_MOBILE_ARCHIVE or change the
installation policy. The Android observer APK is a separate read-only build.

## Build inputs for a commissioned Android arm64 application

The default Gradle input `ynxAuthMobilePQArchive` still selects one qualified
combined archive. For Go 1.26.11 Android arm64 the release owner can instead
provide the same original Auth C++ cohort via `ynxAuthMobilePQArchive` and a
single c-shared Core via `ynxAuthMobileCoreRuntime`. Both paths must be
absolute. Use the exact 760a30fcb binary checked by OriginalRuntime.cmake.
Rebuilding with a different compiler or runtime requires review of the new
binary and source pins. An earlier Auth archive, a relocatable object or
a second Go runtime is not an acceptable substitute.

The split archive still includes the independently reviewed release rows,
registered source, account selection, protected approvals, transaction
context and journal. CMake checks the link layout. Issuer verification,
registration and current checks remain mandatory. Application packaging
must preserve the shared library bytes, verify the installed digest and
exclude any duplicate runtime. No application should package the component
check directory, its diagnostic link or its test driver.

Use the following test on the output of the component check. This checks
the exact runtime digest and the eight Auth objects without constructing
or qualifying a release archive.

```sh
cmake -DOBJECTS="$FRESH_OUTPUT" -DCMAKE_NM="$NDK_LLVM_BIN/llvm-nm" \
  -DCORE="$NEW_CORE/libynx_artifact_release.so" -P test/android-link-controls.cmake
```

## Android Native registered selection

The component build now compiles AndroidSelectedOriginal.cpp in the same
private include graph as final-r1. The original Auth build must include that
file in its combined archive, with the staged Auth include directory first.
The release build still takes only the qualified archive. Do not supply the
relocatable diagnostic object as the release archive.

The registration path selects mode 2 without taking a review, touching the
journal or requiring a protected credential slot. Original queries take mode
3 with all three directories. The Android provisioning layout for this
consumer is a direct child of the protected app directory named
`ynx-pq-<role>-<device>-<inode>` in unsigned decimal. Role 1 holds original
Source files, 2 the journal and 3 the registered slot. The issuer must
commission these physical identities in the original reviewed release row.
These names are lookup hints only. Existing installations are never scanned,
created, renamed or migrated by this reader. The current build has no such
reviewed rows or on-device provisioning evidence.

The Native owner checks actual package and UID/GID, holds the original
directory/file identities and bytes, verifies the registered roles and
Source18 statements, expires on either clock, and rechecks the same inventory
across the actual system picker. Backgrounding, runtime loss, or a subsequent
completed selection invalidate the prior epoch. The UI selection conveys no
permission.

## Independent Android action approval

The Android Auth build must rebuild the entire private row layout using
`final-r1-current.patch`. The original trusted device issuer must verify
Android hardware key attestation, including a fresh independent enrollment
challenge, the application identity and Trusted Confirmation enforcement,
before pinning the 64 lower-case hex SHA-256 of that device's DER SPKI in
`ReviewedMobileRelease.androidApprovalSpkiSHA256`. The dedicated key alias
is `ynx.wallet.pq.device-approval.v1`, with AndroidKeyStore EC P-256,
SHA-256, signing usage and user confirmation required. This consumer neither
creates an untrusted key nor fills missing enrollment data from the local
certificate. Empty or mismatched pins refuse. API 28+, hardware protection
at least TEE, and supported [Android Protected Confirmation](https://developer.android.com/privacy-and-security/security-android-protected-confirmation)
are needed. A device without that capability cannot approve through this path.

The Native selection compares the complete scope and held review bytes to
the same original supplied to Auth. Plain transfer review decodes the actual
13-field SDK YNX-NATIVE-TRANSFER/v2 bytes with whole YNXT amounts. It shows
both addresses, chain, network, fee, total, nonce and operation. Registered
restore has a distinct purpose. Other transaction encodings refuse approval.
The private Android child checks the exact Android confirmation CBOR prompt
and challenge, including a fresh random nonce, before verifying the original
hardware signature. This EC signature covers only the local approval. It does
not replace either PQ transaction signature.

A submission gesture requires a second approval covering the same retained
Member after journal state 3. Rechecks before and after the state 7 transition
compare the original bytes. There is no prompt during an original query.
An activity pause, invalidation, pending UI close, wrong account or a stale
Source prevents admission. Missing transport stops submission before prompting
or persisting a submit attempt. Neither abort nor UNKNOWN permits signing
again.

The current uncommissioned build has no accepted issuer row, hardware
attestation, authenticated dispatch or device approval result.

## Android original transaction ABI

The Android ordinary custody actor uses only SignOnceV2. The original header
is pinned from Core commit 760a30fcb. The approved transaction is selected
once after Auth has recorded SIGN_ENTERED. The actual role 2 directory FD,
its independently registered device and inode, the unmodified operation ID
(never the hashed journal leaf), review, message, policy, registered pair,
chain, owner, key version and execution height all come from that capture.
The release owner must retain exclusive control of this stable directory
across restarts, with no replacement, rollback, V1 signer or other writers.

A newly authenticated original-query capture can use ReadOriginalV2 without
a private key. Only an observed successful original with complete cleanup
and matching retained outer Member, when present, is recoverable. A signed
result alone cannot upgrade a submission or enable another effect. The
original retained submission response remains independently readable.
No sign retry, directory creation or journal repair occurs during the V2
lookup. Missing results, including a crash after signing but before Core
stores the Member, remain UNKNOWN. No power-loss recovery claim is made.
No component test or diagnostic link is an install or approval witness.

The component check exercises the public v2 transfer wire, real temporary
journal and signed-member predicates. The separate Kotlin payload control
is plain JVM code and can run without a device or AndroidKeyStore.

```sh
kotlinc android/src/main/java/com/ynx/wallet/pq/OriginalConfirmationPayload.kt \
  test/OriginalConfirmationPayloadTest.kt -include-runtime -d "$FRESH_OUTPUT/payload.jar"
java -jar "$FRESH_OUTPUT/payload.jar"
```

## Build the Android Wallet integration archive

The ordinary Android build consumes an archive of eight C++ translation
units, separately from the single pinned arm64 Go runtime. Supply the exact
Auth and Core18 sources identified above. The producer stages and verifies
all original files, final-r1 postimages and local includes. The source and
object allowlists exclude PUBLIC support, the host journal driver and any
previously linked objects. It does not accept extra compiler flags or an
enrollment override. Keep output private and outside the checkout.

```sh
node android/auth-component/build-archive.mjs "$AUTH_SOURCE" "$CORE18_INCLUDE" "$NDK" "$NEW_AUTH_OUTPUT"
```

Use a fresh output directory. Check archive.json and keep both inputs
unchanged until the build and APK inspection finish. From apps/wallet/android
the corresponding application build is

```sh
./gradlew -PreactNativeArchitectures=arm64-v8a \\
  "-PynxAuthMobilePQArchive=$NEW_AUTH_OUTPUT/libynx_auth_mobile.a" \\
  "-PynxAuthMobileCoreRuntime=$NEW_CORE/libynx_artifact_release.so" :app:assembleDebug
```

This archive contains the real Auth sources with zero commissioned device
rows. It can be linked into an internal application to exercise initialization
and refusal. Selection on a device without an admitted row returns notSupplied.
Source18 commissioning, live revocation checks and authenticated transmission
must be established before any transaction can be approved and sent. Archive
creation and APK inspection do not provide those capabilities or qualify an
installation for public release.


## Transaction delivery in the Android successor

For a transaction row the issuer must separately commission
`transactionGateway` with a canonical lowercase DNS host, lowercase leaf
SPKI SHA-256 hex, network ID and native chain ID matching the signed Source.
The transport uses HTTPS on port 443, Android TLS chain and hostname checks,
and the exact leaf pin. Neither the identity service, emulator certificate,
observer URL nor an application argument supplies a transaction destination.

The N1 transfer path follows Core 760a30fcb. The protected review checks
the fixed fee of 1 YNXT. The separate submission prompt binds the signed
Member digest, gateway, pin and POST path. Only the original capture with
the same signed Member and durable submit-entered record may proceed.
The worker rechecks current before connection, after TLS before headers
and before handing over the body once. The private transport sends the
original bytes (at most 64 KiB) as application/octet-stream to
`/transactions/pq/broadcast`. Redirects and automatic retries are disabled.
A network interruption after transmission may leave the request accepted.

The native hash is 0x followed by SHA-256 of the signed wire. It is a lookup
key. A correlated Gateway reply remains an observation with no independent
finality. The retained 71-byte local observation contains a format tag,
HTTP code, correlation flag, Member digest and response digest. No raw HTTP
error or response body is returned to the UI. Loss of acknowledgement, no
reply, or a mismatch stays UNKNOWN. Query never POSTs. Reading a stored
observation does not fetch fresh consensus evidence.

## Android cold transaction reads

With outer SIGN_ENTERED and an exact V2 result, compute the lookup hash
over the retained Member in Native even if the process exited before the
outer acknowledgement. Reject a conflict with a previously projected hash.
No Member or private credential passes to the UI.

For an original-query capture already at SUBMIT_ENTERED, read only the
original journal and any retained response. Check the original operation,
Member hash and stage, then require the same live selection again. Missing
response data leaves settlement unknown. A malformed record fails closed.
This read never creates a second response record or an acknowledgement
debt. It cannot clear a preexisting claim or a previous dispatch obligation.
Only a separately verified chain result can establish settlement.
