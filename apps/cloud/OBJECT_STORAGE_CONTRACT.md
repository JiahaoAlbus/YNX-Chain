# YNX Cloud object-storage contract

Status: implemented and tested for the bounded local filesystem adapter. This is not a claim of replicated durability, KMS-backed keys, malware scanning, public cloud availability, or production cloud readiness.

## Write contract

- A logical object write is accepted only after strict JSON decoding, ownership and scope checks, an 8 MiB product bound, quota reservation, MIME/extension validation, and scanner acceptance.
- The service hashes decoded bytes with SHA-256. New blobs are addressed inside an opaque `SHA-256(product, owner)` storage namespace and then by the lowercase 64-hex content digest. Request names, product names, account addresses, and user paths never become filesystem paths.
- Same-name siblings are retained as distinct object IDs. No create, upload, autosave, version restore, or conflict recovery silently overwrites another object.
- Object metadata, immutable version metadata, quota state, and the hash-chained audit event are persisted atomically through a new state snapshot. A failed persistence step restores the previous in-memory state.
- Duplicate content may share one content-addressed blob only within the same owner and product boundary. Cloud and Docs, or two owners, never share a physical reference merely because plaintext hashes match. Permanent deletion removes logical references first, computes remaining `hash + providerRef` references, and calls the provider delete contract only for the final scoped reference. Local deletion verifies the bounded path and hash before removal. Remote writes and direct-upload plans bind the opaque scope; remote deletion binds the expected SHA-256.
- Artifact retention is enforced before logical deletion: legal holds never auto-expire, ephemeral artifacts require a future expiry at creation, and active standard/ephemeral retention timestamps block deletion until the recorded UTC instant. Expiry makes an owner-authorized deletion eligible; it never triggers silent automatic erasure.
- A provider deletion failure retains a redacted owner-visible deletion record and never reports physical erasure before provider success. Only a durably queued, not-yet-entered deletion or a provider-confirmed no-transfer result is eligible for authenticated retry; an entered deletion with an unknown result remains query-only. Completed local deletion proves removal from this adapter only, not media sanitization by a production provider.
- New permanent deletions bind each unshared original object ID, exact provider reference and hash to a pending deletion in the same snapshot as logical removal. A journal UNKNOWN must be reconciled before the owner can read or enter that original deletion. The owner sees the original ID and hash but not the provider reference. Existing pending records retain their prior contract; an older deletion with no surviving original record cannot be reconstructed from its hash or inferred to have run. No recovery step invents a record, and entered provider UNKNOWN is never retried. A provider UNKNOWN conservatively prevents new writes at that content hash, including multipart and version writes, until actual original provider evidence resolves it. Existing readers and unrelated hashes remain available. This source is not evidence of old-writer isolation or a deployed provider contract; older writers must not mutate snapshots containing the new binding.

## Read contract

- Every object, version, share-preview, download, and restore read loads the referenced digest, enforces the configured size bound, recomputes SHA-256, and rejects a mismatch.
- The API returns `X-Content-SHA256` for verified content. A missing blob, non-regular file, symlink, invalid digest, oversize body, hash mismatch, wrong owner, revoked/expired grant, or revoked/expired link fails closed.
- Reads do not retry corrupted data. Adapter/network retry is permitted only for a transport failure before a verified response and must remain bounded and idempotent.
- Client-facing multipart part and upload responses omit the internal provider `ref`; version responses omit `blobPath`; storage-transition responses omit `ref` and `resultRef`. Their internal snapshot values remain available to the original read, completion, transition, and restore paths. Other existing fields, including provider evidence, retain their existing contract.
- When an original star update's snapshot publication is UNKNOWN, the affected object's metadata, matching lists, visible audit and owner export remain UNKNOWN until that same journal is reconciled. Confirmed sharing permissions remain intact; unrelated objects, products and list selections remain available when their independence is established by the original state.

## Original multipart provider outcome

- For an original multipart part, Cloud durably records the selected operation before dispatch. Authenticated observation may return `outcome: UNKNOWN` with `cloudRecord: INTENT_RECORDED` and the same selected part. This states only that the Cloud intent is durable; it does not establish provider admission, completion, or non-execution. A missing record or an unresolved snapshot remains UNKNOWN without this field.
- The current local and remote `Put` contracts do not pass a provider-visible original request ID or expose original-operation readback. A matching content-addressed blob can predate the request and is not evidence of that request's outcome. The current Cloud adapter therefore cannot reconcile provider-entry UNKNOWN by checking for matching bytes, nor does it resend the part. This states the available adapter contract, not the capabilities of any uninspected external provider.
- A provider owner would need to supply a real, authenticated original-operation identity and read-only outcome contract bound to the same provider, owner/product scope, selected part and bytes, plus authoritative outcome and durability semantics. Cloud must verify that contract before using it to resolve UNKNOWN. Existing unresolved records lack a provider-visible original ID and must not be retroactively assigned one.

## Versioned storage lifecycle

