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
