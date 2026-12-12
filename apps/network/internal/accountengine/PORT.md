# Original account engine port

The normal launcher owns both original `exec.Cmd` values and their sole
Start/Wait operations. This package owns an independent unnamed AF_UNIX pair
for the fixed purpose `wallet-mobile-committed-account-proof-v1`. It never
constructs an Application, selects an account, registers an engine string,
constructs Root/Source authority, or sends account proof frames.

Normal launch order:

1. `Prepare(ctx, coreCmd, independentlyPinnedCoreSHA256)` returns an owner,
   including any nonnil partial returned with an error. Preserve that owner.
2. `AttachNativeHost(ctx, nativeCmd, independentlyPinnedNativeSHA256)` appends
   the other endpoint only to that original, unstarted Native host command.
   `CoreInheritance()` and the returned `Inheritance` expose the actual child
   FD positions to the original SDK bootstrap producer; they are not FD inputs.
   A composing launch owner first calls the read-only
   `CheckOriginalCommands(ctx, coreCmd, nativeCmd)` before assuming cleanup
   responsibility. A mismatched owner is not sealed, retired or closed.
3. Append Current4 and other independently owned launch ports, then `Seal(ctx)`.
   Each purpose keeps its own pair. Seal freezes the complete launch recipes.
4. Call `BeforeStart(ctx, cmd)` for each original command immediately before
   the original launch owner's Start. After successful Start, call
   `Started(ctx, coreCmd)` and `NativeStarted(ctx, nativeCmd)`. Started mints the
   sole `*Port` after actual PID/UID/start/image checks. A late error preserves
   the original started process handle in this owner for later observation.
   `BootstrapEndpoint(ctx, originalCmd)` returns only its original descriptor,
   device/inode and fixed purpose after BOTH original children are started and
   independently live. It accepts no descriptor or selector as an input.
5. After the original sole Wait returns, pass its exact command and result to
   `NodeWaited` or `NativeWaited`. Neither callback performs another Wait.

`Port.CurrentData` rechecks the same held process, executable bytes, start
identity, both original socket objects and their kernel creator credentials.
Socketpair credentials initially identify the creating launcher. Darwin can
change the peer PID when an inherited opposite child starts reading. Only the
creator or that exact opposite held child is accepted; the alternative child
must have actually Started and pass a fresh OS UID/start/image check. An
arbitrary same-user PID is rejected. DATA includes no business grant. It always reports
ReadProofAvailable, RootAdmission and SourceAdmission as false. The physical
port may be associated with the same original protected Auth EngineSource;
`engineReference` remains a projection of that source, never a lookup key here.

`Borrow` holds local callpoint lifetime only. Owner or Port `Retire` cancels every local
lease context and prevents new borrows; each original borrower must still
Close its lease. `Join` waits for those actual local borrowers. `Close` and
`DrainBeforeNodeClose` wait for them before shutting down and closing only the
owner's two endpoint copies. Timeout retains outstanding leases and sockets.
No child is killed or waited by this package.

Drain distinguishes local users from physical local descriptors.
`RemoteCompletionKnown` and `RemotePhysicalComplete` remain false, including
after local close or original child exit. EOF, socket shutdown and process
Wait are not a remote account-reader release acknowledgement. The original
Core and Native/Auth owners must settle their own proof/source debt before
their parent stores or Root resources are released. The formal SDK account
wire and the original Core handler bound to its actual Application remain
separate integration requirements; this package supplies neither a substitute
proof codec nor a successful account reader.