- Every immutable file/document version carries a control-plane storage class (`hot`, `cold`, or `archive`), monotonically increasing class version, read mode, and optional transition timestamp. The object summary mirrors only its current immutable version; historical versions keep independent lifecycle truth.
- A lifecycle request requires the exact Wallet account, Product Session product, product-specific write scope, owned object, current immutable version, SHA-256, provider ref, source class and target class. Cloud and Docs sessions are not interchangeable even for the same Wallet account.
- The provider adapter must bind the transition ID, opaque owner+product scope, original provider ref, digest, source class, target class and whether isolation is required. A mismatched or incomplete response is failure, not partial success. Provider evidence and `asOf` are mandatory for completion.
- When another logical version or active upload shares the same physical ref and digest, changing one version's class requires copy-on-write. The provider must return a distinct verified ref before the requested version changes class. While a transition is pending or its result is unresolved, local writes and provider deletion for the same digest are refused; independent digests remain available.
- Archive is fail closed. `Content` returns `restore-required` and does not silently read from the old ref until a provider-bound transition restores an immediate-read class.
- A transition starts as persistent `pending` and becomes `completed` only after a bound provider result and atomic metadata save. A provider error, lost or mismatched result, interruption, or legacy `pending`/`failed` record does not establish whether the provider entered. Keep the original record as UNKNOWN: neither the worker nor the authenticated retry route resubmits it, and unresolved records block permanent deletion and product-account erasure. The current adapter supplies no original-operation query or proof of non-entry. A missing or nil provider, or a request canceled before admission, is rejected before a transition is recorded.
- If the original lifecycle snapshot publication is UNKNOWN, affected transition, audit and owner-export observations fail closed. For an uncertain completion, the affected object's metadata, versions, content and lists that could expose it also fail closed until the same snapshot journal is reconciled. An unrelated object or product remains readable when the original journal identifies it as independent. Snapshot reconciliation does not retry or establish a provider operation's result.
- Schema-v7 migration does not manufacture provider transitions or durability evidence. Legacy immutable versions normalize to bounded direct-read `hot` compatibility; legacy metadata-only records remain without lifecycle state. Production lifecycle claims require provider-native tests for idempotency, restore latency, cache invalidation, replication/erasure coding, region placement, billing and exit migration.

## Quota, timeout, retry, and duplicate rules

- Immutable-version usage is deduplicated within each owner and product boundary. Equal content in Cloud and Docs is charged independently because it is physically isolated. The configured 64 MiB local limit applies to the owner's total across products. `usedBytes` reports only the authenticated product, so `limitBytes - usedBytes` is not a promise of remaining write capacity. A write that would exceed the account-wide limit is rejected before metadata commit.
- `GET /api/v1/quota` requires the authenticated product's read scope (`files.read` for Cloud or `documents.read` for Docs). If a snapshot outcome is unresolved, it returns 503 rather than a definite usage value; the legacy Go quota method returns negative sentinel values.
- HTTP bodies, provider responses, scanner reads, and backup files are bounded. Remote Wallet/AI/scanner calls use configured client timeouts; no unavailable dependency is replaced with canned success.
- Clients may retry idempotent reads. Create retries must use the returned object ID or an application idempotency key at the orchestration boundary; blind duplicate create is intentionally visible as another object.
- Offline upload queue entries have stable local IDs and are deleted only after a successful server write. The first failure pauses the queue for explicit retry.

## Backup and restore

- `ynx-cloudd -backup <new-dir>` creates `ynx-cloud-recovery/v1` with exact relative paths, byte sizes, SHA-256 digests, and mode 0600/0700.
- `ynx-cloudd -restore <backup-dir> -data <new-dir>` accepts only a new destination and verifies the entire manifest before atomic placement.
- Restore rejects unknown fields, manifest/version mismatch, duplicate paths, traversal, symlinks, non-regular files, missing/extra files, oversize files, size mismatch, and hash mismatch.
- `apps/cloud/scripts/smoke.sh` proves a Cloud/Docs transaction set, backup, restore, and byte-identical state round trip. `internal/cloud/recovery.go` tests tamper rejection.

## Production adapter requirements

An operator may replace the bounded filesystem adapter only with an adapter that preserves this contract and adds: multi-zone replication, explicit durability target, authenticated encryption with owner-controlled KMS, malware scanning and quarantine, object-lock/retention policy, transactional metadata, bounded retries with jitter, backup restore drills, metrics, and audited credential rotation. Until that adapter and its remote drills exist, `deployedStaging`, `deployedPublic`, and production-cloud claims remain false.

## Presigned direct upload

Only the remote adapter implements direct upload. The control plane requests a short-lived PUT plan over its authenticated provider channel, rejects non-HTTPS destinations except loopback tests, rejects credential-bearing response headers, and never persists the signed URL. The returned URL origin must exactly equal operator-configured `YNX_DIRECT_UPLOAD_ORIGIN`; the same exact origin is the only additional Web CSP `connect-src`. Missing, path-bearing, or mismatched origins fail closed. The client uploads directly, then asks Cloud to complete. Completion requires the provider to bind exact ref, SHA-256, bytes, and `scanStatus: accepted`; only then are authoritative object/version metadata and quota committed. Expired, mismatched, unavailable, unscanned, or local-adapter flows fail closed. API maximum is 5 GiB; the current Web client deliberately limits in-memory SHA-256 preparation to 64 MiB.


`multipart-complete-bound-v1` is a candidate exact-part completion contract.
The original part ID is recorded with the current slot in the same snapshot as
its committed part operation. Bound completion compares that current ID and its
part hash/size against each actor-bound operation under the original service
lock before recording entry; prior or legacy-unbound slots fail closed. The
legacy numeric-only route is unchanged. Rollback to a schema unable to retain an
active original-part ID refuses rather than discarding it; a nonparticipating
old writer remains an external isolation risk. No provider outcome is inferred
from these local bindings.
