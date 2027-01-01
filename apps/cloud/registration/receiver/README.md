# macOS E11 private receiver

This component is only for the independently admitted installer. It is separate from Cloud, the IDE process and the ledger writer. It requires the SDK R5 fenced reservation library, R4 directory holder and independent R5 spend store. No socket, command-line installer, key API, trust override or dynamic row loader is provided.

## Integration

Build from the original V13 parent into a fresh directory. Set GOCACHE, TMPDIR and PKG_CONFIG_PATH as for the V13 development build. The local Go 1.26.10 toolchain, Darwin arm64, macOS 27.2 and the original offline dependency cache are required. Run these commands from apps/cloud/registration.

    python3 receiver/assemble.py "$V13_R1" "$SDK_E11_INSTALLER" "$NEW_BUILD"
    mkdir "$NEW_TEST"
    MACOSX_DEPLOYMENT_TARGET=27.2 python3 qa.py "$NEW_BUILD/source" "$AUTH_R4" "$AUTH_R2_PUBLIC_SCHEMA" "$NEW_TEST" "$SDK_E11_INSTALLER/r3" --receiver

The source assembly checks the parent inventory and both SDK archives and headers. The non-test Go archive depends on the two native libraries in the assembled package directory. Retain the entire assembly for final linking. Use the assembler's exact runtime tags. Do not link the test binary or add ledger tags to the installed service.

## Original operation

The private operator must supply a retained originalInstallCustody for the authenticated peer. Its currentInstallerOriginals must independently check the selected peer, account, operation, protected signer profile, image, directory review, current issuer and publisher, and anti-rollback fence on every read. It must keep the original installation identity including the separately reviewed directory path and chain digest. A release method must retain any cleanup debt. The operator owns exclusion across processes until release. Neither the IDE request nor a missing directory establishes that authority.

The operator obtains an installReview from acquireInstallReview using its own independently admitted origins. Transfer one exclusive review transaction and one custody object into a single originalInstaller. Call inspectSignerReservation for a read-only lease. Only the privileged operator may call installOriginalSigner on a distinct initial-install lease after actual approval. All three request fields must match the selected originals before SDK dispatch. Any error or uncertain effect must be reconciled read-only under the same original ID. The receiver closes the review transaction and releases custody even on an early failure.

The host retains the previously reviewed record digest and the independent generation alongside the physical directory pin. Provide one installerFenceStore under the same operator with exactly the retained request, operation, subject and record digests. Select the reviewed installation ID and directory chain from this same lease. The operator supplies authenticated primary connections to the independent PostgreSQL authority. Its DBA installs r5-store/installer_fence.sql separately. No part of this receiver creates a slot or resets a spent one. Exclude previous writers before admitting R5. Never link the R3 and R5 archives together.

The initial lease alone may carry a spend pool. Read recovery must omit both spend pool and spend login. A failed spend or uncertain acknowledgment leaves the operation unresolved even if the local directory still contains the original marker. The independent store must survive restoration of that directory. No check inside this module proves external generation continuity.

The native adapter checks SDK framing, retains one directory holder for the synchronous operation, calls the same Go review transaction between current-directory checks and leaves enterOnce to the original SDK. A successful installation does not produce a signed deployment. The IDE consumes only an independent subsequent read. A positive recovery observation requires the original SDK to confirm the stored registration.

## Operator integration

The protected operator constructs one private installerHostLease per retained
operation. Supply the independently selected heldInstallerOriginals, the two
review decisions with their original pins, a separate authenticated review
pool and login, and the matching R5 fence store. The operator owns the pools.
Distinct pool pointers alone cannot demonstrate independent services.

For initial installation call install(ctx) with a retainedPeer on the
independently admitted operator connection. Only the protected host sets
initialOperator on that peer, based on its original selection. Never infer
this role from a frame, an IDE request, or the observed process identity.
The installer pins the application lease inside this peer and retains the
same kernel-observed process across review and native calls. The host closes
the operator connection on return, including failed admission.
For observation call serveRead(ctx) with a retainedPeer on its own accepted Unix
connection with initialOperator false and omit the spend pool and login. Never expose install to the IDE.
Both paths take custody even on early failure and require a deadline. The
host checks original selection before acquiring the read-only review
transaction, checks it again under the decision locks and enforces the same
selection during SDK callbacks. All exit paths relinquish the acquired
transaction and custody. The application owner remains responsible for
durable operation selection and independent revocation across restarts.

