# Windows local workbench lifecycle source

The project can prepare separate runtime and state directories for its exact
AppContainer SID. Protected ACLs are checked on reopening; runtime is
read/execute, while state has a low mandatory integrity label and scoped write
access. The original profile and workspace are not granted to that SID. Runtime
extraction now uses the sandbox runtime directory. Windows-only tests cover a
foreign SID, ACL changes, and a child attempting runtime, state, and private
profile access. These tests have not run on Windows: ancestor traversal,
executable access, and integrity label behavior remain unproven. Preparation does
not enable task admission or establish a working local entry.

For the Windows local backend, presentation state requests now use the inherited
project broker. The trusted host maintains a project-bound append-only UI
journal, rejects incomplete or foreign records, and retains an existing legacy
UI archive instead of silently replacing it. This is not a migration of that
archive. The current frontend local-storage activation still relies on the macOS
native bridge; Windows activation and the main-window connection remain open.
The journal codec and broker have portable regression tests; the Windows ACL and
restart test exists but has not run on Windows.

The normal WPF entry remains the inherited hosted workspace client. A local
folder candidate now calls the project/session launcher, a separately scoped
HTTP/WebSocket gateway and the local close barrier. A loading shield and disabled
WebView input remain until the original draft service completes recovery. Windows draft reads and
writes now pass through the project-bound host broker and use the original a/b
snapshot format; interrupted and conflicting records remain read-only. No new
Windows installer or usable local workbench activation is claimed.

`WindowsJobProcess.Start` is a lifecycle primitive for a trusted caller. It checks
the executable's installed location, but does not call `LocalWorkbenchPayload.Inspect`,
verify the Node version/core tree or broker filesystem/network access. A future
entry must establish isolation/project binding and inspect its payload before
enabling Start. The separate inspector requires the exact Windows x64 pin, archive digest,
explicit `localWorkspace` opt-in and bundled Windows Node 26 input. Node metadata
is a producer-owned `Resources/runtime/node-runtime.json` with schemaVersion 1,
architecture `win32-x64`, exact `nodeVersion` (e.g. `v26.7.0`) matching the composed
distribution's requiredNodeVersion, and lowercase SHA-256 `sha256` of `node.exe`.
Missing/changed metadata, Darwin artifacts, foreign executable locations,
reparse-point ancestry and an incompatible PE machine fail before process start.
`LocalWorkbenchPayload.Extract` now stages a fresh archive under a private project
profile and checks the archive digest, bounded paths and types, extracted inventory,
tree hash, manifest and lock. It reserves 2 GiB of free space and retains failed
staging for diagnosis. It does not authenticate any account or establish isolation.
The extraction code has portable fixture coverage; a Windows producer archive and
Windows filesystem execution have not yet been verified.

The lifecycle component locks only its OS-user profile with `FileShare.None`,
creates an unnamed Job with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, creates its own
Node child suspended with non-inherited handles, assigns the child, then resumes.
It never opens a process by PID or attaches existing processes to the Job.
Startup failures close the handles/lock and terminate only the newly created
child. Backend exit closes its own Job to terminate detached terminal/helper
children and releases process/profile handles before its Exit task resolves.
`DisposeAsync` closes that Job
and awaits the owned backend exit without blocking the UI thread. The Job's
kernel lifetime also covers abrupt termination of its owning app process.

The candidate session verifies the extracted runtime tree against its producer
pin, binds a project/profile, builds a limited environment, starts the backend
off the UI thread and probes the host gateway before navigating WebView2. Native
close asks the local frontend to resolve dirty editors, flush state and stop
debug sessions before disposing the owned backend. Draft restoration and close
flush use the host broker; missing or damaged original records block the local
editor rather than falling back to browser storage. Windows device validation
of the ACL, atomic replacement, inherited handles and GUI remains outstanding.
`WindowsJobProcess.Start` requires a project-specific
`WindowsAppContainer` without ambient capabilities, confirms the suspended
process token and project binding, and only then assigns the Job and resumes.
The Job itself remains a lifecycle boundary. Resource brokering is incomplete and
real Windows AppContainer behavior is not yet verified; no Wallet, Chain, AI
or canonical identity authority is supplied.

The launch primitive can now create three host-owned duplex pipes and pass only
their child endpoints plus three NUL standard handles through an explicit handle
list and Node/libuv startup descriptors 9, 10 and 11. It binds the file broker and
task relay to the original project before resuming the child. The inherited task
channel is used by backend cancellation and extension-side original-terminal
recovery. The independent owner now requests a project AppContainer for its
worker and verifies the reported target token before recording it. Its actual
Windows/ConPTY behavior and project/runtime resource grants remain unverified.
Each worker identity is derived from the original project and task request.
The retained ConPTY native source can be transformed to create its target
suspended and verify both tokens and Job state before resuming; the isolated
binary candidate must be built on Windows and has not yet been staged or tested.
`build-windows-conpty-isolated.mjs` creates a fresh candidate from pinned source
and supplied hashed inputs; it records compiler provenance as unattested and
Windows execution as unverified. It does not replace the currently staged
`conpty.node` and its output is not a release or authorization proof.
Both the owner and inherited host relay refuse new task admission until that
execution path and its resource boundary are proven; original recovery remains
available.
The session launcher invokes the primitive, but the local readiness check keeps
the editor hidden while original draft recovery is unavailable. The Windows-only
native descriptor test is in prebuild but has not been run on Windows.

Known retained inputs include Theia node-pty 1.2.0-beta.12 Windows x64/arm64 ConPTY
prebuilds. They have not been loaded by an actual Windows Node 26 process. The
owned checkout has no bundled Windows Node, no Windows sealed Theia artifact and
no retained fixed WebView2 runtime; its drivelist binary is Darwin arm64. These
missing inputs are not downloaded or replaced with a hosted page by this source.

macOS cross-compilation checks C# source, and portable tests exercise the owner
protocol with a real local PTY. P/Invoke struct layouts, Job failure/descendant/
handle behavior, Windows ACL, Windows ConPTY, WebView2 and installed Windows GUI
remain NOT_VERIFIED until a real Windows build and execution.

The original-task owner now has a separate `WindowsTaskOwner.csproj`, an
exclusive protected journal and owner lease, a current-user pipe with a separate
capability, and a retained ConPTY worker. `WindowsTaskHostLauncher` verifies an
owner executable receipt and starts its own suspended child only when both the
desktop host and that child are outside any Job. It never breaks an existing Job
or opens a process by historical PID. The Windows producer can build the owner via
`scripts/build-windows-task-owner.mjs` and stage the pinned owner, Node and Theia
closure via `scripts/stage-windows-task-owner.mjs`; those scripts do not publish
an installer. The Windows-specific original-task tests are included in the Theia
prebuild and fail rather than skip on a Windows producer without .NET.

This is not yet a verified local Windows IDE entry: Windows producer inputs and
installed GUI evidence are not supplied. A new protected task journal must only be created
for a provably new profile; an absent journal on an existing profile is not
permission to replace an unresolved original operation. CustomExecution task
recovery on Windows is also not yet connected.
