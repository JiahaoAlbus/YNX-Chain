# Wallet macOS V4 device current handoff

Limited to com.ynxweb4.wallet.macos, product wallet, ynx-wallet-macos-v1, account:read and the fixed isolated network in scope.mjs. All offline results are DATA for independent review. This directory has no signing, admission, account creation, service activation, deployment, payment or key-opening CLI.

## First service and original issuer result

Use the exact dual-role materialization from `native-registry/bootstrap/service-runtime`. The commissioning CLI requires Node 26.7.0 with OpenSSL 3.6.4. `SPLIT` is the original split directory with its UNREGISTERED.json and `OUT` must be a new directory. `REVIEW` is the measured Wallet review SDK. Only the deployment owner supplies the protected, root-owned public decision and its independent digest.

```sh
node --no-addons commission-service.mjs prepare "$SPLIT" "$OUT"
# Only with the separate immutable approval for this role and image
# node --no-addons commission-service.mjs select "$REVIEW" "$DECISION" "$OUT" "$DECISION_SHA256"
```

The first step creates the empty service tree and cannot make it current. The second step verifies the decision and references, the complete evidence of the signing roles, the exact device purpose, the enrolled account and its original policy. It checks the live clock throughout and rejects a changed or expired selection. It does not itself authorize a transfer.

For a lost issuance response use the corresponding deployment's verified, read-only SDK and operator reader. The underlying call is `readIssuer(stage, decision, digestPin, marker)` in read-issuer.mjs. Each role must run as the original service UID and GID. Keep the original decision, public pins, approval, custody and exact marker intact before rotating roles. Missing, changed, partial and conflicting records remain UNKNOWN. The read path never claims the operation, recreates a journal or opens a signing key. It recomputes the historical overlap of the approved intervals and verifies the original signed body, then rereads the retained record to check that its exact bytes stayed stable. The CLI emits only the public result summary. A historical signature supplies no fresh authority. A live operation still needs an unexpired authorization, current state, the correct service and revocation checks.

## Build11 staging and review

Use Node 26.7.0 with OpenSSL 3.6.4. From this directory, the exact local validation inputs were

```sh
export YNX_AUTH6_SDK="$SUITE/Auth6/packages/wallet-auth"
export YNX_WALLET_REVIEW_STAGE="$WORK/build-nine/wallet-v4"
export YNX_BUILD10_SDK="$HOME/Applications/YNX Wallet Account QA 0.6.10-10.app/Contents/Resources/packages/wallet-auth"
node --no-addons --test closure.test.mjs current-device.test.mjs
out=$(mktemp -d /private/tmp/wallet-current.XXXXXXXX)
node --no-addons closure.mjs "$YNX_AUTH6_SDK" "$YNX_WALLET_REVIEW_STAGE/packages/wallet-auth" "$out/changes"
```

The delta contains four selected source files, a projected runtime manifest and REVIEW.json with the prior client hashes, Auth6 hashes and joint review hashes. The original client registry is unchanged. The service-stage manifest covers an older 832-file graph. Do not install that manifest as-is. Auth6 already differs from the client on three leaves and includes role-set. Its issuance file is an intermediate 21403-byte preimage. The candidate uses the reviewed 21423-byte issuance file. The entire projected 823-leaf set must match build-nine/wallet-v4, including the committed envelope reader for the four roles.

In the build script import currentDeviceFiles, installWalletCurrentAuthClosure and verifyWalletCurrentAuthClosure from ./auth-service/delta/current-device/closure.mjs. Only in the opted-in new product staging copy, skip currentDeviceFiles.includes(relative) for SDK files alongside the existing exclusions for registry and runtime manifest. Once the locked dependency files have been installed, call the synchronous function

```js
const result = installWalletCurrentAuthClosure(authInputs, sdk, walletV4SDK);
verifyWalletCurrentAuthClosure(sdk);
```

Here authInputs and walletV4SDK are the first two CLI inputs above. sdk must be a separate unpublished staging directory with native/ and src/ already present. Fail the build on a missing ordinary dependency, differing bytes, an occupied delta path, a failed postcheck or any write failure. No retry into a partial directory. The manifest is published last. Expected 118676 bytes, SHA256 443c28b8f7812408b98d2a14ac4cf8a2b96f04d243d51af0d5e9bb44e9cec177. This checks the selected leaves only. A new complete application, sealed Native component, image measurement, graph pin, identity and separately released roles must be reviewed together. Prior SDK49 or Build10 pins cannot be relabeled. Tests use an isolated staging copy and never alter the installed app.

## Independent device review

The existing signed RegisteredFinalization profile contains runtimeImageBindingV1 and the creation and registration terms. Device uses product-session-device-source-v4, only device.current and device.http-proof, with the actual registered item and the original completed V4 session. Its SDK contract forbids runtimeImageBindingV1 inside Device. Both profiles remain independently checked. The Wallet registry SHA256 is 5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6. Its canonical digest is 3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68.

