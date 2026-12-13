# Independent publisher custody and original-result exchange

The wallet cannot register, approve, select a key or install an authority
through these commands. The independent operator must already hold the
registered Ed25519 publisher key and the independently selected public root.
Enrollment receipts and publisher certificates are service-role records.
They cannot approve a transfer or grant a PQ device identity.

## Secure setup

Use the pinned service6 stage with Node 26.7.0, OpenSSL 3.6.4 and
`--no-addons`. Use the existing operator process identity. Do not put
private keys in files, arguments, environment variables or JSON. Use
canonical absolute paths. Each journal must have a dedicated 0700 directory
owned by the process, protected ancestry, local SQLite locking and durable
storage. A missing journal is a recovery incident. Never run init again to
repair a lost or interrupted operation.

    node --no-addons issuer.mjs "$STAGE" init "$DB"

Save the returned {path,device,inode} where all three values are strings.
The independent custodian provisions its own separate journal with the same
init command as its own process identity. Do this once per deployment.
The CLI never elevates privileges. Never copy, swap or truncate journals
or remove SQLite recovery files.

PLAN is the exact SDK canonicalJSON of the original review from the
protected Vault. The issuer must be able to inspect and pre-bind it before
issuedAt. The window between issuedAt and expiresAt is at most 30 seconds.
The protected issuer copy of ROOT is the same public root described in
../README.md. PLAN, ROOT and both READBACK files must pass the SDK
readOriginalOperationProtectedSource checks, including current process
ownership, restrictive permissions and protected ancestry. Use 0600,
single-link canonical files. SHA parameters refer to SHA-256 of exact
canonical bytes, lowercase hex, independently selected.

Both reviewing parties select the same ADMIN, an independently created
canonical object with exactly these fields.

* version is 1.
* purpose is ynx-wallet-publisher-device/v1.
* ledger is the exact issuer CLI journal identity from init.
* selection is the complete operator SELECTION from ../README.md, including
  an explicit approved or revoked decision and the original review digest.

ADMIN must be root owned, mode 0400, 0444 or 0600 with protected root-owned
ancestors. It is public review material. Select a readable mode such as
0444 if the operator CLI has a separate identity. No code here writes
ADMIN, picks a decision or makes a root. A submitting wallet must never
have permission to replace these files or use the custodian socket.
Changing or removing the reviewed original prevents fresh work.

    node --no-addons issuer.mjs "$STAGE" plan "$DB" "$ADMIN" "$ADMIN_SHA" "$ROOT" "$PLAN" "$PLAN_SHA"

The CLI validates the SDK review and registry, independent root, manifest
digests, holder, operation, nonce, deadline and journal identity. Only a
durably pre-bound row can proceed. Keep the resulting operationId and
reviewDigest. Protect operations and public material from unrelated users.

## Independent signing host

The original custodian process imports device.mjs and calls
servePublisherDevice({stage,path,adminPath,adminDigest,devicePath,deviceDigest,
rootPath,planPath,planDigest,handle,reopen}). Path is the second journal.
The independent host uses its own protected copies of ROOT and PLAN, and
the same original ADMIN and digest. The additional independent device
authorization at devicePath has the same administrative protections and
exact fields {version:1,purpose:"ynx-wallet-publisher-independent-custody/v1",
adminDigest,ledger} with the device journal identity. This pre-reviewed
authorization belongs to the independent custodian. The key handle must
already be available from the custodian's approved runtime as a
non-extractable WebCrypto Ed25519 signing CryptoKey. No signing CLI,
private key import, key generation or arbitrary executable support is
provided. WebCrypto does not prove hardware backing. The operator has to
verify the actual provider and key enrollment independently. Every result
must verify under the original root, including on cold lookup.

