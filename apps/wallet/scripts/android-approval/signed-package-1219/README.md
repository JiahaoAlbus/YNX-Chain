# Signed Android Wallet package and original link evidence

Run offline on the protected original build host using a trusted JDK 17,
Android build-tools 36.0.0 and the original arm64 NDK. Use absolute paths.
Keep the build inputs, link map, tar and SDK immutable during the comparison.
Never place a keystore, approval key, account or enrollment request in this
directory. This command only verifies existing signatures. Private scratch
files in the ignored build directory are removed when the call completes.

~~~sh
node --test check.test.mjs

node check.mjs inspect "$APK" "$ARCHIVE" "$CORE" "$NDK" "$BUILD_TOOLS" "$BUILD" \
    "$MAP" "$TAR" "$UNSTRIPPED" --signer "$EXPECTED_SIGNER"

node check.mjs verify "$APK" "$ARCHIVE" "$CORE" "$NDK" "$BUILD_TOOLS" "$BUILD" \
    "$MAP" "$TAR" "$UNSTRIPPED" "$INDEPENDENT_RECEIPT_SHA256" --signer "$EXPECTED_SIGNER"
~~~

* BUILD is the Android version code. The optional trailing --signer compares
  the sole verified signer certificate DER SHA-256 to a separate expectation.
  An APK signature proves possession of its signing key. The ordinary
  reviewed path still requires the signer, version and V2 issuer asset in
  the independently approved Auth build. An uncommissioned archive cannot
  satisfy that requirement.
* ARCHIVE is the original libynx_auth_mobile.a alongside archive.json. CORE
  is the exact libynx_artifact_release.so. Keep the existing
  [post-package checks](../../check-custody-runtime-apk.mjs) for native
  dependencies, SONAMEs, lab inputs and bundle policy.
* MAP and TAR are custody.map and custody.tar from the same LLD invocation
  under the module CMake binary directory in custody-link. Use the linked
  libynx_pq_custody.so from the matching obj/arm64-v8a directory before
  stripping. The archive is inspected in memory. The reproduction tar is
  streamed without extracting files or running its commands. Keep raw inputs
  private. Paths, source names and object files can identify the build host.
* For older QA packages, inspect also accepts just the first six positional
  arguments, or those six and UNSTRIPPED alone. Without both LLD files,
  linkObservation stays missing. A comparison of separately supplied archive
  bytes alone says nothing about which archive produced the installed code.

The signed APK and original unstripped image must have identical ELF program
headers and PT_LOAD bytes, allowing only changes to the section table
metadata e_shoff, e_shnum and e_shstrndx. The full file hashes remain in
the record. The tar must identify each exact input once and its response
must name the Auth archive, Core and target. The link map must show live
selection, capture and qualified source code from that archive inside the
executable image. Other members without live text are explicitly listed.
No object is forced into the native link for this check. An earlier signed
package can match the bytes of a later relink. sameInvocationProven therefore
stays false, even for an exact comparison.

The printed receiptSHA256 covers the compact JSON record field followed by
one LF. The independent reviewer must retain that digest from a controlled
link and packaging review through a separate trusted channel. The review
must bind all outputs to that build. Local map and tar files can be replaced
together and have no independent signing authority. Never use the current
inspection's own digest to establish trust. The verify command checks an
existing independently retained digest after repeating all measurements,
including the [original archive review](../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/README.md).
It rejects missing evidence, labs, zero rows, legacy issuer material and
signer or package mismatch. The CLI cannot authenticate the person who
supplied a digest. Neither mode grants registration, installation, dispatch
or release authority. Keep the separate [first-install public comparison](../first-install-1219/README.md)
and independent issuer, runtime and physical device checks.

## Integration with the normal application build

An arm64 split build can add `-PynxWalletLinkRecord=<24 lowercase hex digits>`.
Choose a new 12-byte random identifier for each actual link. Keep the same
identifier while reviewing that build. The pre-link step reserves a private
directory under `modules/ynx-pq-custody/android/build/custody-link/`. The
linker writes the map and reproduction tar there. A post-link step takes a
copy of the unstripped ELF before the app strips debug symbols. Retain the
directory privately outside the build tree before any cleanup. Never upload
the tar, unstripped library or paths to a repository or public CI artifact.

A commissioned APK also requires the matching private release keystore,
`-PynxReviewedAndroidBuild=<version code>`, the expected DER digest as
`-PynxReviewedAndroidSignerSHA256=<sha256>`, the reviewed split archive,
Core and V2 issuer asset. Configure the reviewed input and archive in the
[Auth build](../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/README.md)
before applying for a signed package review. The Gradle properties alone do
not select a trusted archive or external signing authority.

1. On the controlled build host run `:app:packageRelease` for that variant.
   The `inspectReleaseSignedCustody` task must complete. It checks the one
   signed APK in the output directory. Hold this candidate for review.
2. The independent release owner compares the signed APK, certificate,
   original build and private link results above. Only after acceptance
   may they place the independently retained receipt digest beside the
   original root-protected manifest. Append `.package-<version code>.sha256`
   to the full manifest path. The file is 64 lowercase hex digits plus one
   LF, single link, owned by root with mode 0440. Its ancestors must be
   root-owned and not writable by group or others.
3. Preserve the exact APK and all input bytes. The normal `:app:assembleRelease`
   and `:app:installRelease` tasks reread the original and remeasure the APK.
   Receipt absence, package replacement, rebuilding with a new signer, or
   relinking with an already consumed record blocks this path. A rebuilt
   candidate requires its own comparison. Android bundles are not covered by
   this APK-only review.

This does not activate a device, grant an approval, or attest user presence.
Lab builds use `inspect` on the final test-signed APK only.
