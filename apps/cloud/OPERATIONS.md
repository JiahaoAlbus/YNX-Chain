# YNX Cloud and Docs operations

## Local service

```sh
YNX_WALLET_VERIFY_URL=https://wallet-auth.example.invalid \
YNX_WALLET_VERIFY_TOKEN=operator-secret \
go run ./apps/cloud/cmd/ynx-cloudd -addr 127.0.0.1:8092 -data /absolute/operator/data
```

The service refuses to manufacture sessions when the central verifier is absent. `-dev-wallet` is accepted only on loopback and exists solely for canonical protocol tests. Never expose it on a remote listener.

Health is `GET /health`. It reports bounded local durability honestly. Cloud UI is `/cloud/`, Docs UI is `/docs/`, and the shared audited API is `/api/v1/`. The products keep separate Wallet product/client/bundle/callback bindings and sessions.

Use authenticated `/api/v1/ready` for traffic admission, `/api/v1/metrics` for persistent RED/saturation/alert state, and `/api/v1/traces` for the bounded 200-request diagnostic window. All require an `audit.read` product session. If readiness reports telemetry persistence false, stop admitting traffic, preserve `telemetry.json` for diagnosis, verify storage permissions/capacity, and restore only from verified recovery evidence. Do not treat public liveness as provider readiness. Alert definitions and operator actions are versioned under `observability/`; delivery is not configured and must not be described as paging.

Run `npm --prefix apps/cloud run security` before any artifact handoff. A failure in vet, secret/placeholder scanning, script allowlist, lock/SBOM coverage, material digest, provenance, or artifact hash/archive inspection blocks release. Regeneration requires an exact reviewed source commit and must use `generate-security-artifacts.mjs`; never edit hashes or provenance claims to make the gate pass. The current provenance explicitly covers a recovered debug-signed local APK and is not production attestation.

## User-exit mode

Before planned service cessation, announce the export deadline through the approved support/status channels, create and verify a recovery backup, retain object-provider read/delete credentials, and start the same release with `-user-exit-mode`. Public and restricted health report `mode: user-exit`.

This mode still permits canonical Wallet authentication, listing, read/download, quota, usage, audit, portable export, logout, grant/link revocation, upload/AI cancellation, trash, permanent deletion, dedicated-scope product-account erasure, receipt lookup, and pending provider-deletion retry. It rejects new uploads, document edits, restores, stars, shares, access decisions, comments, presence writes, and AI jobs with HTTP 423 plus `X-YNX-Service-Mode: user-exit`. Retention windows and legal holds continue to block erasure; operators must not bypass them. Keep the service and provider online until the announced exit window closes, monitor export/deletion failures, and retain the verified backup according to the disclosed policy. This is a controlled user exit path, not proof that public cessation has occurred.

## Backup drill

Stop writers or take a filesystem snapshot, then run:

```sh
go run ./apps/cloud/cmd/ynx-cloudd -data /absolute/operator/data -backup /absolute/new-backup
go run ./apps/cloud/cmd/ynx-cloudd -data /absolute/new-restore -restore /absolute/new-backup
```

Start the service on the new restore directory, verify `/health`, sign in through the canonical Wallet flow, download known objects, compare `X-Content-SHA256`, inspect quota and audit, then switch traffic. Keep the previous directory read-only until the rollback window closes.

## Failure boundaries

- Wallet verifier unavailable: no new session; existing unexpired sessions remain bounded to their exact grants.
- AI provider unavailable, 429, timeout, empty, cancel, or interruption: job records an honest failure; source content and permissions remain unchanged.
- Scanner unavailable/rejects: upload fails; no metadata commit.
- File creation retains its selected bytes, and the scanner receives a separate
  bounded copy. A synchronous scanner change to that copy is rejected before
  publication; the scanner's own rejection remains the first error. Scanners
  must finish using their supplied buffer before returning. The extra copies
  increase peak memory for bounded uploads; this is not a large-file capacity
  benchmark or a provider-side scan guarantee.
- Multipart part and completion calls reject a nil or already canceled context
  and check cancellation again after waiting for the service lock, before
  entering their storage or snapshot work. Cancellation after an operation has
  entered does not prove that its effect was absent; retain the original
  operation and reconcile UNKNOWN under the existing contract.
- State or blob hash mismatch: service fails closed; restore the last verified backup into a new directory.
- Quota exceeded: upload/save fails before commit; user may delete or export data.
- Physical deletion pending: inspect the owner-visible deletion record, restore provider health/credentials, invoke the authenticated retry endpoint, and retain the audit event. Do not tell the user that bytes were erased until status is `completed`; provider media-sanitization evidence remains a separate requirement.
- Product-account erasure: require a fresh canonical session containing only the scopes needed to export and `data.delete`; verify the portable export first if requested; require the exact product-bound confirmation. A 200 receipt proves known provider attempts completed, while 202 proves only logical erasure and retains restricted owner authorization until retry completes. The hashed receipt deliberately remains; opaque nonce digests expire under the security policy. External backups, replicas, and provider sanitization require separate evidence.
- Retention: ephemeral artifacts require a future `retentionEndsAt`; legal holds cannot declare automatic expiry; any active retention timestamp blocks permanent deletion until the exact UTC time. Trash and export remain available during retention.
- Direct upload unavailable/CSP blocked: set `YNX_DIRECT_UPLOAD_ORIGIN` to the exact trusted scheme and host used in Provider signed URLs (no path/query), restart, inspect restricted health, and verify the returned plan origin. Never use a wildcard CSP or place Provider credentials in client upload headers.
- Storage lifecycle failure: missing provider capability or pre-admission cancellation creates no transition. If provider entry may have occurred, preserve the original pending/failed record as UNKNOWN; do not resubmit it or infer non-entry from a transport failure, cancellation, or response mismatch. The current provider adapter has no original-operation readback or non-entry proof. Keep the object and transition evidence; unresolved records block permanent deletion and product-account erasure. An archive version remains `restore-required` until a bound provider result establishes an immediate-read class.
- Schema migration: stop writers, take a verified recovery backup, start the new binary once, retain the exact versioned migration backup, inspect restricted health for schema 7, verify `/api/v1/usage` does not invent unobserved historical traffic or storage time, verify the erasure receipt map starts empty for v5 input, verify v6 versions normalize to bounded `hot`/`immediate` compatibility without invented provider evidence, verify metadata-only legacy objects remain without lifecycle state, and run smoke. For rollback, stop writers and use `-rollback-state-v1` with a new destination; never replace current state in place. Validate the rollback with the previous binary before cutover.
- Conflict: Docs returns 409 with current version/content; user chooses keep-local-as-new-document or use-server.

There is no replicated object store, KMS, antivirus service, public TLS deployment, production signer, store account, or central registry approval in this branch.
