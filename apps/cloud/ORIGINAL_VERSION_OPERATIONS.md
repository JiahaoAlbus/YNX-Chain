# Original file version mutation recovery

`put-original` and `restore-original` bind a private receipt to the authenticated
account/product, fixed endpoint, exact object and expected revision, plus actual
content binding or original historical version. PREPARED is fsynced, then
UNKNOWN is fsynced before the request can leave the process. Every entered
original subsequently uses `GET /object-operations/{requestID}` only. A404,
UNKNOWN or conflicting result never permits a second mutation. Changing the
file, endpoint, original revision, account or historical selection refuses
without modifying the original receipt. `operation REQUEST_ID` can inspect an
original even if the original local file is no longer available.

Normal routes accept the existing `Idempotency-Key` as an optional original
identity on `PUT /objects/{id}/content` and
`POST /objects/{id}/versions/{version}/restore`. Identity requires explicit
`X-Expected-Revision`. Callers without identity retain existing CAS behavior;
they do not acquire durable original-result recovery through shape alone.

Actual owning callees are `Service.PutObjectVersionOnce` and
`Service.RestoreObjectVersionOnce`. They reuse the original scanner, storage,
ACL, quota and CAS implementation. The original mutation selection and result
are published in the SAME authoritative snapshot as the new object version,
using the existing actor/product/request map and existing commit UNKNOWN
fence. No second journal/database, quote, Source or grant is created. Reusing
one request for another action/input conflicts. An exact duplicate cannot
advance the version even after subsequent genuine edits. Current ACL is still
required; readonly original observations do not confer write rights.

`GetObjectOperation` now retains original mutation selection, version, revision
and dual binding. These values remain the original result after later edits
or another historical restore. Current content equality is never used as proof
of which operation committed. Restore always creates a NEW current version;
versions made before or after its selected historical source remain intact.
The retained mutation tombstone contains no file body/name, credential or ACL
target account. Old creation observations remain unchanged.

This is an additive candidate snapshot record extension, not a migration of
existing user data. State containing these new records must stay paired with
this matching binary; older binaries may reject its integrity encoding. No
public service or user snapshot was upgraded during this source/QA work.

New targeted normal-service lifecycle entry:

```sh
go test -race -count=1 -timeout=120s -tags 'cloud_auth_v2 cloud_http_v5' \
  -run '^TestP04OriginalVersion' ./internal/cloud
```

It runs separate real CLI processes against the original private host and
disk/HTTP lifecycle. It drops actual PUT/restore responses only AFTER the
normal handler commits, cold-opens the same original state, queries original
results without another mutation, makes later genuine versions and verifies
all five historical versions through independent client hashing. Positive
Wallet admission is an explicit PUBLIC fixture. This does not establish real
Wallet/Root admission, public activation, payment or installed acceptance.
