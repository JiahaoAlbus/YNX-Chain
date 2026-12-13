# First testnet source enrollment

This optional tool reads the native network at chain ID 6423 and the Wallet
testnet network ID pinned in live.mjs. It consumes a separately reviewed
HTTPS origin, leaf SPKI and four public key pairs. The observer cannot
assign an owner, create a trust root, authorize a device, sign or submit.
Run it in an isolated network. The literal gateway origin in the unsigned
body is part of the SDK scope. No request is sent there by this tool.

## Run the isolated integration

Use the existing offline dependency cache, Go 1.26.11, Node 26.7.0,
OpenSSL 3.6.4 and the exact service6 stage verified by commissioning/stage.mjs.
The repository must contain the native Chain revision 85a9e9eaf975358358ff5feb962daee13b4b7b2b.
Use a private parent and a new directory. The build and sources remain there.

    bash run-isolated.sh "$CHAIN_REPO" "$SERVICE6" "$NEW_PRIVATE_DIRECTORY"

This test uses four disposable accounts on a new local native devnet.
It submits migrations and a revocation on that ledger only. Separate
processes expose the real account API on temporary TLS loopback listeners.
The SDK verifies pending, active, reopened, revoking and revoked states.
The cold check compares the public keys and block, then rejects stale
checkpoint integrity. An intentional pin mismatch can produce TLS EOF
lines. The test uses non-authoritative domain labels to inspect unsigned
issuer-request bytes only. No commissioning paths are populated.
This is neither a Comet finality proof nor a transfer.

## Use on a separately approved isolation network

1. The independent testnet operator obtains four original account public
   records on the selected native network. The registration authority
   establishes control of root, profile, current and device subject roles
   independently of this program. Keep the private pairs in separate
   custody. Obtain the actual dedicated gateway and node pins separately.
   Stop if this endpoint cannot be operated inside the isolation boundary.
2. The operator selects a root-owned, single-link canonical JSON file
   under protected root-owned directories, with its SHA-256 approved
   out of band. Never take the authority from the node being evaluated.
   Use exactly the fields below. All strings are UTF-8. No trailing newline.

   * version 1, sdkDigest from verifiedStage.inputs.stamp.digest
   * node with origin, spki and nativeChainId string 6423
   * networkId, roles with root, profile, current, subject, each containing
     owner (lowercase 0x plus 40 hex), pkA and pkB (5184 and 128 lowercase hex)
   * purpose defined by the SDK V4 registered finalization or V5 HTTP proof
     contract, signatureContract containing the same purpose and the three
     distinct original enrollmentFrame, profileFrame and currentFrame
   * rootId, sourceId, applicationId and productId from the actual service
     selection. This target accepts the developer macOS service scope only.
     It cannot enroll the ordinary Wallet UI under a substituted product.
   * currentStatePath (protected absolute path), spki (current service),
     issuedAtMs and expiresAtMs in epoch milliseconds, at most 24 hours.

3. As a non-root user run the following in a fresh destination directly
   under an owned canonical directory with mode 0700.

       node --no-addons prepare.mjs "$SERVICE6" "$ORIGINAL" "$PIN" "$NEW_OUT"

4. Require the final REVIEW.json, its validity window, every digest and
   a fresh live checkpoint. Do not use a partial output. The five-second
   observation window requires automated revalidation by the operator.
   Root and enrollment body candidates and four policy projections are
   unsigned. request.bytes uses the SDK's original enrollment frame.
   unsigned-review.json contains the original owner, key version,
   execution height and body and message digests, with no decision.
   The preflight hashes only the unsigned body for the input schema. That
   hash is never a signed enrollment pin. After authorized issuance the
   verifier requires the actual signed envelope digest.
5. Independently verify and install the original approved public records
   before using commissioning/assemble.mjs. Compare its issuer-request
   bytes and review to this capture at the same live state. Reconcile any
   loss of response by original operation only. Never use a draft, test
   credential, earlier checkpoint or successful local read as authority.

## Ordinary Wallet, separate from the developer service

After client-scope/compose.mjs verify, use the exact joint stage. The
old developer stage is deliberately refused in this mode.

    bash run-isolated.sh --wallet-review "$CHAIN_REPO" "$JOINT" "$NEW_PRIVATE_DIRECTORY"
    node --no-addons prepare.mjs --wallet-review "$JOINT" "$INPUT" "$INPUT_SHA256" "$NEW_OUTPUT"

The first command uses only the disposable local ledger. Do not use its
keys, digests, outputs or unsigned reviews as live enrollment material.
The second uses independently selected public inputs following the format
above, with the joint SDK digest, wallet product, com.ynxweb4.wallet.macos
application and product-session-device-registered-finalization-source-v4
purpose. The output remains unsigned. The authorized issuer must recheck
the live four roles, original product enrollment, network and registry.
Do not substitute V5, the offline QA bundle, or the developer publisher.