One authorized operation can be served at a time. Before the window
opens use reopen=false for its first plan. After a restart reopen=true
can only use that same previously bound row. The independent service
requires its pre-existing protected process context with uid 0 and umask
0117. Its fixed endpoint /private/var/run/ynx-wallet-publisher/ed25519.sock
must have root-owned protected ancestors and be mode 0660 accessible only
to the trusted issuer process group. Ensure the service supervisor and
socket group meet this requirement. The code neither changes permissions
nor removes an existing endpoint. To stop an idle service await close()
on the returned object. Keep the device ledger for subsequent lookups.

## Original operation

Use the Wallet's publicOriginalWalletServiceRoleEnrollmentReadback output
as READBACK. Include no private holder or account data. While the review
is current, submit the original pending readback to the operator CLI.

    node --no-addons issuer.mjs "$STAGE" receipt "$DB" "$ADMIN" "$ADMIN_SHA" "$ROOT" "$READBACK" "$READBACK_SHA"

Only a timely result with matching operationId and reviewDigest and the
original signature verified by the Vault can be recorded. The receipt is
the canonical {body,signature} envelope. A revoked decision stops there.
For approved use the Vault's updated approved public readback with that
exact signed receipt in its original history.

    node --no-addons issuer.mjs "$STAGE" role "$DB" "$ADMIN" "$ADMIN_SHA" "$ROOT" "$APPROVED_READBACK" "$APPROVED_SHA"

The role result is a flat signed object. Use canonicalJSON for both
outputs. The existing ../prepare.mjs verify path independently checks the
role and signed public readback with the SDK. Normal latest-state, device,
custody and runtime registration checks remain mandatory.

    node --no-addons issuer.mjs "$STAGE" lookup "$DB" "$OPERATION_ID" "$REVIEW_SHA" "$ROOT" "$ROOT_SHA"

lookup reads only the local original journal. EXPIRED, WITHDRAWN and
REVOKED records are historical, never grants. An outstanding claim with
no result stays UNKNOWN. Never submit a replacement. If the original
response was lost after the device committed, use recover-receipt or
recover-role instead of receipt or role with the identical original input
bytes. Recovery sends lookup-original to the independent service without
a signing payload and records only the exact verified response locally.
A device crash after signing and before local result persistence still
requires the original provider's own retained result. There is no
automatic retry. No historical query alone proves live authorization.

To block further work without erasing prior evidence use an independently
approved root-owned notice with exact fields {version:1,
purpose:"ynx-wallet-publisher-withdraw/v1",operationId,reviewDigest,
adminDigest,ledger}. Pin the targeted journal identity. Apply separately
to the operator and custodian journals. Also withdraw the device
authorization through its real owner. Local withdrawal alone does not
revoke already issued privileges in an external service.

    node --no-addons issuer.mjs "$STAGE" withdraw "$DB" "$NOTICE" "$NOTICE_SHA"

## Non-authorizing tests

Use a private 0700 test directory with protected ancestors. The tests
leave isolated disposable public-only journal evidence there.

    SERVICE6="$STAGE" ISSUER_PRIVATE_QA="$DIR" node --no-addons --test issuer.test.mjs

No signer is started. The process-exit control covers SQLite persistence,
not physical power loss, a live identity or credential issuance.

## Cold history host without a signing key

When the original device log survived but the signer is offline, the protected
custodian can run servePublisherHistory from device.mjs with the same arguments
as servePublisherDevice, omitting handle and requiring reopen=true. This is
the same fixed protected endpoint. Do not replace a live service or remove a
stale socket manually. The original admin and device pins, exact database
identity, plan, root and custody process permissions are still mandatory.
Only lookup-original is accepted. The device journal is opened read-only.
The original CLI recover-receipt and recover-role paths retain their own
verified recovered results in the separate operator journal. A null result
leaves the original claim unresolved. It must not trigger a new signature.
This mode does not activate any current identity or grant transaction rights.

issuer.test.mjs now also checks cold readback of an isolated Ed25519 denial
with a fresh ephemeral key. This exercises signature validation and storage
only. It does not create an admitted publisher or run a privileged host.
