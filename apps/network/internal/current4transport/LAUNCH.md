# Normal two-child launch owner

`NewLaunchOwner(ctx, core ChildSpec, native ChildSpec)` takes the two original
normal owner's unstarted Cmds and independently expected executable hashes. It
owns their Start, held Process handles, and exactly one Wait goroutine each. A
Node Manager must not call Cmd.Wait again. Existing stdin is refused, and the
normal owner still supplies fixed argv, cwd, explicit environment and image
selection; none is accepted from browser data, a capsule or a provider.

The constructor attaches each endpoint using Pair.AttachChild's actual returned
FD, including any existing ExtraFiles, installs its own stdin pipes and seals
the original command objects. Start performs BeforeStart/actual Start/Started,
checks the actual processes before and after each capsule write, then sends
only the fixed private P09 YNC4LCH1 launch DATA envelope. That envelope is not the
SDK Current4 wire, Root, principal selector, clock or permission. The random
nonzero generation is a same-launch label only. Socketpair creator credentials
refer to the parent, while Core/Native child start and image identities come
from the actual held commands. They remain distinct.

After an actual Start, even a post-start error retains that exact process and
its sole waiter. Start returns a partial result through the same LaunchOwner;
when Native/bootstrap fails, a started ordinary Core is retained for its Node
Manager instead of being silently killed. The Manager checks its original
request cancellation and ProducerRunning(ctx), then either adopts that actual
ordinary process or explicitly Stops it. Production release, peer, Root and
original Native entry gates are independent and remain required.

ProducerWait(ctx), also spelled ManagerProducerWait(ctx), waits only the
already-installed Core waiter and returns the actual Core Wait result.
NativeWait(ctx) waits only its Native waiter. ProducerRunning(ctx) independently
checks the same OS start/image identity and fences the waiter before returning;
CoreWaitComplete and NativeWaitComplete are read under the owner mutex. No
status operation reads Cmd.ProcessState concurrently with Wait.

Native exit or CloseChannel closes this channel and its Native host. The Core
Node remains held/running until its Manager explicitly Stops it. Core exit
closes its invalid channel and stops Native. Before its original Interrupt/grace
operation, the Manager calls ExpectProducerStop(): this marks only the same
owner's stop intention, seals the channel and stops Native without killing
Core. Expected Core exit0 does not become ErrChildExited. Expected forced exit
errors remain in ProducerExitError/NativeExitError, separately from channel
first error; only those exact known Wait errors are filtered from physical
cleanup returns. Custody/identity errors and old first causes are preserved.

Stop/Close is explicit whole-launch shutdown: it stops only the held Process
objects, joins their sole Wait callbacks and closes the original local channel.
The direct whole-stop fallback currently kills those held objects; the normal
Node Manager retains its existing Interrupt/grace operation before ProducerWait
and final Stop. A canceled Stop keeps the same owner/debt for later Join/Stop.
No stored PID, automatic Node restart, re-CAPTURE or alternate channel is used.

The parent's C++ private mother restores the exec-cleared CLOEXEC bit, reads the
bounded stdin capsule once with exact EOF, independently checks its expected
image pins and OS process/socket identities, and can transfer the original FD
once. Neither that transfer, actual child Wait nor local channel close is a
remote semantic JOIN/CLOSE receipt. ProductionAdmission and
RemoteCompletionKnown remain false here.

The normal fixed Core bootstrap hook, qualified Native host/profile, original
Root/peer receipts and protected Source bodies must be supplied by their original
owners. The PUBLIC package child and the actual C++ mother PUBLIC test are not
those production supplies. Mac CI discovers the two narrow tests in
current4_launch_module_test.go; its C++ test compiles the actual mother with
ASAN and UBSan. LeakSanitizer is unsupported on the tested macOS platform, and no
leak-sanitizer success is claimed.

## Optional original account-engine composition

The normal owner first calls `accountengine.Prepare` for the original Core Cmd
and `AttachNativeHost` for the original Native Cmd. Then
`NewLaunchOwnerWithAccountEngine(ctx,core,native,engine)` checks those exact
command pointers without adopting or closing a foreign owner. It appends the
separate Current4 endpoints and private stdin, seals both complete command
recipes and notifies both original owners around each actual Start and sole
Wait. There is no generic callback, raw FD setter or string engine registry.

With this typed account owner, the private launch envelope is version2. Its
original identity prefix is followed by exactly 24 bytes: BEu32 purpose kind1,
BEu32 actual account descriptor, BEu64 device, BEu64 nonzero inode. The descriptor
comes from the original owner's live BootstrapEndpoint after both Started
callbacks, not an assumed descriptor3. The purpose is fixed to
wallet-mobile-committed-account-proof-v1. Current4 and account socket identities
must differ. Without this owner, version1 bytes remain exactly unchanged.
Neither envelope selects a canonical account owner or contains an account proof
request. The original Core App factory's private prebind supplies that selection.

`AccountEnginePort(ctx)` returns only the same original minted `*Port`, after
actual CurrentData checks, and takes no account selector. Its data still reports
ReadProofAvailable/RootAdmission/SourceAdmission false. Native exit retires both
local resource ports and cancels account borrows; it leaves the ordinary Core
process to its Node Manager. Before Interrupt or closing Node stores, the
Manager calls `DrainAccountBeforeNodeClose(ctx)` and checks actual local-user and
local-descriptor completion. Stop does the same before killing Core. A canceled
borrow context alone does not return that borrow: each original lease must Close,
or the same Core/owner remains held. RemoteCompletionKnown and
RemotePhysicalComplete remain false even after local drain.

Darwin can update LOCAL_PEERPID to the actual opposite child after that child
uses the inherited endpoint. The account owner accepts only its original
creator or the exact opposite held Cmd.Process with fresh UID/start/image
readback; arbitrary or unstarted peer PIDs still fail. Linux creator credentials
are not misreported as an exec-child identity. The actual C++ mother and genuine
account channel apply the same independent process/current checks. This observed
OS behavior and its original failures are preserved in the successor handoff.

PUBLIC fixture Go code checks both real endpoints and never sends an account
OPEN/selector. Separate actual C++ genuine-channel controls use the original
SDK's frame codec, report NotReady DATA, preserve reply atomicity and UNKNOWN,
and distinguish local physical drain from remote account-reader completion.
They do not provide a production Core account-proof handler, selected Source,
Root, Native authorization or an account proof.
