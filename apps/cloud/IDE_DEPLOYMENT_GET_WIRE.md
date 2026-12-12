# Original deployment GET receiver

The existing product read routes are:

| Suffix after `/api/v1/ide/deployments/ORIGINAL_REQUEST` | Meaning |
| --- | --- |
| empty | Original operation status |
| `/logs` | Original operation and runtime logs |
| `/runtime` | Observe the same original instance |
| `/usage` | Observe usage of the original instance |
| `/usage/records` | Read retained original usage records |
| `/billing/UTC_DAY` | Read the original sealed bill |
| `/billing/UTC_DAY/native-intent` | Read original invoice-intent DATA |

These routes have no query-parameter semantics. The Cloud product boundary
rejects a query (including an empty `?`), a nonempty/streaming GET body, an
encoded path alias or a route/operation mismatch. It leaves the original URL
unchanged and does not strip a query before authentication. Billing days must
be canonical calendar dates. Project runtime proxy URLs have a separate scope.
The raw original RequestURI must equal the selected canonical path too; a
previously stripped query or rewritten URL cannot hide its original target.

The original request and operation remain selected until response return. The
seven handlers recheck the same request context, raw target, route, Host and
header snapshot, and reread the original account/operation journal on both sides
of the existing Source/current call. A changed resource, artifact, original
instance or stored observation refuses the late result. Nested operation DATA
is copied before comparison; restoring changed inputs cannot revive that read.
A canceled request keeps its executor inside the original synchronous handler
until the executor returns, then refuses its late DATA. This is product custody,
not a replacement for the Native sender's physical join/close.

The existing Auth-owned `original_source_nonce.go` transaction and original
`auth_ide_http_read_nonce_schema` / `auth_ide_http_read_nonces` remain the only
HTTP-read nonce journal. These product fences never decode V4, consume a nonce
again, create a second replay table or turn a journal row into authorization.

This selection is not authentication. The original Auth writer owns accepted
proof header/version, independent per-request identity, original operation,
principal/current verification and the receiver/producer protocol. Cloud must
consume that same-version implementation; it must not reinterpret V5 POST or
E11 signing as GET permission, or make the old V2 receiver more permissive.

The original SDK's frozen finite-GET contract selects existing V4:
unsigned21/E5/N1 and `x-ynx-product-session-proof-v4`, using an empty GET body.
Its original handoff is 3107 bytes, SHA-256
`336aa6496418440d86b61485b40e125d191478612cc0c52269a43eb9e19b54d6`.
This supplies the primary wire contract; the old V2 receiver does not thereby
accept it. The original Auth receiver and Native producer/sender must be
consumed together when their exact code handoff is ready.

The normal composition now accepts the original Auth finite-GET closure
`frozen-principal-90fBid/HANDOFF.json` (4320 bytes, SHA-256
`14c503e45a90e966caf1ec907fdffc8e1b88a14b8775079ef85566c21bb87e02`)
as the optional fourth argument to `compose-deployment-v2-auth.mjs`. It verifies
all 32 supplied references and five original-source CAS rows, then composes 11
Go leaves with the same normal Source/DB/Core. The recipe records
`cloud_auth_finite_get` beside the original build tags. It does not run the
supplied v3 migration or install the fixed SDK child into a protected runtime.

The selected normal topology is `securelink.NewHTTPServer` through
`pendingConn` to the same `native.Context.Server`. The frozen Auth factory above
takes Go `tls.Config`; that object is not the selected LINK/OpenSSL listener.
Its Go TLS activation path has been removed from normal Cloud startup. Until
original LINK/Auth supply the reviewed strong listener owner and same-context
local DER identity, the tagged consumer refuses finite-GET attachment and keeps
all seven reads unavailable, including when an old principal exists. Neither
JSON, a dummy TLS config nor a ready bit can replace this owner. The legacy
plain health/service entry remains separate and supplies no PQ/Source grant.

The subsequent concrete receiver closure `frozen-receiver-01B4qt/HANDOFF.json`
(3068 bytes, SHA-256
`fb2a50b4eaf764b732502cc2bcc8409b0aa82e4fa29d57487e3fd4e75a760344`)
replaces the old Go TLS constructor with `*securelink.OriginalServerTLS`.
Cloud's `cloud_link_finite_get` consumer uses that exact concrete owner in its
private startup and the actual zero-input `OpenOriginalServerTLS` entry when
none is already supplied. It retains a nonnil partial before status, calls
`owner.Serve(existingHTTPServer)` and passes the same owner to original Auth.
This path accepts no replacement listener, key path, TLS config or provider.
`CurrentOriginalRequest` observes the actual listener's private connection;
Auth performs full-current observation outside its Source/Store lock, then
rechecks the original private fence. No public DATA or ready flag substitutes.

