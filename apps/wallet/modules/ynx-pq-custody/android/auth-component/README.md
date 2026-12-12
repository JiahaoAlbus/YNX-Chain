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
  interface gains two methods. Do not mix old and new objects. Preserve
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
* The concrete final-r1 producer lacks authenticated dispatch. It declines
  broadcast preflight before submission admission. Original reads remain
  subject to existing Source and journal checks.
* No reviewed release rows, trusted device selection, Source18/transaction
  runtime, application identity or live transport are installed here.
  `unresolved.txt` lists outstanding symbols including platform dependencies.
  Never pass the component object to YNX_AUTH_MOBILE_ARCHIVE. Normal release
  builds still require a separately qualified single-runtime combined archive.

## Verify the strict component link on macOS arm64

The Wallet transaction producer at 760a30fcb2d5f3a74a2b2b924f584b437b900009
includes the Source V2 verifier and SignOnce/ReadOriginal in one Go runtime.
Use its offline build and the component check above in separate directories.

```sh
bash "$PRODUCER/scripts/verify/wallet-android-v2.sh" "$NDK" "$NEW_CORE"
node android/auth-component/link-component.mjs "$FRESH_OUTPUT" "$NEW_CORE" "$NDK_LLVM_BIN" "$PREFAB_CMAKE" "$NEW_LINK"
```

The NDK link retains --no-undefined. The current source stops at the nine
missing registered Native owner symbols. Inspect NEW_LINK/link.log and
inputs.sha256. No weak fallback, private key, account or review is used.
Go 1.26.11 does not offer c-archive for android/arm64. The experimental
c-shared library has a stable SONAME and 16 KiB-aligned segments. This
component check cannot supply YNX_AUTH_MOBILE_ARCHIVE or change the
installation policy. The Android observer APK is a separate read-only build.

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
permission. Only inventory phase 1 and original query phase 5 can pass here.

The strict link still requires the real
`ynx_mobile_pq_selected_original_claim_review_v1` from the Android approval
owner. That owner must consume the same independently authorized original
scope, operation and review once, retain its revocation/lifetime witness in
the actual selection, and implement matching phase checks for signing,
separate submission, restore and signed-original inspection. A matching digest
or a picker result does not supply that witness. The missing authenticated
dispatch and V2 transaction integration remain separate from selection.
