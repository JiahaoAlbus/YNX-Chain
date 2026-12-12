# Normal privacy qualification intake

Build 67 calls `RoutedProductionQualification.acquireForWindow(mode:)` from
the routed window and auxiliary startup. The synchronous compatibility API
remains refusal-only. The async consumer implements a proposed original-owner
channel. There are no reviewed production peer or key entries in this tree.
No external approval has been received.

The actual intake sequence is as follows.

1. Read the reviewed Team operand from the actual application's sealed Info.
   Missing Team fails before executable/helper reads, Root IPC, backend or WK.
2. Check actual mode bundle identity and running `SecCode` against the existing
   Apple-anchor + reviewed Team + exact identifier requirement; obtain the real
   signing Team, identifier, code hash and executable path.
3. Check the app's sealed resources/all architectures with strict static code
   validation. Hash the actual executable through an `O_NOFOLLOW` descriptor,
   checking held file identity/size/mtime before and after reading.
4. Check the existing owned helper's exact identifier/Team signature and hash
   against its sealed existing `YNXBackendStartGateSHA256` operand. Record the
   app/helper/code/OS installation binding and recheck the app seal/current code.
5. Select a single source-reviewed release peer for this Team. Unconfigured
   builds refuse before XPC. Neither launch arguments nor signed bundle metadata
   can supply a peer. The QA compilation also refuses any production peer.
6. Bind the real, read-only filter observation to a fresh session and epoch,
   obtain the release decision and recheck the observation before confirmed
   retirement. An UNKNOWN retirement blocks replacement. A different filter
   generation or app audit token on Root preparation invalidates the decision.
7. Continue authenticated current checks on the same channel. Interruptions,
   invalid replies, changed device or evidence, and expiry revoke ownership.
   Search availability never supplies or withdraws a release qualification.

## Proposed release-owner interface

The original owner must review the interface and supply their authenticated
privileged service. The consumer requires Apple code identity, an exact peer
CDHash, and an independent 32-byte Ed25519 verification key. Pin all three
in one source review before compilation. Never put a signing secret here.
The service must verify the actual connection's audit token and code, installation,
device enrollment, filter generation, final backend and policy cohort, and
independent test evidence for that exact build and mode. It must not treat
any request value or the filter capture alone as evidence.

`RouteApprovalChannel.swift` defines the request and response. Each call to
`reviewRouteSession(_:withReply:)` uses a new nonce and increasing sequence.
Bytes use the canonical NormalCaptureWire encoder. The reply envelope carries
an Ed25519 signature over UTF-8 `YNX/P05/route-review/v1`, one zero byte and
the exact canonical payload. The payload must bind the SHA-256 of the complete
request and every required surface. Grant ID, device and evidence digests
must remain stable. Responses must arrive in under 800 ms. Each observation
is current for at most 1.5 seconds from request dispatch. Subsequent checks
cannot extend the original absolute lifetime of at most 300 seconds.
The service must invalidate the dedicated connection immediately on withdrawal
and retire the grant on disconnect. The client's control checks cannot replace
independent system enforcement when an app is suspended or the service dies.

## Actual consumers

`RoutedPlatformIsolationAdmission.current` now reports the actual normal-intake
failure, preserving historical unqualified RTC surfaces. The normal
`PrivacyRouteSession` constructor consumes the factory and stores the first
failure. Missing qualification starts/status-checks no provider and cannot bind
WK. A search-site observation cannot change route/LeakSafe/release permission.
Every request/binding/status and relevant async boundary rechecks the owned
qualification. Continuity failure synchronously clears endpoint/generation/WK
binding before the independently owned original-provider stop is awaited.
Existing internal state-machine fixtures remain separate from normal creation.

`BrowserRouteProtection` normal construction performs intake before creating
Root/control ownership. Its backend begin/enroll/update, fresh blocked lease
getter, connect, WK request and download paths recheck the same owned capability
before/after actual effects as appropriate. Loss synchronously invalidates the
existing content lifetime and closes the existing client, so a healthy control
lease cannot keep WK/downloads admitted after lost static qualification.
First qualification failure is retained. No route-provider, main, page or shared
Gate code is changed in this delta.

