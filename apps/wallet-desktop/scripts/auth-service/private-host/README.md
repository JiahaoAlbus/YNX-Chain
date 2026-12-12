# Prepare the private Wallet identity service for review

Use these tools only on the isolated macOS arm64 build host with Node
26.7.0 and OpenSSL 3.6.4. They use the desktop Build7 installer and its
nine pinned files. They also require the complete original service6 SDK
and its two directory-handle journal addons. The preparation excludes
any existing service state, operator credentials and gateway data.

Create two fresh destinations under a private directory owned by the
current user with mode 0700 and no path aliases. Keep the original SDK
and builds unchanged. Run from this directory.

    node --no-addons prepare.mjs "$SERVICE6" "$BUILD7_INPUTS" "$HOST"
    node --no-addons review.mjs "$HOST" "$REVIEW"
    node --no-addons verify.mjs "$HOST" "$REVIEW" "$RECEIPT_SHA" "$AUTH_SHA" "$RELAY_SHA"

Review the first two commands' reports independently. Supply their
SHA-256 values to the third in the order HOST-PREPARATION.json, Auth
manifest, relay manifest. Verification compares the SDK and all eleven
native artifacts, checks both manifests against the files on disk,
inspects the host ABI and repeats the inactive-launcher check.
A failed or partial output must remain out of service. Never overwrite
a destination or install a prepared directory over an active daemon.

The original gateway entry is packages/wallet-auth/scripts/ynx-wallet-gatewayd.mjs.
The version 2 service uses the same listener, observer lifetime and
acquisition on the original host. Its private launcher checks the observer
before initiating the fixed Native load. The dispatcher now uses only
that already-loaded image. A cached module supplies no role or grant.
The dispatcher and its two path tests are transformed only in the new
review tree after checking the exact preimages. All method and owner
checks still apply. The inactive probe uses an unbound HTTP server, the
actual unselected observer, and no account. It must fail with
ORIGINAL_RUNTIME_NOT_CONFIGURED before any identity plugin load.

The original SDK registration files and runtime manifests stay unchanged.
The two new manifests are unsigned review material for this source.
The only added runtime file is the original role-set module. The other
four deltas are current, issuance, source dispatch and private dispatch.
A future approved registration changes the sources and must receive
fresh inventories and its own independent approval. Do not reuse these
digests or these files as approval for any other graph.

For the next stage follow ../commissioning/README.md. The original
instance authority must sign the listener registration matching the
verified publisher, registry, manifest, socket, time window and current
reference. The private daemon needs the matching original-private-daemon
service selection. The device issuer and current verifier retain their
own independent registrations. Keep their keys outside the daemon.
Checking method names and imported symbols cannot qualify a runtime
or establish a live Native owner. None of these commands launches the
private service, enrolls a device or authorizes a transaction.
