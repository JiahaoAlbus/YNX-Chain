# Original link capability custody and recovery

The normal original flow first persists a random 256-bit capability in a new
owned0600 file inside a private directory. Only SHA256 of that exact capability
is sent to the server. Server state, original-operation records, create/cancel
responses and telemetry never receive or retain the plaintext secret. The
server cannot reconstruct it. Losing local custody cannot be repaired by
creating a second link or secret under the old operation.

Commands are `link-prepare-original OBJECT ISO_EXPIRY NEW_PRIVATE_CUSTODY`,
`link-create-original OBJECT ISO_EXPIRY PRIVATE_CUSTODY`,
`link-reconcile-original PRIVATE_CUSTODY` and
`link-cancel-original PRIVATE_CUSTODY`. Preparation reads the current original
session and file, stores account/product/endpoint, selected revision/version/
dual binding, fixed expiry, stable request ID and secret; it makes no grant.
Creation fsyncs an enter claim and UNKNOWN before its sole POST. Surviving
claims, process death,404 and lost ACK all recover through the same original
GET only. Account, endpoint or expiry changes refuse without replacing custody.

Normal server routes are
`POST /api/v1/objects/{id}/links/original/{request}` and the same path plus
`/cancel`. Both require the current normal Cloud session, permissions.manage,
owner-level object permission and explicit original X-Expected-Revision. The
body contains only tokenSHA256, viewer role and expiry. Create uses current CAS;
cancel may retire an older original while keeping current owner authorization.
Actual callees are `CreateLinkOnce` and `CancelOriginalLink`.

Link metadata, token digest and original request/result publish in the SAME
inherited snapshot/UNKNOWN commit fence. Exact duplicates keep the same link
ID/expiry and never undo revocation. Reusing a digest already held by an issued,
revoked or cancelled new-protocol original is rejected. Legacy route shapes
and existing private capabilities remain usable. While the shared snapshot's
original commit outcome is UNKNOWN, anonymous link metadata and content reads
return 503 with `outcome: UNKNOWN`; they do not claim that a link is active or
revoked until the original commit has been reconciled.

Cancellation fences the same original nonce in the authoritative snapshot. If
create has not arrived, a CANCELLED tombstone rejects a later create. If already
issued, the existing link is revoked in place. Durable client enter/cancel
claims prevent concurrent/stale local submissions or cancellation replay. A
late create response cannot overwrite a durably entered or confirmed cancellation. A
lost cancel ACK is resolved by GET, never another create or cancel POST.
UNKNOWN/404 stays UNKNOWN. The inherited same-commit reconciliation must finish
before an uncertain snapshot is promoted. Cancellation is not claimed complete
merely because a transport timed out or the link is currently undiscovered.

Only confirmed COMMITTED custody may be used by `link-download`. Pending,
cancelled, revoked, expired and unavailable originals are blocked locally; the
normal anonymous server route also rechecks revocation/expiry. Download still
pins original version and independently verifies both digests. Already copied
capabilities and bytes cannot be recalled by deleting a local file; actual
server revocation is mandatory. Observing a revoked original does not renew it.
Legacy capability files have no original-operation custody and are preserved,
not silently upgraded or assigned a fabricated request.

This adds candidate-only optional snapshot fields. New snapshots must remain
paired with their matching binary; no existing user/public snapshot is upgraded.
Normal QA runs only this new lifecycle with original private-host/disk/HTTP and
separate CLI processes, including lost create/cancel ACKs and cold starts:

```sh
go test -race -count=1 -timeout=120s -tags 'cloud_auth_v2 cloud_http_v5' \
  -run '^TestP04OriginalLink' ./internal/cloud
```

Positive identities use an explicit PUBLIC Wallet verifier through the original
session entry. They are not genuine Wallet/Source/Root admission or installed/
public acceptance. No new account, signature, fee or funds operation is used.