The normal window uses the protection owner's qualification for its route
session. Both consumers validate the same capability and receive its revocation.
When intake fails, the window keeps that first failure for its readiness display
without making another acquisition or starting a provider.

The compile-only synthetic path remains separate: `prepareAcceptance` uses its
original signing preflight/private identity constructor, actual signed Root and
canary capability; shared bootstrap methods select that existing typed authority.
It cannot satisfy or bypass normal qualification. It still requires genuine
signed-provider canaries. Positive signed QA/NE execution remains NOT_RUN.

The continuity reducer independently handles exact nanosecond deadline expiry,
wrong browser/helper/OS binding, permanent revocation and once-only synchronous
invalidation notification. An expiry already recorded before notification must
still deliver the callback once, without replacing its first cause. These are
DATA lifecycle tests, not authentic positive-qualification fixtures.

## Specific missing original-owner inputs and callsites

The following must come from the existing original release owner. This list is
an integration requirement, **not a proposed replacement schema or issuer**:

- The actual private supplier/capture ABI and immutable matching component,
  together with the existing authority that authenticates its approver/signer.
- Exact normal artifact and mode binding: Browser/code, helper, provider,
  backend/policy cohort, OS/API qualification scope. A QA binary and normal
  binary have different hashes; their qualification mapping cannot be inferred.
- The independently authenticated required leak-surface observations and their
  evidence semantics, including DNS/source attribution, IPv4/IPv6, WSS,
  downloads/redirects, in-flight route loss, UDP/QUIC and auxiliary resources.
- Separate original `ReleaseApproved`, finite original validity/current epoch,
  trusted time conversion and revocation/current/loss semantics. No local expiry
  refresh or arbitrary Boolean can fill these.

An external service, peer identity, owner key, device attestation and real
release evidence are still missing. Local tests cover denials and structural
checks only. No synthetic peer, key, certificate or successful approval is
provided by this package.

## Historical verification commands (before live intake)


```sh
/usr/bin/python3 apps/browser/native/Tests/ProductionQualificationTests/test-intake.py \
  --output "$RUNNER_TEMP/ynx-production-qualification"
```

The driver freezes current Core and Native source to external scratch. It builds
the probe, typechecks the full normal and QA Native targets against their matching
Core modules, and verifies the private-constructor compiler rejection. Actual
normal factories reject NoTeam, and the shared-window path preserves both modes'
first refusal with zero provider calls. The probe also verifies independent
readiness and search states. Expiry/wrong-build/revocation
groups are explicitly DATA-only and never construct a qualification. Qualified
positive, signed NE/capture/whole-window results remain NOT_RUN. No keys,
signing, inventory, GUI, vendor, network or system configuration action occurs.
Parent-owned upstream source changes are recorded separately from C-owned drift;
only the frozen source snapshot is the subject of the compile result.

Apple primary references checked for this implementation:

- https://developer.apple.com/documentation/security/secstaticcodecheckvalidity(_:_:_:)
- https://developer.apple.com/documentation/security/seccodecheckvalidity(_:_:_:)
- https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements
- https://developer.apple.com/documentation/xcode/configuring-network-extensions
- https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.networking.networkextension
- https://developer.apple.com/documentation/systemextensions

Signature validity establishes code/resource identity under a requirement. It
does not establish observed all-flow isolation or original release approval.
No NE preference or system-extension setting is read or changed by this intake.
# Continuous-expiry delta (2026-11-08)

`test-continuous-expiry.py --output /absolute/fresh-external-output` compiles the
verbatim production DATA continuity type and runs only the new expiry boundaries.
The private qualification constructor, current checks and expiry sleeper now use
one `ContinuousClock.Instant` domain. Handler registration calls fresh current
before adopting the handler; local expiry tasks are cancelled on deinit.

The test's advanced instants model time spent asleep deterministically. It does
not put the system to sleep, manufacture a qualification or test signed NE.
Optional `--previous-source` requires exact original `8cc2d8a5...69a601` bytes and
demonstrates the old uptime reducer counterexample; absent old bytes are explicitly
not a legacy RED. `--typecheck-core` checks the affected current normal/QA Core
snapshot with the direct frontend and does not build an application or provider.
The prior eight groups are not run by this command. Their fixture only changes
literal numeric times to explicit synthetic instants for source compatibility.
