# IDE original deployment integration: owner handoff

This describes the current Cloud source, not an admission or an installed
release. It contains field names and callable interfaces only. Private config,
connections, credentials, proofs, E11 Member and original receipts stay with
their actual owners; do not put values in this document or test evidence.

## Inputs selected by the normal Cloud process

`apps/cloud/cmd/ynx-cloudd/main.go` accepts both
`-ide-auth-source-config` and `-ide-deployment-config`; the former requires the
latter and cannot replace an already supplied in-process original owner. The
files are absolute canonical paths, in an effective-user-owned `0700` directory,
with a regular, single-link effective-user-owned `0600` file; symlink and changed
inode/content observations fail closed. They are not command-line credentials.
The deployment-config parser requires every field exactly once:

- `catalog`: `connectionUrl`, `maxOpen`, `maxIdle`, `connectTimeoutSeconds`,
  `maxIdleSeconds`, `maxLifetimeSeconds`.
- `runtime`: `binary`, `socket`, `storageRoot`, `resourceId`,
  `targetEnvironment`, `imageDigest`, `serverOrigin`, `runtimeOrigin`,
  `httpPort`, `maxSeconds`.

The Source file parser requires `version` equal to
`YNX-IDE-AUTH-SOURCE-STARTUP/v1`, `authPostgres` with the same six catalog
fields, and `source.release` plus `source.verifier.node` file pins (each
`path`, `bytes`, `sha256`), `source.verifier.sdkRoot`, and
`source.verifier.sdkFiles` (a bounded list of relative file pins). This is a
schema, not permission to synthesize a release or inventory. Connection URLs
can contain secrets and must never be returned in handoffs. Auth connection
requires the original existing Postgres, explicit port and `sslmode=verify-full`;
constructors additionally validate their original requirements.

The actual original source must implement `developerauthority.OriginalSource`,
`OriginalPublicationSource`, and `OriginalPublicationSelector`; see
`internal/developerauthority/catalog.go` and `publication.go`. Current principal,
project access, registered publisher, exact artifact approval and resource
approval are independently checked and rechecked. Catalog and concrete Source
must be the same owners, including the V2 and finite-read owner. Source/DB data
are not acquired from a renderer, HTTP body or this document.

`-ide-v2-data-node` and `-ide-v2-data-bridge` select the actual matching Node
and Cloud V2 DATA bridge as a pair, after Source startup; DATA parsing is not
issuer/Source authority. `-require-ide-deployment` requests fail-closed startup
and additionally requires the original V4 receiver and V2 authority; consult
`IDE_DEPLOYMENT_GET_WIRE.md` for the matching LINK/Auth listener and physical
child lifetime. Merely providing file paths or a schema is not sufficient.

Protected startup first checks that the build contains all six transport
features on a supported CGO platform. The image entrypoint retains the
existing missing-argument check. A partial build with every argument present
now stops before reading the private files. A complete build can still fail
at initial Source/configuration, LINK TLS acquisition, V4 receiver acquisition
or V2 authority attachment. Never include the underlying lease or configuration
error in operator output.

V13 has three services and at least four independent selection points.
All four are empty in the original source and the pinned LINK candidate.

| Original service | Selector | Required binding |
| --- | --- | --- |
| Auth TLS qualification | `internal/authservertls/qualification.go` · `reviewedTLSAuthorities` | Exactly one independently admitted Source for the server |
| Auth TLS lease | `internal/authservertls/lease.go` · `reviewedServerReleases` | The same qualified resource, origin, certificate, SPKI, authority and validity window |
| Developer authority | `internal/developerauthority/original_finite_get_principal.go` · `originalFiniteGETReceiverReleases` | The live LINK listener, project, device and resource authority for the original GET |
| Binary HTTP service | `binary-source/principal_v5.go` · `binaryRootReleasesV5` | The original developer device, session binding, approved profile and capture store |

Auth calls `AcquireOriginalServerTLSQualification` before opening the
lease. A missing first selection returns `ErrSourceNotSupplied`. The lease
must then match that same original qualification through `matchResource`.
The V5 selection occurs when receiving the actual binary HTTP request.
The build check neither opens a second capture store nor proves any release
is enrolled. Sending a deployment to probe enrollment is unsafe.

### Reproduce the V13 transport candidate

Run the following from the Cloud checkout. The inputs are the reviewed V13
source directory beside its original `input-sha256.txt`, the `V13-LINK`
directory containing `PINS.json` (SHA-256
`a0f8801bf07d09c771e302934be8b5df5361045fed84d1b9fdd265a96a376130`),
and an unused directory outside the inputs. Use the same reviewed OpenSSL
3.6 library configuration as the LINK handoff for a host build.

```sh
node apps/cloud/scripts/compose-v13-link-runtime.mjs "$V13_SOURCE" "$LINK_DELIVERY" "$NEW_SOURCE"
(
  cd "$NEW_SOURCE" || exit 1
  GOWORK=off GOPROXY=off CGO_ENABLED=1 GOTOOLCHAIN=go1.26.10 go build \
    -mod=readonly -trimpath -p 2 \
    -tags=cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls \
    -o ./ynx-cloudd ./apps/cloud/cmd/ynx-cloudd
)
```

