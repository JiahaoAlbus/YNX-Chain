# Original ACL mutation recovery

Legacy access-request creation and approval/denial retain their existing
interfaces. A definite snapshot failure restores the original request and ACL;
an uncertain approval cannot authorize its recipient until the original
snapshot is reconciled. Request lists, relevant audit and owner export remain
UNKNOWN while that snapshot is unresolved. These legacy requests do not supply
a caller-held original request identity for recovery from a lost creation
response; a missing response is not permission to submit again.
The existing HTTP object gate requires the caller to have object read access
before that legacy request route runs. The current Web share-link request does
not send a share proof to this route; a link viewer without existing access
therefore cannot use that path. Supporting that flow needs a validated,
object-bound share proof and a real holder/recovery contract for the same
request; merely bypassing the gate or retaining only an in-memory flag is not
such a contract.

`access-original OBJECT ACCOUNT allow|deny EXPECTED_REVISION PRIVATE_RECEIPT`
uses the existing normal Cloud session and endpoint. The CLI requires the
current `permissions.manage` scope, then prepares one private receipt bound to
the original account/product, endpoint, object, expected revision, target
digest and explicit decision. It fsyncs PREPARED and then UNKNOWN before the
first request. Every entered original thereafter uses the existing
`GET /api/v1/object-operations/{requestID}` only. A404, expired/revoked session,
UNKNOWN or conflict never causes another permission write. Changing account,
endpoint, target or decision refuses and preserves the original receipt.

Normal `PUT /api/v1/objects/{id}/access/{target}` accepts an optional original
`Idempotency-Key` plus the existing explicit `X-Expected-Revision`. It calls
`Service.SetShareAccessOnce`, which delegates the actual operation to the
original `SetShareAccess`. Original owner-level ACL, current session scope,
target validation, prior-grant revocation, deny override and CAS are retained.
Callers without a request identity keep the existing CAS behavior.

The inherited actor/product/request record is added in the SAME snapshot as
the original grant/deny and revision update. No second journal, DB, grant
engine or Source is introduced. The selection is
`{action:access,objectId,expectedRevision,targetSHA256,allow}`. `targetSHA256`
is SHA256 of the exact UTF-8 bytes `cloud.object.access.target/v1` followed by
one NUL and the original target account. This is product DATA identity only,
not a new signing message or authority. No plaintext target, file name/body or
credential is added to retained original-operation tombstones. The existing
ACL itself continues to store and enforce the actual target.

The original result retains its exact revision, file version and binding even
after later access changes or content edits. Exact duplicate requests cannot
append another grant or advance revision. Reusing one ID for another target,
decision or action conflicts. Observations are detached copies, including the
boolean decision. For existing objects, ACL result reads require current owner-level object access
and `permissions.manage`; `files.write` cannot substitute. Conversely a manager
does not need `files.write` to recover the ACL operation. Existing file/create
observations still require their own write scope.

The CLI also supports `grant-original OBJECT ACCOUNT viewer|editor EXPIRY
PRIVATE_RECEIPT`, where EXPIRY is `none` or a UTC timestamp with at most
millisecond precision. It checks the same-session `grant-once-v1` capability,
uses the existing private receipt and exclusive claim, and saves UNKNOWN before
the first request. An entered original is only queried by its request ID; its
receipt does not contain the target account or a session credential. The CLI
holder is local to its private receipt path and is not a Web or cross-device
holder.

`grant-observe PRIVATE_RECEIPT` requires neither the plaintext target nor a
new choice of role or expiry. It checks the same current account and
`permissions.manage` session around a GET for the receipt's original request,
then compares the full recorded selection and original grant ID. It does not
modify the receipt, enter a grant, or establish current access; an absent or
different result remains UNKNOWN.

