# macOS Wallet PQ profile V2

This client supplies the three strong C symbols declared in
`../NativePQCustody.h` and the separate delivery function declared in
`ProfilePublish.h`. Compile `Profile.cpp` once as C++17 in the private
macOS target with `YNX_TRANSACTION_ORIGINAL_NATIVE_V2=1`, Security.framework
and CoreFoundation.framework. Use the same Core transaction headers in the
Swift C importer and in the Node translation unit. Exclude all public controls and the entire `daemon/`
directory from the app. The C++ tests do not compile Swift or load the installed addon.

Acquisition accepts only the mode and an operation locator. A distinct
publish call transports the exact reviewed envelope for independent checking. The private Wallet
identity service owns enrollment, current state, original approval, durable
one-shot selection, immutable original records and independent rollback
detection. The service has to implement the interaction below before this
role can be enabled. Local file permissions, hardware possession and a V4
`account:read` session cannot independently grant this role.

## Registration

Use the canonical base directory
`/Library/Application Support/YNX Wallet/PQ-V2`. It and every ancestor must
be real root-owned directories without group or other write permission or
extended ACLs. No path component may be a symlink. There are no environment,
config-file, CLI or JavaScript path overrides. The independent installer
selects at most one running Wallet installation per UID.

* `<uid>` is a protected root-owned subdirectory named with the unpadded
  decimal nonzero UID of the Wallet process.
* `<uid>/admission.json` is a root-owned, group wheel, mode 0444 regular file
  with exactly one link, no ACL and at most 4096 bytes. The independent
  installer must verify the approved ordinary Wallet installation, the
  dedicated service image and their current registrations before installing
  this file. Never replace a row during a lease.
* `<uid>/original` is the original private directory on local writable APFS,
  owned by that Wallet UID with exact mode 0700 and no ACL. The installer
  records its original device and inode. No app code creates, repairs or
  re-enrolls it. The service must protect the history against rollback and
  exclude all other writers. The client's nonblocking exclusive directory
  lock serializes cooperating processes only. On missing or inconsistent
  history refuse approval and preserve UNKNOWN.
* `service` is a direct child of the root-owned base, mode 0710, owned by a
  distinct dedicated nonzero service UID. Its group grants traversal to
  authorized Wallet users. `service/profile.sock` has the same UID and GID,
  mode 0660 and one link. Neither entry has an extended ACL.
  The dedicated process binds and listens on this exact pathname. A listener
  owned by a different launch process fails the kernel peer check. Never
  substitute a shared Node interpreter or the developer client. The approved
  process must also verify its fixed runtime modules and admission ledger.
  Verify both processes using the actual audit token, code identity, image
  and effective UID. Do not accept an asserted client identity in a frame.

Use one compact ASCII line including LF, as emitted by
`JSON.stringify(arrayOfStrings) + "\n"`. All fields are strings, with no
escapes, padding, nulls or optional elements. V is
`YNX-DESKTOP-PQ-PROFILE/v2`. Decimal integers are positive without a leading
zero. All hexadecimal values are lowercase. Digests are SHA-256, 64 hex digits.
The installed registration has the following order.

```text
[V,"registration",uid,clientIdentifier,clientCDHash,serviceIdentifier,serviceCDHash,serviceUid,rootDigest,enrollmentDigest,profileDigest,installationDigest,registryDigest,networkHex,"6423",device,inode]
```

Both CDHashes are the 20-byte `kSecCodeInfoUnique` identifiers of the actual
running images encoded as 40 hex digits. Identifiers come from
`kSecCodeInfoIdentifier`. The client must be `com.ynxweb4.wallet.macos`.
Code validity and the pinned hashes are checked on both sides of every
exchange. The independent service uses the hardened runtime and identifier
`com.ynxweb4.wallet.isolated.profile-v2`. Both peers reject ad hoc code.

Each side compares `getpeereid`, `LOCAL_PEERPID` and the complete kernel
`LOCAL_PEERTOKEN` for the lifetime of that socket. SecCode resolves the
dynamic guest by audit token. Both sides require strict validity and a
valid, non-debugged dynamic code status. The operating system identifies
the connecting process at the checks. These checks cannot establish the
identity of every possible writer after descriptor transfer, attest
business intent, or replace an independently verified device proof.

