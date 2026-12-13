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
the new registry. By default native-registry/prepare.mjs still selects the
developer service. Only --wallet-review with the exact joint build selects
the Wallet V4 preflight. Use the same mode for client-record/install.mjs.
These inputs cannot activate the listener or a transaction permission.

The client still needs its separately admitted application source, independent
role registrations and leases, a reviewed runtime image selection for V4
registered finalization or V5 HTTP proof, and client-record verification.
An installed app, holder, signer, current service or usable session cannot be
inferred from these checks. The original issuer and release gates stay in force.

## Wallet client return and original Auth readback

Run both checks from this folder with the same verified stage. The tests
copy public files into disposable directories and do not open a listener.

    YNX_SERVICE6_TEST_STAGE="$SERVICE6" node --no-addons --test candidate.test.mjs service.test.mjs

The only desktop implementation is `../../../src/wallet-client-return.mjs`.
Main reserves the wallet-auth host with `isWalletClientReturn(raw)` before
processing inbound authorization. Its private caller uses
`await consumeWalletClientReturn(raw, pending)`. Until Main holds its own
outbound request it supplies no pending record. A client return then reports
WALLET_CLIENT_ORIGINAL_REQUIRED. An inbound DApp review cannot supply it.

The pending record contains exactly six properties. Keep all six in Main.

- `requestOriginal` and `registrationOriginal` are original canonical UTF-8
  JSON strings. `requestDigest` is the SDK's V4 domain-separated digest.
- `account` is the selected canonical 0x owner. `networkId` is the independently
  selected network matching the desktop operator projection.
- `assertCurrent()` must return undefined synchronously or throw on a change
  of the original request, device, account, session, revocation or epoch.
  Recheck ownership after awaiting and before displaying the result.

The client pins the exact proposed registry file and checks the device
record digest, IDs, revision, application, network, scope, nonce, state and
time window. A matching rejection reports only what the URL says. A
reference remains unresolved. Neither clears an outstanding operation,
makes a grant, enables retry or authorizes a transaction. Keep any retained
original and UNKNOWN status. V2 returns require V3 approvals and the V2
outcome mechanism needs its own P-256 completion. They cannot resolve V4.

### Private service consumer

`wallet-current.mjs` belongs in the original Auth service process. It loads
the sibling packages/wallet-auth sources and the service-only launcher. Its
startup reference must come from the same instance of
`scripts/original-device-v4-server-current-launcher.mjs`. The desktop SDK
does not include that launcher. Never move the launcher, service files or a
registration into the renderer.

- `readWalletRequestCurrentDATA(reference, expectedRaw, requestOriginal, requestDigest, abortContext)`
  reads the retained PAIR and COMPLETE through the original provider. It
  verifies the exact current session, live request digest, device and account,
  then checks the same lease and original bytes again. Resolve expectedRaw
  independently from the service's retained operation. No URL fields, claims
  from a renderer or supplied callbacks select a session. This is a private
  observation, with no transaction authority or completion receipt.
- `readWalletCurrentDATA(reference, expectedRaw, issueRaw, abortContext)`
  also compares independently retained signed history with the live bytes.
  `inspectWalletIssueHistoryDATA(expectedRaw, issueRaw)` checks historical
  proof math only and never establishes current status.
- `expectedRaw` is the canonical JSON for the 17 original
  PRODUCT_SESSION_DEVICE_V4_EXPECTED_FIELDS. `issueRaw` is canonical JSON for
  the SDK's six stored issue inputs pairInputOriginal, completeInputOriginal,
  sessionOriginal, challengeOriginal, pairCommittedAtMs and completeCommittedAtMs.
  Supply a frozen `{signal}` abort context for a single observation. Use the
  daemon's original lifecycle for abort, drain and close. Preserve partial
  ownership and the first failure if cleanup is uncertain.

### Current service limits

The verified service6 startup returns PAIR_V4_SOURCE_NOT_CONFIGURED.
Its product-pair-session-v4-source.js has no admittedServiceEntries.
A successor requires independent approval of its protected manifest, exact
registry, node, rootPlan and storage. Device bindings must match owner,
device, global device, generation and both public keys. Auth checks Root
revocations and current account policy during the read. No authenticated
V4 remote retrieval or management transport was present. The management
proof for cancellation and revocation is missing. The V5 deployment proof
is specific to the developer product. Keep Wallet's independent transaction
permission checks in desktop-wallet-authority.mjs.

The checks exercise the unchanged service startup and the SDK handlers in
an isolated copy with the proposed registry. They cover failure and
correlation paths using public syntax data. They establish no positive
device enrollment, signed approval, current session, OS delivery or installation.

## Local service and application comparison

    node --no-addons installed-status.mjs "$SERVICE6" "$ACCOUNT_QA_APP"

Use an absolute canonical path. This comparison is specific to the reviewed
unconfigured service6 tree and the account QA application. It calls the
original issuance, current and V4 startup code from that pinned tree, drains
the V4 reference, and checks the separate installed SDK, native inventory,
registry, and image selector before and after. It never executes code from
the application, changes registrations or creates identities. A zero exit
indicates that the report was collected. Inspect each reported field.

## Isolated joint service review

To exercise both the new Wallet product and full identity issuance result
retention in one SDK tree, use the reviewed Node and OpenSSL versions above.
Keep the output outside application directories under a private 0700 parent.
Use new paths for each build and test. This is not an activation procedure.

    node --no-addons compose.mjs build "$SERVICE6" "$PRIVATE/joint"
    node --no-addons compose.mjs verify "$PRIVATE/joint"
    node --no-addons ../commissioning/assemble.mjs --wallet-review "$PRIVATE/joint" "$PRIVATE/review"
    node ../retention/check.mjs --wallet-review "$PRIVATE/joint" "$PRIVATE/controls"

The verified joint SDK digest is
9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6.
The co-located current reader has its own pin outside the SDK inventory.
The cold check uses this same import graph. Neither an old service6
decision nor a prior issuer-only digest is valid for this build. A separately
authorized, root-protected selection may be prepared with --wallet-review for
issuer-request, issuer, current or transition only. The observer deployment
is a distinct developer/macos service. This command cannot open it for Wallet.

No client request or live signing permission is created here. The bundled
account QA app still lacks this client identity. Before enabling a new
installation, the product registry, independent Root plan, Node binding,
actor, reviewed device list and journal identities must all be commissioned.