The operator CLI takes an independently pinned canonical JSON packet without a trailing newline. Require a single root-owned public file below root-owned non-writable parents, a separate fresh output path under a private 0700 directory and the checked review graph. Use the actual approved packet digest from outside this CLI.

```sh
node --no-addons stage.mjs "$YNX_WALLET_REVIEW_STAGE" "$protectedPacket" "$approvedSHA256" "$privateParent/new"
```

Common fields are version 1, sdkDigest 9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6, mode, node {origin,nativeChainId,spki}, registrationWindow {notBeforeMs,expiresAtMs} of at most 30 seconds, registrations {root,profile,current,subject} as canonical policy strings, independent rootRaw, policy and terms. Use nativeChainId "6423". The four roles use the same committed height. Offline policies are supplied review inputs. Original runtime readers must independently fetch committed envelopes and verify a single checkpoint. Each step rechecks the protected input, review window and profile deadlines. Only a successful exit with matching output hashes may be handed on. Incomplete directories are failed evidence.

* enrollment uses terms {sourceId,currentStatePath,issuedAtMs,expiresAtMs} and the Device signature contract without enrollmentDigest. The tool checks the unsigned request, never selects an enrollment digest for a release.
* profile needs the original signed enrollmentRaw, policy with that enrollmentDigest, installed {node,policy,rootRaw,enrollmentRaw,profileRaw,registrations,binding} for Final and original history {pairInputOriginal,completeInputOriginal,sessionOriginal,challengeOriginal,pairCommittedAtMs,completeCommittedAtMs}. Terms are {instanceId,generation,minimumSequence,minimumFloor,originalHostStatePath,issuedAtMs,expiresAtMs}. Use the original paired store records. Capture no secret keys. The SDK rechecks both account approvals, registration PoP, completion signature, exact registration, scope, network, subject, shared root owner and TLS pins. Device and Final have separate current histories. Assign distinct protected host state and terminal locations in the independent installation.
* Both unsigned modes produce request.bytes, unsigned-body.json and review.json. They cannot be used as signed envelopes or prior approval. The existing Final-only commissioning entry remains unchanged. An independent issuer decision and the corresponding protected source for Device are required.
* current also requires the original independently signed profileRaw. Output includes the exact selection head for separate current-role review plus routes.candidate.json. No current signing key references are generated.
* baseline additionally requires the original signed headRaw. A historical transition can seed only its own retained floor. device.candidate.json matches the transaction-profile selection.device fields. A fresh nonce-bound read of both profiles remains required on every admission.

## Service selection and live checks

Place live.mjs in each independent, reviewed server graph so that its own @ynx-chain/wallet-auth resolves to that server's installed SDK and registry. Keep live.mjs and all operator files outside the client. A service instance may load exactly one approved current role via the original SDK. Two entries in admittedSourceServices cause AUTH_SOURCE_CURRENT_RELEASE_AMBIGUOUS. Keep the existing Final route while onboarding Device. Once both are independently approved, the same fixed TLS front door and two separately admitted backends can use

```js
const routes = bindCurrentRoutesDATA(rawRoutes, approvedRouteSHA256, independentlyPinnedEndpointSPKI);
const role = routes.select(request.method, request.url); // front door only
// On each backend, fixedRole comes from its own sealed deployment.
await routes.serve(originalSourceCurrent, fixedRole, request, response);
```

Map final and device to fixed private backends, never a user-provided address. No method, query or nonce rewriting, redirect, cache, fallback, retry, authentication substitution or role header. Preserve disconnect. Keep the original generic admission controls. GET /v1/auth-identity/source-current?profile=<signed profile SHA256>&nonce=<canonical 32-byte base64url> is the only accepted form. The SDK owns the request, completion checks and first write. Retire the map on withdrawal, drain outstanding requests and then retire, join and close the original source. Retain partial cleanup owners on errors. Expired routes require a newly reviewed map.

On the same approved paired service, observePairedDeviceOriginalDATA(bodyRaw, independentlyReviewedBodySHA256, signal) acquires the zero-argument original read-only server owner, checks its actual store, Root current and device originals, and closes the same owner. For an already held, successfully validated owner use checkHeldDeviceOriginalDATA(owner,bodyRaw,signal) and retain responsibility for cleanup. Neither result replaces fresh HTTP proof or independent current authority.

The inspected review SDK contains no approved service entries. The normal Wallet path still needs independent Final image selection, pair release and Root plan, current-role custodians and original journal paths, registered Device source and HTTP producer Native stages, the original registered OS item and fresh authorization via the real endpoint. No signatures, deployment, authorizations or end-to-end service success are claimed by the public tests.