Follow `scripts/auth-service/client-record/install.mjs` for the approved
runtime identity. The first three digests cover the exact independent
`rootRaw`, `enrollmentRaw` and `profileRaw` public document bytes, without
reserialization. The installation digest covers the UTF-8 bytes of the SDK
canonical JSON of the approved `decision.runtimeImageBindingV1`. Verify the
live installation against that image including its normal package root.
The registry digest follows `scripts/auth-service/commissioning/stage.mjs`
and hashes the UTF-8 SDK canonical JSON of the parsed product session
registry. The current registry digest is
`3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68`.
The network identifier is
`16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f`.
The registration digest below covers the complete admission line including LF.

## One connection per operation

Use AF_UNIX SOCK_STREAM at
`/Library/Application Support/YNX Wallet/PQ-V2/service/profile.sock`.
Lease requests and ordinary replies have a maximum of 1024 bytes including LF.
The acquisition reply is bounded to 24 MiB. Never pipeline, reconnect,
retry, or transfer a partially consumed request to another connection. The
client allows at most three seconds per exchange and a maximum 30-second
lease including acquisition. Preserve the first failure and any cleanup debt.

```text
[V,"acquire",mode,operationId,challenge,registrationDigest]
[V,"acquired",mode,operationId,challenge,registrationDigest,lease,deadlineMs,networkHex,owner,"6423",keyVersion,height,pkAHex,pkBHex,reviewB64,originMessageB64,policyB64,device,inode]
```

* `mode` is `1` only for an independently approved **new** operation and
  `2` for read-only recovery. Operation IDs are 1–128 ASCII letters, digits,
  underscores or hyphens. The client generates a fresh random 32-byte hex
  challenge. The service chooses a unique nonzero 32-byte hex lease bound
  to that challenge, transport, application and current subject. The deadline
  is epoch milliseconds, shortened to the original approval window for
  mode 1. Rechecking an old approval never renews it.
* On the authenticated process and registration, resolve precisely one
  selected account and original operation. Multiple accounts are permitted
  under one installation. Verify the original and current account including
  account-switch history, the ordinal, chain, pinned public keys, authorization
  and preserved ledger. A new signing role requires an independent transaction
  approval and atomic durable consumption before returning success. Before
  and after the Core call, verify the same operation, peer, scope, immutable
  originals, directory identity and anti-rollback witness. Missing, ambiguous
  or replaced records must never create a new approval. Mode 2 may only read
  original records. It must never import a key or require a new signing grant.
* Owner is canonical lowercase 0x plus 40 hex digits. Key version and
  execution height are exact positive uint64 decimal strings. Public key
  bytes are 2592 and 64 bytes respectively in hex. The next three strings
  are canonical unpadded base64url. They carry the original narrowed
  `canonicalJSON(auth.readOriginal())` UTF-8, the full
  `encodePQNativeTransfer` message and the exact bytes returned by
  `copyOriginalPolicyBytes()`. The respective limits are 8388608, 8192
  and 8388608 bytes. Bind all to the same persisted `v2Original` with the
  original approval and verify its network, original request digest, time
  window and subject. A reprinted equivalent policy changes the Core claim.
* The daemon returns the enrolled device and inode. It never sends a path
  or file descriptor. Native opens and pins the selected original directory,
  checks currentness and retains it until physical release.

The following frames share the same lease and challenge. Each sequence is
a decimal string, starting at 1. The acquired digest hashes the complete
acquired line including LF. A normal operation sends two current requests
before releasing with sequence 3. An early failure may release with the
next unused sequence. A failed frame ends the exchange.

```text
[V,"current",lease,challenge,sequence,acquiredSHA256]
[V,"current-ok",lease,challenge,sequence,acquiredSHA256]
[V,"release",lease,challenge,sequence,acquiredSHA256]
[V,"released",lease,challenge,sequence,acquiredSHA256]
[V,"error",positiveInt32Code]
```

