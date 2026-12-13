# macOS Wallet client registry proposal

Use this offline tool to prepare a separate SDK input for review. It reads
the original service6 stage through the existing commissioning/stage.mjs and
writes a single product-session-registry.json under a new private folder.
It never modifies a stage, an installed application or a registration. Keep
the output outside package roots. No signing service or network is required.

Use Node 26.7.0 and OpenSSL 3.6.4 as an unprivileged user. From this folder,
set SERVICE6 to the canonical absolute path to the original stage and PRIVATE
to an existing private directory you own with mode 0700. Use a new destination.

    node --no-addons candidate.mjs generate "$SERVICE6" "$PRIVATE/proposal"
    node --no-addons candidate.mjs verify "$SERVICE6" "$PRIVATE/proposal"
    YNX_SERVICE6_TEST_STAGE="$SERVICE6" node --no-addons --test candidate.test.mjs

Optionally compare a regular bundle's public Info.plist and packaged registry
using the canonical path of that app. A successful check only matches metadata.

    node --no-addons candidate.mjs verify "$SERVICE6" "$PRIVATE/proposal" "$APP"

The tests use the real desktop authorization parser and a disposable copy of
the SDK's public JavaScript against expired V4 syntax examples. They exercise
the review request, a rejection return, a device identity DATA round trip
and negative cases. They do not validate live device registration, user
approval, an OS callback handler or a signed image.

## Proposed contract

The packaged product ID com.ynxweb4.wallet.macos is the bundle identifier.
service6 currently returns UNKNOWN_PRODUCT for wallet on macos. Its top-level
wallet object designates the authorization router only. The new products row
is a proposal for independent SDK and release review.

- Product wallet, client ynx-wallet-macos-v1, macos only. The applicationId
  and bundleId both equal com.ynxweb4.wallet.macos, packageId is null, and
  origin is app://macos/com.ynxweb4.wallet.macos. The schema requires a
  webOrigin, set to https://wallet.ynxweb4.com, but web binding is disabled.
- The proposed scope is account:read with a 180 second session and no EVM
  capability. No publisher, payment, deployment or session management scope
  is requested. No active grant exists.
- Requests use ynxwallet://authorize. Only ynxwallet://wallet-auth/callback
  is proposed for client returns. It must be matched to the original
  pending request, including its state, nonce and expiry. SDK parsing of
  a rejected return does not prove the OS delivered it. Main at 768afb969
  does not route this return to a pending Wallet client. Keep the chooser,
  user review and independent registration in place. Never route a client
  return as a new authorization request.
- The separate pending central-registry entry ynx-wallet-v1 uses
  com.ynxweb4.wallet. It remains unchanged. The developer/macos product,
  the account QA bundle and the service publisher cannot fill this role.

## Matching inputs for handoff

Desktop baseline 768afb96961ba0c4fe6e88187486b0199af95776.
Service6 SDK tree digest b1697c15973dfbd5200a2d54dbfdfb08ddf5540011e3ab72325e0fd59985c9af.

| Input | File SHA-256 | SDK canonical registry digest |
| --- | --- | --- |
| service6 | 9e5ad95a3b9761c539c4c8e72c21850cd75fcc60d9faa2c5017b90efe1148ee5 | 75c224ff5478adb78e2722605d07915c7f3a25da01e203646e18e4ca2bec7922 |
| proposal | 5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6 | 3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68 |

The SDK owner must independently review the file for a successor SDK.
The digest changes even though every existing product is preserved.
Device creation and identity lookup import the SDK's own JSON file directly.
An app-only overlay would leave them on the previous registry. The matching
service, SDK, client build and original enrollment must all be reviewed for
the new registry. Existing native-registry/prepare.mjs explicitly restricts
the service enrollment to developer/macos. Do not submit this proposal there.

The client still needs its separately admitted application source, independent
role registrations and leases, a reviewed runtime image selection for V4
registered finalization or V5 HTTP proof, and client-record verification.
An installed app, holder, signer, current service or usable session cannot be
inferred from these checks. The original issuer and release gates stay in force.