The pinned source set includes the three runtime changes, the V2 DATA
bridge and the matching open-protocol JavaScript. It excludes the separate
LINK public test issuer. The receipt lists hashes for every copied file.
This reconstruction is specific to the **unenrolled** V13 candidate.
Any newer original enrollment changes the input hashes. Preserve that release
and request its matching reviewed composition instead of applying this
candidate over it. The runtime and issuer still own their private material.

## IDE runtime and log view

Use `CloudDeploymentV2Client.inspectRuntime(selection, {signal, originalRequestContext})`
with the retained original selection. The caller must check its project
authorization and unchanged operation on both sides of the read. The client
reads runtime, status, logs and runtime again. A changed identity, slot,
state or runtime URL rejects the observation as unknown. Cancellation
stops further reads. Each GET retains its own transport proof under the
original logical context. There are no usage samples, billing actions,
deployment writes or application URL requests.

Show `operation.runtimeUrl` and `logs` from the same accepted observation.
The result leaves `publicReadiness` at `NOT_ASSERTED` and `SourceAdmission`
false. Only the real issuer and independent verifier can establish admission.

The runtime owner supplies an already authorized OCI binary, local Unix socket,
private state directory, exact already-present `sha256:` image, target resource
and origin. No image pull or runtime activation follows from configuration.
`OCI_RESOURCE_PREFLIGHT.md` describes the independent, read-only preflight;
its success does not establish approval, deployment or application readiness.

The HTTP target is a self-contained Node ESM file mounted read-only at
`/app/artifact.mjs`. Listen on `127.0.0.1` at the numeric `PORT` provided
by the executor. The readiness probe requires a 2xx or 3xx response to
`HEAD /` before the running state can be recorded. Application routes
such as `GET /inventory` are separate from this probe. No package install,
external network, host socket or credentials enter the application.

Use the observed `runtimeUrl` verbatim. For new HTTP instances its first
DNS label is `h` followed by the lowercase, unpadded Base32 encoding of
the complete 32-byte runtime handle. The journal retains the original
hexadecimal handle. Existing running records retain their exact entry,
without an additional hostname alias. This URL grants no access.

## IDE caller interface

The existing Cloud `CloudDeploymentV2Client` in
`apps/cloud/client/deployment-v2-client.mjs` accepts the exact manifest object,
actual artifact bytes and `{requestId, expectedSlotRevision, rollbackTo}` via
`prepare`. `callerActualDATA(prepared)` exposes caller-selected payload,
artifact and E3 binding DATA for the original Auth owner to compare with its
independently selected expected values. Those caller bytes do not supply E11
approval, a signer, issuer, holder or current authorization.

The same prepared object receives the original E11 result through
`captureOriginalE11Result`; `submitOriginalE11` requires its retained final
result and uses the original Native transport. `captureMultipartOriginal`
preserves one exact serialization: `manifest`, raw E11 `approval` Member,
then `artifact`; the server requires the original `Idempotency-Key` and
`X-Expected-Deployment-Revision`. The independently authenticated server
Source still authorizes the actual request and resource. A result, signature or
approval must not be copied into logs or invented to pass this API.

For an admitted existing Node caller, `openOriginalCloudDeploymentV2Launcher`
accepts the original Cloud SDK client and returns an owner even on acquisition
failure; its fixed Auth runtime-image and Native factories retain their own
partials. The owner provides `submitOriginalE11`, `runOriginalCommand`,
`retire`, `close`, and cleanup continuation. Parent owners remain until actual
child drain. The original caller must retain its own request/receipt and current
proof context; `statusDATA` is diagnostic DATA, not a grant.

After an entered request or a lost response, preserve the same original
selection and receipt. `lookupOriginal(selection, options)`,
`runtime(selection, options)`, `logs(selection, options)` and
`inspect(selection, options)` use the original read path. The underlying
routes are `GET /api/v1/ide/deployments/{request}`, `/runtime`, `/logs`, and
`/usage/records`; their exact V4 per-request receiver/context, canonical
request target and current authorization remain required. They do not replay
POST, create a new approval or prove public DNS/readiness. See
`IDE_DEPLOYMENT_GET_WIRE.md` and `deployment-workflow.mjs` for receipt and
cleanup behavior. Missing observation or an UNKNOWN first effect is not
permission to submit again.

## Requests to original owners

- **IDE**: exact selected V2 manifest and artifact through the actual caller,
  stable request ID, expected deployment slot revision, intended original
  environment and any independently selected rollback target; no approval
  material in chat or logs.
- **Auth/Source**: the actual same-source publication/current and V2 owners,
  original catalog registration/current and protected publisher/resource
  approval, plus independently selected E11/E3 inputs and their original
  callable same-process holder. Supply only non-sensitive source/version
  references and callable contract for review; the real owner retains proofs.
- **LINK/Auth + SDK**: matching admitted protected listener/receiver, original
  V4 request-scoped read and Native binary transport, including physical
  join/close and the actual SDK read-context caller. PUBLIC fixture success is
  not an admitted listener or independent receiver.
- **Runtime owner**: authorized existing Linux OCI daemon/socket, exact installed
  image digest and resource/environment/origin selection, with current resource
  approval. A preflight result is availability only.

At this writing the source defines these contracts; this document does not
assert that the real per-environment owners, private files, issuers, signed E11,
receiver or OCI target have been supplied. Without them the affected normal
runtime remains unavailable; unrelated Cloud operations retain their own gates.