After the final response keep the same connection open until the client
closes it or a bounded drain expires. The final identity check needs the
original peer to remain connected. The service must still physically close
and drain resources after disconnection. On any lost acknowledgement retain
the original claim and UNKNOWN. There is no resend or fallback to V1.

## Reviewed-envelope delivery

Main calls the one-shot function in `ProfilePublish.h` on the same native
main thread, outside an active lease. The existing checks on registration,
held directory, exclusive lock, endpoint, audit token and lifetime all apply.
The operation locator uses the acquisition syntax. Supply the exact UTF-8
bytes of `canonicalJSON({approval,proposal})` in the original buffer.
The proposal is `{version:2,original:v2Original,salt,proofHeader}`.
The approval is the unpadded base64url DER signature on the exact confirmation
message in `scripts/auth-service/transaction-profile/review.mjs`. The selected
approval key is bound to the registration and requires user presence.
It cannot substitute for either post-quantum signature. Total length is at most 8 MiB. The salt is 32 fresh
random bytes in unpadded base64url. The proof header is the independent V4
GET device-state proof. Its nonce binds the original, selection, salt and
signature domain. Verify the full proof, canonical bytes, currentness and
independent approval in the service before recording any intent. A device
state read alone gives no transaction authority.

```text
[V,"publish",operationId,challenge,registrationDigest,envelopeB64]
[V,"published",operationId,challenge,registrationDigest,envelopeSHA256]
```

The request is a single frame of at most 12 MiB. Only a first publish
frame permits that size. The acknowledgement binds the SHA-256 of the entire
raw envelope including proof and salt. Both the daemon and the caller check
this binding. The service can also return the existing error frame. This
connection has no lease. After acknowledgement the client closes, the daemon
observes EOF and only then closes child stdin. A return code of zero means
delivery only. Preserve UNKNOWN if the response is lost. No component
automatically submits a second envelope.

## Installed runtime and child contract

The independent installer must approve and protect the complete graph.
The fixed base contains `profiled` (root:wheel, 0555), `runtime.tsv`
(root:wheel, 0444), and `runtime/` on local APFS. The inventory covers
every runtime file, including mandatory `node` (0555) and `service.mjs`
(0444). Each row is lowercase SHA-256, TAB, relative ASCII path, LF, in
strict bytewise path order. Other files have mode 0444. All runtime
objects are root:wheel. Allow no links, foreign writers, or extended ACLs.
Install the reviewed SDK, dependencies and application sources as real
files. Exclude ambient dependencies outside this graph. The daemon verifies
the entire tree on startup, then rechecks the same objects every exchange.

The daemon runs as the dedicated service UID and spawns exactly one
`runtime/node --no-global-search-paths --no-addons runtime/service.mjs`
per authenticated connection using absolute paths, cwd `/`, only `LANG=C`
and `TZ=UTC`, private stdin/stdout pipes and no inherited private descriptors.
The child receives a single ASCII array of strings plus LF for each request.

```text
[uid,pid,clientCDHash,clientIdentifier,registrationDigest,clientFrameB64]
```

The encoded frame includes the original LF. Ordinary pipe requests are
bounded to 1024 bytes and publish requests to 16 MiB. Send exactly one
original response frame on stdout per request. Keep the child alive until
stdin EOF even on a terminal response. Preserve service-owned approval
and replay history across children. Never infer freshness from client data.

## Build and independent measurement

Run `node --no-addons daemon/build.mjs /private/tmp/NEW-NAME` on macOS
arm64. The output must be a fresh directory. The script compiles `Profile.o`,
an unsigned service image, a separate read-only measurement tool, a
launch document generator and the three public controls. It records hashes and commands in `BUILD.json`.
The installer must obtain its approved measurements independently after
signing and checking the actual service and application. Before activation,
an independent auditor using a trusted copy of the measurement tool can run

```sh
profile-measure "$walletUID" "$approvedSignedDaemonSHA256" "$approvedRuntimeTableSHA256" "$approvedAdmissionSHA256"
```

This checks the fixed installed location, current public registration,
static signature and service identifier, exact CDHash, runtime graph,
directory owners and original inode. It cannot create or repair a row,
grant a role, run the service or attest user approval. The installed
service's own `--check` checks the graph. Its `--check UID` additionally
checks that registered row and the running service identity under its
actual UID. Neither mode listens or starts a child. Never use hashes learned
from an unreviewed candidate as approved measurements.

