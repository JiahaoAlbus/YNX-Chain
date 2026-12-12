# Original stable Core adoption packet

These are private `package consensus` source files for the original Core owner.
They are not a public P09 Source API or an alternative App/Node implementation.
Use the matching frozen stable-host Core successor (HANDOFF 7ec7fe54...) and
Auth's stable matching successor (HANDOFF a96c0fbc...). The previous c943 adapter
and all 17 V1 source bytes remain in the immutable source-parent-v1 snapshot;
its old tests/H are retained and are not presented as stable-host evidence.

Normal Core constructs its actual Node/App ONCE with NewPQObserverNode, then
calls the supplied real bindPQObserverAccountHost(actualNode, actualApp) once.
No account, Source minimum height or approval window is needed to bind that
stable host. Node.Start stays with the actual Node owner and does not await an
account proof Ready status or an unavailable Source.

For a qualified original Source, Core's private entry uses its independently
qualified compiled triple image profile, original process context and original
v3 stdin capture. It receives the Source-only control BIND/CANCEL from the
actual Native strong getter producer, keeping the original absolute deadline.
The same private context then calls:

    scope, err := sourceCtx.attachOriginalAccountScope(stableHost, originalLaunch)

Install observer_account_bridge.go.core as .go beside the actual stable Core
private host. This adapter calls host.attach; it never calls a Node constructor,
Start or Stop, opens a database, or resolves an engine reference. The context
must be bound to that exact original captured owner/Conn/generation, not equal
fields. Retain every nonnil scope on paired error and close the same scope;
its once bit and first cause forbid retry or resumption after UNKNOWN/cancel.
Original capture failure after adoption also retains closeUnused debt for the
already-qualified held File/Conn objects. Never re-adopt a reused raw FD.

Deadline/Done/Err come from the genuine Source producer's immutable deadline
and cancellation/loss, intersected with that same process context. No Source
context is made from Background or a fresh timeout. Terminal cancel/expiry
seals only that scope. The actual observer, App and stable host stay owned by
the normal Node owner and continue independently.

Apply account_wire_cleanup.patch to separate productive Source cancellation
from actual SDK97 transport-owner termination. The same canceled reader can
receive RETIRE/JOIN/CLOSE and CLOSED-with-failure-present/code0. This does not
renew Source time or permit productive work. Only explicit owning transport/
Node teardown closes the conn/worker. Native must drain its actual child before
releasing the same genuine Source; EOF/local FD cleanup is never that receipt.

The new narrow TestPQProtectedSourceParentStableHostScopesPUBLIC composes this
private clock with the actual stable Node/App/handler across two PUBLIC scopes,
checks first Source cancellation and same-reader CLOSED, then the second actual
H11/H12 proof with an independent Source deadline and no Node reconstruction.
It is an actual-App test-only overlay, not two qualified C++ acquisitions.
The opt-in discoverable wrapper is
TestNetworkSourceParentStableCoreScopeContinuity, with the matching original
source supplied as YNX_SOURCE_PARENT_STABLE_CORE_BASE. Without that original
source CI reports a skip; it does not simulate the actual App.

The original process identity implementation is reused from P09 localipc's
four resource_identity source files. Core must include that same source closure.
Kernel credentials alone do not qualify a Source: creator or exact opposite
child must also match independent images, actual start identities and PPIDs.

## Current private transport limit

v3 currently captures one account-purpose pair and one SourceParent pair once
for the lifetime of that original launch. The global original stdin capture
cannot be replayed and the old FD cannot be reset for a second Source. The two
PUBLIC fixture scopes in the new actual-App test supply independent test-only
endpoints; they are not evidence of a production fresh-port broker. A stable
normal private broker/fresh-scope endpoint mint must be supplied by the P09/
Native original owner before later genuine Sources can use the SAME running
Core. No new broker grammar, SCM_RIGHTS endpoint, generic FD setter or public
listener is introduced by this adapter. SDK97 and Current4 wire remain unchanged.
The actual Native SDK HostPort/Reader and its eight OriginalAccountPurposeChild
functions remain Native owning CODE; this bridge does not fabricate them.

## Normal startup caller packet

normal_startup.go.core supplies the real exported once constructor
NewPQObserverNodeWithOriginalSourceStartup(process, config, actualApp, key,
logger), returning the actual Node plus an opaque PQObserverSourceStartup.
The original normal signal/process Context exists before construction. The
constructor creates NewPQObserverNode once and binds the real stable account
host once. The optional capture/Source BIND/attach runs asynchronously, without
requiring Source acquisition or proof Ready before Node.Start.

normal_observer_startup.patch applies this constructor at the actual
cmd/ynx-comet/observer.go callpoint, moves signal.NotifyContext before config,
writer lease and App construction, and separates optional Source failure from
the ordinary Node's exit. normal_observer_startup.go.core contains the complete
exact patched target bytes so the actual normal caller is compiled with the
private startup source in a test-only overlay. The original internal no-Source
constructor remains for its old callers; no artificial Source Context is made.

PQObserverSourceStartup.Close seals only this scope and cancels/closes the
negative SourceParent control. It never calls Node.Stop or closes an attached
SDK97 account conn. Join waits for the same actual worker and its SDK channel
EOF/cleanup debt; cancellation returns the pending same owner. SourceFailure
is separate from LocalComplete and from Node quit. EOF and local worker join
are never relabelled remote Source release or an SDK CLOSED acknowledgement.
A Native child must complete the actual same-reader SDK cleanup; explicit
Node/process owner teardown remains separate and can force local transport end
without proving that remote receipt. The normal caller logs optional Source
first cause/pending debt; ordinary Node Stop/exit errors retain their own path.

The fixed Core normal-entry independent triple-image profile producer is not
supplied. originalPQObserverSourceBuildProfile explicitly returns
ErrPQOriginalSourceProfileNotSupplied and does not read stdin or echo observed
image hashes as expected trust. That absence disables only the optional Source
attempt. The ordinary Node still constructs/binds once. Supplying this private
qualified profile is original Core/normal build owning CODE, not a public
setter, CLI/environment value, mutable callback or a reason to fabricate Root.
In particular a Core image SHA cannot be embedded in that same binary as a
self-referential independent trust root. The genuine original normal profile
must come from its independently qualified owner; this packet does not invent
that protocol or authority producer.

The new target TestPQOriginalSourceNormalStartupPUBLIC uses an actual original
cold App/Node to check one construction/binding, Source-only profile refusal,
no original stdin capture, preserved first cause, unchanged Node identity,
second-construction refusal and process cancellation before construction. The
normal command caller is also compiled with its real changed source. These are
not normal Root/Native Source admission or a Node.Start/listener test; retained
qualified C++ control evidence and stable two-PUBLIC-scope evidence are reused.