For the mobile owner's compatibility work, the actual CLI receipt format is
`schemaVersion:1`, `kind:"object-grant-mutation"`, `endpoint`, `account`,
`product:"cloud"`, `requestID`, `state`, and `selection`. The selection is
`{action:"grant-create",objectId,expectedRevision:"",targetSHA256,role}`
with `expiresAt` present only when selected. States include PREPARED, UNKNOWN
and COMMITTED; `grantId` is added on confirmed COMMITTED. `targetSHA256` is a
digest, not a recipient account or authorization. An observer needs the same
authenticated account and `permissions.manage`, must compare the exact
selection and original grant ID where present, and must not treat a historical
result as current access or submit a new mutation on UNKNOWN/404. A private
receipt is DATA and is not by itself a mobile or Web holder.

The isolated `TestP04OriginalGrantCLIWebLostReceiptColdHTTP` fixture creates
its receipt through the actual CLI, drops the committed reply, checks both CLI
and Web with a manager session, denies both with a files-write-only session,
reopens the same service state, then revokes the manager session and checks
both deny observation again without changing the receipt. The fixture's PUBLIC
Wallet admission is not a genuine account or holder.

The Web currently has no supplied durable access-creation holder. Its normal
new-grant control is therefore unavailable rather than falling back to an
unrecoverable legacy POST. A user may select an existing original CLI access
receipt for a read-only check: Web verifies the same endpoint, current account,
object, selection, request ID and session scope, then observes only that
original operation. It verifies revision/version/binding for access receipts
and the original grant ID, role and expiry for grant receipts. It does not create or save
a receipt, submit an access change, recover old `/grants` requests, or infer
current access from a historical result. Missing, mismatched, unavailable and
unresolved evidence remains UNKNOWN.

For a matched historical grant, the Web displays its role, expiry and grant ID
alongside the original target digest. The digest is not a verified account;
the display does not say that the grant is still active or that its recipient
currently has access. The same session and selection are checked before and
after observation; losing `permissions.manage` prevents a definite display.

### Web legacy grant compatibility and holder dependency

The existing Web grant form represents `POST /objects/{id}/grants` with a
target, `viewer` or `editor`, and an optional expiry. That operation appends
an independently identified grant. `access-once-v1` is a different operation:
an allow replaces the target's active grants with a viewer grant without an
expiry; a deny replaces them with a denial. Its receipt cannot represent or
recover a legacy editor/expiry grant. The Web receipt observer is read-only,
and the unavailable creation control is not a completed grant workflow.

The service candidate exposes `grant-once-v1` independently of access-once:
`PUT /api/v1/objects/{id}/grant-operations/{requestID}` accepts the legacy
`principal`, `role` and nullable `expiresAt` body. It appends the original grant
and its request record in one snapshot, without a revision precondition, just as
the legacy grant does. The selection binds object, domain-separated target
digest, role and the presence/value of expiry; the record is keyed by the
authenticated actor, product and request ID and contains the original grant ID.
The holder must also bind the endpoint. Both this PUT and the existing
`GET /api/v1/object-operations/{requestID}` require the current Cloud
`permissions.manage` session and normal object owner-level access. A response
is a historical observation, not proof of current access. UNKNOWN, 404 and a
lost response never authorize automatic re-entry. Older schema rollback must
refuse to discard these records. The existing `/grants` POST remains unchanged.
This protocol is a local service candidate; it is not a Web holder or a claim
of deployment.

The actual CLI holder at `client/cloud.mjs` uses a private receipt, exclusive
claim file and durable sync before entering the request. It is not a browser
API. Before Web may enter a grant, its responsible holder owner must supply a
real callable custody interface that durably binds the exact original selection
and ID before dispatch, grants at most one entry across the supported concurrent
callers and restart boundary, and returns the same original for read-only
observation when entry or delivery is uncertain. Its isolation, durability,
lifecycle and recovery limits must be demonstrated for the actual Web host;
browser storage or a page lock alone is not evidence of that holder. A 404,
lost reply, expired session or unavailable holder does not authorize another
submission. The ordinary current authenticated `permissions.manage` session
and original owner-level server check remain necessary: neither a receipt nor
the holder is an authorization grant. No new Auth issuer is presumed necessary
unless the actual holder's contract requires one.

