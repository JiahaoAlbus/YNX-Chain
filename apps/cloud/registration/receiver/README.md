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

Use the private installerOperator entry points below. Internally, installerHostLease acquires the review transaction and transfers it with the retained peer into originalInstaller. Any uncertain effect requires read-only reconciliation under the original ID. The receiver releases both resources on exit.

The host retains the previously reviewed record digest and the independent generation alongside the physical directory pin. Provide one installerFenceStore under the same operator with exactly the retained request, operation, subject and record digests. Select the reviewed installation ID and directory chain from this same lease. The operator supplies authenticated primary connections to the independent PostgreSQL authority. Its DBA installs r5-store/installer_fence.sql separately. No part of this receiver creates a slot or resets a spent one. Exclude previous writers before admitting R5. Never link the R3 and R5 archives together.

The initial lease alone may carry a spend pool. Read recovery must omit both spend pool and spend login. A failed spend or uncertain acknowledgment leaves the operation unresolved even if the local directory still contains the original marker. The independent store must survive restoration of that directory. No check inside this module proves external generation continuity.

The native adapter checks SDK framing, retains one directory holder for the synchronous operation, calls the same Go review transaction between current-directory checks and leaves enterOnce to the original SDK. A successful installation does not produce a signed deployment. The IDE consumes only an independent subsequent read. A positive recovery observation requires the original SDK to confirm the stored registration.

## Operator integration

The protected application host calls retainInstallerOperator(selection,
owner, stream) once per operation. It transfers an independently approved
operatorSelection, its live originalInstallCustody and the accepted Unix
stream. The returned operator consumes the stream and lease even on failure.
The host keeps ownership of the database pools. Supply them only from the
admitted configuration. The application owner must check the full live
identity, scope, generation and revocation contract on every callback.
A cached selection or IDE input cannot supply that lease.

The retained admission checks every fresh application observation against
the original operation and installation mode, verifies the four stored slot
digests and recomputes the SDK record hash from the approved subject and
the ordered decision file pins. This comparison cannot supply the expected
digest or authorize the selected files. The receiver separately verifies
the held files, live decisions and SDK encoding.

After privileged admission, initial installation checks all seven fields
on the independent read connection. A missing slot or a committed spend
stops before the native writer. Only an exact unspent slot permits a new
live binding check and entry to the SDK. Concurrent callers still compete
at the SDK's conditional spend. Read recovery never calls this preflight.

* For first installation, call installSelected(ctx) on a dedicated operator
  channel. Both the independently admitted operatorChannel and the original
  initial flag must be true. Supply the original R5 slot key, read and
  spend pools, and a separate read-only review pool with both decisions.
* For recovery, call observeSelected(ctx) with a freshly authenticated
  read channel, both flags false, no spend pool and the same original slot.
  Never derive the selection or role from an IDE frame or socket address.

Supply two selectedDecision records in signer-installation and native-release
order. Each carries the independently retained OriginalVerifierFile path,
length and SHA-256, the original authority commitment and the minimum height.
The operator accepts no inline envelope or replacement path from the IDE.
The install host opens both files inside the first authenticated peer check.
It reads the original bytes from those descriptors, checks the independent
database receipts and signatures, then checks the same descriptors and names
on every later custody read and at release. A late change or failed close
leaves the result UNKNOWN. Recover only by original operation and original
pins. These references do not supply trust or create an installation slot.

The operator constructs the R5 store and installerHostLease internally.
Distinct pool pointers alone cannot demonstrate independent services.
The same kernel-observed process is retained across review and native calls.
The IDE has no access to the installation method.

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

The unprivileged PostgreSQL test uses ephemeral PUBLIC decisions and
separate macOS processes. Their observed identities and in-memory application
selection are test inputs only. Both installation and read entry points
reach native binding and stop before privileged access. Additional cases
replace a selected file with identical bytes, edit it during native callbacks,
and remove it on release. These peer checks use disconnected store handles. Do not run as root.

The same run separately exercises the SDK R5 store against a disposable
PostgreSQL database. The test creates a PUBLIC slot for the same two decision
files, commits its one permitted spend and exits with code 71 before writing
any local marker. The runner disables the spender, restarts the database and
opens the pinned decisions and original slot in fresh read-only processes.
All seven slot fields must match. A spent slot alone leaves the result unknown.
A private diagnostic distinguishes this case from an unavailable slot without
exposing database state on the IDE wire. The receiver checks the slot after
native cleanup before returning any positive observation. It never repairs
a marker or retries installation on read. This test does not exercise a
privileged install, account enrollment, human signing or deployment.

For the temporary PostgreSQL 16 socket runner documented in the parent
directory, pass --local-pg-bin and the physical bin directory immediately
after qa.py. The final --receiver argument remains required.

## macOS caller identity

The private operator retains an already accepted, exclusively owned Unix stream for the entire request. Wrap its original application lease in retainedPeer. The operator supplies the independently selected effective UID, digest of the original process audit token and 20-byte CodeDirectory hash. Never learn these pins from the first connecting process. The audit binding is specific to the live process. A newly admitted process needs its own verified session to read the same historical operation.

The receiver checks the kernel token and dynamic Security.framework guest on both sides of each original read. It does not accept a PID, process name, application path or signing certificate from the applicant. It leaves connection closure and delivery of the result to the operator. Do not allow descriptor transfer or sharing. This check covers the connected process only. The operator still authenticates the application request, live account and scope, selects independently approved code, maintains rollback and revocation evidence and supplies the original installation facts. The component never opens a listening socket.

### Private IDE reservation read over a connected stream

observeSelected passes the admitted peer and its exclusive Unix stream
to originalInstaller.serveReservationRead after acquiring the review.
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

This check targets Go inputs 156d4914 and Node BUILD.json df819cfb. It checks
their hashes before and after the run, and overlays only the Go test files.
The unprivileged child uses the actual Node addon for macOS peer observations.
Four cases exercise wire framing on an isolated connection. The Go receiver
has no review transaction, so even the matching selection must return unknown.
The fifth case invokes the operator and requires that it refuse this non-root
peer before any request is delivered. A sixth case passes an accepted Unix
stream through installerHostLease. With no approved reviewer anchors the read-only
transaction rolls back and the IDE sees EOF without a registration result.
The installation checks use a second Node process on a dedicated socket
and the real macOS identity reader. They verify that an operator reaches
review once even under concurrent entry, while missing peers, changed
process pins and swapped stream roles are denied. The independent approval
records are absent and the database driver only observes transaction scope.
Test identities observed on this socket
must never be used as installation pins. This does not establish a successful
authorized registration.