The Go race checks use an in-memory database driver to observe rollback on
an incomplete decision pair. They cover concurrent entry, mode and pool
separation, cancellation and original record or generation changes without
opening a real database. No launcher, enrollment or approval is implied.

## Verification limits

The opt-in test is unprivileged. It uses ephemeral signed PUBLIC decisions, an isolated PostgreSQL database and a test-only in-memory peer. It exercises the Go/native preflight and cleanup. It cannot establish the authenticated OS peer, the anti-rollback source, a trusted installation, registration, business signing, or deployment. Do not run the test as root.

## macOS caller identity

The private operator retains an already accepted, exclusively owned Unix stream for the entire request. Wrap its original application lease in retainedPeer. The operator supplies the independently selected effective UID, digest of the original process audit token and 20-byte CodeDirectory hash. Never learn these pins from the first connecting process. The audit binding is specific to the live process. A newly admitted process needs its own verified session to read the same historical operation.

The receiver checks the kernel token and dynamic Security.framework guest on both sides of each original read. It does not accept a PID, process name, application path or signing certificate from the applicant. It leaves connection closure and delivery of the result to the operator. Do not allow descriptor transfer or sharing. This check covers the connected process only. The operator still authenticates the application request, live account and scope, selects independently approved code, maintains rollback and revocation evidence and supplies the original installation facts. The component never opens a listening socket.

### Private IDE reservation read over a connected stream

The protected installer may pass one already admitted retainedPeer with exclusive
ownership of a connected Unix stream to originalInstaller.serveReservationRead.
Supply a bounded context and the request ID independently selected by the host.
Use a read lease with no spend login. Each stream serves one inspection and
closes. Neither a listener nor a new source of authority is installed by this
method. Do not expose it to a web page or use a socket path as authentication.

The IDE operator must independently authenticate and retain the installer peer
before transmitting. Write exactly 72 bytes in this order, leaving the stream
open while reading the reply.

* Eight ASCII bytes E11READ1
* The 32 decoded bytes of requestIdSHA256
* The 32 decoded bytes of reviewSHA256

Read one UTF-8 JSON line followed by EOF, bounded to 4096 bytes. Validate
requestId, requestIdSHA256, reviewSHA256 and recovery against the frozen
selection in the P03 inspectSignerReservation adapter. Discard the result
if either original lease or the connection identity is lost. Treat incomplete,
extra or malformed replies, errors and mismatches as unresolved. Never retry
an installation. Only registrationObserved allows onward checks and it confers
no signature or deployment approval.

The server never accepts a request ID, directory, credentials or write selector
from the wire. It matches the first digest against the selected ID and the
second against the held originals. The response goes out after release and a
final peer check. The host must retain the independently authenticated channel
through delivery. Internal errors remain local. The unprivileged two-process
regression expects unavailable with the original three fields, not an installed
signer.

### Duplex observation for a protected macOS operator

Use the separate reader.a assembly with ide_reservation_reader in the
operator's private developerauthority package. Its assembly excludes the
native installation bridge, spend store, installer review and receiver.
Do not link receiver.a into the IDE. Only QA enables both tags at once.

The operator supplies a dedicated, connected Unix stream, a bounded context,
a retained preapproved installer process identity (root UID, exact audit token
digest and signing CDHash) and an independent current check for the retained
admission, installation service, project and selection. Do not learn the pin
from the first connection. Use reservationReader.inspect with the original ID
and 32-byte review digest. The lower-level exchange is framing only and
cannot establish a root identity. The operator must keep its lease until
the result is consumed, check the returned fields against the original P03
selection, and discard all results on error. No path, pins or operation may
be chosen by a renderer. This source provides neither commissioning nor a
Node binding.