## Independent setup and startup checks

A newly created daemon cannot initialize account history. Before any
activation the independent operator must supply the audited service user,
dedicated traversal group, registered Wallet user, approved measurements,
and separately provisioned originals. This version serves one approved
Wallet UID on the fixed socket. Several selections for that UID are possible
over time. A change to a protected selection requires fresh review and a
controlled service restart. Multiple simultaneous user profiles require a
separately reviewed deployment.

The service and registered Wallet use different nonzero UIDs. The operating
system must resolve their actual names and verify that the Wallet user
belongs to the designated traversal group. Ensure the service account is
dedicated, outside interactive sessions, and has no unrelated roles. The
operator must review effective group memberships. Both users need traversal
and read access to the root-owned public registration directory. Install
`<walletUID>/selection.json` as root:wheel 0444, one link, no ACL, up to
8 MiB. Its approved digest covers the exact file bytes. The service verifies
its contents and realm independently. The selection cannot change during
operation.

The service-private location is `service/<walletUID>` with owner serviceUID
and mode 0700. Its existing nonempty `original.sqlite` must have owner
serviceUID, mode 0600, one link, no ACL and the independently reviewed
device, inode and birth time. The daemon uses directory descriptors and
metadata. It never opens SQLite or its journal. Review and initialize the
database through the original independent owner before measuring it. Never
repair missing files or enroll on first start. The service must verify the
original realm, state and irreversible history before allowing any operation.
The same inode can contain reverted bytes. Neither a birth time nor a stored
realm ID proves that the database has the newest transaction. Recovery
requires the independent history witness. Preserve unresolved operations.

The review-only `profile-launch-plan` tool accepts the following 15 strings,
in this exact order. Each number is a canonical unpadded decimal. Birth times
are the original Darwin `st_birthtimespec` seconds and nanoseconds. Use exact
integer measurements, including for inode numbers. The four hashes are the
independently approved lowercase SHA-256 values.

```text
walletUID serviceUID traversalGID
signedDaemonSHA256 runtimeTsvSHA256 admissionSHA256 selectionSHA256
serviceUserDirDev serviceUserDirIno serviceUserDirBirthSec serviceUserDirBirthNsec
dbDev dbIno dbBirthSec dbBirthNsec
```

The tool writes one candidate XML document to stdout. No part of this
tool installs it. The approved file must exactly match those bytes at
`/Library/LaunchDaemons/com.ynxweb4.wallet.isolated.profile-v2.plist`,
root:wheel 0644, one link, no ACL. The generated job specifies the fixed
executable, service name, traversal group, cwd `/`, umask 077 and
`--serve` followed by those 15 values. It requests startup on load with
no keep-alive retries, environment overrides or inherited sockets.
An independent installer must review the complete document before load.

Run the independent static measurement first. Then the **installed**
`profiled --check` followed by all 15 values performs the full local
preflight under the designated service UID and GID. It checks the actual
installed graph and live daemon signature, matching row and digest,
selection, directory and database identity, exact launch descriptor,
and absence of a pre-existing socket. It does not bind or start a child.
The shorter `--check` forms above are partial diagnostics only. The same
full checks precede listening with `--serve`. A no-argument start cannot
bind. The daemon never unlinks a pre-existing socket. A previous crash or
uncertain owner requires explicit owner reconciliation. On a clean signal
the process drains its current connection before closing its own listener.

## Public controls

From this directory on macOS run the isolated C++ controls in a fresh directory.

```sh
out=$(mktemp -d /private/tmp/ynx-pq-v2-check.XXXXXXXX)
clang++ -std=c++17 -DYNX_TRANSACTION_ORIGINAL_NATIVE_V2=1 -Wall -Wextra -Werror Public.cpp -framework CoreFoundation -framework Security -o "$out/check"
"$out/check"
```

These tests cover public parsing, basic rejection, directory and socket
identity and exclusive ownership. They do not supply a registered service,
attest a release, call Core, open Wallet records or prove successful signing.
