# Private daemon build and review

Run this offline in the isolated macOS arm64 build environment using
Node 26.7.0 and OpenSSL 3.6.4. Start with the reviewed service6 directory
and the output of private-host/prepare.mjs. Use a new destination in a
private mode 0700 directory each time. Never use a running service state
directory. Keep generated material outside source control.

    node --no-addons prepare.mjs "$SERVICE6" "$PREPARED_HOST" "$NEW_OUT"

This reproduces the unselected SDK and eleven Native files. The unsigned
BUILD-REVIEW.json is emitted only after successful file verification and
cleanup. A missing index invalidates the candidate. A present index grants
no registration or deployment rights.

## Independent operator

Use ../commissioning/assemble.mjs in observer-request mode to obtain the
canonical request.bytes. Its roleSource must already be the independently
signed testnet admission publisher for wallet-product-session-v2 on
developer/macos and this exact product registry. The separate runtime
instance authority signs the preframed request using its registered key.
The operator supplies that original envelope through instanceSource.
The existing observer verifier checks the original Ed25519 signature,
time, gateway manifest, registry, loopback socket and role binding.
This is service registration, outside the dual PQ transaction signature.

After independent approval, use the original canonical observer or
gateway selection file described in ../commissioning/README.md, with its
separately reviewed SHA-256. Its sdkDigest must bind the original service6
source. The new host predecessor and Build7 inventory are separately
pinned. The command accepts no generated REVIEW.json or loose candidate.

    node --no-addons prepare.mjs "$SERVICE6" "$PREPARED_HOST" "$NEW_OUT" "$ORIGINAL" "$DIGEST"

The observer selection replaces only the exact unselected module. Gateway
mode also checks the device current registration and changes its reviewed
table. Issuer keys and operator commands are never installed. Public record
handles remain held while the builder recomputes the two normal inventories.
Its sidecar additionally records every SDK file including the listener,
observer, private launcher and selector. Those scripts are absent from the
two app manifests. The sidecar cannot be promoted to the operator's signed
gatewayManifest. The app closure generator rejects gatewayd's runtime state
reads with AUTH_RUNTIME_RESOURCE_UNSUPPORTED if given the daemon as an app
entry. The existing app generator, validations and original SDK manifests
remain unchanged. The two *.candidate.json files require independent review
and final release integration.

## Optional Native correlation

A second, independent root-owned review can bind the original signed
daemon profile to this exact observer. Append two arguments to the
previous command. The first is a canonical protected file, the second is
its independently reviewed SHA-256. It contains version 1,
observerReviewSHA256 equal to DIGEST and request with the following fields.

* root, enrollment and profile use the original publicOriginal pin format
  from ../commissioning/README.md.
* policy is the independently approved V2 source policy. nativeChainId is
  the canonical positive decimal string.
* registrations contains the root, profile, current and subject public
  account-policy pins at a common height. registrationWindow has
  notBeforeMs and expiresAtMs and spans at most 30000 milliseconds.

The SDK checks both signed original PQ statements. Role, instance,
channel, registry, gateway, public publisher and the receipt must agree.
The SDK's original admission verifier rechecks the signed receipt and
runtime observation for each allowed service operation. No operation is
executed. This review is optional for build preparation only. It cannot
replace final authenticated Native acquisition or the live current check.

## Actual launch requirements

The original entry packages/wallet-auth/scripts/ynx-wallet-gatewayd.mjs
uses YNX_PRODUCT_SESSION_GATEWAY_STATE_VERSION=2. Its host must have the
original gateway and product-session state paths, registry and independently
registered loopback address and port. Only the actual listener calls the
observer and private launcher. The private launcher requires a live
observer before loading the fixed image.

Native ServiceAcquire reads the original administration source from
NSBundle.mainBundle.resourceURL/original-auth-identity. Its original
profile.original and head.original, independent root.original and
enrollment.original, and the compiled NativeSourceRelease for that source
must exist together. The authenticated profile must select
original-private-daemon, its own current PID, a registered local socket
and protected parent identity, and a distinct peer with exact PID, start
time and validated code identity. The registered peer and socket admission
are checked live by the Native component. No build-time report can give a
later process the old PID's authorization.

The current Gateway loader accepts one release entry per service instance.
A device role cannot serve the private daemon role. The deployed endpoint
must route the original profile digest to its unique independent current
owner and preserve the nonce. It accepts no caller-selected sourceId.
Public TLS and independently pinned SPKI, a real identity release and
the actual operator's protected state remain necessary for activation.

## Targeted checks

    QA_PARENT="$PRIVATE_DIR" SERVICE6="$SERVICE6" PREPARED_HOST="$PREPARED_HOST" node --no-addons --test prepare.test.mjs

These checks cover the unselected build, exact materialization and
rejection of local review output as authority. No positive signed
registration case or real Native execution is inferred.
