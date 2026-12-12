# Original Cloud CLI session lifecycle

The normal service now exposes `GET /api/v1/session`, authenticated by its
existing `Service.Authenticate` and stored original Wallet session. It returns
only schemaVersion/account/product/scopes/issuedAt/expiresAt. Stored token hash,
session binding, request digest, device key and callback are not serialized.
`DELETE /api/v1/session` remains the existing revoke operation. No new session,
account, signing flow, verifier or Source is created by these additions.

Use the existing admitted `/api/v1` endpoint and original session environment:

```sh
node cloud.mjs session-save /absolute/private-directory/session.json
```

The destination must be new, inside a private owned directory. The CLI checks
the real service before saving. Then remove `YNX_CLOUD_TOKEN` from the command
environment and set `YNX_CLOUD_SESSION_FILE` to the saved file. Choosing both
sources is rejected. `session-status`, file commands and `session-revoke` reuse
the exact endpoint-bound session. HTTPS remains required outside explicitly
enabled loopback development. No token is accepted through argv or printed.

Files are bounded, mode0600, owned by the current OS user, single-link and
opened without following symlinks; their parent must be private. Credential
publication is fsynced, including the parent directory. Current session status
always queries the service while a credential remains active. A saved metadata
snapshot is not an authorization grant.

Revocation first durably creates a permanent original `.revoke` claim, then
publishes REVOKE_UNKNOWN before DELETE. A surviving claim, process death or
lost response never re-arms another DELETE. Repeating `session-revoke` performs
GET on the same original session only. A live session remains UNKNOWN. A401
becomes UNAVAILABLE and clears the local credential; it does not distinguish
expiry from revocation. Only an acknowledged204 is recorded REVOKED. Other
original sessions, file objects, versions, ACLs and sharing capabilities are
not removed by session revocation. Do not delete or replace an UNKNOWN claim
to manufacture permission to retry.

If the service's original snapshot commit is still UNKNOWN, session status
returns503/UNKNOWN before interpreting an absent in-memory session as401.
The client retains its original credential and pending claim. The original
service's existing `ReconcileObjectCommit` must observe/sync that same snapshot;
it never repeats session revocation or fabricates a new operation. Definite
snapshot publication failures restore the pre-revoke session state.

`link-download` is a separate capability-only entry. It reads the private pinned
link file and never loads or forwards a Wallet session. Recipients do not need
the owner's account/session to use an explicitly shared link. The normal
anonymous `/shares/{token}/content` route still validates the original stored
link, expiry/revocation and object access; independent version/dual-digest
verification remains mandatory. Anonymous client mode cannot call list,
session, object writes or other account APIs. Capability revocation survives
cold startup and denied downloads create no output file.

New upload receipts use schemaVersion2 and bind the original account/product,
endpoint, name, immutable bytes and request ID. Another session for the same
account can reconcile it. Switching account refuses before upload and leaves
the original receipt intact. Old schemaVersion1 submitted/committed receipts
remain query-only. Old PREPARED receipts lack original account identity and are
preserved/refused rather than upgraded into a new upload.

Reproducible new lifecycle entry in the normal prepared Cloud module:

```sh
go test -race -count=1 -timeout=120s -tags 'cloud_auth_v2 cloud_http_v5' \
  -run '^TestP04PrivateHostSessionCLIOriginalCredentialColdAndLostRevoke$' ./internal/cloud
```

This starts the actual original private host, disk journal and normal routes,
then uses separate CLI processes for credential persistence, file upload and
verified download, cold starts, lost DELETE response, original GET-only
reconciliation and retained second-session access. Admission in positive QA is
explicitly a PUBLIC Wallet verifier. Fresh normal service without an admitted
session returns401 and creates no credential file. QA is not real Wallet/Root
admission, installed product acceptance or public activation.
