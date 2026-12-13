# Scoped proof service owner handoff

This is an undeployed, bounded service entry for an **already approved** single
HTTPS origin. It creates no route grant, certificate, domain, device authority,
production service or public listener. No such real inputs are bundled here.
The existing normal static handler remains available and unchanged.

The service owner receives only `scopeID` and `expiresAtUTC` from its existing
authenticated, approved operational handoff. The ID is the original signed
`NetworkMeasurementScope.scopeID`, canonical lowercase UUID. Supported client
purposes are Tor `single-https-get` and Nym `nym-runtime-proof`; purpose remains
validated by Browser/issuer/OS, not supplied to or inferred by this site. Do not
give the site device, grant, review, profile, endpoint or credential material.

The admitted request is exactly `GET /ynx-route-probe/<scopeID>/proof`, with no
query, fragment, body, credentials, range or fallback. Both clients consume:

- Status 200, `application/octet-stream`, content length 26.
- Exact UTF-8 bytes `YNX normal route proof v1\n` (the final newline is one byte).
- SHA-256 `c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a`.
- No redirect, compression, conditional/partial response or caching.

Provision an owner-only canonical state directory (0700) and a separate private
receipt directory (0700). The admission file is a single-link ordinary file,
0600, at most 1024 bytes, containing **exactly** these two fields:

```json
{"scopeID":"<original lowercase scope UUID>","expiresAtUTC":"<approved UTC ISO date with milliseconds>"}
```

The deadline must already be approved and still future, at most 120 seconds from
service start. It is never renewed. Wall and monotonic clocks both enforce it.
Each process handles one admission. An unavailable state directory or uncertain
write denies the response; it does not retry. The response is durably consumed
before preparing its bytes. Lost responses therefore need a separately approved
new measurement, never automatic replay of the same ID.

Run only on the original service owner's machine under its existing OS/service
permissions, substituting its approved public origin and owned paths:

```sh
node scoped-proof-server.mjs --serve-scoped-loopback \
  --origin https://APPROVED_PROOF_DNS_NAME \
  --response-sha256 c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a \
  --port OWNER_SELECTED_LOOPBACK_PORT --admission /ABS/PRIVATE/admission.json \
  --state-directory /ABS/PRIVATE/consumed --receipt /ABS/PRIVATE/receipts/new.json
```

Deploy the four adjacent `.mjs` files (`scoped-proof-server`, `scoped-proof-site`,
`normal-proof-server`, `normal-proof-site`) as one reviewed read-only unit. Node
22 or newer provides the standard Fetch APIs used here; there are no npm
dependencies. The listener always binds 127.0.0.1, never a public interface.
The CLI prints only bounded counters/PID/port and writes an exclusive final
receipt. No request URL, scope UUID, headers, source IP, body or identity is logged.

`scoped-proof-location.nginx.conf` is an **inactive template**, requiring all
placeholders to be replaced by the original owner. Its dedicated existing HTTPS
virtual host must use the owner's existing approved public CA chain/private key
through the owner's established certificate renewal mechanism. This code neither
reads that key nor changes trust. No ACME registration, certificate creation,
DNS change or public activation is authorized by this handoff. The owner must
review the resulting configuration, run its normal syntax/configuration checks,
and confirm it does not inherit CDN/WAF redirects, retries, challenge pages,
compression or caching. Nginx is not installed or executed by the local tests.

Revoke by stopping the original scoped service (`SIGTERM`/`SIGINT` or its own
supervisor stop). It marks local revocation and writes the same durable hash-only
tombstone **before** awaiting listener close. Deadline expiry does the same and
exits the CLI. Confirm its final receipt and original process wait. In-flight
response bytes cannot be recalled; client/OS grant revocation remains separately
mandatory and this site never substitutes for it.

Restart recovery preserves the consumed directory. A used/revoked ID remains
denied even after process restart. No auto-restart may extend an old deadline or
erase/rearm a scope. After a crash or uncertain receipt, the owner must treat the
attempt as unknown and use its existing approval workflow for a new ID. Store
only the hash tombstone and final bounded receipt; no raw request is retained.
Do not automatically delete tombstones: deletion requires the original owner's
assurance that the corresponding ID cannot be reissued/replayed. Admission files
may be retired through that owner's existing retention policy after closure.

Facility self-check is a different, independently provisioned UUID, never the
real Tor/Nym measurement ID (a GET consumes it). The existing normal-TLS verifier
can bind that independent self-check via `--self-check-scope-id UUID`; this flag
does not register or authorize it. Use the fixed origin/hash and a fresh receipt:

```sh
node normal-proof-verify.mjs --execute --origin https://APPROVED_PROOF_DNS_NAME \
  --response-sha256 c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a \
  --self-check-scope-id INDEPENDENT_SELF_CHECK_UUID --receipt /ABS/PRIVATE/health.json
```

This verifier uses normal platform TLS/hostname validation, one socket, no
redirect/retry, 20-second timeout, 4096-byte bound and no TLS override. It is a
**direct origin health check**, not a Nym/Tor traversal. Execute on the original
owner's approved facility only; no remote request was run during development.
`responsesPrepared` means handler preparation, `responsesFinished` means Node
finished writing to its transport, and neither proves client delivery. Only the
actual protected client can produce its own TLS/body and route observations.

Local regression (actual HTTP loopback and real short-lived CLI, no public TLS):

```sh
node --test apps/browser/privacy-routing/nym/scoped-proof-site.test.mjs \
  apps/browser/privacy-routing/nym/normal-proof-server.test.mjs \
  apps/browser/privacy-routing/nym/normal-proof-verify.test.mjs
```

Still required: the original approved hosting owner and deploy rights, approved
single origin with genuine certificate/renewal, actual approved scope ID/deadline,
authenticated owner-to-owner delivery of only those two fields, and actual remote
health plus protected client measurements. Local loopback is not exit success.
