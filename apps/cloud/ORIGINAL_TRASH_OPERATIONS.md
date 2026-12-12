# Original reversible trash and restore

The independent CLI uses the existing normal trash/restore/listing APIs through
`trash-original OBJECT EXPECTED_REVISION PRIVATE_RECEIPT`,
`restore-trash-original OBJECT EXPECTED_REVISION PRIVATE_RECEIPT`, `trash-list`
and readonly `deletions`. These commands do not perform permanent deletion,
retry a physical deletion job or remove stored versions/bytes.

`Service.SetTrashOnce` delegates to the original SetTrash path with current
editor-level ACL and explicit CAS. Original actor/product/request selection
and immutable result publish in the SAME authoritative snapshot as the flag
change. Both normal legacy and new callers now advance metadata revision so
a trash/restore cycle cannot leave an older content CAS apparently current.
Content version does not advance. Definite publication failure restores the
original snapshot; uncertain publication keeps the inherited UNKNOWN fence.

Normal POST `.../objects/{id}/trash` or `.../restore` accepts an optional
Idempotency-Key with an explicit X-Expected-Revision. Old non-original callers
retain the existing reversible operation. The new CLI pins account/product,
endpoint, object, action, revision and original version/binding, fsyncs UNKNOWN
before dispatch and subsequently performs only GET of the SAME original
operation. It never repeats a trash merely because the current object was
restored, nor replays a restore after later edits. Original results are marked
`currentTrashState: NOT_ASSERTED`; use current object metadata/listing to view
the present state. Restoring trash does not revive an independently revoked
capability or discard versions created before trash.

Before any new original trash write, the CLI checks the authenticated normal
session response advertises `trash-once-v1`. Missing support refuses before
creating a receipt or sending a mutation, protecting older servers that would
otherwise ignore the new idempotency header. This header is wire discovery
DATA only: it does not grant a session, Source, ACL or deployment authority.
Entered originals still query only; a missing record/unsupported old runtime
cannot authorize a new write. Pair candidate snapshots with their matching
binary; no existing user/public snapshot is upgraded in this source/QA work.

New lifecycle verification uses actual normal host/disk/HTTP and independent
CLI processes, lost trash and restore ACKs, two cold opens, history downloads,
retained revoked sharing and an old-protocol refusal control. Additional
targeted checks cover legacy revision fencing, wrong actor/action, cancellation
and after-rename directory-sync UNKNOWN through original commit reconciliation.
Positive identities are explicitly PUBLIC Wallet fixtures, not genuine
Wallet/Source/Root or installed/public acceptance.

```sh
go test -race -count=1 -timeout=120s -tags 'cloud_auth_v2 cloud_http_v5' \
  -run '^TestP04OriginalTrash' ./internal/cloud
```
