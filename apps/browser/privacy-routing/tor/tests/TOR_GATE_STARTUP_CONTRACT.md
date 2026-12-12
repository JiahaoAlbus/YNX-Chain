# Normal Tor gate startup increment

This increment fixes a demonstrated pre-spawn input mismatch. It does not execute
Arti/Lyrebird, qualify a route, change signatures or establish HTTPS success.

## Exact first failure

`TorExternalTransport.environment` and the normal Arti specification in
`TorProtectedRouteProvider.performStart` formerly set HOME to their private state
directories. The actual helper's `own_home` accepts only the current account's
real getpwuid HOME. Its environment loop returned 78 before `posix_spawn` for both
old specifications. The helper's HOME validation and environment loop are kept
byte for byte; the two normal Tor configurations now omit HOME.

PT state remains explicit in `TOR_PT_STATE_LOCATION`. Protocol version1,
obfs4-only, and EXIT_ON_STDIN_CLOSE=1 remain fixed. The actual Arti configuration
still sets profile cache_dir and state_dir, disables configuration watching,
DNS listener and RPC. The exact locked upstream `tor-config`0.47.0
ConfigurationSources::try_from_cmdline uses default config files only if no
explicit config path was supplied; this entry supplies --config. Exact locked
`arti-client`0.47.0 creates the native keystore in state_dir.join("keystore").
No user configuration, key store, or private bridge was read for these checks.

## Suspended peer ordering

The initial authenticated graph requires both actual suspended backend tokens.
Arti therefore must be prepared before the PT is resumed. Its original helper
preparation timer was30 seconds, overlapping PT's own30-second startup handshake,
two bounded graph reviews and output-discard acknowledgement. A legal slow PT
could outlive Arti's earlier suspended deadline before Arti RESUME was attempted.
This is a source scheduling counterexample, not attribution of an old real run.

Only normal Tor's Arti specification selects the typed `torPeerHandshake` policy.
The helper accepts it only for the existing five proxy/config/log arguments,
closed stdin, stderr and discardAfterBootstrap. It has a fixed60-second
suspended deadline, no renewal/free-form timeout, and echoes the policy and bound
in its prepared receipt. Core rejects missing/wrong acknowledgements. All other
callers retain the existing30-second default and legacy default receipt behavior.
The PT timeout itself, output caps, complete graph/lease RESUME validation,
parent-loss handling and original stop/SIGINT/SIGKILL/reap implementation are
unchanged. A slow local operation can still exhaust60 seconds and safely stop;
this policy does not promise success under arbitrary I/O stalls.

## Targeted evidence and CI

```
python3 apps/browser/privacy-routing/tor/tests/test_tor_gate_startup_contract.py OUTPUT
```

The portable default uses archived actual old production slices, pinned by
SHA256, not invented upstream files or credentials. An optional --baseline
repository root must match those slices. --prepare-only emits inputs and reports
PREPARED_INPUTS_ONLY, never PASS.

The component compiles the actual new Swift specification/environment/config
methods and actual Objective-C helper validation. Old HOME inputs are rejected,
new inputs are accepted, default30 and Tor60 are distinct, wrong shapes/unknown
policies/missing or malformed ACKs are rejected. Clock points are injected DATA
against the selected helper bound, not a real suspended child or OS timer test.
No Root, NE, backend, WebKit, external endpoint or production permission runs.

The first test-driver compile error (throwing expression under &&) is retained;
it was corrected in the driver only. The subsequent25 checks and both component
links passed. Final portable preparation produces exactly the same two compiled
source files, without repeating those successful executions. Full helper syntax,
Core parse and normal Native/filter source hash synchronization also passed.

The next normal attempt still requires the real original release owner's
Developer ID supply and authenticated qualification/current/revocation contract.
The current acquireCurrent composition boundary still refuses missing issuer
material. This source correction neither supplies nor bypasses that boundary.
