# Verify the final installation and stage the original public record

Use Node 26.7.0 with OpenSSL 3.6.4. Run as an ordinary user. This command
does not install files, activate the service, load the app's code, issue
a credential or approve a payment. An independently selected Wallet build
is required. Build 7 remains an offline account build.

    node install.mjs "$SERVICE6" "$PROTECTED_APP"

This probe checks the SDK stage and reads only the fixed selector in
the app. For an empty table it reports AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED.
For a selected protected installation it stops before any live query when
the independent decision is missing.

Before the next build, use the original SDK runtime-image-commissioning
emitter with reviewed Root and enrollment pins and the approved record path.
Never edit an installed selector. After installation measure the final image
and obtain its original signed profile and head. The registry and current
service must be live and independently pinned. The operator supplies a
canonical root-owned decision and its SHA-256 by a separate trusted channel.

    node install.mjs "$SERVICE6" "$PROTECTED_APP" "$DECISION" "$SHA256" "$OUTPUT"

The decision has precisely these fields.

* version equals 1. sdkDigest equals the reviewed service6 stamp
  b1697c15973dfbd5200a2d54dbfdfb08ddf5540011e3ab72325e0fd59985c9af.
* selectorSHA256 binds the reviewed bytes of the installed SDK file
  src/original-auth-runtime-image-source-v1.js. recordPath equals its
  protected, still absent destination.
* runtimeImageBindingV1 is the complete measured SDK binding in the
  original profile, including the normalPackageRoot under this app.
* originals contains root, enrollment, profile and head. Each is the
  publicOriginal tuple in ../commissioning/README.md. All ancestors must
  be root-owned and protected. Public originals must be readable by the
  operator, e.g. 0444. Never include private keys.

Live checks use the original dispatcher's pinned registration reads before
and after a fresh current challenge. A valid result permits staging the
four original signed records in an exclusive file under a private 0700
directory outside the app. Preserve all output on interruption. Discard
its eligibility if any error occurs. Never replace an existing record.
The protected installer must independently check the output digest and
the destination, then install as a single root-owned read-only file.
The normal client revalidates current identity, image and lease on use.
The output conveys no authority. The positive live path requires the
registered service, independent approval and a selected release.

    YNX_SERVICE6_TEST_STAGE="$SERVICE6" YNX_TEST_BUILD7_APP="$QA_APP" node --test install.test.mjs

## Ordinary Wallet V4 deployment

Use the same reviewed joint SDK as native-registry and commissioning.
The CLI only stages an original record after actual current verification.

    node --no-addons install.mjs --wallet-review "$JOINT" "$PROTECTED_APP" "$DECISION" "$SHA256" "$OUTPUT"
    YNX_WALLET_REVIEW_STAGE="$JOINT" YNX_TEST_ACCOUNT_QA="$QA_APP" node --no-addons --test wallet.test.mjs

The decision must pin the exact joint SDK digest from client-scope/compose.mjs.
The inventory, actual installed bundle ID and product registry, selected
application, enrollment, source, YNX network and V4 purpose must agree.
The same bundle metadata is checked again after the live call. QA apps
are expected to fail the ordinary Wallet check. No registry file is edited.
A scope comparison is not identity approval, transaction authority or evidence
of a valid signature. The service6 entry point cannot select Wallet.