An original COMMITTED allow is a historical result, not a live access grant.
The CLI explicitly returns `currentAccess: NOT_ASSERTED`. Reading an old allow
after a later deny cannot regrant access. The recipient's next actual download
must pass the normal current ACL again. Revocation and denial survive restart.

The original snapshot UNKNOWN fence is unchanged: uncertain publication never
becomes COMMITTED until the existing `ReconcileObjectCommit` observes and syncs
that same original state. No second ACL mutation occurs during reconciliation.
While that snapshot is UNKNOWN, authorized share-management listings return
503 with `outcome: UNKNOWN` instead of showing a definite grant or link state.
When the pending original is an ACL grant, revoke or set, shared reads whose
authorization depends on that object or an ancestor also return UNKNOWN;
same-product listings and audit reads for nonowners cannot claim a complete
result while access is unresolved. The file owner and reads of unrelated
objects owned by their caller remain available. Normal object routes still
deny objects belonging to a different product. Cold start retains the same restriction until the original snapshot
is reconciled. This conservative fence may temporarily delay otherwise
unrelated shared listings in the same product.
The product scope remains mandatory, and after reconciliation the normal
current product and ACL checks apply again. A historical original-operation
observation does not itself grant access or establish the current ACL.
This candidate adds optional selection fields; snapshots containing them must
stay paired with the matching binary. No existing user/public state is migrated
or rolled back by this source/QA work.

Targeted new lifecycle entry in the actual prepared normal module:

```sh
go test -race -count=1 -timeout=120s -tags 'cloud_auth_v2 cloud_http_v5' \
  -run '^TestP04OriginalAccess' ./internal/cloud
```

The integration uses the original host, disk and HTTP router with independent
CLI processes. Both actual allow/deny responses are dropped after commit;
two cold opens recover only the original results. Manager-only recovery,
write-scope refusal, wrong account/endpoint/decision preservation, denied
recipient reads after observing the old allow, later content versions and
concurrent exact requests are checked. Directory-sync failure separately keeps
UNKNOWN through cold open until original reconciliation. Positive Wallet
admission is an explicit PUBLIC test fixture, not genuine Wallet/Source/Root,
installed product or public deployment acceptance.


### Original share-link access request (service and CLI candidate)

The viewer CLI accepts `share-request-original OBJECT PRIVATE_CAPABILITY PRIVATE_RECEIPT`
then `share-request-observe PRIVATE_RECEIPT`. The private capability is an owned,
mode-0600 JSON file containing `schemaVersion:1`, the exact API `endpoint`,
`objectID`, and the actual shared `token`. It must be delivered by the link's
real holder; it is not generated by this command. Keep it private. The receipt
stores only its selection fingerprint, account, endpoint and original request
ID; it contains no token. The existing private receipt and exclusive enter claim
are synced before the sole PUT. UNKNOWN, a missing response or 404 permits only
GET of the same ID. Current `files.read` and the same authenticated account are
required for both entry and observation.

`PUT` and `GET /api/v1/share-request-operations/{request}` use the authenticated
actor/product/request ledger. Under the same service lock the PUT validates the
actual token, object, product, link role, current expiry and revocation before
saving the pending request and ledger in the same original snapshot. It does
not grant access. GET is a historical observation scoped to the original actor,
not proof of current link validity or current access. An unresolved journal
remains UNKNOWN across restart until normal original reconciliation. The Web
button remains unavailable because this CLI file holder is not a browser holder.
These are candidate sources, not a claim of production deployment. New entries use the pre-existing `grantId` storage slot within the distinct
`share.request/v1` fingerprint namespace for the access-request ID; it is not a
grant. Readback also accepts the first candidate’s `accessRequestId` field and
returns UNKNOWN for conflicting dual values. This helps a particular prior
reader retain the value but does not isolate an already-running old writer;
old-writer exclusion still needs real deployment evidence.