The reader requires E11READ2 without fallback. This version replaces the
eight-byte E11READ1 prefix and keeps both fixed digest fields. The server
holds the connection open after the JSON line. The reader checks canonical
bytes, selection, current admission and live server identity before sending
one ACK byte (0x06). The server checks its retained IDE peer again before
returning 0x06 and closing. The reader requires that exact byte, EOF and
current admission before returning the status. This handshake acknowledges
delivery only. Missing acknowledgments cannot cause installation or replay.

### Node operator integration on macOS

The separate node/ development build supplies the P03 read method directly.
It shares the pinned C peer observation code with the Go implementation.
It implements the E11READ2 wire in Node, without linking the Go archive or
installing an adapter. Keep the development output out of the privileged tree.

    cd node
    python3 build.py "$NODE_INCLUDE" "$FRESH_OUTPUT/build"
    E11_DEVELOPMENT_BUILD="$FRESH_OUTPUT/build" node --test peer.test.mjs lifecycle.test.mjs
    node ide-check.mjs "$P03_DEVELOPER" "$FRESH_OUTPUT"

Use Node 26.7.0 arm64 and its matching headers. The last command requires
YNX_IDE_REVIEW_SDK and YNX_ORIGINAL_CLOUD_ROOT from the P03 review tests.
It stages a modified copy of the pinned PUBLIC interruption test only. It
checks the real gateway response and the signer spy under a non-root peer.
It never registers the test process. The native binding uses Node's private
socket handle to inspect the exact connected descriptor. Verify this again
on any Node update. A missing handle fails closed.

Only the separately commissioned core adapter may supply
createReservationInspector(acquireOriginalReadLease) as inspectSignerReservation.
The acquisition method receives the original admission, immutable selection
and bounded signal. It must return an exclusive connected, unread, binary
net.Socket as socket, installer containing the independently pinned lowercase
hex cdhash and auditSHA256, assertCurrent({signal}) returning true only for
the same retained context, and release() throwing on any cleanup debt.
Acquisition and validation must honor cancellation and retain the original
operation and installation authority. The process must be root and match
both pins at each check. Never learn the pins from the live socket. The
operator owns cleanup on partial acquisition. The wire module alone does
not check identity and must never be exposed as a provider.

Keep one inspector instance for the lifetime of the admitted operator. The
five-second timer bounds the asynchronous caller even when a provider ignores
cancellation. It cannot interrupt synchronous native work. The original
request digest remains busy until late acquisition and cleanup settle. A
failed cleanup fences that request for this inspector's lifetime. Resolve
cleanup debt with the original custodian before replacing the operator.
No local timeout or process restart authorizes a retry. Other original
requests remain independent. Persistent ownership stays with the host.

The development tests use isolated unprivileged child processes. They check
framing separately from the refusal of an unprivileged peer. An authenticated
root connection, commissioning, installed approval policy, and a positive
original Go receiver observation remain unverified.

### Offline cross-language observation

Run the pinned development builds without Docker, databases or a privileged
installer. Use a fresh absolute output directory with the same offline Go
environment used by assemble.py.

    python3 node/check-wire.py "$RECEIVER_BUILD" "$NODE_BUILD" "$NEW_OUTPUT"

This check targets Go inputs 3c145bec and Node BUILD.json df819cfb. It checks
their hashes before and after the run, and overlays only the Go test files.
The unprivileged child uses the actual Node addon for macOS peer observations.
Four cases exercise wire framing on an isolated connection. The Go receiver
has no review transaction, so even the matching selection must return unknown.
The fifth case invokes the operator and requires that it refuse this non-root
peer before any request is delivered. A sixth case passes an accepted Unix
stream through installerHostLease. With no reviewer decisions the read-only
transaction rolls back and the IDE sees EOF without a registration result.
The installation checks use a second Node process on a dedicated socket
and the real macOS identity reader. They verify that an operator reaches
review once even under concurrent entry, while missing peers, changed
process pins and swapped stream roles are denied. The independent approval
records are absent and the database driver only observes transaction scope.
Test identities observed on this socket
must never be used as installation pins. This does not establish a successful
authorized registration.