Shutdown retires the owned listener first to wake Accept/cancel connections,
then waits for original HTTP requests and the Auth receiver. LINK `Join(ctx)`
returns an error; `Close()` alone does not prove closure. Cloud releases its
parent only after `Lifetime().PhysicalComplete`, retaining unresolved borrow/FD
debt and first failure for cleanup continuation. Auth's resource borrow uses
`Release()(bool,error)` and its lease uses `Close()(bool,error)`; those booleans
are physical cleanup observations, not admission.

Current LINK inputs remain an observed WIP source snapshot, not a frozen Native
profile or real TLS business acceptance. Enabling the matching build tags or
passing empty-Root refusal controls does not supply reviewed issuer mathematics,
Root rows, actual credentials, an approval signature or a running deployment.

The optional fifth composition argument consumes the frozen incoming-request
context successor `frozen-context-AfnA3o/HANDOFF.json` (2164 bytes, SHA-256
`b095c2d812d755afd60969ff4998bb9b7b5f0ce6670679e71fb5e37c5128cb0a`).
Its two exact production CAS updates bind principal/current to this server
request context, so an ended status request cannot qualify or invalidate a new
logs request. It does not change the client's reusable Host logical context,
clear UNKNOWN or consume a new nonce for current checks. Independent receiver
release, actual Source/DEVICE/project current and the original nonce transaction
remain mandatory; none of these source inputs is real approval/signing proof.

Normal shutdown retains every original HTTP handler through actual return,
including after a closed connection/canceled context. Only then may the
receiver retire/join/close ahead of the borrowed pool and Source. A pending
handler/receiver prevents parent release; cleanup continuation uses those same
objects and retains the original failure. No replacement Source or nonce is
created during cleanup.

The signed origin belongs to the registered product/client (`app://...`), not
the remote HTTPS service. Registered service origin, SPKI, fullRef and actual
receiver/session scope must independently match. A normal `fetch` or an origin
comparison does not prove this TLS/SPKI boundary.

Cloud's SDK preserves local read selection across proof acquisition, dispatch
and response decoding: the original SDK instance, endpoint, sender, proof
callback, path/method and returned header snapshot must stay the same. Its
private WeakMap records DATA consistency only, not Source/Root or TLS authority.
Application origin is not synthesized from the target URL. A changed local
selection fails without switching the request to a replacement destination.

The original IDE Host may supply `originalRequestContext`, the very same frozen
object with one own data property, `signal`, containing its original AbortSignal.
Cloud forwards it as the proof callback's second argument, separately from the
unchanged four-field GET request. Status, logs, runtime, usage, retained usage,
original bill and original invoice-intent reads share this object through their
internal reads; inspection also retains it across both runtime observations.
The transport receives that same signal. Mismatched, mutable, accessor-bearing
or extra-field contexts fail before proof acquisition. Legacy callbacks still
receive one argument; Cloud creates no replacement context or authority.

This context path currently belongs to the direct V2 client used by the original
IDE caller. The retained-file command session owns a separate local cancellation
controller and does not yet accept this Native context. Its local wait controller
must not be presented as the original Native request context. A matching
Source-owned sender remains necessary; PUBLIC context/transport tests supply no
signing, TLS pinning or Source admission evidence.

The Go server binding implementations are in the original Auth source closure,
not JavaScript wallet-auth exports. The consumed normal composition is
`auth-cloud-ide-normal-composition-4/internal/developerauthority/`:
`deployment_v2_source.go` defines `originalDeploymentV2Project` and
`AuthorizeDeploymentV2Read`; `deployment_v2_recovery.go` defines `recoverySource`.
The original supplier is `cloud-ide-auth-normal-closure-successor/HANDOFF.json`
(2482 bytes, SHA-256
`8107812a583581242f72b41ef16c165535d6d0c51087c49109166829c7fdfc4f`).
P04's normal-auth-source-consumer handoff records its actual matching Go build.
Neither those implementations nor a project projection supplies registered
Source/current or a JavaScript GET proof caller by itself.

Execution/recovery preserve the full project Ref, account, separately selected
Catalog project, resource approval and payload/content bindings. The original
workspace record is a caller selection, not that authority. The production
chain must retain the same concrete Source owner and current checks. Ordinary
Wallet current, a bearer, a header fixture or self-reported Root cannot fill it.

The new product-wire tests exercise actual registered HTTP handlers without
Auth supplied: canonical reads remain 503; ambiguous reads are rejected before
Source acquisition. These are refusal/selection checks, not proof or business
success. The previous complete CLI candidate remains frozen and is not silently
updated by this receiver source work.
