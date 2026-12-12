# Private Current4 channel custody

This package owns one single-use AF_UNIX socketpair. It implements neither the
SDK wire codec nor a policy reader, principal selector, Source, permission or
Root. `Status.RemoteCompletionKnown` and `ProductionAdmission` remain false.
The fixed SDK grammar is identified by `WireContractSHA256`; no frames or
Current4 metadata are reconstructed here.

The normal owner constructs a real, unstarted `exec.Cmd` with an explicit
environment and canonical working directory. It independently supplies the
expected executable SHA256 to `AttachChild`. The returned `Inheritance.FD()` is
private host metadata for the original child entry. It must never be accepted
from browser JSON or used to invent a new Core flag. A second endpoint can be
attached to a different owned child, or `BindLocal` can bind the same actual
helper image for a future original Native entry.

After original fixed argument assembly, `Seal` freezes each actual command,
including its ExtraFiles order, file objects/identities, cwd, environment, args,
stdio objects, process attributes and cancellation function identity. The
original pair endpoints cannot be duplicated or inherited by the wrong child.
`BeforeStart` rechecks the actual command, image and endpoint immediately before
the normal owner calls `cmd.Start`. Calls must be serialized by that owner;
concurrently mutating a Cmd or calling Start/Wait is outside exec.Cmd's contract.

After **every successful Start**, the normal owner must call `Started`, even if
its context has expired or shutdown raced. `Started` first adopts the held
`cmd.Process`; an observation error leaves an explicit Wait debt. Child identity
comes from that actual held process plus independent OS start/image readback.
The module does not treat SO_PEERCRED's socketpair creator PID as the child.
File inode checks are local custody checks, not a cryptographic boundary against
the same UID.

The normal owner alone stops the held process and calls `cmd.Wait` exactly once,
then `Waited(cmd, actualWaitError)`. `Waited` also preserves an actual non-success
ProcessState if its caller accidentally passes nil. `JoinChildren` waits for
those actual notifications; it never invokes Wait or reaps a stored PID.
`Check` failures observed on an active sealed pair remain the first cause even
if later physical cleanup succeeds.

`AdoptLocal` has no public factory/provider argument. The production private
Native factory is not supplied and returns `ErrNativeEntryMissing` **without**
transferring the descriptor. A future original factory must adopt the original
FD, return partial custody before an error, and keep all original semantic
UNKNOWN/partial owner debt. A nil partial result is retained as unresolved local
transfer debt. Package-local PUBLIC tests exercise local custody only.

`Shutdown` closes the transport direction; `CloseLocal` releases only the same
parent endpoints and local Native custody. Concurrent CloseLocal calls share one
cleanup attempt; a waiter's timeout does not create a second cleanup owner.
Physical release and the sticky first error remain separate. Neither operation
stops a persistent Node, proves remote JOIN/CLOSE completion, nor closes the
App's whole liveSource. The original owner separately stops/Waits its child and
joins its local users. A persistent Node can therefore outlive this channel.

There is no channel reset, CAPTURE retry, listener, URL, SCM_RIGHTS bootstrap,
automatic Node restart or exported FD setter. Attaching a later channel to a
running Node still requires the original Core/P09 normal broker entry. Current
Core observer startup and the current Native archive do not supply that entry;
this package must not inject a guessed flag or promote an isolated test factory.

The existing cmd CI discovers `TestNetworkCurrent4TransportModule`. Its private
tests re-exec the already-built package test image as PUBLIC byte-pipe children;
they do not build or execute a Core producer or actual Native six-function host.
