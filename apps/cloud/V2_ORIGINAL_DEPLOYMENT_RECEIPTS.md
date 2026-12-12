# Durable original V2 deployment recovery

The existing `deployment-workflow.mjs` now accepts the original
`CloudDeploymentV2Client` as well as the legacy client. It does not install a
provider, acquire a signer or create another IDE outbox. The original IDE keeps
its own approval, E11 partials and durable operation. The optional private CLI
receipt retains only the same request, endpoint, exact full manifest DTO and
bindings, slot precondition and rollback target.

`submitDeploymentReceipt(client, prepared, file, {signal})` creates one private
receipt exclusively and synchronizes UNKNOWN before invoking the original
client. V2 uses `submitOriginalE11` with the final result already retained by
the original caller; it never signs, recaptures a Member or falls back to a JS
POST. Every existing file, including PREPARED, is query-only. A new client with
no in-memory E11 result can therefore reconcile an entered operation without
acquiring Native again. An unavailable transport or a later 404 does not rearm
the file or manufacture a new request.

V2 terminal observations also preserve a private immutable `.terminal` record
beside the receipt. A late running response cannot overwrite or return over a
confirmed terminal observation; conflicting results return UNKNOWN and retain
the original. A surviving terminal record remains query-only if the primary
file is missing. Keep both files together. This is recovery DATA, never cached
authorization: each recovery still queries the normal service, and a 403 or
unavailable source cannot return the cached terminal result as success.

`recoverDeploymentReceipt(client, originalSelection, file, {signal})` adopts an
already selected operation from an existing original record and immediately
queries the normal service. It only creates UNKNOWN recovery DATA, never a
deployment. Existing files must match the exact selection. A 404 retains the
same UNKNOWN record; recovery never signs or submits. The normal service still
independently authorizes the caller and full original scope.

V1 files stay V1 and are not upgraded into V2 by a new client. V2 files use
`cloud-original-deployment-receipt/2` and require the V2 client. Different
endpoints, versions, fullRefs/epochs, byte bindings or slot selections refuse.
JSON object key order can differ between original Go/Node records without
changing the selection; values, types, array order and exact bindings stay fixed.
V2 observed metadata is compact: logs and duplicate manifests stay in the
original service and are not repeated in the bounded 32 KiB receipt. Ordinary
V1 snapshots remain compatible; an oversized V1 response also stores compact
observation metadata instead of creating an unreadable recovery file. The full
normal response still returns to the caller. No signature, raw Member,
canonical payload bytes, token or Source handle is persisted here.

Files and their immediate directories must be private and owned by the caller;
symlinked/shared parents, symlinked or changed files and nonregular files
refuse. Cancellation before entry creates no file or foreign request. Keep the
original receipt across UNKNOWN and endpoint/account changes.

The existing same-process entry now supports both client versions:

```
runDeploymentCommand(client, [command, privateReceipt], {signal})
```

Commands `status`, `reconcile`, `runtime`, `logs`, `usage-records` and `inspect`
query the same original. `usage` explicitly requests a new original meter
sample. Two additional commands are strictly read-only:

```
bill-original PRIVATE_RECEIPT UTC_DAY
native-intent-original V2_PRIVATE_RECEIPT UTC_DAY PRODUCT_ID SOURCE_ORDER
```

The latter requires the exact original Cloud bill reference. These paths do
not prepare an invoice, quote, reserve, confirm or pay; an invoice or amount
does not prove settlement. Revocation is checked by the normal service, and a
403 cannot return cached receipt data as success or rewrite the original.

Verification separates the normal read/receipt flow from protected Native
admission. The new normal-service/independent-CLI test uses explicit PUBLIC
original-record, pricing and Source fixtures, cold recovery and revocation,
with zero POST/execute/invoice creation during the consumer flow. The Native
unavailable case reuses the exact frozen SDK49 package as a QA dependency and
checks that a real factory entry failure is not a missing-module diagnosis.
This is not a promotion of that package into the CURRENT SDK or a claim of
registered Root, real approval, signed business success or public deployment.
The sole SDK owner is separately repairing the current production dependency
closure; `ERR_MODULE_NOT_FOUND` remains a package CODE failure, not evidence
that Root material is missing.
